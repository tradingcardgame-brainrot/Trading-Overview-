// Quartalszahlen-Kalender von Finnhub (optional). Braucht das GitHub-Secret FINNHUB_KEY
// (derselbe kostenlose Schlüssel wie in der App). Ohne Schlüssel: kein Filter, kein Fehler.
const KEY = process.env.FINNHUB_KEY;
export const enabled = !!KEY;

export async function earningsCalendar(days = 5, log = console.log) {
  if (!KEY) return null;
  const from = new Date().toISOString().slice(0, 10), to = new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
  try {
    const r = await fetch(`https://finnhub.io/api/v1/calendar/earnings?from=${from}&to=${to}&token=${KEY}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) { log(`Quartalszahlen-Kalender: HTTP ${r.status} (${(await r.text()).slice(0, 100)})`); return null; }
    const js = await r.json();
    const list = (js.earningsCalendar || []).map((x) => ({ symbol: x.symbol, date: x.date, hour: x.hour || '' }));
    log(`Quartalszahlen-Kalender: ${list.length} Termine ${from} bis ${to}`);
    return list;
  } catch (e) { log('Quartalszahlen-Kalender nicht abrufbar: ' + e.message); return null; }
}
