import { DataFeed, isUS } from './datafeed.js';
import { Chart, fmt } from './chart.js';
import { build } from './core/scoring.js';
import { calibrate } from './core/calibration.js';
import { analyze, DEFAULT_CFG } from './core/analyze.js';
import { COMP_LABEL } from './core/scoring.js';
import { PATTERN_INFO } from './core/patterns.js';
import { scoreFundamentals } from './core/fundamentals.js';
import { initTrades, openPlanner, renderTrades, activeFor, liveSymbols } from './trades.js';
import { G, Y, R, scoreColor, rrColor, ageColor, edgeColor, compColor, patternColor } from './core/colors.js';
import { earningsInfo } from './core/earnings.js';
import { topFeatures, featureText, LEARN } from './core/learn.js';
import { konterNow, calibrateKonter, KONTER_TYPES } from './core/second.js';
import { fx, loadFx, loadEarnings, earnList, earnSource, computeRegime, marketBarHtml, INDEXES, warrantHtml, warrantShort, costCardHtml, typicalAmount } from './extras.js';

// ---------- Einstellungen & Zustand ----------
const LS = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const SAVE = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const defaultRepo = () => {
  const h = location.hostname, seg = location.pathname.split('/').filter(Boolean)[0];
  return h.endsWith('.github.io') && seg ? `${h.split('.')[0]}/${seg}` : '';
};
const S = { tdKey: '', fhKey: '', demo: false, pollMin: 3, spreadPct: 1.0, leverage: 10, maxLeverage: 20, signalMinScore: 25,
  colorMode: 'ampel', repo: defaultRepo(), capital: 1000, riskPct: 1, ghToken: '',
  feeEur: 1, maxTradesDay: 3, maxDayLossPct: 2, autoTrail: true, fxManual: '', ...LS('tr_settings', {}) };
if (!S.repo) S.repo = defaultRepo();
let favs = LS('tr_favs', []);
let gridSyms = LS('tr_grid', []);
const MAX = 4;
const panels = new Map(); // sym -> {el, chart, res, cal, built, dirty, calAt}
const fundCache = new Map();
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cls = (c) => (c === G ? 'g' : c === R ? 'r' : 'y');
const pct = (x, d = 0) => (x == null || !isFinite(x) ? '–' : (x * 100).toFixed(d) + ' %');

let regime = null;
const cfg = (sym) => ({ ...DEFAULT_CFG, spreadPct: +S.spreadPct, leverage: +S.leverage, maxLeverage: +S.maxLeverage,
  signalMinScore: +S.signalMinScore, fundScore: fundCache.get(sym)?.score || 0,
  feePct: (200 * (+S.feeEur || 0)) / typicalAmount(S),
  regime: INDEXES.includes(sym) ? null : regime, earnings: earningsInfo(sym, earnList) });

function status(msg, kind = '') { const el = $('#status'); el.textContent = msg; el.className = 'status ' + kind; }
const feed = new DataFeed(() => S, (sym) => { const p = panels.get(sym); if (p) p.dirty = true; }, status);

// ---------- Navigation ----------
document.querySelectorAll('nav button').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
let liveTimer = null;
function showView(v) {
  clearInterval(liveTimer); liveTimer = null;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === v));
  document.querySelectorAll('.view').forEach((s) => s.classList.toggle('active', s.id === 'view-' + v));
  if (v === 'scan') loadScan();
  if (v === 'paper') loadPaper();
  if (v === 'trades') renderTrades($('#tradesBox'), openFromTrades);
  if (v === 'settings') fillSettings();
  if (v === 'live') panels.forEach((p) => p.chart.draw());
}

// ---------- Schnell-Einstellungen (Spread / Hebel / Farben) ----------
$('#qSpread').value = S.spreadPct; $('#qLev').value = S.leverage; $('#qColors').textContent = S.colorMode === 'ampel' ? 'Ampel' : 'Klassisch';
$('#qSpread').addEventListener('change', (e) => { S.spreadPct = Math.max(0, +e.target.value || 0); saveSettings(); recalibrateAll(); });
$('#qLev').addEventListener('change', (e) => { S.leverage = +e.target.value; saveSettings(); recalibrateAll(); });
$('#qColors').addEventListener('click', () => {
  S.colorMode = S.colorMode === 'ampel' ? 'classic' : 'ampel'; $('#qColors').textContent = S.colorMode === 'ampel' ? 'Ampel' : 'Klassisch';
  saveSettings(); panels.forEach((p) => p.res && p.chart.set(p.res, S.colorMode));
});
function saveSettings() { SAVE('tr_settings', S); }
function recalibrateAll() { panels.forEach((p, sym) => { p.cal = null; compute(sym); }); status(`Spread ${S.spreadPct} % / Hebel ${S.leverage}x übernommen – Backtests neu berechnet`, 'ok'); }

// ---------- Aktienauswahl, Raster, Favoriten ----------
$('#addForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const sym = $('#symInput').value.trim().toUpperCase().split(/\s/)[0];
  if (sym) addSymbol(sym);
  $('#symInput').value = '';
});
function addSymbol(sym) {
  if (panels.has(sym)) { status(`${sym} ist schon offen`); return; }
  if (panels.size >= MAX) { status(`Maximal ${MAX} Charts – erst einen schließen (✕)`, 'warn'); return; }
  gridSyms = [...gridSyms.filter((s) => s !== sym), sym].slice(-MAX); SAVE('tr_grid', gridSyms);
  createPanel(sym); layout(); renderFavs();
}
function removeSymbol(sym) {
  const p = panels.get(sym); if (!p) return;
  p.el.remove(); panels.delete(sym); if (!activeFor(sym) && !INDEXES.includes(sym)) feed.remove(sym);
  gridSyms = gridSyms.filter((s) => s !== sym); SAVE('tr_grid', gridSyms); layout(); renderFavs();
}
function toggleFav(sym) {
  favs = favs.includes(sym) ? favs.filter((s) => s !== sym) : [...favs, sym]; SAVE('tr_favs', favs);
  renderFavs(); panels.forEach((p, s) => header(s));
}
function renderFavs() {
  const bar = $('#favBar');
  bar.innerHTML = favs.length ? '' : '<span class="muted small">★ antippen, um Aktien zu favorisieren</span>';
  for (const s of favs) {
    const b = document.createElement('button');
    b.className = 'chip' + (panels.has(s) ? ' on' : ''); b.textContent = '★ ' + s;
    b.onclick = () => (panels.has(s) ? removeSymbol(s) : addSymbol(s));
    bar.appendChild(b);
  }
}
function layout() {
  const n = panels.size, g = $('#grid');
  g.className = 'grid ' + (n <= 1 ? 'n1' : n === 2 ? 'n2' : 'n4');
  $('#emptyHint').style.display = n ? 'none' : '';
  requestAnimationFrame(() => panels.forEach((p) => p.chart.draw()));
}

function createPanel(sym) {
  const el = document.createElement('div');
  el.className = 'panel';
  el.innerHTML = `<div class="ph"></div><div class="cwrap"><canvas class="chart"></canvas>
    <div class="zoom"><button data-z="out">−</button><button data-z="in">+</button></div></div>`;
  $('#grid').appendChild(el);
  const chart = new Chart(el.querySelector('canvas'));
  el.querySelector('[data-z=in]').onclick = () => chart.zoom(1 / 1.4);
  el.querySelector('[data-z=out]').onclick = () => chart.zoom(1.4);
  const p = { el, chart, res: null, cal: null, dirty: false, loading: true, error: null };
  panels.set(sym, p);
  header(sym);
  loadPanel(sym);
}
function loadPanel(sym) {
  const p = panels.get(sym); if (!p) return Promise.resolve(false);
  return loadFundamentals(sym).finally(() => {}).then(() => (feed.get(sym) ? Promise.resolve() : feed.load(sym)))
    .then(() => { p.loading = false; p.error = null; compute(sym); const n = feed.get(sym)?.note; if (n) status(`${sym}: ${n}`, 'warn'); return true; })
    .catch((err) => { p.loading = false; p.error = err.message || String(err); p.canSnapshot = !!err.canSnapshot; header(sym); return false; });
}
async function requestSnapshot(sym, out) {
  if (!S.ghToken || !S.repo) { out.innerHTML = 'Dafür den GitHub-Schlüssel in ⚙︎ eintragen.'; return; }
  out.textContent = 'Starte Abruf über GitHub …';
  const r = await fetch(`https://api.github.com/repos/${S.repo}/actions/workflows/radar.yml/dispatches`, { method: 'POST',
    headers: { Authorization: `Bearer ${S.ghToken}`, Accept: 'application/vnd.github+json' }, body: JSON.stringify({ ref: 'main', inputs: { mode: 'site', symbols: sym } }) });
  if (r.status !== 204) { out.textContent = `Fehler ${r.status} beim Start`; return; }
  const t0 = Date.now();
  const tick = async () => {
    if (!panels.has(sym)) return;
    out.textContent = `Wird geladen … (${Math.round((Date.now() - t0) / 60000)} min, dauert ca. 3–5 min)`;
    if (await loadPanel(sym)) return;
    if (Date.now() - t0 < 12 * 60e3) setTimeout(tick, 45e3); else out.textContent = 'Hat nicht geklappt – im Scanner-Reiter den Status prüfen.';
  };
  setTimeout(tick, 90e3);
}

