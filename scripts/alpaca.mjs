// Alpaca Market Data (kostenloses Konto): US-Aktien, viele Symbole pro Anfrage, 200 Anfragen/min.
// Gratis: vollständige Marktdaten (SIP) mit 15 min Verzögerung + Echtzeit nur von der Börse IEX.
// -> Historie bis vor 16 min aus SIP (volles Volumen), die letzten Minuten aus IEX angehängt.
// Schlüssel als GitHub-Secrets: ALPACA_KEY_ID, ALPACA_SECRET_KEY
const BASE = 'https://data.alpaca.markets/v2/stocks/bars';
const KEY = process.env.ALPACA_KEY_ID, SECRET = process.env.ALPACA_SECRET_KEY;
export const enabled = !!(KEY && SECRET);
export const astats = { requests: 0, errors: 0, lastError: '', sipOk: null };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TF = { '5m': '5Min', '1d': '1Day' };

const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false });
function regular(ms) { // nur reguläre Handelszeit 9:30–16:00 New York
  const p = nyFmt.formatToParts(new Date(ms));
  const m = (+p.find((x) => x.type === 'hour').value % 24) * 60 + +p.find((x) => x.type === 'minute').value;
  return m >= 570 && m < 960;
}

async function get(params) {
  const url = `${BASE}?${new URLSearchParams(params)}`;
  for (let a = 0; a < 4; a++) {
    astats.requests++;
    try {
      const r = await fetch(url, { headers: { 'APCA-API-KEY-ID': KEY, 'APCA-API-SECRET-KEY': SECRET }, signal: AbortSignal.timeout(30000) });
      if (r.status === 429) { await sleep(3000 * (a + 1)); continue; }
      const txt = await r.text();
      if (!r.ok) throw Object.assign(new Error(`Alpaca HTTP ${r.status}: ${txt.slice(0, 160)}`), { status: r.status });
      return JSON.parse(txt);
    } catch (e) {
      if (e.status && e.status < 500) throw e;
      if (a === 3) throw e;
      await sleep(1000 * (a + 1));
    }
  }
  throw new Error('Alpaca: zu viele Anfragen');
}

async function fetchFeed(symbols, tf, startIso, endIso, feed) {
  const out = {};
  let token = null;
  do {
    const js = await get({ symbols: symbols.join(','), timeframe: tf, start: startIso, ...(endIso ? { end: endIso } : {}),
      limit: '10000', feed, adjustment: 'split', sort: 'asc', ...(token ? { page_token: token } : {}) });
    for (const [s, arr] of Object.entries(js.bars || {})) (out[s] ||= []).push(...arr);
    token = js.next_page_token;
  } while (token);
  return out;
}

const toBars = (arr, intraday) => {
  const b = { t: [], o: [], h: [], l: [], c: [], v: [] };
  for (const x of arr || []) {
    const t = Date.parse(x.t);
    if (intraday && !regular(t)) continue;
    b.t.push(t); b.o.push(x.o); b.h.push(x.h); b.l.push(x.l); b.c.push(x.c); b.v.push(x.v);
  }
  return b;
};

/** Kerzen für viele Symbole: { SYM: bars }. interval '5m' | '1d', days = Kalendertage zurück. */
export async function barsMany(symbols, interval, days) {
  const tf = TF[interval];
  const start = new Date(Date.now() - days * 864e5).toISOString();
  const sipEnd = new Date(Date.now() - 16 * 60e3).toISOString();
  const res = {};
  // Alpaca schreibt Aktienklassen mit Punkt (BRK.B), Yahoo/Wikipedia mit Bindestrich (BRK-B)
  const toA = (x) => x.replace('-', '.'), fromA = new Map(symbols.map((x) => [toA(x), x]));
  const all = symbols.map(toA);
  for (let i = 0; i < all.length; i += 50) {
    let chunk = all.slice(i, i + 50);
    for (let tries = 0; tries < 5; tries++) { // ungültige Symbole aus dem Paket entfernen statt alles zu verwerfen
      try { await fetchChunk(chunk); break; } catch (e) {
        const bad = /invalid symbol: ([A-Z0-9.\-]+)/i.exec(e.message || '')?.[1];
        if (e.status === 400 && bad && chunk.includes(bad)) { console.log(`Alpaca: Symbol ${bad} unbekannt – übersprungen`); chunk = chunk.filter((x) => x !== bad); continue; }
        throw e;
      }
    }
  }
  return res;
  async function fetchChunk(chunk) {
    let sip = null;
    if (astats.sipOk !== false) {
      try { sip = await fetchFeed(chunk, tf, start, sipEnd, 'sip'); astats.sipOk = true; }
      catch (e) { if (e.status === 403 || e.status === 422) { astats.sipOk = false; console.log('Alpaca: SIP nicht verfügbar, nutze nur IEX'); } else throw e; }
    }
    const iex = await fetchFeed(chunk, tf, sip ? sipEnd : start, null, 'iex');
    for (const s of chunk) {
      const a = toBars(sip?.[s], interval !== '1d'), b = toBars(iex[s], interval !== '1d');
      const last = a.t.length ? a.t[a.t.length - 1] : -Infinity;
      for (let k = 0; k < b.t.length; k++) if (b.t[k] > last) for (const f of ['t', 'o', 'h', 'l', 'c', 'v']) a[f].push(b[f][k]);
      res[fromA.get(s) || s] = a;
    }
  }
}

/** Letzter Handelspreis (Echtzeit, Börse IEX) – für den Trade-Wächter. */
export async function latestPrice(sym) {
  const as = sym.replace('-', '.');
  const url = `https://data.alpaca.markets/v2/stocks/trades/latest?symbols=${encodeURIComponent(as)}&feed=iex`;
  const r = await fetch(url, { headers: { 'APCA-API-KEY-ID': KEY, 'APCA-API-SECRET-KEY': SECRET }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Alpaca HTTP ${r.status}`);
  const js = await r.json();
  const tr = js.trades?.[as];
  return tr ? { p: tr.p, t: Date.parse(tr.t) } : null;
}

/** Nachrichten (Alpaca/Benzinga) für Symbole im Zeitraum. -> [{t, headline, symbols, source}] */
export async function news(symbols, startIso, endIso = null, maxPages = 400) {
  const out = []; let token = null, pages = 0;
  do {
    const params = new URLSearchParams({ ...(symbols.length ? { symbols: symbols.map((x) => x.replace('-', '.')).join(',') } : {}), start: startIso, limit: '50', sort: 'asc', ...(endIso ? { end: endIso } : {}), ...(token ? { page_token: token } : {}) });
    let js = null;
    for (let a = 0; a < 4; a++) {
      astats.requests++;
      const r = await fetch(`https://data.alpaca.markets/v1beta1/news?${params}`, { headers: { 'APCA-API-KEY-ID': KEY, 'APCA-API-SECRET-KEY': SECRET }, signal: AbortSignal.timeout(30000) });
      if (r.status === 429) { await sleep(3000 * (a + 1)); continue; }
      const txt = await r.text();
      if (!r.ok) throw Object.assign(new Error(`Alpaca News HTTP ${r.status}: ${txt.slice(0, 160)}`), { status: r.status });
      js = JSON.parse(txt); break;
    }
    if (!js) throw new Error('Alpaca News: zu viele Anfragen');
    for (const x of js.news || []) out.push({ t: Date.parse(x.created_at), headline: x.headline, symbols: (x.symbols || []).map((s) => s.replace('.', '-')), source: x.source });
    token = js.next_page_token; pages++;
  } while (token && pages < maxPages);
  return out;
}
