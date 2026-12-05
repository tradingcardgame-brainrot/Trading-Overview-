// Signal-Score (−100…+100): gewichtete Summe nachvollziehbarer Teilsignale in [−1, +1].
// Positiv = Long-Tendenz, negativ = Short-Tendenz. Keine Wahrscheinlichkeit –
// die Prozentzahl kommt aus calibration.js (historische Trefferquote dieser Aktie).
import { addIndicators } from './indicators.js';
import { LevelEngine, tradePlan } from './levels.js';
import { detect, PATTERN_NAMES } from './patterns.js';

export const DEFAULT_WEIGHTS = { trend: 0.25, momentum: 0.2, patterns: 0.25, levels: 0.15, higherTf: 0.1, fundamentals: 0.05 };
export const DEFAULT_PATTERN_WEIGHTS = { orb: 1, vwap_cross: 0.7, ema_cross: 0.6, engulfing: 0.5, hammer_star: 0.5,
  inside_bar: 0.5, bb_squeeze: 0.7, vol_breakout: 0.8, rsi_div: 0.6, double_tb: 0.8 };
export const COMP_LABEL = { trend: 'Trend (EMA/VWAP)', momentum: 'Momentum (RSI/MACD)', patterns: 'Muster',
  levels: 'Grenzen (Chance/Risiko)', higherTf: 'Tagestrend', fundamentals: 'Fundamentaldaten' };

const clip = (x, a = -1, b = 1) => Math.max(a, Math.min(b, x));
const sign = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);

/** Tagestrend des VORTAGS (kausal): +1 Kurs>EMA20>EMA50, −1 umgekehrt. daily: Kerzen im selben Format. */
export function higherTf(daily, ind) {
  const out = new Float64Array(ind.n);
  if (!daily || daily.c.length < 20) return out;
  const c = daily.c, k20 = 2 / 21, k50 = 2 / 51;
  let e20 = c[0], e50 = c[0];
  const byDay = new Map();
  const key = (ms) => new Date(ms).toISOString().slice(0, 10);
  let prevVal = 0;
  for (let i = 0; i < c.length; i++) {
    e20 = i ? c[i] * k20 + e20 * (1 - k20) : c[0];
    e50 = i ? c[i] * k50 + e50 * (1 - k50) : c[0];
    byDay.set(key(daily.t[i] + 12 * 3600e3), prevVal); // Wert des Vortags (+12 h gleicht Zeitzonen aus)
    prevVal = (sign(c[i] - e20) + sign(e20 - e50)) / 2;
  }
  const lastKnown = prevVal;
  for (let i = 0; i < ind.n; i++) {
    const d = key(ind.t[i]);
    out[i] = byDay.has(d) ? byDay.get(d) : (ind.t[i] > daily.t[daily.t.length - 1] ? lastKnown : 0);
  }
  return out;
}

export function build(bars, daily, cfg = {}) {
  const w = { ...DEFAULT_WEIGHTS, ...(cfg.weights || {}) };
  const pw = { ...DEFAULT_PATTERN_WEIGHTS, ...(cfg.patternWeights || {}) };
  const orbBars = Math.max(1, Math.round((cfg.orbMinutes || 30) / (cfg.intervalMin || 5)));
  const ind = addIndicators(bars);
  const pats = detect(ind, orbBars);
  const eng = new LevelEngine(ind, { orbBars });
  const n = ind.n, { c, atr } = ind;
  const lv = eng.all();
  const plans = { lrr: new Float64Array(n), srr: new Float64Array(n), ls: new Float64Array(n), lt: new Float64Array(n),
    ss: new Float64Array(n), st: new Float64Array(n) };
  for (let t = 0; t < n; t++) {
    const p = tradePlan(c[t], atr[t], isNaN(lv.sup[t]) ? null : lv.sup[t], isNaN(lv.res[t]) ? null : lv.res[t], cfg.plan);
    plans.ls[t] = p.long.stop; plans.lt[t] = p.long.target; plans.lrr[t] = p.long.rr;
    plans.ss[t] = p.short.stop; plans.st[t] = p.short.target; plans.srr[t] = p.short.rr;
  }
  const htf = higherTf(daily, ind);
  const comp = Object.fromEntries(Object.keys(w).map((k) => [k, new Float64Array(n)]));
  const weighted = new Float64Array(n);
  for (const p of PATTERN_NAMES) for (let i = 0; i < n; i++) weighted[i] += pats[p][i] * (pw[p] ?? 0.5);
  const score = new Float64Array(n);
  const wsum = Object.values(w).reduce((a, b) => a + b, 0);
  const fund = clip(cfg.fundScore || 0);
  for (let i = 0; i < n; i++) {
    comp.trend[i] = (sign(c[i] - ind.ema21[i]) + sign(ind.ema9[i] - ind.ema21[i]) + sign(ind.ema21[i] - ind.ema50[i]) + sign(c[i] - ind.vwap[i])) / 4;
    const mr = clip((ind.rsi[i] - 50) / 20), mm = clip(ind.macdHist[i] / (0.15 * atr[i] || 1));
    const ex = ind.rsi[i] > 80 ? -0.5 : ind.rsi[i] < 20 ? 0.5 : 0;
    comp.momentum[i] = clip(0.5 * mr + 0.5 * mm + ex);
    let d = 0;
    for (let j = 0; j < 6 && i - j >= 0; j++) d += weighted[i - j] * 0.8 ** j;
    comp.patterns[i] = Math.tanh(d);
    const lr = clip(plans.lrr[i], 0.05, 20), sr = clip(plans.srr[i], 0.05, 20);
    comp.levels[i] = clip(Math.log(lr / sr) / Math.log(4));
    comp.higherTf[i] = htf[i];
    comp.fundamentals[i] = fund;
    let s = 0;
    for (const k in w) s += (isFinite(comp[k][i]) ? comp[k][i] : 0) * w[k];
    score[i] = Math.round((s / wsum) * 1000) / 10;
  }
  return { ind, pats, eng, lv, plans, comp, score, weights: w };
}