async function loadFundamentals(sym) {
  if (fundCache.has(sym)) return;
  try { const r = await fetch(`data/fundamentals/${encodeURIComponent(sym)}.json`); if (r.ok) fundCache.set(sym, withMeta(await r.json())); } catch {}
}

function compute(sym) {
  const p = panels.get(sym), e = feed.get(sym);
  if (!p || !e) return;
  const c = cfg(sym);
  const t0 = performance.now();
  const built = build(e.bars, e.daily, c);
  if (!p.cal || Date.now() - p.calAt > 30 * 60e3) { p.cal = calibrate(built, c); p.calAt = Date.now(); }
  const res = analyze(e.bars, e.daily, c, p.cal, built);
  res.calibrationFull = p.cal; res.cfgLeverage = +S.leverage; res.source = e.source; res.snapshotTime = e.snapshotTime;
  res.userTrade = activeFor(sym);
  p.res = res; p.dirty = false;
  p.chart.set(res, S.colorMode);
  header(sym);
  p.ms = performance.now() - t0;
}

function header(sym) {
  const p = panels.get(sym); if (!p) return;
  const h = p.el.querySelector('.ph'), r = p.res;
  const icons = `<span class="icons"><button class="${favs.includes(sym) ? 'fav-on' : ''}" data-a="fav" title="Favorit">★</button>
    <button data-a="trade" title="Trade planen">＋</button><button data-a="info" title="Details">ⓘ</button><button data-a="close" title="Schließen">✕</button></span>`;
  if (!r) {
    h.innerHTML = `<div class="r1"><span class="sym">${esc(sym)}</span>${icons}</div>`;
    p.el.querySelector('.cwrap').style.display = p.error ? 'none' : '';
    let m = p.el.querySelector('.msg');
    if (!m) { m = document.createElement('div'); p.el.appendChild(m); }
    m.className = 'msg' + (p.error ? ' err' : ''); m.textContent = p.error || 'Lade Kursdaten …';
    if (p.error && p.canSnapshot) {
      m.insertAdjacentHTML('beforeend', `<div style="margin-top:10px"><button class="primary snapbtn">Verzögerte Daten über GitHub laden</button><div class="small muted snapout" style="margin-top:6px">Holt die Kurse über den Scanner (ca. 15 min verzögert, keine Live-Ticks).</div></div>`);
      m.querySelector('.snapbtn').onclick = () => requestSnapshot(sym, m.querySelector('.snapout'));
    }
  } else {
    p.el.querySelector('.msg')?.remove(); p.el.querySelector('.cwrap').style.display = '';
    const ci = r.calibration, dir = r.direction > 0 ? 'LONG' : r.direction < 0 ? 'SHORT' : 'NEUTRAL';
    const src = r.source === 'live' ? ['live', 'LIVE'] : r.source === 'demo' ? ['', 'DEMO'] : r.source === 'snapshot' ? ['delayed', 'verzögert'] : ['', 'Twelve Data'];
    const ageC = ageColor(r.ageMin);
    const best = r.lev.find((x) => x.leverage === +S.leverage);
    h.innerHTML = `<div class="r1"><span class="sym">${esc(sym)}</span><span class="px">${fmt(r.price)}</span>
      <span class="badge ${ageC === R ? 'stale' : src[0]}">${src[1]}${ageC === R ? ' · alt' : ''}</span>${icons}</div>
      <div class="r2"><span class="ampel"><span class="dot ${cls(r.ampel.color)}"></span>${dir} · ${esc(r.ampel.text)}</span>
      ${r.earnings && r.earnings.days <= 7 ? `<span class="badge earn ${r.earnings.risk === 'hoch' ? '' : 'y'}" title="${esc(r.earnings.label)}">📅 ${r.earnings.days === 0 ? 'Zahlen heute' : r.earnings.days === 1 ? 'Zahlen morgen' : 'Zahlen in ' + r.earnings.days + ' T.'}</span>` : ''}
      ${r.regimeAgainst ? `<span class="badge delayed" title="Signal gegen die Marktlage – Score abgeschwächt (roh ${r.rawScore.toFixed(0)})">↯ gegen Markt</span>` : ''}</div>
      <div class="r2 kv">Score <b class="${cls(scoreColor(r.score))}">${r.score > 0 ? '+' : ''}${r.score.toFixed(0)}</b>
      <span class="opt">· Treffer</span> <b class="${cls(edgeColor(ci))}">${ci.hitRate != null ? pct(ci.hitRate) : '–'}</b>
      Ø <b class="${cls(edgeColor(ci))}">${ci.avgR != null ? (ci.avgR > 0 ? '+' : '') + ci.avgR.toFixed(2) + ' R' : esc(ci.status)}</b>
      · CRV <b class="${cls(rrColor(r.plan.rr))}">${r.plan.rr.toFixed(2)}</b>
      <span class="opt">· ${S.leverage}x <b class="${best && best.ok ? 'g' : 'r'}">${best && best.ok ? '✓' : '✗ KO'}</b></span></div>`;
  }
  h.querySelector('[data-a=fav]').onclick = () => toggleFav(sym);
  h.querySelector('[data-a=close]').onclick = () => removeSymbol(sym);
  h.querySelector('[data-a=info]').onclick = () => p.res && openSheet(sym);
  h.querySelector('[data-a=trade]').onclick = () => p.res ? openPlanner(sym, $('#sheetContent'), () => $('#sheet').classList.remove('hidden')) : status('Erst Kursdaten laden', 'warn');
  const at = activeFor(sym);
  if (at) h.querySelector('.r1 .sym').insertAdjacentHTML('afterend', `<span class="badge ${at.status === 'aktiv' ? 'live' : 'delayed'}">Trade ${at.status === 'aktiv' ? 'läuft' : 'wartet'}</span>`);
}

