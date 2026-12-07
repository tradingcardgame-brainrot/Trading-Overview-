// Trade-Planer: Vorschläge aus den Daten -> anpassen -> starten -> Live-Überwachung mit Meldungen -> Journal.
// Ausführung passiert MANUELL in deinem Broker (z. B. Trade Republic) – die App gibt nur Bescheid.
import { usRegular, isUS } from './datafeed.js';
import { fmt } from './chart.js';
import { check } from './core/leverage.js';
import { G, Y, R, rrColor, edgeColor } from './core/colors.js';
import { costs, warrant, pickRatio } from './core/costs.js';
import { manageStop, nextStep } from './core/manage.js';

const KEY = 'tr_trades';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const cls = (c) => (c === G ? 'g' : c === R ? 'r' : 'y');
let ctx = null; // { S, feed, getRes, ensureLoaded, status, saveSettings, onChange }
let trades = [];

export const load = () => { try { trades = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { trades = []; } return trades; };
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(trades)); } catch {} ctx?.onChange?.(); };
export const activeFor = (sym) => trades.find((t) => t.symbol === sym && (t.status === 'wartet' || t.status === 'aktiv'));
export const liveSymbols = () => [...new Set(trades.filter((t) => t.status === 'wartet' || t.status === 'aktiv').map((t) => t.symbol))];

export function initTrades(c) {
  ctx = c; load();
  setInterval(monitor, 2000);
  // Ton auf iOS erst nach einer Berührung erlaubt -> beim ersten Tippen freischalten
  addEventListener('pointerdown', unlockAudio, { once: true });
}

// ---------------- Vorschlag berechnen ----------------
function nyMinutesToClose(now = Date.now()) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date(now));
  const m = (+p.find((x) => x.type === 'hour').value % 24) * 60 + +p.find((x) => x.type === 'minute').value;
  return 960 - m;
}
export function sizing(capital, riskPct, entry, stop, L, spreadPct, feeEur = 0) {
  const lossFrac = L * (Math.abs(entry - stop) / entry) + spreadPct / 100;
  // Risiko-Budget minus Gebühren (Kauf + Verkauf) / Verlust je € Einsatz am Stop
  const amount = Math.min(((capital * riskPct) / 100 - 2 * feeEur) / lossFrac, capital * 0.25);
  return { amount: Math.max(0, Math.floor(amount)), lossFrac };
}
function suggestion(sym, res, side) {
  const S = ctx.S, D = side === 'long' ? 1 : -1, p = res.plans[side];
  const rows = check(D, res.price, p.stop, p.target, res.atr, [5, 10, 15, 20], +S.spreadPct);
  const okLev = rows.filter((r) => r.ok && r.leverage <= +S.maxLeverage).map((r) => r.leverage);
  const L = okLev.includes(+S.leverage) ? +S.leverage : okLev.length ? okLev[okLev.length - 1] : +S.leverage;
  let hold = 120; // = Backtest-Horizont (24 Kerzen à 5 min)
  if (isUS(sym) && usRegular(Date.now())) hold = Math.max(5, Math.min(hold, nyMinutesToClose() - 15));
  const sz = sizing(+S.capital, +S.riskPct, res.price, p.stop, L, +S.spreadPct, +S.feeEur || 0);
  return { symbol: sym, side, entryMode: 'markt', entry: res.price, stop: p.stop, target: p.target, leverage: L,
    spreadPct: +S.spreadPct, capital: +S.capital, riskPct: +S.riskPct, amount: sz.amount, holdMin: hold };
}

