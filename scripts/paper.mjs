// Spielgeld-Depot: handelt nur nach den Signalen des Scanners und rechnet ehrlich ab.
// Einstieg zum Scan-Kurs, Ausstieg bei Ziel / Stop / Knock-out oder spätestens zum Handelsschluss.
// Kerze trifft Stop und Ziel gleichzeitig -> als Stop gewertet (konservativ).
import { chart } from './yahoo.mjs';
import { sessions } from '../site/core/indicators.js';
import { manageStop } from '../site/core/manage.js';
import { decide, features } from '../site/core/learn.js';
import { closeAfterTradingDays } from './swingbot.mjs';

const BAR = 5 * 60e3;

export function newState(S) {
  return { currency: S.currency || 'RT', start_capital: S.start_capital, equity: S.start_capital, open: [], closed: [], curve: [], updated: Date.now() };
}

export function rulesText(S) {
  return `Signale mit |Score| ≥ ${S.paper_min_score} (hist. Ø ≥ ${S.paper_min_avg_r} R bei n ≥ ${S.paper_min_trades}, CRV ≥ ${S.paper_min_rr}), ` +
    `Risiko ${S.risk_per_trade_pct} % pro Trade, max. ${S.max_position_pct} % Einsatz je Position, Spread ${S.spread_pct} % + ${S.fee_eur ?? 1} € Gebühr je Order, Hebel ≤ ${S.max_leverage}x, ` +
    `Stop ab +1 R auf Einstieg, ab +1,5 R mitlaufend, max. ${S.max_trades_day ?? '∞'} Trades/Tag, Pause ab −${S.day_loss_limit_pct ?? "∞"} % am Tag, ${S.skip_earnings === false ? "auch an Quartalszahlen-Tagen" : "keine Quartalszahlen-Tage"}, Ausstieg spätestens zum Handelsschluss`;
}

/** Ergebnis eines Trades bei Ausstiegskurs x (in Basiswert). */
export function settleAt(tr, exit, reason, when, S) {
  const d = tr.side === 'long' ? 1 : -1;
  const move = ((exit - tr.entry) / tr.entry) * d;
  let ret = tr.leverage * move - S.spread_pct / 100;
  if (reason === 'Knock-out') ret = -1;
  ret = Math.max(-1, ret);
  const pnl = tr.amount * ret - 2 * (S.fee_eur ?? 1);
  return { ...tr, exit, exit_reason: reason, closed: when, ret, pnl, r: pnl / tr.risk_amount };
}

/** Wertet offene Positionen anhand der 5-min-Kerzen seit Einstieg aus. */
export function evaluate(tr, bars, now, S) {
  const d = tr.side === 'long' ? 1 : -1, sess = sessions(bars.t);
  let k = -1;
  for (let i = 0; i < bars.t.length; i++) if (bars.t[i] <= tr.opened) k = i;
  if (k < 0) return null;
  const firstFull = Math.floor(tr.opened / BAR) * BAR + BAR; // erst Kerzen NACH dem Einstieg zählen
  let last = k, stop = tr.stop, best = tr.entry;
  const manage = S.paper_manage !== false && tr.atr > 0;
  const sw = tr.swing;
  for (let u = k + 1; u < bars.t.length; u++) {
    if (sess[u] !== sess[u - 1] && u > k) { // neuer Handelstag
      if (!sw) return settleAt(tr, bars.c[last], 'Handelsschluss', bars.t[last] + BAR, S);
      if ((bars.o[u] - tr.ko) * d <= 0) return settleAt(tr, tr.ko, 'Knock-out (Übernacht-Lücke)', bars.t[u], S);
      if ((bars.o[u] - stop) * d <= 0) return settleAt(tr, bars.o[u], 'Stop (Übernacht-Lücke)', bars.t[u], S);
    }
    if (bars.t[u] < firstFull) continue;
    if (sw && bars.t[u] >= sw.expires) return settleAt(tr, bars.c[last], 'Zeit (5 Handelstage)', sw.expires, S);
    last = u;
    if (!sw && tr.max_hold_min && bars.t[u] >= tr.opened + tr.max_hold_min * 60e3) return settleAt(tr, bars.o[u], 'Haltedauer', bars.t[u], S);
    const lo = bars.l[u], hi = bars.h[u];
    const hitKo = d > 0 ? lo <= tr.ko : hi >= tr.ko;
    const hitStop = d > 0 ? lo <= stop : hi >= stop;
    const hitTgt = tr.target != null && (d > 0 ? hi >= tr.target : lo <= tr.target);
    if (hitKo && !hitStop) return settleAt(tr, tr.ko, 'Knock-out', bars.t[u], S);
    if (hitStop) return settleAt(tr, stop, stop === tr.stop ? 'Stop' : 'Stop (nachgezogen)', bars.t[u], S);
    if (hitTgt) return settleAt(tr, tr.target, 'Ziel', bars.t[u], S);
    if (manage) { // gleiche Regel wie App/Wächter, wirkt ab der nächsten Kerze
      best = d > 0 ? Math.max(best, hi) : Math.min(best, lo);
      stop = manageStop({ side: tr.side, entry: tr.entry, stop0: tr.stop, stop, best }, tr.atr).stop;
    }
  }
  tr.last = bars.c[bars.c.length - 1]; tr.lastAt = bars.t[bars.t.length - 1] + BAR; tr.stop_now = stop; // für die Live-Anzeige im Depot
  if (sw) { if (now >= sw.expires) return settleAt(tr, bars.c[last], 'Zeit (5 Handelstage)', sw.expires, S); return null; }
  if (now - bars.t[last] > 45 * 60e3) return settleAt(tr, bars.c[last], 'Handelsschluss', bars.t[last] + BAR, S);
  return null; // läuft noch
}

