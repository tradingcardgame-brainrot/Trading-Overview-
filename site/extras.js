// Zusatzdaten & Anzeige-Bausteine: EUR/USD, Quartalszahlen, Marktlage, Schein-Rechner, Kosten-Tabelle.
import { marketRegime } from './core/regime.js';
import { warrant, pickRatio, costMatrix, costs, COST_GREEN_R, COST_YELLOW_R } from './core/costs.js';
import { nyDate } from './core/earnings.js';
import { fmt } from './chart.js';
import { G, Y, R } from './core/colors.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cls = (c) => (c === G ? 'g' : c === R ? 'r' : 'y');
const today = () => new Date().toISOString().slice(0, 10);

// ---------- EUR/USD (EZB-Referenzkurs über frankfurter, 1× pro Tag) ----------
export const fx = { usdPerEur: null, date: null, source: null };
export async function loadFx(S) {
  if (+S.fxManual > 0) return Object.assign(fx, { usdPerEur: +S.fxManual, date: null, source: 'manuell' });
  try { const c = JSON.parse(localStorage.getItem('tr_fx') || 'null'); if (c?.day === today() && c.usdPerEur > 0) return Object.assign(fx, c); } catch {}
  for (const url of ['https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD', 'https://api.frankfurter.app/latest?from=EUR&to=USD']) {
    try {
      const js = await (await fetch(url, { signal: AbortSignal.timeout(8000) })).json();
      const v = js?.rates?.USD;
      if (v > 0) { Object.assign(fx, { usdPerEur: v, date: js.date, source: 'EZB', day: today() }); try { localStorage.setItem('tr_fx', JSON.stringify(fx)); } catch {} return fx; }
    } catch {}
  }
  return fx;
}

// ---------- Quartalszahlen (Finnhub direkt, sonst Datei vom Scanner) ----------
export let earnList = null, earnSource = null;
export async function loadEarnings(S) {
  const ck = 'tr_earn_' + today();
  try { const c = JSON.parse(localStorage.getItem(ck) || 'null'); if (c) { earnList = c.list; earnSource = c.src; return earnList; } } catch {}
  if (S.fhKey && !S.demo) {
    try {
      const to = new Date(Date.now() + 8 * 864e5).toISOString().slice(0, 10);
      const r = await fetch(`https://finnhub.io/api/v1/calendar/earnings?from=${nyDate(Date.now())}&to=${to}&token=${encodeURIComponent(S.fhKey)}`, { signal: AbortSignal.timeout(15000) });
      if (r.ok) {
        const js = await r.json();
        earnList = (js.earningsCalendar || []).map((x) => ({ symbol: x.symbol, date: x.date, hour: x.hour || '' })); earnSource = 'Finnhub';
      }
    } catch {}
  }
  if (!earnList) {
    try { const r = await fetch(`data/earnings.json?t=${Date.now()}`); if (r.ok) { const js = await r.json(); earnList = js.list; earnSource = 'Scanner'; } } catch {}
  }
  if (earnList) {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (k?.startsWith('tr_earn_') && k !== ck) localStorage.removeItem(k); }
      localStorage.setItem(ck, JSON.stringify({ list: earnList, src: earnSource }));
    } catch {}
  }
  return earnList;
}

// ---------- Marktlage ----------
export const INDEXES = ['SPY', 'QQQ'];
export function computeRegime(feed) {
  return marketRegime(INDEXES.map((sym) => ({ sym, bars: feed.get(sym)?.bars })).filter((x) => x.bars));
}
export function marketBarHtml(rg, fxv) {
  const parts = [];
  if (rg) {
    const c = rg.dir > 0 ? 'g' : rg.dir < 0 ? 'r' : 'y';
    const old = Date.now() - rg.time > 60 * 60e3;
    parts.push(`<span class="pill"><span class="dot ${c}"></span> ${esc(rg.label)}${old ? ' <span class="muted">(Stand ' + new Date(rg.time).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + ')</span>' : ''}</span>`);
    for (const x of rg.rows) parts.push(`<span class="pill">${esc(x.sym)} <b class="${x.v > 0.3 ? 'g' : x.v < -0.3 ? 'r' : 'y'}">${x.chg != null ? (x.chg >= 0 ? '+' : '') + x.chg.toFixed(2) + ' %' : '–'}</b></span>`);
  }
  if (fxv?.usdPerEur) parts.push(`<span class="pill muted">EUR/USD ${fxv.usdPerEur.toFixed(4)}</span>`);
  return parts.join('');
}

