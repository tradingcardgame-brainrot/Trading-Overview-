// Fundamentaldaten direkt aus den offiziellen Jahresabschlüssen (SEC EDGAR, XBRL "companyfacts").
// Kostenlos, ohne Schlüssel. Nur US-Unternehmen. Ergebnis: site/data/fundamentals/TICKER.json
// Dateien mit anderer Quelle (z. B. aus deinem eigenen Analyzer) werden NICHT überschrieben.
import fs from 'node:fs';
import { pool } from './yahoo.mjs';

const DIR = 'site/data/fundamentals';
// SEC verlangt eine Kennung "Name E-Mail" (https://www.sec.gov/os/accessing-edgar-data); optional eigene per Secret SEC_USER_AGENT
const owner = (process.env.GITHUB_REPOSITORY || 'trade-radar').split('/')[0];
const UA = process.env.SEC_USER_AGENT || `TradeRadar ${owner}@users.noreply.github.com`;
const MAX_AGE = 30 * 864e5;

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Encoding': 'gzip, deflate', Host: new URL(url).host }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw Object.assign(new Error(`SEC HTTP ${r.status}`), { status: r.status });
  return r.json();
}
let tickers = null;
async function cikOf(sym) {
  if (!tickers) {
    const js = await get('https://www.sec.gov/files/company_tickers.json');
    tickers = new Map(Object.values(js).map((x) => [String(x.ticker).toUpperCase(), String(x.cik_str)]));
  }
  return tickers.get(sym.toUpperCase().replace('.', '-')) || null;
}

const DAY = 864e5;
/** Jahreswerte (Zeitraum ~1 Jahr, aus 10-K/20-F) eines Kontos – erstes Konto der Liste mit dem neuesten Jahr gewinnt. */
function annual(facts, names, unit = 'USD') {
  let best = null;
  for (const n of names) {
    const arr = facts?.[n]?.units?.[unit];
    if (!arr) continue;
    const byEnd = new Map();
    for (const x of arr) {
      if (!/^(10-K|20-F|40-F)/.test(x.form || '') || !x.start) continue;
      const len = (Date.parse(x.end) - Date.parse(x.start)) / DAY;
      if (len < 330 || len > 380) continue;
      const old = byEnd.get(x.end);
      if (!old || x.filed > old.filed) byEnd.set(x.end, x);
    }
    const rows = [...byEnd.values()].sort((a, b) => (a.end < b.end ? -1 : 1));
    if (rows.length && (!best || rows[rows.length - 1].end > best[best.length - 1].end)) best = rows;
  }
  return best || [];
}
/** Neuester Bilanzwert (Stichtag) aus 10-K/10-Q. */
function latest(facts, names, unit = 'USD') {
  let best = null;
  for (const n of names) {
    for (const x of facts?.[n]?.units?.[unit] || []) {
      if (x.start || !/^(10-K|10-Q|20-F|40-F)/.test(x.form || '')) continue;
      if (!best || x.end > best.end || (x.end === best.end && x.filed > best.filed)) best = x;
    }
  }
  return best;
}
const last = (rows) => rows[rows.length - 1] || null;
const sameEnd = (rows, end) => rows.find((x) => x.end === end) || null;
const r4 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1e4) / 1e4);

export function computeFundamentals(js) {
  const f = js.facts?.['us-gaap'] || {};
  const rev = annual(f, ['RevenueFromContractWithCustomerExcludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenueFromContractWithCustomerIncludingAssessedTax']);
  const R = last(rev);
  if (!R) return null;
  const prevEnd = rev.filter((x) => Math.abs((Date.parse(R.end) - Date.parse(x.end)) / DAY - 365) < 40).pop();
  const cogsRows = annual(f, ['CostOfRevenue', 'CostOfGoodsAndServicesSold', 'CostOfGoodsSold']);
  const gpRows = annual(f, ['GrossProfit']);
  const ocfRows = annual(f, ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations']);
  const capexRows = annual(f, ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets']);
  const cogs = sameEnd(cogsRows, R.end)?.val, gp = sameEnd(gpRows, R.end)?.val ?? (cogs != null ? R.val - cogs : null);
  const ocf = sameEnd(ocfRows, R.end)?.val, capex = sameEnd(capexRows, R.end)?.val;
  const fcf = ocf != null ? ocf - (capex || 0) : null;
  const eq = latest(f, ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'])?.val;
  const ltd = latest(f, ['LongTermDebt'])?.val ?? ((latest(f, ['LongTermDebtNoncurrent'])?.val || 0) + (latest(f, ['LongTermDebtCurrent', 'DebtCurrent'])?.val || 0));
  const ca = latest(f, ['AssetsCurrent'])?.val, cl = latest(f, ['LiabilitiesCurrent'])?.val;
  const inv = latest(f, ['InventoryNet'])?.val, ar = latest(f, ['AccountsReceivableNetCurrent'])?.val, ap = latest(f, ['AccountsPayableCurrent'])?.val;
  const out = {
    source: 'SEC', name: js.entityName, fiscal_year_end: R.end, updated: Date.now(),
    revenue: R.val, revenue_growth: prevEnd ? r4(R.val / prevEnd.val - 1) : null,
    gross_margin: gp != null ? r4(gp / R.val) : null,
    operating_cash_flow: ocf ?? null, free_cash_flow: fcf, fcf_margin: fcf != null ? r4(fcf / R.val) : null,
    debt_to_equity: eq > 0 && ltd != null ? r4(ltd / eq) : eq <= 0 ? 9.99 : null,
    current_ratio: ca && cl ? r4(ca / cl) : null,
    inventory_turnover: inv > 0 && cogs ? r4(cogs / inv) : null,
    // Supply-Chain-Kennzahl: Lagerdauer + Forderungsdauer − Lieferantenziel (Tage)
    cash_conversion_cycle: inv != null && ar != null && ap != null && cogs ? Math.round((inv / cogs) * 365 + (ar / R.val) * 365 - (ap / cogs) * 365) : null,
  };
  for (const k of Object.keys(out)) if (out[k] == null) delete out[k];
  return out;
}

export async function ensureFundamentals(symbols, log = console.log, budgetMs = 120e3) {
  fs.mkdirSync(DIR, { recursive: true });
  const todo = symbols.filter((s) => !s.includes('.')).filter((s) => {
    try { const o = JSON.parse(fs.readFileSync(`${DIR}/${s}.json`, 'utf8')); return o.source === 'SEC' && Date.now() - (o.updated || 0) > MAX_AGE; } catch { return true; }
  });
  if (!todo.length) return;
  const t0 = Date.now(); let ok = 0, fail = 0, lastErr = '';
  await pool(todo, 3, async (s) => {
    try {
      const cik = await cikOf(s);
      if (!cik) { fail++; return; }
      const js = await get(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik.padStart(10, '0')}.json`);
      const out = computeFundamentals(js);
      if (out) { fs.writeFileSync(`${DIR}/${s}.json`, JSON.stringify(out)); ok++; } else fail++;
    } catch (e) { fail++; lastErr = e.message; }
  }, { stopIf: () => Date.now() - t0 > budgetMs || (fail >= 5 && ok === 0) });
  log(`Fundamentaldaten (SEC): ${ok} neu, ${fail} ohne Daten${lastErr ? ' – ' + lastErr : ''} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
}