export async function settle(state, S, log = console.log, now = Date.now()) {
  const still = [];
  for (const tr of state.open) {
    try {
      const { bars } = await chart(tr.symbol, '5m', '5d');
      const done = evaluate(tr, bars, now, S);
      if (done) { state.closed.push(done); log(`Geschlossen ${tr.symbol} ${tr.side} ${done.exit_reason}: ${done.pnl.toFixed(0)} ${state.currency} (${done.r.toFixed(2)} R)`); }
      else still.push(tr);
    } catch (e) { log(`Abrechnung ${tr.symbol} fehlgeschlagen: ${e.message}`); still.push(tr); }
  }
  state.open = still;
  state.equity = state.start_capital + state.closed.reduce((s, t) => s + t.pnl, 0);
  const lastPt = state.curve[state.curve.length - 1], eq = Math.round(state.equity * 100) / 100;
  if (!lastPt || lastPt.equity !== eq || now - lastPt.t > 3600e3) state.curve.push({ t: now, equity: eq }); // nur bei Änderung bzw. stündlich
  if (state.curve.length > 2000) state.curve = state.curve.slice(-2000);
  state.updated = now;
}

/** Hebel für Konter-Trades: höchster, bei dem der Knock-out mindestens 1,5 × so weit weg ist wie der Stop. */
export function konterLev(stopPct, maxL = 20) {
  let best = null; for (const L of [5, 10, 15, 20]) if (L <= maxL && 100 / L >= 1.5 * stopPct) best = L;
  return best;
}
export function whyNotKonter(x, S) {
  const k = x.konter, f = (v) => (v >= 0 ? '+' : '') + v.toFixed(2);
  if (!k) return 'gerade kein Konter-Setup (Falle/Übertreibung/zweite Welle)';
  const st = k.stats;
  if (st.n < (S.konter_min_n ?? 8)) return `${k.label}: nur ${st.n} hist. Fälle (braucht ${S.konter_min_n ?? 8})`;
  if (st.avgR < (S.konter_min_avg_r ?? -0.1)) return `${k.label}: hist. Ø ${f(st.avgR)} R, vor Kosten ${f(st.grossR)} R (braucht ${f(S.konter_min_avg_r ?? -0.1)})`;
  if (k.rr < 1) return `${k.label}: CRV ${k.rr.toFixed(2)} < 1`;
  if (!konterLev(k.stopPct, S.max_leverage)) return `${k.label}: Stop ${k.stopPct.toFixed(2)} % zu weit für Hebel ≥ 5x`;
  return null;
}
/** Grund, warum ein Kandidat NICHT gehandelt wird (null = würde gehandelt). Für Protokoll und App. */
export function whyNot(x, S) {
  const ci = x.calibration || {}, f = (v) => (v >= 0 ? '+' : '') + v.toFixed(2);
  if (!x.direction || Math.abs(x.score) < S.paper_min_score) return `Score ${x.score > 0 ? '+' : ''}${x.score.toFixed(0)} (braucht ±${S.paper_min_score})`;
  if ((ci.n ?? 0) < S.paper_min_trades) return `nur ${ci.n ?? 0} vergleichbare Trades (braucht ${S.paper_min_trades})`;
  if (ci.avgR == null || ci.avgR < S.paper_min_avg_r) return `hist. Ø ${ci.avgR != null ? f(ci.avgR) : '–'} R (braucht ${f(S.paper_min_avg_r)})` +
    (ci.grossR != null ? ` – vor Kosten ${f(ci.grossR)} R, Kosten ${ci.avgCostR.toFixed(2)} R bei Ø Stop ${ci.stopPct.toFixed(2)} %` : '');
  if (x.plan.rr < S.paper_min_rr) return `CRV ${x.plan.rr.toFixed(2)} (braucht ${S.paper_min_rr})`;
  if (!x.bestLev) return 'kein Hebel mit KO hinter Stop';
  return null;
}
export function qualifies(x, S) {
  const ci = x.calibration;
  return x.direction !== 0 && Math.abs(x.score) >= S.paper_min_score && (ci.n ?? 0) >= S.paper_min_trades &&
    ci.avgR != null && ci.avgR >= S.paper_min_avg_r && x.plan.rr >= S.paper_min_rr && x.bestLev;
}

