// „Einen Schritt weiter denken“ (Konter-Modus) – ohne KI, rein aus Kursen ableitbar und backtestbar.
// Grundidee: Bekannte Daytrading-Muster sieht jeder. Viele steigen ein, ihre Stops liegen hinter der Signal-Kerze.
// Gehandelt wird nicht das offensichtliche Signal, sondern die REAKTION der Masse darauf:
//
//  1) Falle:        Muster sagt Richtung d, aber innerhalb von 1–6 Kerzen schließt der Kurs jenseits des
//                   gegenüberliegenden Endes der Signal-Kerze, ohne vorher nennenswert in d gelaufen zu sein.
//                   -> Die Einsteiger liegen falsch, ihre Stop-Verkäufe treiben den Kurs weiter -> Trade GEGEN d.
//                   Stop hinter dem Extrem seit dem Signal (+0,1 ATR), Ziel 2 × Risiko.
//  2) Übertreibung: Nach dem Muster läuft der Kurs in ≤ 3 Kerzen ≥ 2 ATR in d und der RSI ist extrem (> 75 / < 25).
//                   -> Die erwartete Bewegung ist schon passiert, alle sind drin, Gewinnmitnahmen folgen -> Trade GEGEN d.
//                   Stop hinter dem Extrem (+0,25 ATR), Ziel 1,5 × Risiko.
//  3) Zweite Welle: Nach dem Muster läuft der Kurs ≥ 1 ATR in d (erste Welle), setzt bis nahe ans Signal-Niveau
//                   zurück (die Schnellen nehmen Gewinne mit), ohne es zu brechen, und dreht wieder in d.
//                   -> Einstieg erst jetzt, mit d. Stop unter dem Rücksetzer (−0,1 ATR), Ziel 2 × Risiko.
import { makeSim, stats, walk } from './calibration.js';
import { PATTERN_NAMES, PATTERN_INFO } from './patterns.js';

export const KONTER_TYPES = { falle: 'Falle (gegen das Muster)', uebertreibung: 'Übertreibung (gegen das Muster)', welle: 'Zweite Welle (mit dem Muster, später)' };

