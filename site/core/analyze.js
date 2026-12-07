// Fügt alles für eine Aktie zusammen: Score -> Grenzen -> Kalibrierung -> Hebel -> Farben.
import { build } from './scoring.js';
import { tradePlan } from './levels.js';
import { calibrate, lookup } from './calibration.js';
import { check, bestLeverage } from './leverage.js';
import { PATTERN_INFO, PATTERN_NAMES } from './patterns.js';
import { overall } from './colors.js';
import { applyRegime } from './regime.js';

export const DEFAULT_CFG = {
  intervalMin: 5, orbMinutes: 30, signalMinScore: 25, leverages: [5, 10, 15, 20],
  leverage: 10, maxLeverage: 20, spreadPct: 1.0, extraCostPct: 0, horizonBars: 24, minScore: 10, minTrades: 30,
};

export function runCalibration(bars, daily, cfg) {
  return calibrate(build(bars, daily, cfg), cfg);
}

export function analyze(bars, daily, cfg, cal, built = null) {
  cfg = { ...DEFAULT_CFG, ...cfg };
  const b = built || build(bars, daily, cfg);
  const { ind } = b, t = ind.n - 1;
  const lv = b.eng.at(t);
  const price = ind.c[t], atr = ind.atr[t], rawScore = b.score[t];
  const rg = applyRegime(rawScore, cfg.regime, cfg.regimeDamp ?? undefined), score = rg.score;
  const direction = score >= cfg.signalMinScore ? 1 : score <= -cfg.signalMinScore ? -1 : 0;
  const D = direction || (score >= 0 ? 1 : -1);
  const side = D > 0 ? 'long' : 'short';
  const plans = tradePlan(price, atr, lv.support, lv.resistance, cfg.plan);
  const plan = plans[side];
  const calibration = lookup(cal, score, cfg.minTrades);
  const lev = check(D, price, plan.stop, plan.target, atr, cfg.leverages, cfg.spreadPct);
  const bestLev = bestLeverage(lev, cfg.maxLeverage);
  const active = [];
  for (let i = Math.max(0, t - 5); i <= t; i++) {
    for (const p of PATTERN_NAMES) {
      const d = b.pats[p][i];
      if (d) active.push({ key: p, short: PATTERN_INFO[p][0], label: PATTERN_INFO[p][1], dir: d, barsAgo: t - i, time: ind.t[i], hist: cal?.patterns?.[p] });
    }
  }
  const comps = Object.fromEntries(Object.keys(b.comp).map((k) => [k, b.comp[k][t]]));
  const res = {
    price, atr, score, direction, D, side, plan, plans, calibration, lev, bestLev, active, comps,
    weights: b.weights, support: lv.support, supportStrength: lv.supportStrength,
    resistance: lv.resistance, resistanceStrength: lv.resistanceStrength, levels: lv.levels,
    lastTime: ind.t[t], ageMin: (Date.now() - ind.t[t]) / 60000 - cfg.intervalMin,
    rsi: ind.rsi[t], vwap: ind.vwap[t], built: b,
    rawScore, regime: cfg.regime || null, regimeAgainst: rg.against, earnings: cfg.earnings || null,
  };
  res.ampel = overall(res);
  return res;
}
