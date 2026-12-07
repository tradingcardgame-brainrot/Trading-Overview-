// Quartalszahlen-Termine (Finnhub /calendar/earnings). Datum = US-Handelstag (New York).
// hour: 'bmo' = vor Börsenstart, 'amc' = nach Börsenschluss, '' = unbekannt.
const nyDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms)); // YYYY-MM-DD

export function earningsInfo(sym, list, now = Date.now()) {
  if (!list || !sym) return null;
  const today = nyDate(now);
  const rows = list.filter((x) => x.symbol === sym && x.date >= today).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!rows.length) return null;
  const e = rows[0];
  const days = Math.round((Date.parse(e.date) - Date.parse(today)) / 864e5);
  const when = e.hour === 'bmo' ? 'vor Börsenstart' : e.hour === 'amc' ? 'nach Börsenschluss' : 'Uhrzeit unbekannt';
  // Risiko für einen Daytrade: heute (egal wann) = hoch; nächster Kalendertag = Übernacht-Risiko
  const risk = days === 0 ? 'hoch' : days === 1 || (days <= 3 && new Date(now).getUTCDay() === 5) ? 'morgen' : 'gering';
  const label = days === 0 ? `Quartalszahlen HEUTE (${when})` : `Quartalszahlen am ${e.date.slice(8, 10)}.${e.date.slice(5, 7)}. (${when})`;
  return { date: e.date, hour: e.hour || '', days, risk, label };
}
export { nyDate };