// ---------- Detail-Ansicht ----------
function bar(v, D) {
  const w = Math.abs(v) * 45, left = v >= 0 ? 45 : 45 - w;
  return `<span class="bar"><i style="left:${left}px;width:${w}px;background:${compColor(v, D)}"></i></span> <span class="${cls(compColor(v, D))}">${v >= 0 ? '+' : ''}${v.toFixed(2)}</span>`;
}
function openSheet(sym) {
  const r = panels.get(sym).res, cal = r.calibrationFull, ci = r.calibration, p = r.plan;
  const side = r.side.toUpperCase();
  const levRows = r.lev.map((x) => `<tr class="${x.ok ? '' : 'r'}"><td>${x.leverage}x${x.leverage === +S.leverage ? ' ◀' : ''}</td><td>${fmt(x.ko)}</td>
    <td>${x.koDistPct.toFixed(1)} %</td><td class="g">${x.atTarget >= 0 ? '+' : ''}${x.atTarget.toFixed(1)} %</td>
    <td class="r">${x.atStop.toFixed(1)} %</td><td class="${x.ok ? 'g' : 'r'}">${x.note}</td></tr>`).join('');
  const comps = Object.entries(r.comps).map(([k, v]) => `<tr><td>${COMP_LABEL[k]}</td><td>${bar(v, r.D)}</td><td>${(r.weights[k] * 100).toFixed(0)} %</td></tr>`).join('');
  const act = r.active.map((a) => {
    const c = patternColor(a.dir, r.D, a.hist);
    return `<span class="pill ${cls(c)}">${a.dir > 0 ? '▲' : '▼'} ${esc(a.label)} (${new Date(a.time).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })})${a.hist && a.hist.n ? ` · hist. Ø ${a.hist.avgR >= 0 ? '+' : ''}${a.hist.avgR.toFixed(2)} R, n=${a.hist.n}` : ''}</span>`;
  }).join('') || '<span class="muted">keine frischen Muster</span>';
  const bk = (cal?.buckets || []).map((b) => `<tr><td>|Score| ${b.from}–${Math.min(b.to, 100)}</td><td>${b.n}</td><td>${pct(b.hitRate)}</td>
    <td class="${cls(edgeColor({ ...b, status: b.n >= 30 ? 'ok' : '' }))}">${b.avgR >= 0 ? '+' : ''}${b.avgR.toFixed(2)} R</td></tr>`).join('');
  const base = cal?.baseline;
  const ps = Object.entries(cal?.patterns || {}).sort((a, b) => b[1].avgR - a[1].avgR).map(([k, v]) =>
    `<tr><td>${esc(PATTERN_INFO[k][1])}</td><td>${v.n}</td><td>${pct(v.hitRate)}</td><td class="${cls(v.n >= 15 ? (v.avgR > 0.05 ? G : v.avgR < -0.05 ? R : Y) : Y)}">${v.avgR >= 0 ? '+' : ''}${v.avgR.toFixed(2)} R</td></tr>`).join('');
  const fund = fundCache.get(sym);
  $('#sheetContent').innerHTML = `
    <h2>${esc(sym)} · ${side}-Plan <span class="dot ${cls(r.ampel.color)}"></span> <span class="muted small">${esc(r.ampel.text)}</span></h2>
    <div class="stats">
      <div class="stat"><div class="k">Einstieg</div><div class="v">${fmt(p.entry)}</div></div>
      <div class="stat"><div class="k">Stop</div><div class="v r">${fmt(p.stop)}</div></div>
      <div class="stat"><div class="k">Ziel</div><div class="v g">${fmt(p.target)}</div></div>
      <div class="stat"><div class="k">CRV</div><div class="v ${cls(rrColor(p.rr))}">${p.rr.toFixed(2)}</div></div>
      <div class="stat"><div class="k">Unterstützung</div><div class="v">${fmt(r.support)}</div><div class="k">Stärke ${r.supportStrength.toFixed(1)}</div></div>
      <div class="stat"><div class="k">Widerstand</div><div class="v">${fmt(r.resistance)}</div><div class="k">Stärke ${r.resistanceStrength.toFixed(1)}</div></div>
      <div class="stat"><div class="k">Hist. Trefferquote</div><div class="v ${cls(edgeColor(ci))}">${pct(ci.hitRate)}</div>
        <div class="k">${ci.n != null ? `95%-KI ${pct(ci.ciLow)}–${pct(ci.ciHigh)}, n=${ci.n}` : esc(ci.status)}</div></div>
      <div class="stat"><div class="k">Ø Ergebnis je Trade</div><div class="v ${cls(edgeColor(ci))}">${ci.avgR != null ? (ci.avgR >= 0 ? '+' : '') + ci.avgR.toFixed(2) + ' R' : '–'}</div>
        <div class="k">nach ${S.spreadPct} % Spread bei ${S.leverage}x</div></div>
    </div>
    ${r.earnings ? `<p class="${r.earnings.risk === 'hoch' ? 'r' : r.earnings.risk === 'morgen' ? 'y' : 'muted'}">📅 ${esc(r.earnings.label)}${r.earnings.risk !== 'gering' ? ' – Kurse springen um Zahlen-Termine oft stark; Knock-outs können über Nacht wertlos werden. Daytrade spätestens vor Börsenschluss schließen.' : ''}</p>` : `<p class="muted small">📅 Keine Quartalszahlen in den nächsten Tagen bekannt${earnList ? ` (Quelle ${esc(earnSource)})` : ' (kein Kalender geladen – Finnhub-Key nötig)'}.</p>`}
    ${r.regime ? `<p class="small">Marktlage: <b class="${r.regime.dir > 0 ? 'g' : r.regime.dir < 0 ? 'r' : 'y'}">${esc(r.regime.label)}</b>${r.regimeAgainst ? ` – Signal läuft dagegen, Score von ${r.rawScore.toFixed(0)} auf ${r.score.toFixed(0)} abgeschwächt.` : ''}</p>` : ''}
    <h3>Aktive Muster</h3><div>${act}</div>
    ${konterHtml(sym, r)}
    <h3>Hebel / Knock-out (${side})</h3>
    <div class="tablewrap"><table><tr><th>Hebel</th><th>KO ca.</th><th>Abstand</th><th>Schein bei Ziel</th><th>bei Stop</th><th></th></tr>${levRows}</table></div>
    <p class="muted small">Näherung für Turbos/Knock-outs: Abstand zum KO ≈ 1/Hebel, Spread abgezogen. Aufgeld, Finanzierungskosten, Bezugsverhältnis nicht enthalten. Für klassische Optionsscheine gilt das nicht.</p>
    <h3>Schein-Rechner (${side}, Kurs ${fmt(r.price)} $)</h3>${warrantHtml(r, S, r.side)}
    <h3>Warum dieser Score?</h3><table><tr><th>Teilsignal</th><th>Wert (−1…+1)</th><th>Gewicht</th></tr>${comps}</table>
    <h3>Backtest dieser Aktie</h3>
    <p class="muted small">${cal ? new Date(cal.from).toLocaleDateString('de-DE') + ' – ' + new Date(cal.to).toLocaleDateString('de-DE') + `, Kosten ${cal.costPct.toFixed(3)} % vom Basiswert je Trade` : ''}</p>
    <div class="tablewrap"><table><tr><th>Score-Bereich</th><th>Trades</th><th>Treffer</th><th>Ø Ergebnis</th></tr>${bk}
    ${base ? `<tr><td><i>Vergleich: Zufallsrichtung</i></td><td>${base.n}</td><td>${pct(base.hitRate)}</td><td>${base.avgR >= 0 ? '+' : ''}${base.avgR.toFixed(2)} R</td></tr>` : ''}</table></div>
    ${cal?.managed && cal?.plain ? `<p class="small">Stop nachziehen (ab +1 R auf Einstieg, ab +1,5 R mitlaufend) im Backtest: <b class="${cal.managed.avgR > cal.plain.avgR + 0.02 ? 'g' : cal.managed.avgR < cal.plain.avgR - 0.02 ? 'r' : 'y'}">Ø ${cal.managed.avgR >= 0 ? '+' : ''}${cal.managed.avgR.toFixed(2)} R</b> (n=${cal.managed.n}) statt Ø ${cal.plain.avgR >= 0 ? '+' : ''}${cal.plain.avgR.toFixed(2)} R ohne (n=${cal.plain.n}).</p>` : ''}
    <div class="tablewrap"><table><tr><th>Muster</th><th>Trades</th><th>Treffer</th><th>Ø Ergebnis</th></tr>${ps}</table></div>
    <h3>Fundamentaldaten</h3><p>${fund ? (fund.notes || []).map(esc).join('<br>') || 'vorhanden' : '<span class="muted">Noch keine Daten für ' + esc(sym) + '.</span>'}</p>
    ${fund?.meta ? `<p class="muted small">Quelle: ${esc(fund.meta.source === 'SEC' ? 'SEC-Jahresabschluss' : fund.meta.source || 'eigene Datei')}${fund.meta.fiscal_year_end ? ', Geschäftsjahr bis ' + esc(fund.meta.fiscal_year_end) : ''}. Fließt mit 5 % in den Score ein.</p>` : ''}
    ${!fund && sym.indexOf('.') < 0 ? `<div class="row-btns"><button id="fundLoad">Fundamentaldaten (SEC) laden</button></div><div id="fundOut" class="small muted"></div>` : ''}
    <p class="muted small">R = eingesetztes Risiko bis zum Stop. Trefferquote = Anteil vergangener Signale, die zuerst das Ziel erreicht haben. Entscheidend ist ein über viele Trades positives Ø R.</p>`;
  $('#sheet').classList.remove('hidden');
  $('#fundLoad')?.addEventListener('click', () => loadFundRemote(sym, $('#fundOut')));
}
async function loadFundRemote(sym, out) {
  if (!S.ghToken || !S.repo) { out.textContent = 'Dafür den GitHub-Schlüssel in ⚙︎ eintragen.'; return; }
  out.textContent = 'Starte Abruf über GitHub …';
  const st = await dispatch('radar.yml', { mode: 'site', symbols: sym }).catch(() => 0);
  if (st !== 204) { out.textContent = `Fehler ${st}`; return; }
  out.textContent = 'Läuft – die Daten sind in ca. 3–5 min da (Seite dann neu laden).';
  const t0 = Date.now();
  const tick = async () => {
    try { const r = await fetch(`https://raw.githubusercontent.com/${S.repo}/main/site/data/fundamentals/${encodeURIComponent(sym)}.json?t=${Date.now()}`); if (r.ok) { fundCache.set(sym, withMeta(await r.json())); compute(sym); out.textContent = 'Geladen ✓'; return; } } catch {}
    if (Date.now() - t0 < 10 * 60e3) setTimeout(tick, 45e3); else out.textContent = 'Keine Daten gefunden (evtl. kein US-Unternehmen mit SEC-Abschluss).';
  };
  setTimeout(tick, 90e3);
}
const withMeta = (raw) => ({ ...scoreFundamentals(raw), meta: { source: raw.source, fiscal_year_end: raw.fiscal_year_end } });
$('#sheetClose').onclick = () => $('#sheet').classList.add('hidden');
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') $('#sheet').classList.add('hidden'); });

function openFromTrades(sym) { showView('live'); if (!panels.has(sym)) addSymbol(sym); }

