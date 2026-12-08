// Swing-Trading auf Tageskerzen: Haltedauer bis 5 Handelstage (= 1 Woche).
// Bewusst WEITE Stops (2–2,5 Tagesschwankungen/ATR) und Hebel so, dass der Knock-out mindestens 1,5 × so weit
// weg ist wie der Stop: Kurzfristiges Minus wird ausgehalten, aber es gibt immer eine Grenze (sonst Knock-out = Totalverlust).
//
// Setups (alle bekannt, Signal am Tagesschluss, Einstieg zur nächsten Eröffnung):
//  pullback : Aufwärtstrend (Kurs > SMA50, SMA20 > SMA50, SMA50 steigt), Rücksetzer an die EMA20, RSI 38–55, grüner Tag
//  breakout : Schluss über dem 20-Tage-Hoch mit 1,5-fachem Volumen, Schluss im oberen Tagesviertel
//  rsi2     : Kurs > SMA200 und RSI(2) < 10 (kurz überverkauft im Aufwärtstrend), Ausstieg sobald Schluss > SMA5
//  news     : deutlich positive Meldungen (News-Wert ≥ 2) und der Markt bestätigt (grüner Tag, Schluss > Vortag)
//  (jeweils spiegelbildlich für Short)
// Ausstieg: Stop, Ziel (3 ATR bzw. SMA5 bei rsi2), sonst spätestens zum Schluss des 5. Handelstags.
// Kosten: Spread + Gebühren (wie überall) + Finanzierung der Knock-outs über Nacht (Annahme: ~7 % p. a.).
import { stats } from './calibration.js';

export const SWING_TYPES = { pullback: 'Rücksetzer im Trend', breakout: '20-Tage-Ausbruch', rsi2: 'RSI(2) überverkauft', news: 'News + Bestätigung' };
export const SWING = { holdDays: 5, stopAtr: 2, stopAtrRsi2: 2.5, targetAtr: 3, finPa: 7, levels: [3, 5, 10] };

const sma = (a, n) => { const o = new Float64Array(a.length).fill(NaN); let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; if (i >= n) s -= a[i - n]; if (i >= n - 1) o[i] = s / n; } return o; };
const ema = (a, n) => { const o = new Float64Array(a.length), k = 2 / (n + 1); o[0] = a[0]; for (let i = 1; i < a.length; i++) o[i] = a[i] * k + o[i - 1] * (1 - k); return o; };
function rsi(c, n) {
  const o = new Float64Array(c.length).fill(50); let g = 0, l = 0;
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1], up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= n) { g += up / n; l += dn / n; } else { g = (g * (n - 1) + up) / n; l = (l * (n - 1) + dn) / n; }
    if (i >= n) o[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return o;
}
function atrOf(h, l, c, n = 14) {
  const o = new Float64Array(c.length); let a = 0;
  for (let i = 0; i < c.length; i++) {
    const tr = i ? Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1])) : h[i] - l[i];
    a = i < n ? (a * i + tr) / (i + 1) : (a * (n - 1) + tr) / n; o[i] = a;
  }
  return o;
}

export function swingIndicators(D) {
  const { o, h, l, c, v } = D, n = c.length;
  const hh = new Float64Array(n).fill(NaN), ll = new Float64Array(n).fill(NaN);
  for (let i = 20; i < n; i++) { let a = -Infinity, b = Infinity; for (let j = i - 20; j < i; j++) { a = Math.max(a, h[j]); b = Math.min(b, l[j]); } hh[i] = a; ll[i] = b; }
  return { n, t: D.t, o, h, l, c, v, sma5: sma(c, 5), sma20: sma(c, 20), sma50: sma(c, 50), sma200: sma(c, 200), ema20: ema(c, 20),
    rsi14: rsi(c, 14), rsi2: rsi(c, 2), atr: atrOf(h, l, c), vol20: sma(v, 20), hh20: hh, ll20: ll };
}

