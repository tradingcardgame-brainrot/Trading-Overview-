// Unterstützung / Widerstand ("die beiden Grenzen") + Stop/Ziel.
// Level-Quellen: bestätigte Swing-Hochs/-Tiefs (Pivot bei i erst bei i+k bekannt -> kausal),
// Vortag Hoch/Tief/Schluss, Floor-Pivots P/R1/S1, Opening Range des Tages.

export function pivots(h, l, k) {
  const ph = [], pl = [];
  for (let i = k; i < h.length - k; i++) {
    let isH = true, isL = true;
    for (let j = i - k; j <= i + k; j++) { if (h[j] > h[i]) isH = false; if (l[j] < l[i]) isL = false; }
    if (isH) ph.push(i);
    if (isL) pl.push(i);
  }
  return { ph, pl };
}

export function cluster(vals, wts, tol) {
  if (!vals.length) return [];
  const idx = vals.map((_, i) => i).sort((a, b) => vals[a] - vals[b]);
  const out = [];
  let g = [vals[idx[0]]], w = wts[idx[0]];
  const m = (arr) => arr.reduce((s, x) => s + x, 0) / arr.length;
  for (let q = 1; q < idx.length; q++) {
    const x = vals[idx[q]];
    if (x - m(g) <= tol) { g.push(x); w += wts[idx[q]]; } else { out.push([m(g), w]); g = [x]; w = wts[idx[q]]; }
  }
  out.push([m(g), w]);
  return out;
}

export function sessionLevels(ind, orbBars) {
  const { n, sess, h, l, c } = ind;
  const ns = sess[n - 1] + 1;
  const dh = new Float64Array(ns).fill(-Infinity), dl = new Float64Array(ns).fill(Infinity), dc = new Float64Array(ns);
  for (let i = 0; i < n; i++) { const s = sess[i]; dh[s] = Math.max(dh[s], h[i]); dl[s] = Math.min(dl[s], l[i]); dc[s] = c[i]; }
  const extra = [], pos = new Int32Array(n), orh = new Float64Array(n).fill(NaN), orl = new Float64Array(n).fill(NaN);
  let curH = -Infinity, curL = Infinity;
  for (let i = 0; i < n; i++) {
    pos[i] = i > 0 && sess[i] === sess[i - 1] ? pos[i - 1] + 1 : 0;
    if (pos[i] === 0) { curH = -Infinity; curL = Infinity; }
    if (pos[i] < orbBars) { curH = Math.max(curH, h[i]); curL = Math.min(curL, l[i]); } else { orh[i] = curH; orl[i] = curL; }
    const s = sess[i];
    if (s === 0) { extra.push({ orh: orh[i], orl: orl[i] }); continue; }
    const H = dh[s - 1], L = dl[s - 1], C = dc[s - 1], P = (H + L + C) / 3;
    extra.push({ prevHigh: H, prevLow: L, prevClose: C, P, R1: 2 * P - L, S1: 2 * P - H, orh: orh[i], orl: orl[i] });
  }
  return { extra, pos };
}

export class LevelEngine {
  constructor(ind, { k = 3, window = 400, orbBars = 6, minDist = 0.25 } = {}) {
    Object.assign(this, { ind, k, window, minDist });
    const p = pivots(ind.h, ind.l, k);
    this.ph = p.ph; this.pl = p.pl;
    this.sl = sessionLevels(ind, orbBars);
  }
  levelsAt(t) {
    const { k, window, ind } = this;
    const a = isFinite(ind.atr[t]) && ind.atr[t] > 0 ? ind.atr[t] : ind.c[t] * 0.002;
    const vals = [], wts = [];
    for (const i of this.ph) if (i + k <= t && i >= t - window) { vals.push(ind.h[i]); wts.push(1); }
    for (const i of this.pl) if (i + k <= t && i >= t - window) { vals.push(ind.l[i]); wts.push(1); }
    for (const x of Object.values(this.sl.extra[t])) if (isFinite(x)) { vals.push(x); wts.push(1.5); }
    return { levels: cluster(vals, wts, 0.35 * a), atr: a };
  }
  at(t) {
    const { levels, atr: a } = this.levelsAt(t);
    const p = this.ind.c[t];
    const below = levels.filter(([x]) => x >= p - 4 * a && x <= p - this.minDist * a);
    const above = levels.filter(([x]) => x <= p + 4 * a && x >= p + this.minDist * a);
    const sb = below.filter(([, s]) => s >= 2), sa = above.filter(([, s]) => s >= 2);
    const pickB = (sb.length ? sb : below).reduce((m, x) => (!m || x[0] > m[0] ? x : m), null);
    const pickA = (sa.length ? sa : above).reduce((m, x) => (!m || x[0] < m[0] ? x : m), null);
    return {
      support: pickB ? pickB[0] : null, supportStrength: pickB ? pickB[1] : 0,
      resistance: pickA ? pickA[0] : null, resistanceStrength: pickA ? pickA[1] : 0, levels, atr: a,
    };
  }
  all() {
    const n = this.ind.n, sup = new Float64Array(n).fill(NaN), res = new Float64Array(n).fill(NaN);
    for (let t = 0; t < n; t++) {
      const r = this.at(t);
      if (r.support != null) sup[t] = r.support;
      if (r.resistance != null) res[t] = r.resistance;
    }
    return { sup, res };
  }
}

export const PLAN_DEFAULTS = { stopBufferAtr: 0.2, minStopAtr: 0.5, maxStopAtr: 3, fallbackStopAtr: 1.5, fallbackTargetAtr: 2 };

export function tradePlan(price, atr, sup, res, cfg = {}) {
  const c = { ...PLAN_DEFAULTS, ...cfg };
  const ok = (x) => x != null && isFinite(x);
  let ls = ok(sup) && price - sup <= c.maxStopAtr * atr ? sup - c.stopBufferAtr * atr : price - c.fallbackStopAtr * atr;
  ls = Math.min(ls, price - c.minStopAtr * atr);
  const lt = ok(res) ? res : price + c.fallbackTargetAtr * atr;
  let ss = ok(res) && res - price <= c.maxStopAtr * atr ? res + c.stopBufferAtr * atr : price + c.fallbackStopAtr * atr;
  ss = Math.max(ss, price + c.minStopAtr * atr);
  const st = ok(sup) ? sup : price - c.fallbackTargetAtr * atr;
  return {
    long: { entry: price, stop: ls, target: lt, rr: (lt - price) / (price - ls) },
    short: { entry: price, stop: ss, target: st, rr: (price - st) / (ss - price) },
  };
}
