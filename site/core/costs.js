// Kosten & Schein-Rechner (reine Mathematik, keine Annahmen über Anbieter außer den Eingaben).
//
// Herleitung Kosten (je Trade, Kauf + Verkauf):
//   Kosten in % des Einsatzes  K = Spread% + 2·Gebühr / Einsatz · 100
//   Risiko bis Stop in % des Einsatzes  Rk = Hebel · |Einstieg − Stop| / Einstieg · 100
//   Gewinn bis Ziel in % des Einsatzes  Gw = Hebel · |Ziel − Einstieg| / Einstieg · 100
//   Kosten in R = K / Rk
//   Erwartungswert = p·Gw − (1−p)·Rk − K = 0  =>  nötige Trefferquote p* = (Rk + K) / (Gw + Rk)
import { G, Y, R } from './colors.js';

export const COST_GREEN_R = 0.15, COST_YELLOW_R = 0.3;

export function costs({ amount, spreadPct = 1, feeEur = 1, leverage = 10, entry, stop, target }) {
  const L = +leverage || 1;
  const feePct = amount > 0 ? (200 * feeEur) / amount : Infinity;
  const totalPct = spreadPct + feePct;
  const totalEur = (amount * spreadPct) / 100 + 2 * feeEur;
  const riskPct = (L * Math.abs(entry - stop) / entry) * 100;
  const gainPct = target != null ? (L * Math.abs(target - entry) / entry) * 100 : null;
  const costR = riskPct > 0 ? totalPct / riskPct : Infinity;
  const needHit = gainPct != null && gainPct + riskPct > 0 ? (riskPct + totalPct) / (gainPct + riskPct) : null;
  const room = COST_GREEN_R * riskPct - spreadPct; // so viel % darf die Gebühr höchstens ausmachen
  const minAmount = room > 0 ? (200 * feeEur) / room : Infinity;
  const color = costR <= COST_GREEN_R ? G : costR <= COST_YELLOW_R ? Y : R;
  return { feePct, totalPct, totalEur, riskPct, gainPct, costR, needHit, minAmount, breakEvenMovePct: totalPct / L, color };
}

/**
 * Fairer Preis eines Knock-out-Scheins (Turbo/Mini-Future, ohne Aufgeld/Finanzierung):
 *   Long:  Basispreis B = S·(1 − 1/L), innerer Wert = (S − B) · Bezugsverhältnis
 *   Short: Basispreis B = S·(1 + 1/L), innerer Wert = (B − S) · Bezugsverhältnis
 *   Hebel = S / |S − B|  (daraus folgt B oben). Umrechnung in € mit usdPerEur (EUR/USD-Kurs).
 * Ein echter Schein kostet etwas mehr (Aufgeld, Finanzierungskosten), KO-Schwelle kann leicht vom Basispreis abweichen.
 */
export function warrant({ side, price, leverage, ratio = 0.1, usdPerEur = null, spreadPct = 1 }) {
  const D = side === 'long' ? 1 : -1, L = +leverage;
  const basis = D > 0 ? price * (1 - 1 / L) : price * (1 + 1 / L);
  const fairUsd = Math.abs(price - basis) * ratio;
  const fx = usdPerEur > 0 ? usdPerEur : null;
  const fair = fx ? fairUsd / fx : fairUsd;
  const ask = fair * (1 + spreadPct / 200), bid = fair * (1 - spreadPct / 200);
  return { basis, ko: basis, fair, ask, bid, maxAsk: fair * (1 + spreadPct / 100), currency: fx ? '€' : '$', ratio, perDollar: fx ? ratio / fx : ratio };
}

/** Bezugsverhältnis wählen, bei dem der Schein grob 0,5–10 € kostet (wie bei den meisten Emittenten). */
export function pickRatio(price, leverage) {
  for (const r of [1, 0.1, 0.01, 0.001]) { const v = (price / leverage) * r; if (v <= 10) return r; }
  return 0.001;
}

/** Tabelle: Kosten in R und nötige Trefferquote für Spread × Risiko-Betrag (gleiche Herleitung wie oben). */
export function costMatrix({ spreads = [0.25, 0.5, 1, 2, 3], amounts = [100, 250, 500, 1000, 2500], leverage = 10, stopPct = 0.6, crv = 1.5, feeEur = 1 }) {
  return spreads.map((sp) => ({ spread: sp, cells: amounts.map((a) => {
    const e = 100, st = e * (1 - stopPct / 100), tg = e * (1 + (stopPct * crv) / 100);
    return { amount: a, ...costs({ amount: a, spreadPct: sp, feeEur, leverage, entry: e, stop: st, target: tg }) };
  }) }));
}
