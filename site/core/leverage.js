// Hebel-Check für Knock-outs/Turbos. Herleitung (Barriere = Basispreis, ohne Aufgeld,
// Bezugsverhältnis 1): Long-Wert W = S−K, Hebel L = S/(S−K)  =>  Abstand zum KO = 1/L.
// Schein ändert sich um ca. L × Kursbewegung %. Spread des Scheins wird abgezogen.
// Für klassische Optionsscheine (Laufzeit, Omega, Zeitwert) gilt diese Rechnung NICHT.

export function check(direction, entry, stop, target, atr, leverages = [5, 10, 15, 20], spreadPct = 1, noiseAtr = 0.5) {
  const mt = ((target - entry) / entry) * direction, ms = ((stop - entry) / entry) * direction;
  return leverages.map((L) => {
    const ko = direction > 0 ? entry * (1 - 1 / L) : entry * (1 + 1 / L);
    const ok = (stop - ko) * direction >= noiseAtr * atr;
    return {
      leverage: L, ko, koDistPct: 100 / L,
      atTarget: 100 * L * mt - spreadPct,
      atStop: Math.max(-100, 100 * L * ms - spreadPct),
      ok, note: ok ? 'KO hinter dem Stop' : 'KO zu nah – Stop wirkungslos',
    };
  });
}

/** Höchster Hebel ≤ maxLev, bei dem der KO noch hinter dem Stop liegt. */
export function bestLeverage(rows, maxLev = 20) {
  const ok = rows.filter((r) => r.ok && r.leverage <= maxLev);
  return ok.length ? ok[ok.length - 1] : null;
}
