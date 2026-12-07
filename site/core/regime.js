// Marktlage aus SPY (S&P 500) und QQQ (Nasdaq-100), 5-min-Kerzen.
// Je Index drei Prüfungen (je +1/−1): Kurs über/unter VWAP heute, EMA21 über/unter EMA50,
// Kurs über/unter Schlusskurs des Vortags. Mittelwert aller Prüfungen = Marktlage −1…+1.
// Signale GEGEN eine klare Marktlage werden abgeschwächt (Score × (1 − 0,4·Stärke)).
import { addIndicators } from './indicators.js';

const sign = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);
export const REGIME_DAMP = 0.4;

export function indexTrend(bars) {
  if (!bars || bars.t.length < 60) return null;
  const ind = addIndicators(bars), t = ind.n - 1;
  let prevClose = null;
  for (let i = t; i > 0; i--) if (ind.sess[i - 1] !== ind.sess[t]) { prevClose = ind.c[i - 1]; break; }
  const parts = [sign(ind.c[t] - ind.vwap[t]), sign(ind.ema21[t] - ind.ema50[t]), prevClose != null ? sign(ind.c[t] - prevClose) : 0];
  return { v: parts.reduce((a, b) => a + b, 0) / 3, chg: prevClose ? (ind.c[t] / prevClose - 1) * 100 : null, time: ind.t[t] };
}

export function marketRegime(list) {
  const rows = list.map(({ sym, bars }) => ({ sym, ...(indexTrend(bars) || {}) })).filter((x) => x.v != null);
  if (!rows.length) return null;
  const v = rows.reduce((s, x) => s + x.v, 0) / rows.length;
  const dir = v >= 0.5 ? 1 : v <= -0.5 ? -1 : 0;
  return { v, dir, strength: Math.abs(v), label: dir > 0 ? 'Markt steigt' : dir < 0 ? 'Markt fällt' : 'Markt seitwärts', rows, time: Math.max(...rows.map((x) => x.time)) };
}

/** Score gegen die Marktlage abschwächen; mit der Marktlage bleibt er unverändert. */
export function applyRegime(score, regime, damp = REGIME_DAMP) {
  if (!regime || !regime.dir || sign(score) !== -regime.dir) return { score, against: false };
  return { score: Math.round(score * (1 - damp * regime.strength) * 10) / 10, against: true };
}