/** Für jede Kerze: Konter-Signal (nur Daten bis einschließlich dieser Kerze). */
export function konterSignals(built) {
  const { ind, pats } = built, { n, o, h, l, c, atr, rsi, sess } = ind;
  const dir = new Int8Array(n), type = new Array(n).fill(null), stop = new Float64Array(n), target = new Float64Array(n), src = new Array(n).fill(null);
  const patDir = new Int8Array(n), patName = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    let s = 0, nm = null;
    for (const p of PATTERN_NAMES) if (pats[p][i]) { s += pats[p][i]; nm = nm || p; }
    patDir[i] = Math.sign(s); patName[i] = nm;
  }
  for (let t = 1; t < n; t++) {
    const a = atr[t]; if (!(a > 0)) continue;
    for (let i = t - 1; i >= Math.max(0, t - 12); i--) {
      if (sess[i] !== sess[t]) break;
      const d = patDir[i]; if (!d) continue;
      let hi = -Infinity, lo = Infinity, peak = null;
      for (let u = i + 1; u <= t; u++) { if (h[u] > hi) hi = h[u]; if (l[u] < lo) lo = l[u]; }
      const fav = d > 0 ? hi - c[i] : c[i] - lo; // wie weit lief es in Muster-Richtung
      const age = t - i;
      // 1) Falle
      const oppEnd = d > 0 ? l[i] : h[i];
      const beyond = (x) => (d > 0 ? x < oppEnd - 0.05 * a : x > oppEnd + 0.05 * a);
      if (age <= 6 && fav < 0.75 * a && beyond(c[t]) && !beyond(c[t - 1])) {
        const ext = d > 0 ? Math.max(h[i], hi) : Math.min(l[i], lo);
        const st = ext + d * 0.1 * a, risk = Math.abs(st - c[t]);
        if (risk > 0) { dir[t] = -d; type[t] = 'falle'; stop[t] = st; target[t] = c[t] - d * 2 * risk; src[t] = patName[i]; }
        break;
      }
      // 2) Übertreibung
      if (age <= 3 && (c[t] - c[i]) * d >= 2 * a && (d > 0 ? rsi[t] > 75 : rsi[t] < 25)) {
        const ext = d > 0 ? hi : lo, st = ext + d * 0.25 * a, risk = Math.abs(st - c[t]);
        if (risk > 0) { dir[t] = -d; type[t] = 'uebertreibung'; stop[t] = st; target[t] = c[t] - d * 1.5 * risk; src[t] = patName[i]; }
        break;
      }
      // 3) Zweite Welle
      if (age >= 3 && fav >= a) {
        let pk = i + 1; for (let u = i + 1; u < t; u++) if ((d > 0 ? h[u] > h[pk] : l[u] < l[pk])) pk = u;
        let pb = d > 0 ? Infinity : -Infinity; for (let u = pk + 1; u < t; u++) pb = d > 0 ? Math.min(pb, l[u]) : Math.max(pb, h[u]);
        const level = c[i];
        const near = isFinite(pb) && Math.abs(pb - level) <= 0.4 * a && (d > 0 ? pb > l[i] - 0.3 * a : pb < h[i] + 0.3 * a);
        const turn = d > 0 ? c[t] > o[t] && c[t] > h[t - 1] : c[t] < o[t] && c[t] < l[t - 1];
        if (pk < t - 1 && near && turn) {
          const st = pb - d * 0.1 * a, risk = Math.abs(c[t] - st);
          if (risk > 0) { dir[t] = d; type[t] = 'welle'; stop[t] = st; target[t] = c[t] + d * 2 * risk; src[t] = patName[i]; }
        }
        break;
      }
      break; // nur das jüngste Muster betrachten
    }
  }
  return { dir, type, stop, target, src };
}

/** Backtest der Konter-Signale (gleiche vorsichtige Regeln + Kosten wie überall). */
export function calibrateKonter(built, cfg = {}, ks = konterSignals(built)) {
  const { ind, plans } = built, n = ind.n, warm = cfg.warmupBars || 60;
  const cp = { ls: Float64Array.from(plans.ls), lt: Float64Array.from(plans.lt), ss: Float64Array.from(plans.ss), st: Float64Array.from(plans.st) };
  for (let t = 0; t < n; t++) if (ks.dir[t]) {
    if (ks.dir[t] > 0) { cp.ls[t] = ks.stop[t]; cp.lt[t] = ks.target[t]; } else { cp.ss[t] = ks.stop[t]; cp.st[t] = ks.target[t]; }
  }
  const sim = makeSim({ ind, plans: cp }, cfg);
  const all = stats(walk(n, warm, sim, (t) => ks.dir[t]));
  const byType = {};
  for (const k of Object.keys(KONTER_TYPES)) byType[k] = stats(walk(n, warm, sim, (t) => (ks.type[t] === k ? ks.dir[t] : 0)));
  return { all, byType };
}

/** Aktuelles Konter-Signal (letzte oder vorletzte Kerze). */
export function konterNow(built, ks = konterSignals(built)) {
  const n = built.ind.n;
  for (const t of [n - 1, n - 2]) if (t > 0 && ks.dir[t]) {
    const e = built.ind.c[n - 1], risk = Math.abs(e - ks.stop[t]), rr = risk > 0 ? Math.abs(ks.target[t] - e) / risk : 0;
    return { dir: ks.dir[t], type: ks.type[t], label: KONTER_TYPES[ks.type[t]], src: ks.src[t], srcLabel: PATTERN_INFO[ks.src[t]]?.[1] || ks.src[t],
      stop: ks.stop[t], target: ks.target[t], rr, stopPct: (risk / e) * 100, barsAgo: n - 1 - t };
  }
  return null;
}