// ---------- Telegram-Wächter (GitHub Actions) ----------
const ghAuth = () => ({ Authorization: `Bearer ${S.ghToken}`, Accept: 'application/vnd.github+json' });
async function dispatch(workflow, inputs) {
  const r = await fetch(`https://api.github.com/repos/${S.repo}/actions/workflows/${workflow}/dispatches`, { method: 'POST', headers: ghAuth(), body: JSON.stringify({ ref: 'main', inputs }) });
  return r.status;
}
async function startWatcher(t) {
  if (!S.ghToken || !S.repo) return;
  const keep = ['id', 'symbol', 'side', 'leverage', 'entryMode', 'entry', 'entryFill', 'entryAt', 'createdAt', 'stop', 'target', 'ko', 'holdMin', 'amount', 'spreadPct', 'status', 'stop0', 'atr', 'feeEur'];
  const trade = Object.fromEntries(keep.map((k) => [k, t[k]]));
  const st = await dispatch('watch.yml', { trade: JSON.stringify(trade), label: `${t.symbol} ${t.side} #${t.id.slice(-6)}` }).catch(() => 0);
  status(st === 204 ? `📲 Telegram-Wächter für ${t.symbol} gestartet (erste Nachricht in ca. 1 min)` : `Telegram-Wächter konnte nicht starten (${st})`, st === 204 ? 'ok' : 'warn');
}
async function stopWatcher(t) {
  if (!S.ghToken || !S.repo) return;
  try {
    const js = await (await fetch(`https://api.github.com/repos/${S.repo}/actions/workflows/watch.yml/runs?per_page=30`, { headers: ghAuth() })).json();
    const tag = '#' + t.id.slice(-6);
    for (const r of js.workflow_runs || []) if (r.status !== 'completed' && (r.display_title || '').includes(tag))
      await fetch(`https://api.github.com/repos/${S.repo}/actions/runs/${r.id}/cancel`, { method: 'POST', headers: ghAuth() });
  } catch {}
}
async function telegramTest() {
  const out = $('#tgOut');
  if (!S.ghToken || !S.repo) { out.textContent = 'Erst GitHub-Schlüssel eintragen und speichern.'; return; }
  out.textContent = 'Sende …';
  const st = await dispatch('radar.yml', { mode: 'notify-test', symbols: '' }).catch(() => 0);
  out.innerHTML = st === 204 ? '<span class="g">Gestartet – in ca. 1 Minute sollte eine Nachricht in Telegram ankommen.</span>' : `<span class="r">Fehler ${st}</span>`;
}

// ---------- Scanner manuell starten (GitHub API) ----------
async function dispatchScan(out) {
  if (!S.repo) { out.innerHTML = '<span class="r">Repository fehlt (⚙︎ → GitHub).</span>'; return; }
  if (!S.ghToken) { out.innerHTML = '<span class="y">Erst einmalig einen GitHub-Schlüssel in ⚙︎ eintragen (Anleitung dort).</span>'; return; }
  out.textContent = 'Starte …';
  try {
    const r = await fetch(`https://api.github.com/repos/${S.repo}/actions/workflows/radar.yml/dispatches`, {
      method: 'POST', headers: { Authorization: `Bearer ${S.ghToken}`, Accept: 'application/vnd.github+json' },
      body: JSON.stringify({ ref: 'main', inputs: { mode: 'scan' } }) });
    if (r.status === 204) { out.innerHTML = '<span class="g">Scanner gestartet ✓ – Ergebnisse in ca. 3–6 Minuten. Dann „Status prüfen“ oder Seite neu laden.</span>'; return; }
    const js = await r.json().catch(() => ({}));
    out.innerHTML = `<span class="r">Fehler ${r.status}: ${esc(js.message || '')} ${r.status === 401 || r.status === 403 ? '– Schlüssel/Rechte prüfen (Actions: Read and write)' : ''}</span>`;
  } catch (e) { out.innerHTML = `<span class="r">${esc(e.message)}</span>`; }
}
async function scanStatus(out) {
  if (!S.repo) return;
  try {
    const h = S.ghToken ? { Authorization: `Bearer ${S.ghToken}` } : {};
    const js = await (await fetch(`https://api.github.com/repos/${S.repo}/actions/runs?per_page=1`, { headers: h })).json();
    const r = js.workflow_runs?.[0];
    if (!r) { out.textContent = 'Noch kein Lauf gefunden.'; return; }
    const st = r.status === 'completed' ? (r.conclusion === 'success' ? '<span class="g">fertig ✓</span>' : `<span class="r">${esc(r.conclusion)}</span>`) : `<span class="y">läuft (${esc(r.status)})</span>`;
    out.innerHTML = `Letzter Lauf (${esc(r.event === 'workflow_dispatch' ? 'manuell' : r.event === 'schedule' ? 'geplant' : r.event)}, ${new Date(r.created_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}): ${st}
      ${r.status === 'completed' && r.conclusion === 'success' ? ' – <a href="#" id="reloadScan">Ergebnisse laden</a>' : ''}`;
    out.querySelector('#reloadScan')?.addEventListener('click', (e) => { e.preventDefault(); loadScan(); });
  } catch (e) { out.textContent = e.message; }
}
function scanControls() {
  return `<div class="row-btns"><button id="scanRun" class="primary">Scanner jetzt starten</button><button id="scanStat">Status prüfen</button></div><div id="scanOut" class="small" style="margin-top:6px"></div>`;
}
function bindScanControls() {
  const out = $('#scanOut'); if (!out) return;
  $('#scanRun').onclick = () => dispatchScan(out);
  $('#scanStat').onclick = () => scanStatus(out);
}

// ---------- Scanner ----------
const ghLink = (path) => (S.repo ? `https://github.com/${S.repo}/${path}` : null);
async function loadScan() {
  const box = $('#scanBox');
  try {
    const r = await fetch(`data/scan_latest.json?t=${Date.now()}`);
    if (!r.ok) throw new Error('noch kein Scan');
    const js = await r.json();
    const rows = js.top.map((x, i) => {
      const a = x.ampel?.color || Y;
      return `<tr class="click" data-s="${esc(x.symbol)}"><td>${i + 1}. <b>${esc(x.symbol)}</b>${favs.includes(x.symbol) ? ' ★' : ''}<div class="muted small">${esc(x.name || '')}</div></td>
      <td>${fmt(x.price)}</td><td><span class="dot ${cls(a)}"></span> ${x.direction > 0 ? 'LONG' : 'SHORT'}</td>
      <td class="${cls(scoreColor(x.score))}">${x.score > 0 ? '+' : ''}${x.score.toFixed(0)}</td>
      <td class="${cls(edgeColor(x.calibration))}">${pct(x.calibration.hitRate)} · ${x.calibration.avgR != null ? (x.calibration.avgR >= 0 ? '+' : '') + x.calibration.avgR.toFixed(2) + 'R' : '–'} <span class="muted small">n=${x.calibration.n ?? 0}</span></td>
      <td class="${cls(rrColor(x.plan.rr))}">${x.plan.rr.toFixed(2)}</td><td>${x.bestLev ? x.bestLev + 'x' : '–'}${x.regimeAgainst ? ' ↯' : ''}</td><td>${warrantShort(x.price, x.direction > 0 ? 'long' : 'short', x.bestLev, S)}</td>
      <td class="muted small">${(x.patterns || []).join(', ')}</td></tr>`;
    }).join('');
    const run = ghLink('actions/workflows/radar.yml');
    box.innerHTML = `${js.error ? `<div class="card" style="border-color:var(--r)"><b class="r">Scanner-Problem:</b> ${esc(js.error)}</div>` : ''}${js.marketClosed ? `<div class="card" style="border-color:var(--y)"><b class="y">US-Börse war beim letzten Scan geschlossen</b> – deshalb keine Kandidaten. Starte den Scanner zwischen 15:30 und 22:00 Uhr deutscher Zeit.</div>` : ''}${js.regime ? `<div class="card"><b>Marktlage beim Scan:</b> <span class="${js.regime.dir > 0 ? 'g' : js.regime.dir < 0 ? 'r' : 'y'}">${esc(js.regime.label)}</span> · ${js.regime.rows.map((x) => `${esc(x.sym)} ${x.chg != null ? (x.chg >= 0 ? '+' : '') + x.chg.toFixed(2) + ' %' : ''}`).join(' · ')}
      <div class="muted small">Signale gegen die Marktlage werden abgeschwächt (↯).${js.earningsSource ? ' Aktien mit Quartalszahlen heute/morgen sind ausgefiltert.' : ' Quartalszahlen-Filter aus – dafür GitHub-Secret FINNHUB_KEY anlegen (⚙︎).'}</div></div>` : ''}<div class="card"><h2>Top 10 – kurzfristige Hebel-Kandidaten</h2>
      <p class="muted small">Scan vom ${new Date(js.created).toLocaleString('de-DE')} · ${js.funnel.universe} Aktien geprüft → ${js.funnel.stage1Pass} nach Filtern → ${js.funnel.stage2} im Detail-Backtest → Top ${js.top.length}.
      Spread im Scan: ${js.settings.spread_pct} % bei ${js.settings.leverage}x. Kursquelle: ${esc(js.source || 'Yahoo')}. ${js.errors ? js.errors + ' Abrufe fehlgeschlagen.' : ''}</p>
      <div class="tablewrap"><table><tr><th>Aktie</th><th>Kurs</th><th>Richtung</th><th>Score</th><th>Treffer · Ø</th><th>CRV</th><th>Hebel</th><th>Schein ≈</th><th>Muster</th></tr>${rows || '<tr><td colspan=9>Keine Aktie erfüllt gerade die Kriterien.</td></tr>'}</table></div>
      <p class="small">Zeile antippen = als Chart öffnen.</p>${scanControls()}
      <p class="muted small">„Schein ≈“ = fairer Preis eines Knock-outs beim angezeigten Hebel (BV = Bezugsverhältnis). Der Scanner prüft nur US-Aktien und findet nur während der US-Handelszeit (15:30–22:00 Uhr deutscher Zeit) etwas. Automatische Scans: ca. 16:20 und 19:30 Uhr.</p>
      <p class="muted small">Ablauf: 1) Liquidität, Kurs ≥ 5, passende Schwankung (ATR) → 2) Signal-Score, Chance/Risiko, Hebel mit KO hinter dem Stop → 3) Backtest je Aktie (60 Tage, nach Spread) → Rang nach Ø R und Score-Stärke.</p></div>`;
    box.querySelectorAll('tr.click').forEach((tr) => (tr.onclick = () => { showView('live'); addSymbol(tr.dataset.s); }));
    bindScanControls();
  } catch (e) {
    box.innerHTML = `<div class="card"><h2>Scanner</h2><p>Noch keine Ergebnisse (${esc(e.message)}). Der Scanner läuft über GitHub Actions automatisch 2× pro Handelstag.</p>
      ${scanControls()}</div>`;
    bindScanControls();
  }
}

