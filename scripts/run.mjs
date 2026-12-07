// Einstieg für GitHub Actions:  node scripts/run.mjs scan|settle|site
//  scan   = offene Spielgeld-Trades abrechnen, 500–1000 Aktien scannen, Top 10, neue Trades eröffnen
//  settle = nur offene Trades abrechnen (nach Börsenschluss)
//  site   = nur Universum + verzögerte Kurs-Schnappschüsse aktualisieren (bei Code-Änderungen)
import fs from 'node:fs';
import { refreshUniverse } from './universe.mjs';
import { scan } from './scan.mjs';
import { newState, settle, openTrades, rulesText } from './paper.mjs';
import { chart, pool, stats } from './yahoo.mjs';

const mode = process.argv[2] || 'scan';
const D = 'site/data';
const S = JSON.parse(fs.readFileSync('config/settings.json', 'utf8'));
fs.mkdirSync(`${D}/bars`, { recursive: true });
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const writeJson = (p, v) => fs.writeFileSync(p, JSON.stringify(v));
const round = (b) => ({ t: b.t, o: b.o.map(r4), h: b.h.map(r4), l: b.l.map(r4), c: b.c.map(r4), v: b.v });
const r4 = (x) => Math.round(x * 1e4) / 1e4;

async function snapshots(list) {
  if (!list.length) return;
  console.log(`Schnappschüsse: ${[...new Set(list)].join(', ')}`);
  await pool([...new Set(list)], 4, async (s) => {
    const [i, d] = await Promise.all([chart(s, '5m', '60d'), chart(s, '1d', '1y').catch(() => null)]);
    writeJson(`${D}/bars/${s}.json`, { created: Date.now(), bars: round(i.bars), daily: d ? round(d.bars) : null });
    console.log(`  ✓ ${s}: ${i.bars.t.length} Kerzen, letzte ${new Date(i.bars.t[i.bars.t.length - 1]).toISOString()}`);
  }).then(({ results }) => results.forEach((r, k) => r?.error && console.log(`  ✗ ${[...new Set(list)][k]}: ${r.error}`)));
  console.log(`Kursquelle: ok ${stats.ok}, Fehler ${stats.fail}, HTTP ${JSON.stringify(stats.http)}`);
}

const universe = await refreshUniverse(`${D}/universe.json`, S);
console.log(`Modus: ${mode}, Universum: ${universe.length} Aktien`);
let state = readJson(`${D}/paper.json`, null) || newState(S);
state.rules = rulesText(S); state.currency = S.currency || state.currency;

if (mode === 'scan' || mode === 'settle') await settle(state, S);
let top = readJson(`${D}/scan_latest.json`, { top: [] }).top;
if (mode === 'scan') {
  const res = scan(universe, S);
  const out = await res;
  top = out.top;
  openTrades(state, top, S);
  const slim = { ...out, top: top.map(({ _bars, _daily, ...x }) => x) };
  writeJson(`${D}/scan_latest.json`, slim);
  const hist = readJson(`${D}/scan_history.json`, []);
  hist.push({ created: out.created, top: slim.top.map((x) => ({ s: x.symbol, d: x.direction, score: x.score, avgR: x.calibration.avgR })) });
  writeJson(`${D}/scan_history.json`, hist.slice(-200));
  for (const x of top) writeJson(`${D}/bars/${x.symbol}.json`, { created: Date.now(), bars: round(x._bars), daily: x._daily ? round(x._daily) : null });
}
writeJson(`${D}/paper.json`, state);
const extra = (process.env.SNAPSHOT_SYMBOLS || '').split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
await snapshots([...(S.snapshot_symbols || []), ...extra, ...(mode === 'scan' ? [] : top.map((x) => x.symbol))]);
console.log(`Fertig. Depot: ${state.equity.toFixed(2)} ${state.currency}, offen: ${state.open.length}, abgeschlossen: ${state.closed.length}`);
