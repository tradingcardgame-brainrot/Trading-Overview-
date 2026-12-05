// Technische Indikatoren – alle kausal (nur Daten bis zur jeweiligen Kerze).
// Kerzen-Format überall: { t:[ms UTC], o:[], h:[], l:[], c:[], v:[] }

export function ema(a, n) {
  const k = 2 / (n + 1), out = new Float64Array(a.length);
  let p = a[0];
  for (let i = 0; i < a.length; i++) { p = i === 0 ? a[0] : a[i] * k + p * (1 - k); out[i] = p; }
  return out;
}

function wilder(a, n) {
  const k = 1 / n, out = new Float64Array(a.length);
  let p = a[0];
  for (let i = 0; i < a.length; i++) { p = i === 0 ? a[0] : a[i] * k + p * (1 - k); out[i] = p; }
  return out;
}

export function rolling(a, n, fn) {
  const out = new Float64Array(a.length).fill(NaN);
  for (let i = n - 1; i < a.length; i++) out[i] = fn(a, i - n + 1, i + 1);
  return out;
}
export const mean = (a, s, e) => { let x = 0; for (let i = s; i < e; i++) x += a[i]; return x / (e - s); };
export const std = (a, s, e) => {
  const m = mean(a, s, e); let x = 0;
  for (let i = s; i < e; i++) x += (a[i] - m) ** 2;
  return Math.sqrt(x / (e - s - 1));
};
export const max = (a, s, e) => { let x = -Infinity; for (let i = s; i < e; i++) if (a[i] > x) x = a[i]; return x; };
export const min = (a, s, e) => { let x = Infinity; for (let i = s; i < e; i++) if (a[i] < x) x = a[i]; return x; };

/** Handelstag-Nummer: neue Session, wenn zwischen zwei Kerzen > 2 h liegen (Nacht/Wochenende). */
export function sessions(t) {
  const s = new Int32Array(t.length);
  for (let i = 1; i < t.length; i++) s[i] = s[i - 1] + (t[i] - t[i - 1] > 2 * 3600e3 ? 1 : 0);
  return s;
}

export function rsi(c, n = 14) {
  const up = new Float64Array(c.length), dn = new Float64Array(c.length);
  for (let i = 1; i < c.length; i++) { const d = c[i] - c[i - 1]; up[i] = Math.max(d, 0); dn[i] = Math.max(-d, 0); }
  const u = wilder(up, n), d = wilder(dn, n), out = new Float64Array(c.length);
  for (let i = 0; i < c.length; i++) out[i] = d[i] === 0 ? (u[i] === 0 ? 50 : 100) : 100 - 100 / (1 + u[i] / d[i]);
  return out;
}

export function addIndicators(b) {
  const n = b.c.length, { o, h, l, c, v, t } = b;
  const sess = sessions(t);
  const tr = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    tr[i] = i === 0 ? h[i] - l[i] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
  }
  const vw = new Float64Array(n);
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    if (i === 0 || sess[i] !== sess[i - 1]) { num = 0; den = 0; }
    const tp = (h[i] + l[i] + c[i]) / 3, vol = v[i] > 0 ? v[i] : 1;
    num += tp * vol; den += vol; vw[i] = num / den;
  }
  const e12 = ema(c, 12), e26 = ema(c, 26), macd = new Float64Array(n);
  for (let i = 0; i < n; i++) macd[i] = e12[i] - e26[i];
  const macdSig = ema(macd, 9), macdHist = new Float64Array(n);
  for (let i = 0; i < n; i++) macdHist[i] = macd[i] - macdSig[i];
  const bbMid = rolling(c, 20, mean), bbSd = rolling(c, 20, std);
  const bbUp = new Float64Array(n), bbLo = new Float64Array(n), bbWidth = new Float64Array(n);
  for (let i = 0; i < n; i++) { bbUp[i] = bbMid[i] + 2 * bbSd[i]; bbLo[i] = bbMid[i] - 2 * bbSd[i]; bbWidth[i] = (bbUp[i] - bbLo[i]) / bbMid[i]; }
  return {
    ...b, n, sess, ema9: ema(c, 9), ema21: ema(c, 21), ema50: ema(c, 50), vwap: vw, rsi: rsi(c, 14),
    macd, macdSig, macdHist, bbMid, bbUp, bbLo, bbWidth, atr: wilder(tr, 14), volSma: rolling(Float64Array.from(v), 20, mean),
  };
}
