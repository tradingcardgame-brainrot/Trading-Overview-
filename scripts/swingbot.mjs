// Swing-Teil des Test-Bots: tägliche Kandidatensuche auf Tageskerzen, News-Notbremse, RSI(2)-Ausstieg.
import { prefetch, chart } from './yahoo.mjs';
import * as alp from './alpaca.mjs';
import { swingIndicators, swingSignals, swingPlan, SWING_TYPES } from '../site/core/swing.js';
import { newsByDay, headlineScore } from '../site/core/news.js';
import { earningsInfo, nyDate } from '../site/core/earnings.js';
import { earningsCalendar } from './finnhub.mjs';

const PRIO = { breakout: 4, news: 3, pullback: 2, rsi2: 1 };

/** NY-16:00-Zeitpunkt am n-ten Handelstag ab heute (heute = 1). Feiertage werden nicht berücksichtigt. */
export function closeAfterTradingDays(nDays, now = Date.now()) {
  let d = new Date(Date.parse(nyDate(now) + 'T12:00:00Z')), k = 0;
  while (true) { const wd = d.getUTCDay(); if (wd !== 0 && wd !== 6) { k++; if (k >= nDays) break; } d = new Date(d.getTime() + 864e5); }
  // 16:00 New York = 21:00 UTC (Winter) bzw. 20:00 UTC (Sommer)
  const probe = new Date(Date.parse(d.toISOString().slice(0, 10) + 'T21:00:00Z'));
  const nyHour = +new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }).format(probe) % 24;
  return probe.getTime() - (nyHour - 16) * 3600e3;
}

export async function swingScan(universe, S, log = console.log, now = Date.now()) {
  const syms = universe.map((u) => u.s).filter((s) => !s.includes('.'));
  await prefetch(syms, '1d', '1y').catch((e) => log('Tageskerzen-Sammelabruf: ' + e.message));
  let items = [];
  try { items = await alp.news([], new Date(now - 3 * 864e5).toISOString(), null, 60); log(`News: ${items.length} Meldungen der letzten 3 Tage`); }
  catch (e) { log('News nicht abrufbar: ' + e.message); }
  const earn = await earningsCalendar(10, () => {});
  const today = nyDate(now), allowed = new Set(S.swing_setups || Object.keys(SWING_TYPES));
  const out = [];
  for (const s of syms) {
    try {
      const { bars } = await chart(s, '1d', '1y'); if (bars.t.length < 210) continue;
      const I = swingIndicators(bars);
      const nb = items.length ? newsByDay(bars.t, items, s) : null;
      const sig = swingSignals(I, nb ? nb.at : null);
      const t = nyDate(bars.t[I.n - 1] + 12 * 3600e3) === today ? I.n - 2 : I.n - 1; // letzte ABGESCHLOSSENE Tageskerze
      if (!sig.dir[t] || !allowed.has(sig.type[t]) || (S.swing_long_only && sig.dir[t] < 0)) continue;
      const ei = earningsInfo(s, earn, now);
      if (ei && ei.days <= 7 && S.skip_earnings !== false) continue; // Zahlen in der Haltedauer -> Übernacht-Sprung-Risiko
      const price = bars.c[I.n - 1];
      if (price < (S.min_price ?? 5) || I.c[t] * I.vol20[t] < (S.min_dollar_volume ?? 2e7)) continue;
      const d = sig.dir[t], k = sig.type[t], plan = swingPlan(I, t, d, k, price, S.max_leverage ?? 10);
      if (!plan.L) continue;
      out.push({ symbol: s, price, direction: d, score: d * (50 + 10 * PRIO[k]), atr: I.atr[t], swing: { type: k, label: SWING_TYPES[k], plan, news: nb ? nb.vals[t] : null },
        plan: { stop: plan.stop, target: plan.target ?? (price + d * 3 * I.atr[t]), rr: plan.target ? Math.abs(plan.target - price) / Math.abs(price - plan.stop) : 1.5 }, bestLev: plan.L,
        calibration: { n: 0, avgR: null }, patterns: [k], regimeAgainst: false });
    } catch {}
  }
  out.sort((a, b) => PRIO[b.swing.type] - PRIO[a.swing.type]);
  log(`Swing-Scan: ${out.length} Signale (${Object.entries(out.reduce((m, x) => ((m[x.swing.label] = (m[x.swing.label] || 0) + 1), m), {})).map(([k, v]) => `${v}× ${k}`).join(', ') || '–'})`);
  return out;
}

/** News-Notbremse: deutlich gegenläufige Meldungen seit dem Einstieg -> Position schließen (Kurs jetzt). */
export async function newsBrake(state, S, settleAt, log, now = Date.now()) {
  const sw = state.open.filter((t) => t.swing); if (!sw.length) return [];
  let items = [];
  try { items = await alp.news(sw.map((t) => t.symbol), new Date(Math.min(...sw.map((t) => t.opened))).toISOString(), null, 20); } catch { return []; }
  const closed = [];
  for (const tr of sw) {
    const d = tr.side === 'long' ? 1 : -1;
    const sc = items.filter((x) => x.symbols.includes(tr.symbol) && x.t > tr.opened).reduce((a, x) => a + headlineScore(x.headline), 0);
    if (sc * d <= -(S.news_brake_score ?? 3)) {
      const { bars } = await chart(tr.symbol, '5m', '5d');
      const done = settleAt(tr, bars.c[bars.c.length - 1], `News-Notbremse (${sc > 0 ? '+' : ''}${sc})`, now, S);
      state.closed.push(done); state.open = state.open.filter((x) => x !== tr); closed.push(done);
      log(`News-Notbremse ${tr.symbol}: Meldungen ${sc > 0 ? '+' : ''}${sc} gegen die Position`);
    }
  }
  return closed;
}

/** RSI(2)-Trades: Ausstieg, sobald der Tagesschluss über (Long) bzw. unter (Short) dem SMA5 liegt – kurz vor Schluss geprüft. */
export async function rsi2Exits(state, S, settleAt, log, now = Date.now()) {
  for (const tr of state.open.filter((t) => t.swing?.type === 'rsi2')) {
    try {
      const { bars } = await chart(tr.symbol, '1d', '1y'); const I = swingIndicators(bars), n = I.n - 1, d = tr.side === 'long' ? 1 : -1;
      if ((I.c[n] - I.sma5[n]) * d > 0) { state.closed.push(settleAt(tr, I.c[n], 'SMA5 erreicht', now, S)); state.open = state.open.filter((x) => x !== tr); log(`${tr.symbol}: RSI(2)-Ziel SMA5 erreicht`); }
    } catch {}
  }
}
