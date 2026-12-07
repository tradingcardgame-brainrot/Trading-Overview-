// Laufende Trades nachsteuern (gleiche Regel in App, Telegram-Wächter und Backtest):
//  1) Hat der Kurs mindestens +1 R erreicht -> Stop auf Einstieg (Break-even).
//  2) Ab +1,5 R läuft der Stop mit: bester Kurs seit Einstieg − 1 ATR (Long) bzw. + 1 ATR (Short).
//  Der Stop wird nur in Gewinnrichtung verschoben, nie zurück.
export const MANAGE = { beAtR: 1, trailAtR: 1.5, trailAtr: 1 };

export function manageStop({ side, entry, stop0, stop, best }, atr, o = MANAGE) {
  const D = side === 'long' ? 1 : -1, risk = Math.abs(entry - stop0);
  if (!(risk > 0)) return { stop, why: null, favR: 0 };
  const favR = ((best - entry) * D) / risk;
  let s = stop, why = null;
  if (favR >= o.beAtR && (entry - s) * D > 0) { s = entry; why = 'breakeven'; }
  if (favR >= o.trailAtR && atr > 0) {
    const tr = best - D * o.trailAtr * atr;
    if ((tr - s) * D > 1e-9) { s = tr; why = 'trail'; }
  }
  return { stop: s, why, favR };
}

/** Kurs, ab dem der nächste Schritt greift (für Anzeige). */
export function nextStep({ side, entry, stop0, stop }) {
  const D = side === 'long' ? 1 : -1, risk = Math.abs(entry - stop0);
  if ((entry - stop) * D > 0) return { at: entry + D * MANAGE.beAtR * risk, what: 'Stop auf Einstieg' };
  return { at: entry + D * MANAGE.trailAtR * risk, what: 'Stop läuft mit' };
}
