// Kursdaten für den Scanner (läuft auf GitHub Actions, nicht im Browser).
// Bevorzugt Alpaca (wenn Schlüssel als Secrets hinterlegt), sonst Yahoo-Chart-Schnittstelle.
import * as alp from './alpaca.mjs';
export const source = alp.enabled ? 'alpaca' : 'yahoo';
const rangeDays = (r) => { const n = parseInt(r, 10) || 5; return r.endsWith('y') ? 370 * n : Math.ceil(n * 1.45) + 3; };
const cache = new Map();
/** Alpaca: viele Symbole auf einmal laden (spart Anfragen). Ohne Alpaca: nichts tun. */
export async function prefetch(symbols, interval, range) {
  if (!alp.enabled) return;
  const us = [...new Set(symbols.filter((s) => !s.includes('.')))];
  const r = await alp.barsMany(us, interval, rangeDays(range));
  const t = Date.now();
  for (const [s, b] of Object.entries(r)) cache.set(`${s}|${interval}|${range}`, { t, v: { bars: b, meta: { name: '' } } });
}
// Inoffiziell – kann sich ändern oder drosseln. Jede Anfrage hat ein Zeitlimit; Fehler werden je Aktie übersprungen.
let fetchImpl = (...a) => fetch(...a);
export const setFetch = (f) => { fetchImpl = f; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
const TIMEOUT = 15000;

export const stats = { ok: 0, fail: 0, http: {}, lastError: '' };

// Yahoo verlangt teils ein Cookie + "crumb". Einmal holen, bei Fehlschlag ohne weitermachen.
let session = null;
async function getSession() {
  if (session) return session;
  session = { cookie: '', crumb: '' };
  try {
    const r = await fetchImpl('https://fc.yahoo.com/', { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) });
    const set = r.headers.getSetCookie?.() || [r.headers.get('set-cookie')].filter(Boolean);
    session.cookie = set.map((c) => c.split(';')[0]).join('; ');
    if (session.cookie) {
      const c = await fetchImpl('https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, Cookie: session.cookie }, signal: AbortSignal.timeout(TIMEOUT) });
      if (c.ok) session.crumb = (await c.text()).trim();
    }
  } catch {}
  console.log(`Yahoo-Sitzung: Cookie ${session.cookie ? 'ja' : 'nein'}, Crumb ${session.crumb ? 'ja' : 'nein'}`);
  return session;
}

export async function chart(sym, interval, range) {
  const ck = cache.get(`${sym}|${interval}|${range}`);
  if (ck && Date.now() - ck.t < 120e3) { if (ck.v.bars.t.length) { stats.ok++; return ck.v; } stats.fail++; throw new Error('keine Daten'); }
  if (alp.enabled) {
    if (sym.includes('.')) { stats.fail++; throw new Error('nicht-US-Aktie: über Alpaca nicht verfügbar'); }
    try {
      const b = (await alp.barsMany([sym], interval, rangeDays(range)))[sym];
      if (!b || !b.t.length) throw new Error('keine Daten (Alpaca)');
      stats.ok++; return { bars: b, meta: { name: '' } };
    } catch (e) { stats.fail++; stats.lastError = `${sym}: ${e.message}`; throw e; }
  }
  const s = await getSession();
  const host = Math.random() < 0.5 ? 'query1' : 'query2';
  const url = `https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=${interval}&range=${range}&includePrePost=false${s.crumb ? '&crumb=' + encodeURIComponent(s.crumb) : ''}`;
  let lastErr;
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...(s.cookie ? { Cookie: s.cookie } : {}) }, signal: AbortSignal.timeout(TIMEOUT) });
      if (r.status === 429 || r.status >= 500) { stats.http[r.status] = (stats.http[r.status] || 0) + 1; lastErr = new Error('HTTP ' + r.status); await sleep(1000 * 2 ** a + Math.random() * 500); continue; }
      if (!r.ok) { stats.http[r.status] = (stats.http[r.status] || 0) + 1; throw new Error('HTTP ' + r.status); }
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
      stats.ok++;
      return { bars: b, meta: { name: m.longName || m.shortName || '', currency: m.currency, tz: m.exchangeTimezoneName } };
    } catch (e) {
      lastErr = e.name === 'TimeoutError' || e.name === 'AbortError' ? new Error('Zeitüberschreitung') : e;
      if (/HTTP 4(0[0-9]|1[0-9])/.test(lastErr.message)) break; // 404 usw.: kein erneuter Versuch
      await sleep(400 * (a + 1));
    }
  }
  stats.fail++; stats.lastError = `${sym}: ${lastErr?.message}`;
  throw lastErr;
}

/** Parallel abarbeiten. stopIf(stats) kann den Lauf abbrechen (z. B. wenn Yahoo alles blockiert). */
export async function pool(items, n, fn, { stopIf, progress } = {}) {
  const out = new Array(items.length);
  let i = 0, done = 0, stopped = false;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length && !stopped) {
      const k = i++;
      try { out[k] = await fn(items[k], k); } catch (e) { out[k] = { error: String(e.message || e) }; }
      done++;
      if (progress && done % 50 === 0) progress(done, items.length);
      if (stopIf && stopIf(done)) stopped = true;
    }
  }));
  return { results: out, stopped };
}
