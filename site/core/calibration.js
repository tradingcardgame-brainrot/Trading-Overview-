// Kalibrierung = ehrliche "Sicherheit in %": Backtest der Vergangenheit DIESER Aktie.
// Einstieg: Eröffnung der nächsten Kerze. Ziel zuerst = Treffer, Stop zuerst = Verlust,
// beide in derselben Kerze = Verlust (konservativ). Spätestens nach horizonBars bzw. zum
// Handelsschluss raus. Nur ein Trade gleichzeitig. Kosten (Spread) werden abgezogen.
import { PATTERN_NAMES } from './patterns.js';

export const BUCKETS = [[10, 25], [25, 40], [40, 55], [55, 101]];

export function wilson(k, n, z = 1.96) {
  if (!n) return [0, 0, 1];
  const p = k / n, den = 1 + (z * z) / n, centre = (p + (z * z) / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return [p, Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Kosten in % des Basiswerts: Spread des Scheins (% vom Scheinpreis) / Hebel + Gebühren. */
export function underlyingCostPct(cfg) {
  const lev = cfg.leverage || 10;
  return (cfg.spreadPct ?? 1) / lev + (cfg.extraCostPct || 0);
}

export function makeSim(built, cfg = {}) {
  const { ind, plans } = built;
  const H = cfg.horizonBars || 24, cost = underlyingCostPct(cfg) / 100;
  return function trade(t, d) {
    const n = ind.n;
    if (t + 1 >= n || ind.sess[t + 1] !== ind.sess[t]) return null;
    const e = ind.o[t + 1];
    const stop = d > 0 ? plans.ls[t] : plans.ss[t], tgt = d > 0 ? plans.lt[t] : plans.st[t];
    const risk = (e - stop) * d;
    if (!(risk > 0) || (tgt - e) * d <= 0) return null;
    const costR = (cost * e) / risk;
    let last = t + 1;
    for (let u = t + 1; u < Math.min(t + 1 + H, n); u++) {
      if (ind.sess[u] !== ind.sess[t]) break;
      last = u;
      const hitStop = d > 0 ? ind.l[u] <= stop : ind.h[u] >= stop;
      const hitTgt = d > 0 ? ind.h[u] >= tgt : ind.l[u] <= tgt;
      if (hitStop) return { win: false, r: -1 - costR, exit: u };
      if (hitTgt) return { win: true, r: ((tgt - e) * d) / risk - costR, exit: u };
    }
    return { win: false, r: ((ind.c[last] - e) * d) / risk - costR, exit: last };
  };
}

function stats(rs) {
  const n = rs.length, k = rs.filter((x) => x.win).length, [p, lo, hi] = wilson(k, n);
  return { n, hits: k, hitRate: p, ciLow: lo, ciHigh: hi, avgR: n ? rs.reduce((s, x) => s + x.r, 0) / n : 0 };
}

function walk(n, warm, sim, dirAt) {
  const out = [];
  let t = warm;
  while (t < n - 1) {
    const d = dirAt(t);
    if (d) {
      const r = sim(t, d);
      if (r) { out.push({ ...r, t, d }); t = r.exit + 1; continue; }
    }
    t++;
  }
  return out;
}

export function calibrate(built, cfg = {}) {
  const sim = makeSim(built, cfg), n = built.ind.n, warm = cfg.warmupBars || 60, minS = cfg.minScore ?? 10;
  const sc = built.score;
  const trades = walk(n, warm, sim, (t) => (Math.abs(sc[t]) >= minS ? Math.sign(sc[t]) : 0));
  trades.forEach((x) => (x.abs = Math.abs(sc[x.t])));
  const buckets = BUCKETS.map(([a, b]) => ({ from: a, to: b, ...stats(trades.filter((x) => x.abs >= a && x.abs < b)) }));
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const base = walk(n, warm, sim, () => (rnd() < 0.5 ? -1 : 1));
  const patterns = {};
  for (const p of PATTERN_NAMES) patterns[p] = stats(walk(n, warm, sim, (t) => built.pats[p][t]));
  return {
    created: Date.now(), bars: n, from: built.ind.t[0], to: built.ind.t[n - 1], buckets,
    long: stats(trades.filter((x) => x.d > 0)), short: stats(trades.filter((x) => x.d < 0)),
    baseline: stats(base), patterns, costPct: underlyingCostPct(cfg),
  };
}

export function lookup(cal, score, minN = 30) {
  if (!cal) return { status: 'keine Kalibrierung' };
  const a = Math.abs(score);
  const b = cal.buckets.find((x) => a >= x.from && a < x.to);
  if (!b) return { status: 'Score zu schwach' };
  return { ...b, status: b.n >= minN ? 'ok' : `wenig Daten (n=${b.n})` };
}
