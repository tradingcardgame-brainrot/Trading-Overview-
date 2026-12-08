// Forschungs-Lauf: Taugt „einen Schritt weiter denken“ (Konter) auf echten Kursen etwas?
// Backtest über viele US-Aktien (60 Tage 5-min, Alpaca), getrennt nach normalen Signalen und Konter-Arten,
// jeweils VOR und NACH Kosten. Ergebnis: site/data/research.json + Telegram-Zusammenfassung.
import fs from 'node:fs';
import { refreshUniverse } from './universe.mjs';
import { prefetch, chart, pool } from './yahoo.mjs';
import { cfgFrom } from './scan.mjs';
import { build } from '../site/core/scoring.js';
import { calibrate } from '../site/core/calibration.js';
import { calibrateKonter, KONTER_TYPES } from '../site/core/second.js';
import * as tg from './notify.mjs';

const S = JSON.parse(fs.readFileSync('config/settings.json', 'utf8'));
const N = +process.env.RESEARCH_N || 150;
const t0 = Date.now();
const uni = (await refreshUniverse('site/data/universe.json', S)).filter((u) => !u.s.includes('.')).slice(0, N).map((u) => u.s);
console.log(`Forschung: ${uni.length} Aktien, 60 Tage 5-min`);
await prefetch(uni, '5m', '60d').catch((e) => console.log('Sammelabruf: ' + e.message));
const agg = {}; const add = (k, s) => { if (!s?.n) return; const a = (agg[k] ||= { n: 0, g: 0, r: 0, w: 0, stocks: 0, pos: 0 }); a.n += s.n; a.g += s.grossR * s.n; a.r += s.avgR * s.n; a.w += s.hits; a.stocks++; if (s.grossR > 0) a.pos++; };
let ok = 0;
await pool(uni, 4, async (sym) => {
  try {
    const { bars } = await chart(sym, '5m', '60d');
    if (bars.t.length < 1000) return;
    const cfg = cfgFrom(S), b = build(bars, null, cfg);
    add('normale Signale', calibrate(b, cfg).plain);
    const kc = calibrateKonter(b, cfg);
    add('Konter gesamt', kc.all); for (const [k, s] of Object.entries(kc.byType)) add(KONTER_TYPES[k], s);
    ok++;
  } catch (e) { console.log(sym, e.message); }
}, { progress: (i) => i % 25 === 0 && console.log(`  … ${i}/${uni.length}`) });
const rows = Object.entries(agg).map(([k, a]) => ({ art: k, trades: a.n, aktien: a.stocks, bruttoR: a.g / a.n, nettoR: a.r / a.n, treffer: a.w / a.n, aktienBruttoPositiv: a.pos / a.stocks }));
// Standardfehler grob: SD ≈ 1,2 R pro Trade -> 95 %-Band ±1,96·1,2/√n
for (const r of rows) r.band95 = (1.96 * 1.2) / Math.sqrt(r.trades);
const out = { created: Date.now(), aktien: ok, kostenProTrade: `${S.spread_pct} % Spread / Hebel ${S.leverage} + ${S.fee_eur ?? 1} € Gebühr je Order bei ${S.typical_amount_eur || 500} €`, rows };
fs.writeFileSync('site/data/research.json', JSON.stringify(out, null, 1));
const f = (v) => (v >= 0 ? '+' : '') + v.toFixed(3);
for (const r of rows) console.log(`${r.art.padEnd(42)} n=${String(r.trades).padStart(6)}  brutto ${f(r.bruttoR)} R ±${r.band95.toFixed(3)}  netto ${f(r.nettoR)} R  Treffer ${(r.treffer * 100).toFixed(0)} %  Aktien brutto>0: ${(r.aktienBruttoPositiv * 100).toFixed(0)} %`);
console.log(`Fertig in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
if (tg.enabled) await tg.send(`🔬 <b>Forschung: „1 Schritt weiter“ auf ${ok} US-Aktien (60 Tage)</b>\n` + rows.map((r) => `• ${tg.esc(r.art)}: ${r.trades} Trades · vor Kosten ${f(r.bruttoR)} R (±${r.band95.toFixed(2)}) · nach Kosten ${f(r.nettoR)} R`).join('\n'));