/** Signal je Tag t (bekannt zum Schluss von t). newsAt(t) -> News-Wert des Tages (optional). */
export function swingSignals(I, newsAt = null) {
  const { n, o, h, l, c, v } = I;
  const dir = new Int8Array(n), type = new Array(n).fill(null);
  for (let t = 200; t < n; t++) {
    const a = I.atr[t]; if (!(a > 0)) continue;
    const rng = h[t] - l[t] || 1e-9, pos = (c[t] - l[t]) / rng;
    const nw = newsAt ? newsAt(t) : 0;
    const set = (d, k) => { dir[t] = d; type[t] = k; };
    const upTrend = c[t] > I.sma50[t] && I.sma20[t] > I.sma50[t] && I.sma50[t] > I.sma50[t - 5];
    const dnTrend = c[t] < I.sma50[t] && I.sma20[t] < I.sma50[t] && I.sma50[t] < I.sma50[t - 5];
    if (c[t] > I.hh20[t] && v[t] > 1.5 * I.vol20[t] && pos > 0.75) set(1, 'breakout');
    else if (c[t] < I.ll20[t] && v[t] > 1.5 * I.vol20[t] && pos < 0.25) set(-1, 'breakout');
    else if (nw >= 2 && c[t] > o[t] && c[t] > c[t - 1]) set(1, 'news');
    else if (nw <= -2 && c[t] < o[t] && c[t] < c[t - 1]) set(-1, 'news');
    else if (upTrend && l[t] <= I.ema20[t] + 0.25 * a && c[t] >= I.ema20[t] - 0.5 * a && I.rsi14[t] >= 38 && I.rsi14[t] <= 55 && c[t] > o[t]) set(1, 'pullback');
    else if (dnTrend && h[t] >= I.ema20[t] - 0.25 * a && c[t] <= I.ema20[t] + 0.5 * a && I.rsi14[t] >= 45 && I.rsi14[t] <= 62 && c[t] < o[t]) set(-1, 'pullback');
    else if (c[t] > I.sma200[t] && I.rsi2[t] < 10) set(1, 'rsi2');
    else if (c[t] < I.sma200[t] && I.rsi2[t] > 90) set(-1, 'rsi2');
    // News als Filter: keine Long-Signale bei deutlich negativen Meldungen und umgekehrt
    if (dir[t] && newsAt && type[t] !== 'news' && nw * dir[t] <= -2) { dir[t] = 0; type[t] = null; }
  }
  return { dir, type };
}

/** Plan für ein Signal am Tag t bei Einstieg e. */
export function swingPlan(I, t, d, k, e, maxL = 10, o = SWING) {
  const a = I.atr[t], sd = (k === 'rsi2' ? o.stopAtrRsi2 : o.stopAtr) * a;
  const stop = e - d * sd, target = k === 'rsi2' ? null : e + d * o.targetAtr * a;
  const stopPct = (sd / e) * 100;
  let L = null; for (const x of o.levels) if (x <= maxL && 100 / x >= 1.5 * stopPct) L = x;
  return { stop, target, stopPct, L, ko: L ? e * (1 - d / L) : null };
}

/** Backtest eines Swing-Trades ab Signal t. Kosten: cfg.costPct (Spread+Gebühr, in % des Kurses je Trade). */
export function swingTrade(I, t, d, k, cfg = {}, o = SWING) {
  const n = I.n; if (t + 1 >= n) return null;
  const e = I.o[t + 1], p = swingPlan(I, t, d, k, e, cfg.maxLeverage ?? 10, o);
  if (!p.L) return null;
  const risk = Math.abs(e - p.stop), costR = ((cfg.costPct ?? 0.14) / 100) * e / risk;
  const fin = (days) => ((o.finPa / 100) * days / 365) * e / risk;
  const res = (x, u, why) => { const days = Math.max(1, Math.round((I.t[u] - I.t[t + 1]) / 864e5)); const r = ((x - e) * d) / risk - costR - fin(days); return { win: r > 0, r, exit: u, why, costR: costR + fin(days), riskPct: (risk / e) * 100, days }; };
  const last = Math.min(n - 1, t + o.holdDays);
  for (let u = t + 1; u <= last; u++) {
    if (u > t + 1) { // Übernacht-Lücke: Eröffnung schon jenseits von Stop bzw. Knock-out
      if ((I.o[u] - p.ko) * d <= 0) return res(p.ko, u, 'Knock-out (Lücke)');
      if ((I.o[u] - p.stop) * d <= 0) return res(I.o[u], u, 'Stop (Lücke)');
    }
    const lo = d > 0 ? I.l[u] : I.h[u], hi = d > 0 ? I.h[u] : I.l[u];
    if ((lo - p.ko) * d <= 0) return res(p.ko, u, 'Knock-out');
    if ((lo - p.stop) * d <= 0) return res(p.stop, u, 'Stop');
    if (p.target != null && (hi - p.target) * d >= 0) return res(p.target, u, 'Ziel');
    if (k === 'rsi2' && (I.c[u] - I.sma5[u]) * d > 0) return res(I.c[u], u, 'SMA5 erreicht');
  }
  return res(I.c[last], last, 'Zeit (5 Tage)');
}

export function backtestSwing(I, sig, cfg = {}) {
  const all = [], by = {};
  let t = 200;
  while (t < I.n - 1) {
    if (sig.dir[t]) { const r = swingTrade(I, t, sig.dir[t], sig.type[t], cfg); if (r) { all.push(r); (by[sig.type[t]] ||= []).push(r); t = r.exit + 1; continue; } }
    t++;
  }
  const out = { all: stats(all), byType: {} };
  for (const k of Object.keys(SWING_TYPES)) out.byType[k] = stats(by[k] || []);
  out.exits = {}; for (const r of all) out.exits[r.why] = (out.exits[r.why] || 0) + 1;
  return out;
}
