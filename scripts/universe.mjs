// Aktien-Universum für den Scanner (~600): S&P 500 + Nasdaq-100 + DAX + MDAX + eigene Zusatzwerte.
// Listen werden wöchentlich aus öffentlichen Quellen geladen; fällt das aus, gilt die eingebaute Basisliste.
import fs from 'node:fs';

const SEED_US = `AAPL MSFT NVDA AMZN GOOGL META TSLA AVGO BRK-B JPM V MA UNH XOM LLY JNJ PG HD COST ABBV MRK PEP KO WMT BAC CVX
ORCL CRM AMD NFLX ADBE TMO ACN MCD CSCO ABT LIN DHR WFC DIS INTC QCOM TXN VZ CMCSA PM NKE INTU IBM AMAT NOW UNP CAT GE HON
AMGN SPGI LOW GS MS BKNG ISRG SBUX PLD BLK DE MDT AXP SYK ADI LRCX MU GILD TJX MDLZ ADP REGN VRTX PANW SNPS CDNS KLAC MRVL
ABNB UBER PYPL SHOP PLTR COIN MSTR SMCI ARM CRWD DDOG SNOW NET ZS TEAM MELI ASML TSM BABA PDD JD NIO RIVN LCID F GM BA LMT
RTX NOC GD DAL UAL AAL CCL RCL MAR HLT CVS CI ELV HUM PFE BMY MRNA ZM ROKU XYZ HOOD SOFI AFRM DKNG RBLX U SNAP PINS EBAY WBD`;
const SEED_DE = `ADS AIR ALV BAS BAYN BEI BMW BNR CBK CON DB1 DBK DHL DTE DTG ENR EOAN FRE FME G1A HEI HEN3 HNR1 IFX MBG MRK MTX MUV2
P911 PAH3 QIA RHM RWE SAP SHL SIE SRT3 SY1 VNA VOW3 ZAL`;

function tableTickers(html, header = /ticker|symbol/i) {
  const out = [];
  for (const tbl of html.split(/<table/i).slice(1)) {
    const rows = tbl.split(/<tr/i).slice(1).map((r) => r.split(/<t[hd][^>]*>/i).slice(1).map((c) => c.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').trim()));
    if (!rows.length) continue;
    const col = rows[0].findIndex((h) => header.test(h));
    if (col < 0) continue;
    for (const r of rows.slice(1)) if (r[col] && /^[A-Z0-9.\-]{1,12}$/.test(r[col])) out.push({ s: r[col], n: r.find((c, i) => i !== col && c.length > 2) || '' });
    if (out.length > 20) return out;
  }
  return out;
}

async function get(url) { const r = await fetch(url, { headers: { 'User-Agent': 'trade-radar (GitHub Actions)' }, signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error(url + ' ' + r.status); return r.text(); }

export async function refreshUniverse(path, settings, maxAgeDays = 7) {
  let old = null;
  try {
    old = JSON.parse(fs.readFileSync(path, 'utf8'));
    const want = (settings.universe_sources || []).join(',');
    if (old.list?.length > 100 && old.full && old.sources === want && Date.now() - old.created < maxAgeDays * 864e5) return old.list;
  } catch {}
  const map = new Map();
  const add = (s, n, src) => { s = s.trim().toUpperCase(); if (s && !map.has(s)) map.set(s, { s, n: n || '', src }); };
  const src = settings.universe_sources || ['sp500', 'nasdaq100'];
  const tasks = {
    sp500: async () => {
      const csv = await get('https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv');
      for (const line of csv.split('\n').slice(1)) { const [s, n] = line.split(','); if (s) add(s.replace('.', '-'), n?.replace(/"/g, ''), 'S&P 500'); }
    },
    nasdaq100: async () => { for (const x of tableTickers(await get('https://en.wikipedia.org/wiki/Nasdaq-100'))) add(x.s.replace('.', '-'), x.n, 'Nasdaq-100'); },
    dax: async () => { for (const x of tableTickers(await get('https://en.wikipedia.org/wiki/DAX'))) add(x.s.includes('.') ? x.s : x.s + '.DE', x.n, 'DAX'); },
    mdax: async () => { for (const x of tableTickers(await get('https://en.wikipedia.org/wiki/MDAX'))) add(x.s.includes('.') ? x.s : x.s + '.DE', x.n, 'MDAX'); },
  };
  let okCount = 0;
  for (const k of src) { try { await tasks[k]?.(); okCount++; console.log(`Universum ${k}: ok (${map.size})`); } catch (e) { console.log(`Universum ${k} fehlgeschlagen: ${e.message}`); } }
  // Wenn Online-Listen ausfallen, alte vollständige Liste weiterverwenden
  const de = src.includes('dax') || src.includes('mdax');
  if (!okCount && old?.list?.length > map.size) for (const x of old.list) if (!map.has(x.s) && (de || !x.s.includes('.'))) map.set(x.s, x);
  for (const s of SEED_US.split(/\s+/)) add(s, '', 'Basisliste');
  if (de) for (const s of SEED_DE.split(/\s+/)) add(s + '.DE', '', 'Basisliste');
  for (const s of settings.extra_symbols || []) add(s, '', 'eigene');
  const list = [...map.values()];
  fs.writeFileSync(path, JSON.stringify({ created: Date.now(), full: okCount === src.length, sources: src.join(','), list }));
  return list;
}
