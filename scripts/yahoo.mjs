// Kursdaten für den Scanner (läuft auf GitHub Actions, nicht im Browser): Yahoo-Chart-Schnittstelle.
// Inoffiziell – kann sich ändern oder drosseln (HTTP 429). Fehler werden pro Aktie übersprungen.
let fetchImpl = (...a) => fetch(...a);
export const setFetch = (f) => { fetchImpl = f; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function chart(sym, interval, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=${interval}&range=${range}&includePrePost=false`;
  let lastErr;
  for (let a = 0; a < 4; a++) {
    try {
      const r = await fetchImpl(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36' } });
      if (r.status === 429 || r.status >= 500) { lastErr = new Error('HTTP ' + r.status); await sleep(1500 * 2 ** a); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const js = await r.json();
      const res = js?.chart?.result?.[0];
      if (!res) throw new Error(js?.chart?.error?.description || 'keine Daten');
      const q = res.indicators?.quote?.[0] || {}, ts = res.timestamp || [];
      const b = { t: [], o: [], h: [], l: [], c: [], v: [] };
      for (let i = 0; i < ts.length; i++) {
        if ([q.open?.[i], q.high?.[i], q.low?.[i], q.close?.[i]].some((x) => x == null)) continue;
        b.t.push(ts[i] * 1000); b.o.push(q.open[i]); b.h.push(q.high[i]); b.l.push(q.low[i]); b.c.push(q.close[i]); b.v.push(q.volume?.[i] || 0);
      }
      const m = res.meta || {};
      return { bars: b, meta: { name: m.longName || m.shortName || '', currency: m.currency, tz: m.exchangeTimezoneName,
        regularEnd: m.currentTradingPeriod?.regular?.end * 1000, regularStart: m.currentTradingPeriod?.regular?.start * 1000 } };
    } catch (e) { lastErr = e; await sleep(500 * (a + 1)); }
  }
  throw lastErr;
}

export async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; try { out[k] = await fn(items[k], k); } catch (e) { out[k] = { error: String(e.message || e) }; } }
  }));
  return out;
}