export function openTrades(state, top, S, log = console.log, now = Date.now(), mem = null) {
  const openSyms = new Set(state.open.map((t) => t.symbol));
  // Tageslimits (wie in der App): max. Trades pro Tag und Pause nach Tagesverlust
  const day = (ms) => new Date(ms).toISOString().slice(0, 10), today = day(now);
  const closedToday = state.closed.filter((t) => day(t.opened) === today);
  const dayPnl = closedToday.reduce((s, t) => s + t.pnl, 0);
  let tradesToday = closedToday.length + state.open.filter((t) => day(t.opened) === today).length;
  if (S.day_loss_limit_pct && dayPnl <= -((state.equity - dayPnl) * S.day_loss_limit_pct) / 100) { log(`Tagesverlust-Limit (−${S.day_loss_limit_pct} %) erreicht – heute keine neuen Trades`); return; }
  let committed = state.open.reduce((s, t) => s + t.amount, 0);
  // Ultra-Modus: 50 % Signal + 50 % Erfahrung entscheidet, beste Gesamt-Chance zuerst
  const dec = new Map();
  if (S.learn) { for (const x of top) dec.set(x.symbol, decide(x, mem, now)); top = [...top].sort((a, b) => dec.get(b.symbol).total - dec.get(a.symbol).total); }
  for (const x of top) {
    if (state.open.length >= S.max_open_positions) break;
    if (S.max_trades_day && tradesToday >= S.max_trades_day) { log(`Tageslimit ${S.max_trades_day} Trades erreicht`); break; }
    if (openSyms.has(x.symbol)) continue;
    let L, d, entry = x.price, stop, target;
    if (S.swing) { // Swing-Modus: Plan aus Tageskerzen (weiter Stop, Hebel mit KO ≥ 1,5 × Stop-Abstand)
      if (!x.swing) continue;
      d = x.direction; stop = x.swing.plan.stop; target = x.swing.plan.target; L = Math.min(x.swing.plan.L, S.max_leverage);
    } else if (S.konter) { // Konter-Modus: Richtung, Stop und Ziel kommen aus dem Konter-Signal
      if (whyNotKonter(x, S)) continue;
      d = x.konter.dir; stop = x.konter.stop; target = x.konter.target; L = konterLev(x.konter.stopPct, S.max_leverage);
    } else {
      if (S.learn ? !(dec.get(x.symbol).go && x.plan.rr >= S.paper_min_rr && x.bestLev) : !qualifies(x, S)) continue;
      L = Math.min(x.bestLev, S.max_leverage); d = x.direction; stop = x.plan.stop; target = x.plan.target;
    }
    const ko = d > 0 ? entry * (1 - 1 / L) : entry * (1 + 1 / L);
    const riskAmt = state.equity * (S.risk_per_trade_pct / 100);
    const lossFrac = L * (Math.abs(entry - stop) / entry) + S.spread_pct / 100; // Verlust des Scheins am Stop
    let amount = Math.min(riskAmt / lossFrac, state.equity * (S.max_position_pct / 100), state.equity - committed);
    if (amount < 1) continue;
    amount = Math.round(amount * 100) / 100;
    const tr = { id: `${x.symbol}-${now}`, symbol: x.symbol, side: d > 0 ? 'long' : 'short', leverage: L, entry, stop, target, ko,
      amount, risk_amount: amount * lossFrac, opened: now, score: x.score, hist_avg_r: x.calibration.avgR, hist_n: x.calibration.n,
      max_hold_min: S.max_hold_min || null, atr: x.atr || null, mode: S.mode_name || 'safe',
      features: S.konter ? [...features({ ...x, direction: d }, now), `konter:${x.konter.type}`] : features(x, now),
      konter: S.konter ? { type: x.konter.type, src: x.konter.src } : undefined,
      swing: S.swing ? { type: x.swing.type, label: x.swing.label, expires: closeAfterTradingDays(S.swing_hold_days ?? 5, now), news: x.swing.news } : undefined,
      decision: dec.has(x.symbol) ? { sig: +dec.get(x.symbol).sig.toFixed(3), exp: +dec.get(x.symbol).exp.toFixed(3), total: +dec.get(x.symbol).total.toFixed(3) } : null };
    state.open.push(tr); openSyms.add(x.symbol); committed += amount; tradesToday++;
    log(`Eröffnet [${S.mode_label || 'Safe'}] ${x.symbol} ${tr.side} ${L}x${tr.decision ? ` (Signal ${tr.decision.sig.toFixed(2)} + Erfahrung ${tr.decision.exp >= 0 ? '+' : ''}${tr.decision.exp.toFixed(2)})` : ''}: Einsatz ${amount.toFixed(0)} ${state.currency}, Stop ${stop.toFixed(2)}, Ziel ${target.toFixed(2)}`);
  }
}