// ---------------- Formular ----------------
function dayStats() {
  const d = new Date().toDateString();
  const tt = trades.filter((t) => new Date(t.createdAt).toDateString() === d && t.status !== 'abgebrochen');
  return { n: tt.length, pnl: tt.filter((t) => t.status === 'beendet').reduce((s, t) => s + t.pnl, 0) };
}
function dayLock() {
  const S = ctx.S, ds = dayStats();
  if (+S.maxTradesDay > 0 && ds.n >= +S.maxTradesDay) return `Tageslimit erreicht: heute schon ${ds.n} Trades (max. ${S.maxTradesDay})`;
  if (+S.maxDayLossPct > 0 && ds.pnl <= -(+S.capital * +S.maxDayLossPct) / 100) return `Tagesverlust-Limit erreicht: ${fmt(ds.pnl, 0)} € (max. −${S.maxDayLossPct} % = −${fmt((+S.capital * +S.maxDayLossPct) / 100, 0)} €)`;
  return null;
}

export function openPlanner(sym, sheetEl, openSheet) {
  const res = ctx.getRes(sym);
  if (!res) return;
  let f = suggestion(sym, res, res.side);
  const render = () => {
    const D = f.side === 'long' ? 1 : -1;
    const lev = check(D, f.entry, f.stop, f.target, res.atr, [f.leverage], f.spreadPct)[0];
    const rr = ((f.target - f.entry) * D) / ((f.entry - f.stop) * D);
    const fee = +ctx.S.feeEur || 0;
    const sz = sizing(f.capital, f.riskPct, f.entry, f.stop, f.leverage, f.spreadPct, fee);
    const winEur = (f.amount * lev.atTarget) / 100 - 2 * fee, lossEur = (f.amount * lev.atStop) / 100 - 2 * fee;
    const co = costs({ amount: f.amount, spreadPct: f.spreadPct, feeEur: fee, leverage: f.leverage, entry: f.entry, stop: f.stop, target: f.target });
    const fxv = ctx.getFx?.()?.usdPerEur || null;
    const ratio = pickRatio(f.entry, f.leverage);
    const w = warrant({ side: f.side, price: f.entry, leverage: f.leverage, ratio, usdPerEur: fxv, spreadPct: f.spreadPct });
    const lock = dayLock();
    const ci = res.calibration, warn = [];
    if (!(rr > 0) || (f.stop - f.entry) * D >= 0) warn.push([R, 'Stop liegt auf der falschen Seite des Einstiegs']);
    if ((f.target - f.entry) * D <= 0) warn.push([R, 'Ziel liegt auf der falschen Seite des Einstiegs']);
    if (rr < 1) warn.push([R, 'Ziel näher als Stop (CRV < 1)']);
    if (!lev.ok) warn.push([R, `Knock-out (${fmt(lev.ko)}) liegt vor bzw. zu nah am Stop – Hebel senken`]);
    if (res.direction !== 0 && res.D !== D) warn.push([R, 'Gegen die Richtung des aktuellen Signals']);
    if (res.direction === 0) warn.push([Y, 'Aktuell kein klares Signal (|Score| zu klein)']);
    if (ci.status === 'ok' && ci.avgR < -0.05) warn.push([R, `Historisch negativ bei dieser Aktie (Ø ${ci.avgR.toFixed(2)} R)`]);
    if (ci.status !== 'ok') warn.push([Y, 'Zu wenige vergleichbare Trades im Backtest']);
    if (isUS(sym) && !usRegular(Date.now())) warn.push([Y, 'US-Börse geschlossen – Überwachung startet ab ca. 15:30 Uhr']);
    if (res.source === 'snapshot') warn.push([R, 'Nur verzögerte Daten – keine Live-Überwachung möglich']);
    if (f.amount > sz.amount * 1.05) warn.push([Y, `Einsatz über deinem Risiko-Limit (empfohlen ${sz.amount} €)`]);
    if (co.color === R) warn.push([R, `Kosten zu hoch: ${co.costR.toFixed(2)} R (${fmt(co.totalEur, 2)} €)${isFinite(co.minAmount) ? ` – lohnt erst ab ca. ${fmt(Math.ceil(co.minAmount / 10) * 10, 0)} € Einsatz` : ' – Spread zu groß für diesen Stop'}`]);
    else if (co.color === Y) warn.push([Y, `Kosten spürbar: ${co.costR.toFixed(2)} R${isFinite(co.minAmount) ? ` (gut ab ca. ${fmt(Math.ceil(co.minAmount / 10) * 10, 0)} € Einsatz)` : ''}`]);
    if (res.earnings && res.earnings.risk !== 'gering') warn.push([res.earnings.risk === 'hoch' ? R : Y, `${res.earnings.label} – starke Kurssprünge möglich, nicht über Nacht halten`]);
    if (res.regimeAgainst) warn.push([Y, `Gegen die Marktlage (${res.regime.label}) – Score abgeschwächt`]);
    if (lock) warn.push([R, lock + ' – neue Trades gesperrt (änderbar in ⚙︎)']);
    const amp = warn.some((w) => w[0] === R) ? R : warn.length ? Y : G;
    const inp = (k, step = '0.01') => `<input data-k="${k}" type="number" step="${step}" inputmode="decimal" value="${+(+f[k]).toFixed(step === '1' ? 0 : 4)}">`;
    sheetEl.innerHTML = `
      <h2>Trade planen: ${esc(sym)} <span class="dot ${cls(amp)}"></span></h2>
      <p class="muted small">Vorschlag aus Grenzen, ATR und Backtest. Alles anpassbar. Die Order gibst du selbst im Broker auf – die App meldet sich bei Einstieg, Ziel, Stop und Zeitablauf.</p>
      <div class="seg"><button data-side="long" class="${f.side === 'long' ? 'on g' : ''}">LONG</button><button data-side="short" class="${f.side === 'short' ? 'on r' : ''}">SHORT</button></div>
      <div class="form">
        <label>Einstieg<select data-k="entryMode">
          <option value="markt" ${f.entryMode === 'markt' ? 'selected' : ''}>sofort (aktueller Kurs)</option>
          <option value="limit" ${f.entryMode === 'limit' ? 'selected' : ''}>Limit (Rücksetzer abwarten)</option>
          <option value="ausbruch" ${f.entryMode === 'ausbruch' ? 'selected' : ''}>Ausbruch (Bestätigung abwarten)</option></select></label>
        <label>Einstiegskurs ${inp('entry')}</label>
        <label>Stop ${inp('stop')}</label>
        <label>Ziel ${inp('target')}</label>
        <label>Hebel<select data-k="leverage">${[5, 10, 15, 20].map((x) => `<option ${x === f.leverage ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
        <label>Spread % ${inp('spreadPct')}</label>
        <label>Kapital € ${inp('capital', '1')}</label>
        <label>Risiko % ${inp('riskPct', '0.1')}</label>
        <label>Einsatz € ${inp('amount', '1')}</label>
        <label>Max. Haltedauer (min) ${inp('holdMin', '1')}</label>
      </div>
      <div class="stats">
        <div class="stat"><div class="k">CRV</div><div class="v ${cls(rrColor(rr))}">${isFinite(rr) ? rr.toFixed(2) : '–'}</div></div>
        <div class="stat"><div class="k">Knock-out ca.</div><div class="v ${lev.ok ? 'g' : 'r'}">${fmt(lev.ko)}</div><div class="k">${lev.koDistPct.toFixed(1)} % entfernt</div></div>
        <div class="stat"><div class="k">Bei Ziel</div><div class="v g">+${fmt(winEur, 0)} €</div><div class="k">${lev.atTarget.toFixed(1)} % auf den Schein</div></div>
        <div class="stat"><div class="k">Bei Stop</div><div class="v r">${fmt(lossEur, 0)} €</div><div class="k">${lev.atStop.toFixed(1)} %</div></div>
        <div class="stat"><div class="k">Kosten (Spread + ${fmt(2 * fee, 2)} €)</div><div class="v ${cls(co.color)}">${fmt(co.totalEur, 2)} €</div><div class="k">${co.costR.toFixed(2)} R · nötige Treffer ${co.needHit != null ? (co.needHit * 100).toFixed(0) + ' %' : '–'}</div></div>
        <div class="stat"><div class="k">Schein fair ≈</div><div class="v">${fmt(w.fair, 2)} ${w.currency}</div><div class="k">kaufen bis ${fmt(w.maxAsk, 2)} ${w.currency} · BV ${String(ratio).replace('.', ',')}</div></div>
        <div class="stat"><div class="k">Hist. ähnliche Signale</div><div class="v ${cls(edgeColor(ci))}">${ci.avgR != null ? (ci.avgR >= 0 ? '+' : '') + ci.avgR.toFixed(2) + ' R' : '–'}</div><div class="k">${ci.n != null ? `n=${ci.n}, Treffer ${(ci.hitRate * 100).toFixed(0)} %` : esc(ci.status)}</div></div>
      </div>
      <div class="warns">${warn.map(([c, t]) => `<div class="${cls(c)}">● ${esc(t)}</div>`).join('') || '<div class="g">● Alles stimmig</div>'}</div>
      <div class="card tr-hint"><b>So kaufst du in Trade Republic:</b> Suche ${esc(sym)} → Derivate → <b>Knock-out ${f.side === 'long' ? 'Long (Call)' : 'Short (Put)'}</b> → Hebel um <b>${f.leverage}x</b>,
        Knock-out-Schwelle ${f.side === 'long' ? 'unter' : 'über'} <b>${fmt(f.stop)}</b> (ideal um ${fmt(lev.ko)}) → Schein kostet bei Bezugsverhältnis ${String(ratio).replace('.', ',')} fair ca. <b>${fmt(w.fair, 2)} ${w.currency}</b>
        (Briefkurs bis ${fmt(w.maxAsk, 2)} ${w.currency} ok) → für ca. <b>${fmt(f.amount, 0)} €</b> kaufen ≈ ${w.ask > 0 ? Math.floor(f.amount / w.ask) : '–'} Stück.
        ${ctx.S.autoTrail !== false ? `<br>Ab ${fmt(f.entry + (f.side === 'long' ? 1 : -1) * Math.abs(f.entry - f.stop))} (+1 R) meldet die App: Stop auf Einstieg nachziehen.` : ''}</div>
      <p class="muted small">${ctx.S.ghToken ? '📲 Beim Start läuft zusätzlich der Telegram-Wächter auf GitHub (meldet sich auch bei gesperrtem Handy, ca. 30–60 s Verzögerung).' : '📲 Für Telegram-Alarme bei geschlossener App: GitHub-Schlüssel in ⚙︎ eintragen.'}</p>
      <div class="row-btns"><button id="tpStart" class="primary" ${lock ? 'disabled' : ''}>${lock ? 'Gesperrt (Tageslimit)' : 'Trade starten'}</button><button id="tpCancel">Abbrechen</button></div>`;
    sheetEl.querySelectorAll('[data-side]').forEach((b) => (b.onclick = () => { f = { ...suggestion(sym, res, b.dataset.side), capital: f.capital, riskPct: f.riskPct }; render(); }));
    sheetEl.querySelectorAll('[data-k]').forEach((el) => (el.onchange = () => {
      const k = el.dataset.k;
      f[k] = k === 'entryMode' ? el.value : +el.value;
      if (k === 'entryMode' && el.value === 'markt') f.entry = res.price;
      if (['entry', 'stop', 'leverage', 'spreadPct', 'capital', 'riskPct'].includes(k)) f.amount = sizing(f.capital, f.riskPct, f.entry, f.stop, f.leverage, f.spreadPct, +ctx.S.feeEur || 0).amount;
      if (k === 'capital' || k === 'riskPct') { ctx.S.capital = f.capital; ctx.S.riskPct = f.riskPct; ctx.saveSettings(); }
      render();
    }));
    sheetEl.querySelector('#tpCancel').onclick = () => ctx.closeSheet();
    sheetEl.querySelector('#tpStart').onclick = () => { if (!dayLock()) startTrade(f, lev, res); };
  };
  render();
  openSheet();
}

function startTrade(f, lev, res) {
  requestNotify();
  const now = Date.now();
  const t = { ...f, id: `${f.symbol}-${now}`, ko: lev.ko, createdAt: now, stop0: f.stop, atr: res.atr, feeEur: +ctx.S.feeEur || 0, status: f.entryMode === 'markt' ? 'aktiv' : 'wartet',
    entryAt: f.entryMode === 'markt' ? now : null, entryFill: f.entryMode === 'markt' ? res.price : null, scoreAtStart: res.score };
  trades.push(t); save();
  ctx.ensureLoaded(t.symbol);
  ctx.onTradeStarted?.(t);
  ctx.closeSheet();
  if (t.status === 'aktiv') alertUser(`${t.symbol}: JETZT ${t.side === 'long' ? 'KAUFEN (Long)' : 'KAUFEN (Short)'}`, `Knock-out ${t.side === 'long' ? 'Long' : 'Short'} ~${t.leverage}x, KO ~${fmt(t.ko)}, Einsatz ~${fmt(t.amount, 0)} €. Stop ${fmt(t.stop)}, Ziel ${fmt(t.target)}.`, 'buy');
  else ctx.status(`${t.symbol}: Trade wartet auf ${t.entryMode === 'limit' ? 'Limit' : 'Ausbruch'} bei ${fmt(t.entry)}`, 'ok');
}

// ---------------- Überwachung ----------------
function lastPrice(sym) {
  const e = ctx.feed.get(sym);
  if (!e) return null;
  const b = e.bars, i = b.t.length - 1;
  return { p: b.c[i], t: b.t[i], live: e.source === 'live' || e.source === 'demo' || e.source === 'twelvedata', tick: e.lastTick };
}
function close(t, price, reason) {
  const D = t.side === 'long' ? 1 : -1, entry = t.entryFill ?? t.entry;
  let ret = t.leverage * ((price - entry) / entry) * D - t.spreadPct / 100;
  if (reason === 'Knock-out') ret = -1;
  ret = Math.max(-1, ret);
  const fees = 2 * (t.feeEur || 0), s0 = t.stop0 ?? t.stop;
  const riskAmt = t.amount * (t.leverage * (Math.abs(entry - s0) / entry) + t.spreadPct / 100) + fees;
  const pnl = t.amount * ret - fees;
  Object.assign(t, { status: 'beendet', exitAt: Date.now(), exitPrice: price, exitReason: reason, pnl, ret, r: riskAmt > 0 ? pnl / riskAmt : 0 });
  save();
  alertUser(`${t.symbol}: JETZT VERKAUFEN – ${reason}`, `Kurs ${fmt(price)}. Ergebnis ca. ${t.pnl >= 0 ? '+' : ''}${fmt(t.pnl, 0)} € (${(ret * 100).toFixed(1)} % auf den Schein).`, reason === 'Ziel' ? 'win' : 'sell');
}
export function closeManual(id) {
  const t = trades.find((x) => x.id === id); if (!t) return;
  const lp = lastPrice(t.symbol);
  ctx.onTradeStopped?.(t);
  if (t.status === 'wartet') { t.status = 'abgebrochen'; t.exitAt = Date.now(); save(); return; }
  close(t, lp ? lp.p : t.entryFill ?? t.entry, 'manuell beendet');
}
export function remove(id) { trades = trades.filter((x) => x.id !== id); save(); }

function monitor() {
  const now = Date.now();
  for (const t of trades) {
    if (t.status !== 'wartet' && t.status !== 'aktiv') continue;
    const lp = lastPrice(t.symbol);
    if (!lp) continue;
    const D = t.side === 'long' ? 1 : -1, p = lp.p;
    const us = isUS(t.symbol), open = !us || usRegular(now);
    if (t.status === 'wartet') {
      if (!open) continue;
      const hit = t.entryMode === 'limit' ? (p - t.entry) * D <= 0 : (p - t.entry) * D >= 0;
      if (hit) {
        Object.assign(t, { status: 'aktiv', entryAt: now, entryFill: p }); save();
        alertUser(`${t.symbol}: JETZT KAUFEN – ${t.entryMode === 'limit' ? 'Limit' : 'Ausbruch'} erreicht`, `Kurs ${fmt(p)}. Knock-out ${t.side === 'long' ? 'Long' : 'Short'} ~${t.leverage}x, KO ~${fmt(t.ko)}, Einsatz ~${fmt(t.amount, 0)} €.`, 'buy');
      } else if (now - t.createdAt > t.holdMin * 60e3) { t.status = 'abgebrochen'; t.exitAt = now; t.exitReason = 'Einstieg nicht erreicht'; save(); ctx.status(`${t.symbol}: Einstieg nicht erreicht – Trade verworfen`, 'warn'); }
      continue;
    }
    // aktiv
    t.maxP = Math.max(t.maxP ?? p, p); t.minP = Math.min(t.minP ?? p, p);
    if ((p - t.ko) * D <= 0) { close(t, t.ko, 'Knock-out'); continue; }
    if ((p - t.stop) * D <= 0) { close(t, p, t.stop === (t.stop0 ?? t.stop) ? 'Stop' : 'nachgezogener Stop'); continue; }
    if ((p - t.target) * D >= 0) { close(t, p, 'Ziel'); continue; }
    if (now - t.entryAt > t.holdMin * 60e3) { close(t, p, 'Haltedauer abgelaufen'); continue; }
    // Live-Anpassung 1: Stop nachziehen (ab +1 R auf Einstieg, ab +1,5 R mitlaufend)
    if (ctx.S.autoTrail !== false) {
      const best = D > 0 ? t.maxP : t.minP, e0 = t.entryFill ?? t.entry;
      const atr = ctx.getRes(t.symbol)?.atr || t.atr || 0;
      const m = manageStop({ side: t.side, entry: e0, stop0: t.stop0 ?? t.stop, stop: t.stop, best }, atr);
      if (m.stop !== t.stop) {
        const risk0 = Math.abs(e0 - (t.stop0 ?? t.stop));
        t.stop = m.stop; save();
        if (m.why === 'breakeven' && !t.toldBE) { t.toldBE = true; t.toldStop = t.stop; save(); alertUser(`${t.symbol}: Stop auf Einstieg ${fmt(t.stop)} nachziehen`, `+${m.favR.toFixed(1)} R erreicht – der Trade ist jetzt abgesichert. In Trade Republic die Stop-Order anpassen.`, 'buy'); }
        else if (Math.abs(t.stop - (t.toldStop ?? t.stop0)) >= 0.25 * risk0) { t.toldStop = t.stop; save(); alertUser(`${t.symbol}: Stop nachziehen auf ${fmt(t.stop)}`, `Kurs ${fmt(p)} (+${m.favR.toFixed(1)} R). Stop läuft mit dem Kurs (1 ATR Abstand).`, 'buy'); }
      }
    }
    // Live-Anpassung 2: Signal kippt gegen den Trade
    const cur = ctx.getRes(t.symbol);
    if (cur && cur.direction === -D && !t.warnedFlip) { t.warnedFlip = true; save(); alertUser(`${t.symbol}: Signal gekippt`, `Score jetzt ${cur.score > 0 ? '+' : ''}${cur.score.toFixed(0)} (${cur.direction > 0 ? 'LONG' : 'SHORT'}) – gegen deinen Trade. Ausstieg erwägen.`, 'sell'); }
    if (us && usRegular(now) && nyMinutesToClose(now) <= 10 && !t.warnedClose) { t.warnedClose = true; save(); alertUser(`${t.symbol}: Börsenschluss in 10 min`, 'Für Daytrading jetzt verkaufen (Übernacht-Risiko, Kurslücken).', 'sell'); }
    if (us && !usRegular(now) && t.entryAt && usRegular(t.entryAt)) close(t, p, 'Handelsschluss');
  }
  ctx.onTick?.();
}

// ---------------- Meldungen ----------------
let audio = null;
function unlockAudio() { try { audio = new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch {} }
function beep(kind) {
  if (!audio) return;
  const seq = kind === 'win' ? [660, 880, 1100] : kind === 'buy' ? [880, 880] : [440, 330];
  seq.forEach((f, i) => {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = f; o.connect(g); g.connect(audio.destination);
    const t0 = audio.currentTime + i * 0.22; g.gain.setValueAtTime(0.25, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.2);
    o.start(t0); o.stop(t0 + 0.21);
  });
}
async function requestNotify() {
  try { if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission(); } catch {}
}
async function alertUser(title, body, kind) {
  beep(kind);
  try { navigator.vibrate?.([200, 100, 200]); } catch {}
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg) reg.showNotification(title, { body, tag: title }); else new Notification(title, { body });
    }
  } catch {}
  const box = document.getElementById('alerts');
  const el = document.createElement('div');
  el.className = 'alert ' + (kind === 'buy' ? 'buy' : kind === 'win' ? 'win' : 'sell');
  el.innerHTML = `<b>${esc(title)}</b><div>${esc(body)}</div><button>OK</button>`;
  el.querySelector('button').onclick = () => el.remove();
  box.prepend(el);
  while (box.children.length > 3) box.lastElementChild.remove();
  setTimeout(() => el.remove(), 5 * 60e3);
  ctx.status(title, kind === 'sell' ? 'warn' : 'ok');
}

// ---------------- Trades-Ansicht ----------------
export function renderTrades(box, openSym) {
  load();
  const act = trades.filter((t) => t.status === 'wartet' || t.status === 'aktiv');
  const done = trades.filter((t) => t.status === 'beendet').slice().reverse();
  const canc = trades.filter((t) => t.status === 'abgebrochen').length;
  const actRows = act.map((t) => {
    const lp = lastPrice(t.symbol), D = t.side === 'long' ? 1 : -1, e = t.entryFill ?? t.entry;
    const ret = lp && t.status === 'aktiv' ? t.leverage * ((lp.p - e) / e) * D - t.spreadPct / 100 : null;
    const left = t.status === 'aktiv' ? Math.max(0, Math.round(t.holdMin - (Date.now() - t.entryAt) / 60e3)) : null;
    return `<div class="card trade"><div class="r1"><b>${esc(t.symbol)}</b> <span class="${D > 0 ? 'g' : 'r'}">${t.side.toUpperCase()} ${t.leverage}x</span>
      <span class="badge ${t.status === 'aktiv' ? 'live' : 'delayed'}">${t.status === 'aktiv' ? 'läuft' : 'wartet auf ' + (t.entryMode === 'limit' ? 'Limit' : 'Ausbruch')}</span></div>
      <div class="kv">Einstieg <b>${fmt(e)}</b> · Kurs <b>${lp ? fmt(lp.p) : '–'}</b> · Stop <b class="${t.stop0 != null && t.stop !== t.stop0 ? 'g' : 'r'}">${fmt(t.stop)}${t.stop0 != null && t.stop !== t.stop0 ? ' 🔒' : ''}</b> · Ziel <b class="g">${fmt(t.target)}</b> · KO ${fmt(t.ko)}</div>
      ${t.status === 'aktiv' && t.stop0 != null && ctx.S.autoTrail !== false ? (() => { const ns = nextStep({ side: t.side, entry: e, stop0: t.stop0, stop: t.stop }); return `<div class="kv muted small">Nächster Schritt bei ${fmt(ns.at)}: ${ns.what}${t.warnedFlip ? ' · <span class="r">Signal gekippt</span>' : ''}</div>`; })() : ''}
      <div class="kv">Einsatz ${fmt(t.amount, 0)} € ${ret != null ? `· aktuell <b class="${ret >= 0 ? 'g' : 'r'}">${ret >= 0 ? '+' : ''}${fmt(t.amount * ret, 0)} € (${(ret * 100).toFixed(1)} %)</b>` : ''} ${left != null ? `· noch ${left} min` : ''}</div>
      <div class="row-btns"><button data-open="${esc(t.symbol)}">Chart</button><button data-close="${t.id}">${t.status === 'aktiv' ? 'Jetzt beenden (verkauft)' : 'Abbrechen'}</button></div></div>`;
  }).join('');
  const n = done.length, wins = done.filter((t) => t.pnl > 0).length, sum = done.reduce((s, t) => s + t.pnl, 0), avgR = n ? done.reduce((s, t) => s + t.r, 0) / n : 0;
  const rows = done.map((t) => `<tr><td><b>${esc(t.symbol)}</b> ${t.side === 'long' ? 'L' : 'S'} ${t.leverage}x<div class="muted small">${new Date(t.entryAt || t.createdAt).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</div></td>
    <td>${esc(t.exitReason)}</td><td class="${t.r >= 0 ? 'g' : 'r'}">${t.r >= 0 ? '+' : ''}${t.r.toFixed(2)} R</td><td class="${t.pnl >= 0 ? 'g' : 'r'}">${t.pnl >= 0 ? '+' : ''}${fmt(t.pnl, 0)} €</td>
    <td><button class="mini" data-del="${t.id}">✕</button></td></tr>`).join('');
  box.innerHTML = `<div class="card"><h2>Meine Trades</h2><p class="muted small">Neuer Trade: im Live-Chart auf <b>＋</b> tippen. Die App überwacht nur, solange sie geöffnet ist. Gekauft und verkauft wird manuell in deinem Broker.</p></div>
    ${actRows || '<p class="muted">Keine laufenden Trades.</p>'}
    <div class="card"><h2>Journal</h2><div class="stats">
      <div class="stat"><div class="k">Trades</div><div class="v">${n}</div><div class="k">${canc} abgebrochen</div></div>
      <div class="stat"><div class="k">Trefferquote</div><div class="v ${n ? (wins / n >= 0.5 ? 'g' : 'r') : 'y'}">${n ? ((wins / n) * 100).toFixed(0) + ' %' : '–'}</div></div>
      <div class="stat"><div class="k">Ø Ergebnis</div><div class="v ${avgR > 0 ? 'g' : avgR < 0 ? 'r' : 'y'}">${avgR >= 0 ? '+' : ''}${avgR.toFixed(2)} R</div></div>
      <div class="stat"><div class="k">Summe (theoretisch)</div><div class="v ${sum > 0 ? 'g' : sum < 0 ? 'r' : 'y'}">${sum >= 0 ? '+' : ''}${fmt(sum, 0)} €</div></div></div>
      <div class="tablewrap"><table><tr><th>Trade</th><th>Ausstieg</th><th>R</th><th>€</th><th></th></tr>${rows || '<tr><td colspan=5 class="muted">noch keine</td></tr>'}</table></div>
      <p class="muted small">Inkl. Spread und Order-Gebühren. Ergebnisse sind mit den Kursen gerechnet, bei denen die App gemeldet hat. Deine echten Kauf-/Verkaufskurse in Trade Republic können abweichen.</p></div>`;
  box.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => openSym(b.dataset.open)));
  box.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => { closeManual(b.dataset.close); renderTrades(box, openSym); }));
  box.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => { if (confirmDel()) { remove(b.dataset.del); renderTrades(box, openSym); } }));
}
function confirmDel() { return window.confirm('Trade aus dem Journal löschen?'); }
