// Fundamentaldaten aus deinem Analyzer: pro Aktie eine Datei site/data/fundamentals/TICKER.json
// mit Kennzahlen. Feldnamen werden über ALIASES zugeordnet; Schwellen sind Faustregeln.
const ALIASES = {
  free_cash_flow: ['free_cash_flow', 'freecashflow', 'fcf'],
  operating_cash_flow: ['operating_cash_flow', 'cash_flow', 'cashflow', 'ocf'],
  revenue_growth: ['revenue_growth', 'umsatzwachstum', 'sales_growth'],
  fcf_margin: ['fcf_margin', 'free_cash_flow_margin'],
  gross_margin: ['gross_margin', 'bruttomarge'],
  debt_to_equity: ['debt_to_equity', 'de_ratio', 'verschuldungsgrad'],
  current_ratio: ['current_ratio'],
  inventory_turnover: ['inventory_turnover', 'lagerumschlag'],
  cash_conversion_cycle: ['cash_conversion_cycle', 'ccc'],
};
const p = (x) => (Math.abs(x) > 1.5 ? x / 100 : x);
const RULES = [
  ['free_cash_flow', (x) => (x > 0 ? 1 : -1), 'FCF positiv'],
  ['operating_cash_flow', (x) => (x > 0 ? 1 : -1), 'Operativer Cashflow positiv'],
  ['revenue_growth', (x) => (p(x) > 0.05 ? 1 : p(x) < 0 ? -1 : 0), 'Umsatzwachstum > 5 %'],
  ['fcf_margin', (x) => (p(x) > 0.1 ? 1 : p(x) < 0 ? -1 : 0), 'FCF-Marge > 10 %'],
  ['gross_margin', (x) => (p(x) > 0.4 ? 1 : p(x) < 0.15 ? -1 : 0), 'Bruttomarge > 40 %'],
  ['debt_to_equity', (x) => (x < 1 ? 1 : x > 2 ? -1 : 0), 'Verschuldungsgrad < 1'],
  ['current_ratio', (x) => (x > 1.5 ? 1 : x < 1 ? -1 : 0), 'Current Ratio > 1,5'],
  ['inventory_turnover', (x) => (x > 6 ? 1 : x < 3 ? -1 : 0), 'Lagerumschlag > 6x'],
  ['cash_conversion_cycle', (x) => (x < 60 ? 1 : x > 120 ? -1 : 0), 'Cash Conversion Cycle < 60 Tage'],
];

const PCT = new Set(['revenue_growth', 'fcf_margin', 'gross_margin']);
function show(name, x) {
  if (PCT.has(name)) return (p(x) * 100).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' %';
  if (name === 'cash_conversion_cycle') return Math.round(x) + ' Tage';
  const a = Math.abs(x);
  if (a >= 1e9) return (x / 1e9).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' Mrd. $';
  if (a >= 1e6) return (x / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 0 }) + ' Mio. $';
  return x.toLocaleString('de-DE', { maximumSignificantDigits: 3 });
}
export function scoreFundamentals(raw) {
  const flat = {};
  for (const [k, v] of Object.entries(raw || {})) {
    const n = Number(v);
    if (isFinite(n)) flat[k.trim().toLowerCase().replace(/[\s-]/g, '_')] = n;
  }
  const pts = [], notes = [];
  for (const [name, fn, label] of RULES) {
    const key = ALIASES[name].find((a) => a in flat);
    if (key == null) continue;
    const s = fn(flat[key]);
    pts.push(s);
    notes.push(`${s > 0 ? '+' : s < 0 ? '–' : '○'} ${label} (${show(name, flat[key])})`);
  }
  return { score: pts.length ? pts.reduce((a, b) => a + b, 0) / pts.length : 0, notes, available: pts.length > 0 };
}