// ---------- Schein-Rechner ----------
export function warrantHtml(res, S, side, leverages = [5, 10, 15, 20]) {
  const p = res.plans[side], D = side === 'long' ? 1 : -1;
  const ratio = pickRatio(res.price, +S.leverage); // ein Bezugsverhältnis für alle Zeilen -> vergleichbar
  const rows = leverages.map((L) => {
    const w = warrant({ side, price: res.price, leverage: L, ratio, usdPerEur: fx.usdPerEur, spreadPct: +S.spreadPct });
    const ok = (p.stop - w.ko) * D >= 0.5 * res.atr;
    return `<tr class="${L === +S.leverage ? 'sel' : ''}"><td>${L}x${L === +S.leverage ? ' ◀' : ''}</td><td class="${ok ? 'g' : 'r'}">${fmt(w.ko)}</td><td>${String(ratio).replace('.', ',')}</td>
      <td><b>${fmt(w.fair, 2)} ${w.currency}</b></td><td>≤ ${fmt(w.maxAsk, 2)} ${w.currency}</td></tr>`;
  }).join('');
  const sel = warrant({ side, price: res.price, leverage: +S.leverage, ratio: pickRatio(res.price, +S.leverage), usdPerEur: fx.usdPerEur, spreadPct: +S.spreadPct });
  return `<div class="tablewrap warrant"><table><tr><th>Hebel</th><th>KO / Basis ≈</th><th>Bezugsv.</th><th>fairer Preis</th><th>Kauf bis</th></tr>${rows}</table></div>
    <p class="muted small">Beispiel ${S.leverage}x: Schein ${side === 'long' ? 'Long (Call)' : 'Short (Put)'} mit KO ≈ ${fmt(sel.ko)} $ und Bezugsverhältnis ${String(sel.ratio).replace('.', ',')} kostet fair ≈ <b>${fmt(sel.fair, 2)} ${sel.currency}</b>;
    pro 1 $ Kursbewegung ändert er sich um ≈ ${fmt(sel.perDollar, 3)} ${sel.currency}. „Kauf bis“ = fairer Preis + ${S.spreadPct} % Spread – deutlich teurer = Schein meiden.
    ${fx.usdPerEur ? `EUR/USD ${fx.usdPerEur.toFixed(4)} (${esc(fx.source)}${fx.date ? ', ' + esc(fx.date) : ''}).` : 'Kein EUR/USD-Kurs geladen – Preise in $.'}
    Rot = KO liegt vor dem Stop. Echte Scheine haben etwas Aufgeld/Finanzierungskosten, die KO-Schwelle kann leicht vom Basispreis abweichen – im Zweifel KO-Schwelle im Produktblatt prüfen.</p>`;
}
/** Kurz: fairer Preis beim gewählten/besten Hebel (für die Scanner-Tabelle). */
export function warrantShort(price, side, L, S) {
  if (!L) return '–';
  const w = warrant({ side, price, leverage: L, ratio: pickRatio(price, L), usdPerEur: fx.usdPerEur, spreadPct: +S.spreadPct });
  return `${fmt(w.fair, 2)} ${w.currency}<div class="muted small">KO ${fmt(w.ko)} · BV ${String(w.ratio).replace('.', ',')}</div>`;
}

// ---------- Kosten ----------
export function typicalAmount(S, stopPct = 0.6) {
  const lossFrac = (+S.leverage * stopPct) / 100 + (+S.spreadPct) / 100;
  return Math.max(10, Math.min((+S.capital * +S.riskPct) / 100 / lossFrac, +S.capital * 0.25));
}
export function costCardHtml(S, stopPct = 0.6) {
  const amounts = [100, 250, 500, 1000, 2500], spreads = [0.25, 0.5, 1, 2, 3];
  const m = costMatrix({ spreads, amounts, leverage: +S.leverage, stopPct, crv: 1.5, feeEur: +S.feeEur });
  const head = amounts.map((a) => `<th>${a} €</th>`).join('');
  const body = m.map((row) => `<tr><th>${String(row.spread).replace('.', ',')} %</th>${row.cells.map((c) =>
    `<td class="${cls(c.color)}">${c.costR.toFixed(2)} R<br><span class="muted">${(c.needHit * 100).toFixed(0)} %</span></td>`).join('')}
    <td>${isFinite(row.cells[0].minAmount) ? Math.ceil(row.cells[0].minAmount / 10) * 10 + ' €' : '–'}</td></tr>`).join('');
  const my = costs({ amount: typicalAmount(S, stopPct), spreadPct: +S.spreadPct, feeEur: +S.feeEur, leverage: +S.leverage, entry: 100, stop: 100 - stopPct, target: 100 + 1.5 * stopPct });
  return `<h2>Kosten-Check: ab wann lohnt sich ein Trade?</h2>
    <p class="small">Annahmen: Hebel <b>${S.leverage}x</b>, Stop <b>${String(stopPct).replace('.', ',')} %</b> vom Kurs entfernt (typisch hier), Ziel 1,5 × Stop, Gebühr ${fmt(+S.feeEur, 2)} € je Order (×2).
    Zelle: <b>Kosten in R</b> (Anteil deines Risikos, der für Spread+Gebühren draufgeht) und darunter die <b>nötige Trefferquote</b>, um bei ±0 zu landen.</p>
    <div class="tablewrap"><table class="costtab"><tr><th>Spread ↓ / Einsatz →</th>${head}<th>Mindest-einsatz</th></tr>${body}</table></div>
    <p class="small"><span class="dot g"></span> ≤ ${COST_GREEN_R} R gut · <span class="dot y"></span> ≤ ${COST_YELLOW_R} R grenzwertig · <span class="dot r"></span> darüber frisst der Spread den Vorteil. „Mindesteinsatz“ = ab hier ≤ ${COST_GREEN_R} R.</p>
    <p class="small">Dein typischer Trade (Kapital ${fmt(+S.capital, 0)} €, Risiko ${S.riskPct} %, Spread ${S.spreadPct} %): Einsatz ≈ <b>${fmt(typicalAmount(S, stopPct), 0)} €</b> → Kosten <b class="${cls(my.color)}">${my.costR.toFixed(2)} R</b> (${fmt(my.totalEur, 2)} €), nötige Trefferquote <b>${(my.needHit * 100).toFixed(0)} %</b>.</p>
    <p class="muted small">Wichtig: Der Spread in % wächst bei Scheinen meist mit dem Hebel (billigerer Schein, gleicher Cent-Spread). Vergleiche deshalb den Spread des konkreten Scheins in Trade Republic (Brief − Geld) / Brief.</p>`;
}
