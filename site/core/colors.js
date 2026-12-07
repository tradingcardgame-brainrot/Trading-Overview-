// Ampelfarben: Alles wird relativ zur vorgeschlagenen Richtung (LONG oder SHORT) bewertet.
// grün = spricht für den Trade, gelb = neutral / unklar, rot = spricht dagegen.
export const G = '#22c55e', Y = '#eab308', R = '#ef4444';
export const col = (s) => (s > 0 ? G : s < 0 ? R : Y);
const sign = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);

// Rohsignale je Kerze: +1 bullish, −1 bearish, 0 neutral
export function lineSignal(ind, line, i) {
  const a = ind.atr[i] || 1e-9, diff = ind.c[i] - line[i];
  if (!isFinite(line[i]) || Math.abs(diff) < 0.15 * a) return 0;
  const slope = i >= 3 ? line[i] - line[i - 3] : 0;
  return sign(slope) === sign(diff) || Math.abs(slope) < 0.05 * a ? sign(diff) : 0;
}
export function bbSignal(ind, i) {
  const w = ind.bbUp[i] - ind.bbLo[i];
  if (!(w > 0)) return 0;
  const b = (ind.c[i] - ind.bbLo[i]) / w;
  return b > 0.8 ? 1 : b < 0.2 ? -1 : 0;
}
export function rsiSignal(r) { return r > 78 ? -1 : r >= 55 ? 1 : r < 22 ? 1 : r <= 45 ? -1 : 0; }
export function macdSignal(ind, i) { return Math.abs(ind.macdHist[i]) < 0.05 * ind.atr[i] ? 0 : sign(ind.macdHist[i]); }
export function volSignal(ind, i) { return ind.v[i] > 1.5 * ind.volSma[i] ? sign(ind.c[i] - ind.o[i]) : 0; }

/** Farb-Arrays je Kerze für Linien/Panels, relativ zur Richtung D (+1 Long, −1 Short). */
export function seriesColors(ind, D) {
  const n = ind.n, mk = () => new Array(n);
  const out = { ema9: mk(), ema21: mk(), ema50: mk(), vwap: mk(), bb: mk(), rsi: mk(), macd: mk(), vol: mk() };
  for (let i = 0; i < n; i++) {
    out.ema9[i] = col(lineSignal(ind, ind.ema9, i) * D);
    out.ema21[i] = col(lineSignal(ind, ind.ema21, i) * D);
    out.ema50[i] = col(lineSignal(ind, ind.ema50, i) * D);
    out.vwap[i] = col(lineSignal(ind, ind.vwap, i) * D);
    out.bb[i] = col(bbSignal(ind, i) * D);
    out.rsi[i] = col(rsiSignal(ind.rsi[i]) * D);
    out.macd[i] = col(macdSignal(ind, i) * D);
    out.vol[i] = col(volSignal(ind, i) * D);
  }
  return out;
}

export const scoreColor = (s) => (Math.abs(s) >= 40 ? G : Math.abs(s) >= 25 ? Y : R);
export const rrColor = (rr) => (rr >= 1.5 ? G : rr >= 1 ? Y : R);
export const ageColor = (m) => (!isFinite(m) ? Y : m <= 2 ? G : m <= 20 ? Y : R);
export function edgeColor(ci) {
  if (!ci || ci.status !== 'ok') return Y;
  return ci.avgR > 0.05 ? G : ci.avgR < -0.05 ? R : Y;
}
export function compColor(v, D) { return Math.abs(v) < 0.15 ? Y : col(sign(v) * D); }

/** Muster: grün = gleiche Richtung UND bei dieser Aktie historisch positiv; rot = Gegenrichtung
 *  und historisch positiv (Warnung); gelb = historisch nicht belegt. */
export function patternColor(dir, D, st) {
  const proven = st && st.n >= 15 && st.avgR > 0.05;
  if (!proven) return Y;
  return dir === D ? G : R;
}

/** Grenzlinien: Ziel-seitige Grenze nach CRV, Stop-seitige nach Stärke/Abstand. */
export function levelColors(res, plan, D) {
  const tgtCol = rrColor(plan.rr);
  const stopSide = D > 0 ? res.support : res.resistance, stopStr = D > 0 ? res.supportStrength : res.resistanceStrength;
  const near = stopSide != null && Math.abs(res.price - stopSide) <= 1.5 * res.atr;
  const stopCol = stopSide == null ? R : stopStr >= 2 && near ? G : Y;
  return D > 0 ? { support: stopCol, resistance: tgtCol } : { support: tgtCol, resistance: stopCol };
}

/** Gesamtampel für einen Wert. */
export function overall(res) {
  const ci = res.calibration;
  if (res.direction === 0) return { color: R, text: 'kein Signal' };
  if (res.earnings?.risk === 'hoch') return { color: R, text: 'Quartalszahlen heute' };
  if (res.plan.rr < 1) return { color: R, text: 'Ziel näher als Stop' };
  if (ci.status === 'ok' && ci.avgR < -0.05) return { color: R, text: 'historisch negativ' };
  if (!res.bestLev) return { color: R, text: 'kein Hebel mit KO hinter Stop' };
  if (res.regimeAgainst) return { color: Y, text: 'gegen den Gesamtmarkt' };
  if (res.earnings?.risk === 'morgen') return { color: Y, text: 'Zahlen morgen – vor Schluss raus' };
  if (ci.status === 'ok' && ci.avgR > 0.05 && res.plan.rr >= 1.2 && Math.abs(res.score) >= 40) return { color: G, text: 'Signal stimmig' };
  return { color: Y, text: 'gemischt' };
}