// ---------- Spielgeld-Session (läuft auf GitHub Actions) ----------
const ghHeaders = () => ({ Accept: 'application/vnd.github+json', ...(S.ghToken ? { Authorization: `Bearer ${S.ghToken}` } : {}) });
async function repoFile(path) {
  if (S.ghToken && S.repo) {
    const r = await fetch(`https://api.github.com/repos/${S.repo}/contents/${path}?ref=main&t=${Date.now()}`, { headers: { ...ghHeaders(), Accept: 'application/vnd.github.raw+json' } });
    if (r.ok) return r.json();
  }
  const r = await fetch(S.repo ? `https://raw.githubusercontent.com/${S.repo}/main/${path}?t=${Date.now()}` : path.replace('site/', ''));
  if (!r.ok) return null;
  return r.json();
}
// ---------- Spielgeld-Depot ----------
let lastBotUpdate = null;
async function loadPaper(manual = false) {
  const box = $('#paperBox');
  const t0 = Date.now();
  try {
    let P = await repoFile('site/data/paper.json').catch(() => null); // frisch aus dem Repo (Bot schreibt alle ~10 min)
    if (!P) { const r = await fetch(`data/paper.json?t=${Date.now()}`); if (!r.ok) throw new Error('noch keine Trades'); P = await r.json(); }
    const [bot, modeFile, cfgAll, mem] = await Promise.all([repoFile('site/data/bot.json').catch(() => null), repoFile('config/mode.json').catch(() => null), repoFile('config/settings.json').catch(() => null), repoFile('site/data/memory.json').catch(() => null)]);
    const modeNow = modeFile?.mode || 'safe';
    const eq = P.equity, start = P.start_capital, pl = eq - start;
    const closed = P.closed || [], wins = closed.filter((t) => t.pnl > 0).length;
    const avgR = closed.length ? closed.reduce((s, t) => s + t.r, 0) / closed.length : 0;
    let peak = start, mdd = 0; for (const pt of P.curve || []) { peak = Math.max(peak, pt.equity); mdd = Math.max(mdd, (peak - pt.equity) / peak); }
    const c = (x) => (x > 0 ? 'g' : x < 0 ? 'r' : 'y');
    const cur = P.currency || 'RT';
    const openRows = (P.open || []).map((t) => `<tr><td><b>${esc(t.symbol)}</b> ${t.side === 'long' ? 'LONG' : 'SHORT'} ${t.leverage}x</td><td>${new Date(t.opened).toLocaleString('de-DE')}${t.swing ? `<div class="small muted">📅 ${esc(t.swing.label)} – hält bis ${new Date(t.swing.expires).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })}</div>` : ''}</td>
      <td>${fmt(t.entry)}</td><td class="r">${fmt(t.stop)}</td><td class="g">${t.target != null ? fmt(t.target) : 'SMA5'}</td><td>${fmt(t.amount, 0)} ${cur}</td></tr>`).join('');
    const mTag = { safe: ['S', 'g'], moderat: ['M', 'y'], risiko: ['H', 'r'], ultra: ['U', 'r'], konter: ['K', 'y'], swing: ['W', 'g'] };
    const closedRows = closed.slice(-60).reverse().map((t) => `<tr><td><b>${esc(t.symbol)}</b> ${t.side === 'long' ? 'L' : 'S'} ${t.leverage}x <span class="${(mTag[t.mode || 'safe'] || mTag.safe)[1]} small" title="Modus">${(mTag[t.mode || 'safe'] || mTag.safe)[0]}</span></td>
      <td>${new Date(t.opened).toLocaleDateString('de-DE')}</td><td>${esc(t.exit_reason)}</td>
      <td class="${c(t.r)}">${t.r >= 0 ? '+' : ''}${t.r.toFixed(2)} R</td><td class="${c(t.pnl)}">${t.pnl >= 0 ? '+' : ''}${fmt(t.pnl, 0)} ${cur}</td></tr>`).join('');
    const spreadEdit = ghLink('edit/main/config/settings.json');
    box.innerHTML = `${botCard(bot, P, modeNow, cfgAll?.modes, mem)}<div class="card"><h2>Spielgeld-Depot <span class="muted small">(${esc(cur)} – ausgedachte Währung)</span></h2>
      <div class="stats">
        <div class="stat"><div class="k">Kontostand</div><div class="v ${c(pl)}">${fmt(eq, 0)} ${cur}</div><div class="k">Start ${fmt(start, 0)}</div></div>
        <div class="stat"><div class="k">Gewinn/Verlust</div><div class="v ${c(pl)}">${pl >= 0 ? '+' : ''}${fmt(pl, 0)} (${((pl / start) * 100).toFixed(1)} %)</div></div>
        <div class="stat"><div class="k">Trades</div><div class="v">${closed.length}</div><div class="k">offen: ${(P.open || []).length}</div></div>
        <div class="stat"><div class="k">Trefferquote</div><div class="v ${closed.length ? c(wins / closed.length - 0.5) : 'y'}">${closed.length ? pct(wins / closed.length) : '–'}</div></div>
        <div class="stat"><div class="k">Ø Ergebnis</div><div class="v ${c(avgR)}">${avgR >= 0 ? '+' : ''}${avgR.toFixed(2)} R</div></div>
        <div class="stat"><div class="k">Max. Rückgang</div><div class="v ${mdd > 0.2 ? 'r' : mdd > 0.1 ? 'y' : 'g'}">${(mdd * 100).toFixed(1)} %</div></div>
      </div>
      <canvas id="eqCurve" style="width:100%;height:180px;margin-top:10px"></canvas>
      <p class="muted small">Regeln: ${esc(P.rules || '')}. Stand ${new Date(P.updated).toLocaleString('de-DE')}.
      ${spreadEdit ? `<a href="${spreadEdit}" target="_blank">Spread/Regeln fürs Depot ändern</a>` : ''}</p></div>
      <div class="card"><h2>Offene Positionen <span id="liveSum" class="small"></span></h2>
        <div id="liveOpen">${(P.open || []).length ? '' : '<p class="muted">keine</p>'}</div>
        ${(P.open || []).length ? `<p class="muted small" id="liveNote"></p><details><summary class="small">Tabelle</summary><div class="tablewrap"><table><tr><th>Position</th><th>Eröffnet</th><th>Einstieg</th><th>Stop</th><th>Ziel</th><th>Einsatz</th></tr>${openRows}</table></div></details>` : ''}</div>
      <div class="card"><h2>Abgeschlossene Trades</h2><div class="tablewrap"><table><tr><th>Position</th><th>Datum</th><th>Ausstieg</th><th>R</th><th>Ergebnis</th></tr>${closedRows || '<tr><td colspan=5 class="muted">noch keine</td></tr>'}</table></div></div>`;
    drawCurve($('#eqCurve'), P.curve || [], start);
    bindBot(box, modeNow);
    startLiveOpen(P, cfgAll);
    if (manual) { // sichtbare Rückmeldung nach „Aktualisieren“
      const out = box.querySelector('#refreshOut'), hm = (ms) => new Date(ms).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const age = bot ? Math.round((Date.now() - bot.updated) / 60000) : null, same = bot && lastBotUpdate === bot.updated;
      out.innerHTML = `<span class="g">✓ Aktualisiert um ${hm(Date.now())}</span> (${((Date.now() - t0) / 1000).toFixed(1)} s) · Bot-Stand ${bot ? hm(bot.updated).slice(0, 5) + ` (vor ${age} min)` : '–'} · Depot ${fmt(P.equity, 0)} ${esc(P.currency || 'RT')}` +
        (same ? `<br><span class="muted">Keine neuen Daten seit dem letzten Laden – der Bot speichert etwa alle 10 Minuten${S.ghToken ? '' : ' (ohne GitHub-Schlüssel kann GitHub bis zu 5 min alte Daten liefern)'}.</span>` : bot && lastBotUpdate ? '<br><span class="g">Neue Daten vom Bot geladen.</span>' : '');
      out.classList.remove('flash'); void out.offsetWidth; out.classList.add('flash');
      out.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    if (bot) lastBotUpdate = bot.updated;
  } catch (e) {
    box.innerHTML = `<div class="card"><h2>Spielgeld-Depot</h2><p>${esc(e.message)}. Das Depot wird automatisch vom Scanner (GitHub Actions) geführt.</p></div>`;
  }
}
// ---------- Offene Spielgeld-Positionen live ----------
// Gleiche Formel wie die Abrechnung im Bot (scripts/paper.mjs settleAt):
// Schein-Rendite = Hebel × Kursbewegung − Spread (min. −100 %), Ergebnis = Einsatz × Rendite − 2 × Gebühr, R = Ergebnis / Risiko-Betrag
const quoteCache = new Map();
async function quote(sym) {
  const c = quoteCache.get(sym); if (c && Date.now() - c.at < 25e3) return c;
  if (!S.fhKey || S.demo) return null;
  try {
    const js = await (await fetch(`https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(sym.replace('-', '.'))}&token=${encodeURIComponent(S.fhKey)}`, { signal: AbortSignal.timeout(8000) })).json();
    if (js?.c > 0) { const q = { p: js.c, t: js.t * 1000, at: Date.now(), src: 'Finnhub' }; quoteCache.set(sym, q); return q; }
  } catch {}
  return null;
}
function startLiveOpen(P, cfgAll) {
  clearInterval(liveTimer); liveTimer = null;
  const open = P.open || []; if (!open.length) return;
  const spread = cfgAll?.spread_pct ?? +S.spreadPct ?? 1, fee = cfgAll?.fee_eur ?? 1, cur = esc(P.currency || 'RT');
  const tick = async () => {
    const box = $('#liveOpen'); if (!box) { clearInterval(liveTimer); return; }
    let sum = 0, srcs = new Set(), oldest = Infinity;
    const cards = await Promise.all(open.map(async (t) => {
      const q = await quote(t.symbol);
      const p = q?.p ?? t.last, at = q?.t ?? t.lastAt; if (q) srcs.add('Finnhub live'); else if (t.last) srcs.add('Bot-Stand');
      if (!p) return `<div class="kv"><b>${esc(t.symbol)}</b> – noch kein Kurs</div>`;
      if (at) oldest = Math.min(oldest, at);
      const d = t.side === 'long' ? 1 : -1, move = ((p - t.entry) / t.entry) * d;
      const ret = Math.max(-1, t.leverage * move - spread / 100), pnl = t.amount * ret - 2 * fee, r = t.risk_amount ? pnl / t.risk_amount : 0;
      sum += pnl;
      const stopNow = t.stop_now ?? t.stop, toStop = ((p - stopNow) / p) * 100 * d, toTgt = t.target != null ? ((t.target - p) / p) * 100 * d : null;
      // Fortschritt zwischen Stop (0 %) und Ziel (100 %)
      const lo = stopNow, hi = t.target ?? (t.entry + d * 2 * Math.abs(t.entry - t.stop));
      const pos = Math.max(0, Math.min(100, ((p - lo) / (hi - lo)) * 100)), ePos = Math.max(0, Math.min(100, ((t.entry - lo) / (hi - lo)) * 100));
      const c = pnl > 0 ? 'g' : pnl < 0 ? 'r' : 'y';
      return `<div class="card" style="margin:6px 0;padding:8px 10px;border-left:4px solid var(--${c})">
        <div class="kv"><b>${esc(t.symbol)}</b> ${t.side === 'long' ? 'LONG' : 'SHORT'} ${t.leverage}x ${t.mode ? `<span class="muted small">${esc(t.mode)}</span>` : ''}
          <span style="float:right" class="${c}"><b>${pnl >= 0 ? '+' : ''}${fmt(pnl, 0)} ${cur}</b> · ${r >= 0 ? '+' : ''}${r.toFixed(2)} R</span></div>
        <div class="kv small">Kurs <b>${fmt(p)}</b> (Einstieg ${fmt(t.entry)}, ${move * d >= 0 ? '+' : ''}${(move * d * 100).toFixed(2)} %) · Schein ${ret >= 0 ? '+' : ''}${(ret * 100).toFixed(1)} % · Wert ≈ ${fmt(t.amount * (1 + ret), 0)} ${cur}</div>
        <div style="position:relative;height:8px;border-radius:4px;margin:6px 0;background:linear-gradient(90deg,rgba(239,68,68,.35),rgba(234,179,8,.25),rgba(34,197,94,.35))">
          <div title="Einstieg" style="position:absolute;left:${ePos}%;top:-2px;width:2px;height:12px;background:var(--mut)"></div>
          <div title="Kurs" style="position:absolute;left:calc(${pos}% - 5px);top:-2px;width:10px;height:12px;border-radius:6px;background:#fff"></div></div>
        <div class="kv small muted">Stop ${fmt(stopNow)}${stopNow !== t.stop ? ' 🔒 nachgezogen' : ''} (noch ${toStop.toFixed(2)} %) · Ziel ${t.target != null ? fmt(t.target) + ` (noch ${toTgt.toFixed(2)} %)` : 'Schluss > SMA5'}${t.swing ? ` · 📅 bis ${new Date(t.swing.expires).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })}` : ''}</div></div>`;
    }));
    box.innerHTML = cards.join('');
    const sc = sum > 0 ? 'g' : sum < 0 ? 'r' : 'y';
    $('#liveSum').innerHTML = `· <span class="${sc}">${sum >= 0 ? '+' : ''}${fmt(sum, 0)} ${cur} offen</span>`;
    const note = $('#liveNote');
    if (note) note.textContent = `Kurse: ${[...srcs].join(' / ') || '–'}${isFinite(oldest) ? `, Stand ${new Date(oldest).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : ''}${isFinite(oldest) && Date.now() - oldest > 30 * 60e3 ? ' (Börse geschlossen – letzter Kurs)' : ''} · aktualisiert sich alle 30 s · inkl. ${spread} % Spread und ${fmt(2 * fee, 0)} € Gebühren${S.fhKey ? '' : ' · Für Live-Kurse Finnhub-Key in ⚙︎ eintragen'}.`;
  };
  tick(); liveTimer = setInterval(tick, 30e3);
}

// ---------- Konter-Sicht (einen Schritt weiter denken) ----------
function konterHtml(sym, r) {
  try {
    const kc = calibrateKonter(r.built, cfg(sym)), kn = konterNow(r.built), f = (v) => (v >= 0 ? '+' : '') + v.toFixed(2);
    const row = (lab, s) => `<tr><td class="small">${esc(lab)}</td><td>${s.n}</td><td>${s.n ? Math.round(s.hitRate * 100) + ' %' : '–'}</td><td class="${s.grossR > 0 ? 'g' : 'r'}">${s.n ? f(s.grossR) + ' R' : '–'}</td><td class="${s.avgR > 0 ? 'g' : 'r'}">${s.n ? f(s.avgR) + ' R' : '–'}</td></tr>`;
    return `<h3>🔁 Konter-Sicht (einen Schritt weiter)</h3>
      ${kn ? `<p><b class="${kn.dir > 0 ? 'g' : 'r'}">${kn.dir > 0 ? 'LONG' : 'SHORT'}</b> – ${esc(kn.label)} nach „${esc(kn.srcLabel)}“${kn.barsAgo ? ' (vorige Kerze)' : ''}: Stop ${fmt(kn.stop)} (${kn.stopPct.toFixed(2)} %), Ziel ${fmt(kn.target)}, CRV ${kn.rr.toFixed(2)}</p>` : '<p class="muted small">Gerade kein Konter-Setup.</p>'}
      <div class="tablewrap"><table><tr><th>Konter-Art (diese Aktie)</th><th>n</th><th>Treffer</th><th>vor Kosten</th><th>nach Kosten</th></tr>
      ${Object.entries(KONTER_TYPES).map(([k, lab]) => row(lab, kc.byType[k])).join('')}${row('alle zusammen', kc.all)}</table></div>
      <p class="muted small">Falle = Muster scheitert, die Einsteiger müssen raus → Gegenrichtung. Übertreibung = Bewegung ist schon gelaufen → Gegenrichtung. Zweite Welle = erst nach dem Rücksetzer einsteigen.</p>`;
  } catch (e) { return ''; }
}

// ---------- Dauer-Test-Bot (daybot.yml) + Modi (mode.yml) ----------
const nyDayOf = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms));
function botCard(bot, P, modeNow, cfgModes, mem) {
  const nyDay = nyDayOf(Date.now());
  const fresh = bot && Date.now() - bot.updated < 25 * 60e3;
  const st = !bot ? 'noch nie gelaufen' : bot.day !== nyDay ? 'wartet auf den nächsten Handelstag' : fresh && bot.status === 'läuft' ? 'läuft' : fresh && bot.status === 'wartet' ? 'wartet auf Börsenöffnung' : bot.status === 'Übergabe' ? 'Übergabe an zweiten Lauf' : bot.status === 'beendet' ? 'Handelstag beendet' : 'pausiert';
  const live = ['läuft', 'wartet auf Börsenöffnung', 'Übergabe an zweiten Lauf'].includes(st);
  const dayTrades = (P.closed || []).filter((t) => nyDayOf(t.opened) === nyDay);
  const pl = dayTrades.reduce((a, t) => a + t.pnl, 0), c = (x) => (x > 0 ? 'g' : x < 0 ? 'r' : 'y');
  const modes = cfgModes || { safe: { label: 'Safe (Standard)' }, moderat: { label: 'Leicht riskant' }, risiko: { label: 'High Risk' }, ultra: { label: 'Ultra High Risk' }, konter: { label: 'Konter (1 Schritt weiter)' }, swing: { label: 'Swing (bis 1 Woche)' } };
  const cur = modeNow || 'safe';
  const btn = (k) => `<button data-mode="${k}" class="${k === cur ? 'on ' + (k === 'safe' ? 'g' : k === 'moderat' ? 'y' : 'r') : ''}">${k === 'ultra' ? '🎲 ' : k === 'konter' ? '🔁 ' : k === 'swing' ? '📅 ' : ''}${esc(modes[k]?.label || k)}</button>`;
  const tf = topFeatures(mem, 3, 5);
  const fRow = (r) => `<tr><td class="small">${esc(featureText(r.key))}</td><td>${r.n}</td><td>${Math.round(r.win * 100)} %</td><td class="${c(r.avg)}">${r.avg >= 0 ? '+' : ''}${r.avg.toFixed(2)} R</td></tr>`;
  const memHtml = mem && Object.keys(mem.f || {}).length ? `<details ${cur === 'ultra' ? 'open' : ''}><summary class="small">🧠 Gedächtnis: ${mem.seen?.length || 0} Trades gelernt, ${Object.keys(mem.f).length} Merkmale</summary>
      ${tf.best.length ? `<div class="tablewrap"><table><tr><th>Läuft gut</th><th>n</th><th>Treffer</th><th>Ø</th></tr>${tf.best.map(fRow).join('')}</table></div>` : '<p class="muted small">Noch kein Merkmal mit ≥ 3 Trades.</p>'}
      ${tf.worst.length ? `<div class="tablewrap"><table><tr><th>Läuft schlecht</th><th>n</th><th>Treffer</th><th>Ø</th></tr>${tf.worst.map(fRow).join('')}</table></div>` : ''}
      <p class="muted small">Ultra entscheidet: ½ × Signal (|Score|/100) + ½ × Erfahrung (vorsichtiger Schnitt je Merkmal + Neugier-Bonus für Unbekanntes), gehandelt ab ${LEARN.threshold}. Gelernt wird aus allen Modi.</p></details>` : (cur === 'ultra' ? '<p class="muted small">🧠 Gedächtnis noch leer – füllt sich mit jedem abgeschlossenen Trade.</p>' : '');
  const by = {}; for (const t of P.closed || []) (by[t.mode || 'safe'] ||= []).push(t);
  const stats = Object.keys(modes).filter((k) => by[k]).map((k) => { const a = by[k], r = a.reduce((s, t) => s + t.r, 0) / a.length, sum = a.reduce((s, t) => s + t.pnl, 0);
    return `<tr><td>${esc(modes[k].label)}</td><td>${a.length}</td><td>${Math.round((a.filter((t) => t.pnl > 0).length / a.length) * 100)} %</td><td class="${c(r)}">${r >= 0 ? '+' : ''}${r.toFixed(2)} R</td><td class="${c(sum)}">${sum >= 0 ? '+' : ''}${fmt(sum, 0)}</td></tr>`; }).join('');
  const m = modes[cur] || {};
  return `<div class="card"><h2>🤖 Dauer-Test-Bot <span class="badge ${live ? 'live' : 'delayed'}">${esc(st)}</span></h2>
    <p class="muted small">Handelt jeden US-Börsentag automatisch von 15:30 bis 22:00 Uhr mit dem Spielgeld-Depot unten. Telegram meldet jeden Trade und die Tagesbilanz.</p>
    <div class="seg modes">${Object.keys(modes).map(btn).join('')}</div>
    <p class="small">${esc(m.info || '')}${m.risk_per_trade_pct ? ` <span class="muted">(Score ≥ ${m.paper_min_score}, Risiko ${m.risk_per_trade_pct} %, max. ${m.max_trades_day} Trades/Tag, Pause ab −${m.day_loss_limit_pct} %)</span>` : ''}</p>
    <div id="modeOut" class="small"></div>
    ${bot ? `<div class="kv">Heute: <b>${dayTrades.length}</b> abgeschlossene Trades · <b class="${c(pl)}">${pl >= 0 ? '+' : ''}${fmt(pl, 0)} ${esc(P.currency || 'RT')}</b> · offen ${(P.open || []).length}${bot.regime ? ` · ${esc(bot.regime.label)}` : ''} · Stand ${new Date(bot.updated).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</div>
      ${bot.evals?.length ? `<details ${live ? 'open' : ''}><summary class="small">Kandidaten & warum (nicht) gehandelt – Stand ${new Date(bot.evalsAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</summary><div class="tablewrap"><table><tr><th>Aktie</th><th>Score</th><th>hist. Ø</th><th>vor Kosten</th><th>n</th><th>Grund</th></tr>${bot.evals.map((e) =>
        `<tr><td><b>${esc(e.symbol)}</b></td><td>${e.score > 0 ? '+' : ''}${e.score}</td><td class="${c(e.avgR ?? 0)}">${e.avgR != null ? (e.avgR >= 0 ? '+' : '') + e.avgR.toFixed(2) + ' R' : '–'}</td><td class="${c(e.grossR ?? 0)}">${e.grossR != null ? (e.grossR >= 0 ? '+' : '') + e.grossR.toFixed(2) + ' R' : '–'}</td><td>${e.n ?? 0}</td><td class="small ${e.why === 'offen' ? 'g' : 'muted'}">${esc(e.why.split(' – ')[0])}</td></tr>`).join('')}</table></div></details>`
        : bot.candidates?.length ? `<div class="muted small">Kandidaten: ${bot.candidates.map((x) => esc(x.symbol)).join(', ')}</div>` : ''}` : ''}
    ${memHtml}
    ${stats ? `<h3>Ergebnis je Modus (gesamt)</h3><div class="tablewrap"><table><tr><th>Modus</th><th>Trades</th><th>Treffer</th><th>Ø</th><th>Summe</th></tr>${stats}</table></div>` : ''}
    ${bot ? `<details><summary class="small">Protokoll</summary><pre class="small" style="white-space:pre-wrap">${esc((bot.log || []).slice(-30).join('\n'))}</pre></details>` : ''}
    <div class="row-btns"><button id="botReload">↻ Aktualisieren</button></div><div id="refreshOut" class="small" style="margin-top:6px"></div></div>`;
}
function bindBot(box, modeNow) {
  box.querySelector('#botReload')?.addEventListener('click', async (ev) => {
    const b = ev.currentTarget; b.disabled = true; b.textContent = '⏳ Aktualisiere …';
    const o = box.querySelector('#refreshOut'); if (o) o.innerHTML = '<span class="muted">Lade Bot-Stand, Depot und Modus von GitHub …</span>';
    await loadPaper(true);
  });
  const out = box.querySelector('#modeOut');
  box.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = async () => {
    const k = b.dataset.mode;
    if (k === modeNow) { out.textContent = 'Dieser Modus ist schon aktiv.'; return; }
    if (!S.ghToken || !S.repo) { out.innerHTML = '<span class="y">Erst den GitHub-Schlüssel in ⚙︎ eintragen.</span>'; return; }
    if (k === 'risiko' && !confirm('High Risk: mehr und riskantere Spielgeld-Trades (2,5 % Risiko, auch gegen den Markt und an Zahlen-Tagen). Umschalten?')) return;
    if (k === 'ultra' && !confirm('Ultra High Risk: handelt ohne Backtest-Filter nach 50 % Signal + 50 % Erfahrung, 3 % Risiko pro Trade, bis 30 Trades/Tag. Laut Backtest ist anfangs mit Verlusten zu rechnen. Umschalten?')) return;
    out.textContent = 'Schalte um …';
    const st = await dispatch('mode.yml', { mode: k }).catch(() => 0);
    if (st !== 204) { out.innerHTML = `<span class="r">Fehler ${st}${st === 404 ? ' – Workflow noch nicht da, Seite in 1 min neu laden' : ''}</span>`; return; }
    box.querySelectorAll('[data-mode]').forEach((x) => (x.className = x.dataset.mode === k ? 'on y' : ''));
    out.innerHTML = '<span class="g">Wird übernommen ✓ – der laufende Bot handelt in ca. 1–2 Minuten nach dem neuen Modus (außerhalb der Börsenzeit ab dem nächsten Handelstag).</span>';
    setTimeout(loadPaper, 90e3);
  }));
}
function drawCurve(cv, pts, start) {
  const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr; const ctx = cv.getContext('2d'); ctx.scale(dpr, dpr);
  const data = [{ equity: start }, ...pts];
  const ys = data.map((p) => p.equity), lo = Math.min(...ys, start), hi = Math.max(...ys, start), pad = (hi - lo) * 0.1 || 1;
  const X = (i) => (i / Math.max(1, data.length - 1)) * (W - 10) + 5, Yf = (v) => H - 5 - ((v - lo + pad) / (hi - lo + 2 * pad)) * (H - 10);
  ctx.strokeStyle = '#2a313c'; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(0, Yf(start)); ctx.lineTo(W, Yf(start)); ctx.stroke(); ctx.setLineDash([]);
  ctx.lineWidth = 2;
  for (let i = 1; i < data.length; i++) { ctx.strokeStyle = data[i].equity >= start ? G : R; ctx.beginPath(); ctx.moveTo(X(i - 1), Yf(data[i - 1].equity)); ctx.lineTo(X(i), Yf(data[i].equity)); ctx.stroke(); }
}

async function loadKeyStatus() {
  const box = $('#keyStatus'); if (!box) return;
  try {
    const st = await repoFile('site/data/status.json');
    if (!st) { box.textContent = 'Schlüssel-Status: noch kein GitHub-Lauf.'; return; }
    const m = (ok, name) => `<span class="${ok ? 'g' : 'r'}">${ok ? '✓' : '✗'} ${name}</span>`;
    box.innerHTML = `GitHub-Secrets (Stand ${new Date(st.updated).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}):<br>
      ${m(st.alpaca_key_id, 'ALPACA_KEY_ID')} · ${m(st.alpaca_secret_key, 'ALPACA_SECRET_KEY')} · ${m(st.telegram_bot_token, 'TELEGRAM_BOT_TOKEN')} · ${m(st.finnhub_key, 'FINNHUB_KEY (optional, Quartalszahlen-Filter)')}
      ${!st.alpaca_key_id || !st.alpaca_secret_key ? '<br><span class="y">Namen müssen exakt so heißen und unter „Repository secrets“ im Bereich <b>Actions</b> liegen.</span>' : ''}`;
  } catch { box.textContent = ''; }
}

// ---------- Kosten-Check & Marktlage ----------
function typicalStopPct() {
  const xs = [...panels.values()].map((p) => p.res && Math.abs(p.res.plan.entry - p.res.plan.stop) / p.res.plan.entry * 100).filter((x) => x > 0);
  return xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : 0.6;
}
function renderCostCard() { const el = $('#costCard'); if (el) el.innerHTML = costCardHtml(S, typicalStopPct()); }
['#sSpread', '#sLev', '#sCap', '#sRisk', '#sFee'].forEach((id) => $(id)?.addEventListener('input', () => {
  const tmp = { ...S, spreadPct: +$('#sSpread').value || 0, leverage: +$('#sLev').value, capital: +$('#sCap').value || 0, riskPct: +$('#sRisk').value || 0, feeEur: +$('#sFee').value || 0 };
  const el = $('#costCard'); if (el) el.innerHTML = costCardHtml(tmp, typicalStopPct());
}));
function renderMarket() { const el = $('#marketBar'); if (el) el.innerHTML = marketBarHtml(regime, fx); }
function updateRegime() {
  const rg = computeRegime(feed);
  const changed = (rg?.dir ?? 0) !== (regime?.dir ?? 0) || Math.abs((rg?.v ?? 0) - (regime?.v ?? 0)) > 0.1;
  regime = rg; renderMarket();
  if (changed) panels.forEach((p, s) => { if (!INDEXES.includes(s)) p.dirty = true; });
}

// ---------- Einstellungen ----------
function fillSettings() {
  $('#sTd').value = S.tdKey; $('#sFh').value = S.fhKey; $('#sDemo').checked = S.demo; $('#sPoll').value = S.pollMin;
  $('#sSpread').value = S.spreadPct; $('#sLev').value = S.leverage; $('#sMaxLev').value = S.maxLeverage; $('#sMin').value = S.signalMinScore;
  $('#sColor').value = S.colorMode; $('#sRepo').value = S.repo;
  $('#sCap').value = S.capital; $('#sRisk').value = S.riskPct; $('#sGh').value = S.ghToken;
  $('#sFee').value = S.feeEur; $('#sMaxTrades').value = S.maxTradesDay; $('#sMaxLoss').value = S.maxDayLossPct; $('#sTrail').checked = S.autoTrail !== false; $('#sFx').value = S.fxManual || '';
  renderCostCard();
  loadKeyStatus();
}
$('#sSave').onclick = () => {
  const reload = S.tdKey !== $('#sTd').value.trim() || S.fhKey !== $('#sFh').value.trim() || S.demo !== $('#sDemo').checked;
  Object.assign(S, { tdKey: $('#sTd').value.trim(), fhKey: $('#sFh').value.trim(), demo: $('#sDemo').checked, pollMin: +$('#sPoll').value || 3,
    spreadPct: +$('#sSpread').value || 0, leverage: +$('#sLev').value, maxLeverage: +$('#sMaxLev').value, signalMinScore: +$('#sMin').value || 25,
    colorMode: $('#sColor').value, repo: $('#sRepo').value.trim(),
    capital: +$('#sCap').value || 1000, riskPct: +$('#sRisk').value || 1, ghToken: $('#sGh').value.trim(),
    feeEur: Math.max(0, +$('#sFee').value || 0), maxTradesDay: Math.max(0, Math.round(+$('#sMaxTrades').value || 0)), maxDayLossPct: Math.max(0, +$('#sMaxLoss').value || 0),
    autoTrail: $('#sTrail').checked, fxManual: +$('#sFx').value > 0 ? +$('#sFx').value : '' });
  loadFx(S).then(renderMarket);
  saveSettings(); $('#qSpread').value = S.spreadPct; $('#qLev').value = S.leverage; $('#qColors').textContent = S.colorMode === 'ampel' ? 'Ampel' : 'Klassisch';
  if (reload) { location.reload(); return; }
  recalibrateAll(); showView('live');
};

// ---------- Start ----------
(async function init() {
  try {
    const uj = await (await fetch('data/universe.json')).json(); const u = Array.isArray(uj) ? uj : uj.list || [];
    $('#universe').innerHTML = u.map((x) => `<option value="${esc(x.s)}">${esc(x.n || '')}</option>`).join('');
  } catch {}
  renderFavs();
  if (!S.tdKey && !S.demo) status('Keine API-Keys: Einstellungen öffnen oder Demo-Modus aktivieren', 'warn');
  else status(S.demo ? 'Demo-Modus – simulierte Kurse' : S.fhKey ? 'Verbinde mit Finnhub …' : `Twelve Data – Aktualisierung alle ${S.pollMin} min (kein Finnhub-Key)`);
  feed.connect();
  loadFx(S).then(renderMarket);
  loadEarnings(S).then(() => panels.forEach((p) => (p.dirty = true)));
  if (S.demo || S.tdKey) { // Marktlage: SPY + QQQ im Hintergrund laden (2 Abrufe, danach live per WebSocket)
    Promise.allSettled(INDEXES.map((s) => feed.get(s) ? null : feed.load(s))).then(updateRegime);
    setInterval(updateRegime, 60e3);
  }
  initTrades({ S, feed, status, saveSettings, getRes: (s) => panels.get(s)?.res, getFx: () => fx,
    ensureLoaded: (s) => { if (!feed.get(s)) feed.load(s).catch((e) => status(`${s}: ${e.message}`, 'bad')); },
    closeSheet: () => $('#sheet').classList.add('hidden'),
    onTradeStarted: (t) => startWatcher(t),
    onTradeStopped: (t) => stopWatcher(t),
    onChange: () => { if ($('#view-trades').classList.contains('active')) renderTrades($('#tradesBox'), openFromTrades); panels.forEach((p, s) => { if (p.res) { p.res.userTrade = activeFor(s); p.chart.draw(); header(s); } }); },
    onTick: () => { if ($('#view-trades').classList.contains('active') && Date.now() - (window._trR || 0) > 5000) { window._trR = Date.now(); renderTrades($('#tradesBox'), openFromTrades); } } });
  for (const s of liveSymbols()) if (!gridSyms.includes(s)) feed.load(s).catch(() => {});
  try { navigator.serviceWorker?.register('sw.js'); } catch {}
  $('#tgTest')?.addEventListener('click', telegramTest);
  for (const s of gridSyms.slice(0, MAX)) createPanel(s);
  layout();
  setInterval(() => panels.forEach((p, s) => p.dirty && compute(s)), 2000);
  if (S.demo) setInterval(() => feed.demoTick(), 2000);
  setInterval(() => panels.forEach((p, s) => p.res && header(s)), 30000);
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => panels.forEach((p) => p.chart.draw()), 120); });
})();
