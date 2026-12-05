// Bekannte Daytrading-Muster als feste Regeln. +1 bullish, -1 bearish, 0 nichts –
// jeweils an der Kerze, an der das Muster abgeschlossen (= handelbar) ist.
// Ob ein Muster bei einer Aktie wirklich funktioniert, misst calibration.js je Aktie.
import { pivots } from './levels.js';

export const PATTERN_INFO = {
  orb: ['ORB', 'Opening-Range-Breakout (erste 30 min)'],
  vwap_cross: ['VWAP', 'VWAP-Rückeroberung / -Verlust'],
  ema_cross: ['EMA', 'EMA 9/21-Kreuzung mit EMA-50-Filter'],
  engulfing: ['ENG', 'Engulfing-Kerze'],
  hammer_star: ['HAM', 'Hammer / Shooting Star im Gegentrend'],
  inside_bar: ['IB', 'Inside-Bar-Ausbruch'],
  bb_squeeze: ['SQZ', 'Bollinger-Squeeze-Ausbruch'],
  vol_breakout: ['VOL', '20-Kerzen-Ausbruch mit hohem Volumen'],
  rsi_div: ['DIV', 'RSI-Divergenz'],
  double_tb: ['DTB', 'Doppelboden / Doppeltop'],
};
export const PATTERN_NAMES = Object.keys(PATTERN_INFO);

export function detect(ind, orbBars = 6, k = 3) {
  const { n, o, h, l, c, v, sess, atr, vwap, ema9, ema21, ema50, bbUp, bbLo, bbWidth, volSma, rsi } = ind;
  const sig = Object.fromEntries(PATTERN_NAMES.map((p) => [p, new Int8Array(n)]));
  let pos = 0, orH = -Infinity, orL = Infinity, firstUp = false, firstDn = false;
  for (let i = 0; i < n; i++) {
    const newS = i === 0 || sess[i] !== sess[i - 1];
    if (newS) { pos = 0; orH = -Infinity; orL = Infinity; firstUp = firstDn = false; } else pos++;
    // 1) ORB – erstes Ausbruchssignal je Tag und Richtung
    if (pos < orbBars) { orH = Math.max(orH, h[i]); orL = Math.min(orL, l[i]); }
    else {
      if (c[i] > orH && !firstUp) { sig.orb[i] = 1; firstUp = true; }
      if (c[i] < orL && !firstDn) { sig.orb[i] = -1; firstDn = true; }
    }
    if (i < 2) continue;
    const a = atr[i];
    // 2) VWAP-Cross mit Kerzenfarbe
    if (!newS) {
      if (c[i] > vwap[i] && c[i - 1] <= vwap[i - 1] && c[i] > o[i]) sig.vwap_cross[i] = 1;
      if (c[i] < vwap[i] && c[i - 1] >= vwap[i - 1] && c[i] < o[i]) sig.vwap_cross[i] = -1;
    }
    // 3) EMA 9/21 mit EMA50-Filter
    if (ema9[i] > ema21[i] && ema9[i - 1] <= ema21[i - 1] && c[i] > ema50[i]) sig.ema_cross[i] = 1;
    if (ema9[i] < ema21[i] && ema9[i - 1] >= ema21[i - 1] && c[i] < ema50[i]) sig.ema_cross[i] = -1;
    // 4) Engulfing (nur relevante Kerzengrößen)
    const body = Math.abs(c[i] - o[i]), pb = Math.abs(c[i - 1] - o[i - 1]);
    const big = body >= 0.6 * a && pb >= 0.2 * a && body > pb;
    if (big && c[i - 1] < o[i - 1] && c[i] > o[i] && o[i] <= c[i - 1] && c[i] >= o[i - 1]) sig.engulfing[i] = 1;
    if (big && c[i - 1] > o[i - 1] && c[i] < o[i] && o[i] >= c[i - 1] && c[i] <= o[i - 1]) sig.engulfing[i] = -1;
    // 5) Hammer / Shooting Star
    const rng = h[i] - l[i];
    if (rng > 0 && rng >= 0.9 * a) {
      const bs = Math.max(body, rng * 0.05), lw = Math.min(o[i], c[i]) - l[i], uw = h[i] - Math.max(o[i], c[i]);
      if (lw >= 2 * bs && uw <= bs && (c[i] - l[i]) / rng > 0.6 && c[i] < ema21[i]) sig.hammer_star[i] = 1;
      if (uw >= 2 * bs && lw <= bs && (h[i] - c[i]) / rng > 0.6 && c[i] > ema21[i]) sig.hammer_star[i] = -1;
    }
    // 6) Inside-Bar-Ausbruch
    if (h[i - 1] < h[i - 2] && l[i - 1] > l[i - 2]) {
      if (c[i] > h[i - 2]) sig.inside_bar[i] = 1;
      if (c[i] < l[i - 2]) sig.inside_bar[i] = -1;
    }
    // 7) Bollinger-Squeeze (Bandbreite der Vorkerze in unteren 20 % der letzten 100)
    if (i > 60 && isFinite(bbWidth[i - 1])) {
      const win = [];
      for (let j = Math.max(0, i - 100); j < i; j++) if (isFinite(bbWidth[j])) win.push(bbWidth[j]);
      win.sort((x, y) => x - y);
      const q = win[Math.floor(0.2 * (win.length - 1))];
      if (bbWidth[i - 1] <= q) {
        if (c[i] > bbUp[i]) sig.bb_squeeze[i] = 1;
        if (c[i] < bbLo[i]) sig.bb_squeeze[i] = -1;
      }
    }
    // 8) Volumen-Ausbruch aus 20-Kerzen-Range
    if (i > 21 && v[i] > 1.5 * volSma[i - 1]) {
      let hh = -Infinity, ll = Infinity;
      for (let j = i - 20; j < i; j++) { hh = Math.max(hh, h[j]); ll = Math.min(ll, l[j]); }
      if (c[i] > hh) sig.vol_breakout[i] = 1;
      if (c[i] < ll) sig.vol_breakout[i] = -1;
    }
  }
  // 9 + 10) Pivot-basierte Muster
  const { ph, pl } = pivots(h, l, k);
  for (const [arr, sg] of [[pl, 1], [ph, -1]]) {
    for (let j = 1; j < arr.length; j++) {
      const i1 = arr[j - 1], i2 = arr[j], t = i2 + k;
      if (i2 - i1 < 5 || i2 - i1 > 60 || t >= n) continue;
      const p1 = sg === 1 ? l[i1] : h[i1], p2 = sg === 1 ? l[i2] : h[i2];
      if (sg === 1 && p2 < p1 && rsi[i2] > rsi[i1] + 2) sig.rsi_div[t] = 1;
      if (sg === -1 && p2 > p1 && rsi[i2] < rsi[i1] - 2) sig.rsi_div[t] = -1;
      if (Math.abs(p2 - p1) <= 0.4 * atr[i2]) {
        let neck = sg === 1 ? -Infinity : Infinity;
        for (let u = i1; u <= i2; u++) neck = sg === 1 ? Math.max(neck, h[u]) : Math.min(neck, l[u]);
        for (let u = t; u < Math.min(t + 30, n); u++) {
          if ((sg === 1 && c[u] > neck) || (sg === -1 && c[u] < neck)) { sig.double_tb[u] = sg; break; }
          if ((sg === 1 && l[u] < Math.min(p1, p2) - 0.2 * atr[u]) || (sg === -1 && h[u] > Math.max(p1, p2) + 0.2 * atr[u])) break;
        }
      }
    }
  }
  return sig;
}
