// Forschung Swing (bis 5 Tage halten) + News: echte US-Kurse (2 J. Tageskerzen) und 1 J. Meldungen (Alpaca/Benzinga).
// Jedes Setup wird mit ZUFÄLLIGEN Einstiegen in dieselbe Richtung verglichen (gleicher Stop/Ziel/Haltedauer),
// damit ein steigender Gesamtmarkt nicht als „Vorteil“ des Setups erscheint.
import fs from 'node:fs';
import { refreshUniverse } from './universe.mjs';
import { prefetch, chart, pool } from './yahoo.mjs';
import * as alp from './alpaca.mjs';
import { swingIndicators, swingSignals, swingTrade, SWING_TYPES } from '../site/core/swing.js';
import { newsByDay } from '../site/core/news.js';
import { stats } from '../site/core/calibration.js';
import * as tg from './notify.mjs';

const S = JSON.parse(fs.readFileSync('config/settings.json', 'utf8'));
const N = +process.env.RESEARCH_N || 400, NN = +process.env.RESEARCH_NEWS_N || 120;
const costPct = ((S.spread_pct ?? 1) + (200 * (S.fee_eur ?? 1)) / (S.typical_amount_eur || 500)) / (S.leverage || 10);
const t0 = Date.now();
const uni = (await refreshUniverse('site/data/universe.json', S)).filter((u) => !u.s.includes('.')).slice(0, N).map((u) => u.s);
console.log(`Swing-Forschung: ${uni.length} Aktien, 2 Jahre Tageskerzen, Kosten ${costPct.toFixed(3)} % je Trade + Finanzierung`);
await prefetch(uni, '1d', '2y').catch((e) => console.log('Sammelabruf: ' + e.message));

// News für die ersten NN Aktien (1 Jahr)
let items = [], newsOk = false, newsErr = '';
try {
  const start = new Date(Date.now() - 365 * 864e5).toISOString();
  for (let i = 0; i < Math.min(NN, uni.length); i += 20) items.push(...await alp.news(uni.slice(i, i + 20), start, null, 200));
  newsOk = true; console.log(`News: ${items.length} Meldungen für ${Math.min(NN, uni.length)} Aktien`);
} catch (e) { newsErr = e.message; console.log('News nicht verfügbar: ' + e.message); }
const newsSyms = new Set(uni.slice(0, NN));

const R = {}; const push = (k, r) => (R[k] ||= []).push(r);
let rnd = 12345; const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
let ok = 0;
await pool(uni, 4, async (sym) => {
  try {
    const { bars } = await chart(sym, '1d', '2y'); if (bars.t.length < 300) return;
    const I = swingIndicators(bars);
    const variants = [['ohne News', null]];
    if (newsOk && newsSyms.has(sym)) { const nb = newsByDay(bars.t, items, sym); variants.push(['mit News', nb.at]); }
    for (const [vn, at] of variants) {
      const sig = swingSignals(I, at);
      let t = 200;
      while (t < I.n - 1) {
        if (sig.dir[t]) {
          const k = sig.type[t], d = sig.dir[t], r = swingTrade(I, t, d, k, { costPct, maxLeverage: S.max_leverage ?? 10 });
          if (r) {
            const side = d > 0 ? 'Long' : 'Short';
            push(`${vn}|${SWING_TYPES[k]} ${side}`, r); push(`${vn}|alle`, r);
            // Zufalls-Vergleich: gleicher Typ/Richtung an zufälligem Tag
            const tr = 200 + Math.floor(rand() * (I.n - 202)), rr = swingTrade(I, tr, d, k, { costPct, maxLeverage: S.max_leverage ?? 10 });
            if (rr) { push(`${vn}|ZUFALL ${SWING_TYPES[k]} ${side}`, rr); push(`${vn}|ZUFALL alle`, rr); }
            t = r.exit + 1; continue;
          }
        }
        t++;
      }
    }
    ok++;
  } catch (e) { console.log(sym, e.message); }
});
const f = (v) => (v >= 0 ? '+' : '') + v.toFixed(3);
const rows = Object.keys(R).filter((k) => !k.includes('ZUFALL')).sort().map((k) => {
  const [vn, name] = k.split('|'), s = stats(R[k]), z = stats(R[`${vn}|ZUFALL ${name}`] || []);
  const sd = Math.sqrt(R[k].reduce((a, x) => a + (x.r - s.avgR) ** 2, 0) / Math.max(1, s.n - 1));
  return { variante: vn, setup: name, n: s.n, nettoR: s.avgR, bruttoR: s.grossR, kostenR: s.avgCostR, treffer: s.hitRate, zufallNettoR: z.avgR, zufallN: z.n,
    vorteilR: s.avgR - z.avgR, band95: (1.96 * sd * Math.SQRT2) / Math.sqrt(Math.max(1, s.n)), tage: R[k].reduce((a, x) => a + x.days, 0) / s.n };
});
for (const r of rows) console.log(`${r.variante.padEnd(10)} ${r.setup.padEnd(30)} n=${String(r.n).padStart(5)} netto ${f(r.nettoR)} R (Kosten ${r.kostenR.toFixed(3)})  Zufall ${f(r.zufallNettoR)} R  VORTEIL ${f(r.vorteilR)} ±${r.band95.toFixed(3)}  Treffer ${(r.treffer * 100).toFixed(0)} %  Ø ${r.tage.toFixed(1)} Tage`);
const out = { created: Date.now(), aktien: ok, news: newsOk ? `${items.length} Meldungen, ${NN} Aktien, 1 Jahr` : `nicht verfügbar: ${newsErr}`, kostenPct: costPct, rows };
fs.writeFileSync('site/data/research-swing.json', JSON.stringify(out, null, 1));
console.log(`Fertig in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (tg.enabled) await tg.send(`🔬 <b>Swing-Forschung (bis 5 Tage) auf ${ok} US-Aktien</b>\n${tg.esc(out.news)}\n` +
  rows.filter((r) => r.setup === 'alle' || r.n >= 200).map((r) => `• ${tg.esc(r.variante)} – ${tg.esc(r.setup)}: n=${r.n}, Vorteil ggü. Zufall ${f(r.vorteilR)} R (±${r.band95.toFixed(2)}), netto ${f(r.nettoR)} R`).join('\n'));
