// Spielgeld-Session: handelt für X Stunden automatisch mit virtuellem Geld nach den Radar-Signalen.
// Läuft in GitHub Actions (auch wenn dein Handy gesperrt ist). Aufruf: node scripts/session.mjs <stunden> <kapital>
// Ablauf je Runde (alle 5 min): offene Trades abrechnen (Ziel/Stop/KO/Haltedauer/Handelsschluss) ->
// Signale der Kandidaten neu berechnen -> nur "grüne" Signale virtuell eröffnen. Kandidaten = Scanner-Top 10, stündlich neu.
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { refreshUniverse } from './universe.mjs';
import { scan, cfgFrom, getRegime } from './scan.mjs';
import { settle, openTrades, rulesText, settleAt } from './paper.mjs';
import { chart } from './yahoo.mjs';
import { makeEvaluator } from './candidates.mjs';
import * as tg from './notify.mjs';

function events(before, after, cur) {
  const msgs = [], ob = new Set(before.open.map((t) => t.id)), cb = new Set(before.closed.map((t) => t.id));
  for (const t of after.open) if (!ob.has(t.id)) msgs.push(`🎮 <b>Session: ${tg.esc(t.symbol)} ${t.side === 'long' ? 'LONG' : 'SHORT'} ${t.leverage}x</b>\nEinstieg ${tg.f(t.entry)} · Stop ${tg.f(t.stop)} · Ziel ${tg.f(t.target)} · Einsatz ${tg.f(t.amount, 0)} ${cur}`);
  for (const t of after.closed) if (!cb.has(t.id)) msgs.push(`${t.pnl >= 0 ? '✅' : '❌'} <b>Session: ${tg.esc(t.symbol)} zu (${tg.esc(t.exit_reason)})</b> ${t.pnl >= 0 ? '+' : ''}${tg.f(t.pnl, 0)} ${cur} · Stand ${tg.f(after.equity, 0)} ${cur}`);
  return msgs;
}

const hours = Math.min(5.5, Math.max(0.05, +process.argv[2] || 3));
const capital = Math.max(100, +process.argv[3] || 10000);
const CYCLE = (+process.env.SESSION_CYCLE_SEC || 300) * 1000;
const NO_GIT = !!process.env.NO_GIT;
const D = 'site/data', FILE = `${D}/session.json`, HIST = `${D}/sessions.json`;
const S0 = JSON.parse(fs.readFileSync('config/settings.json', 'utf8'));
const S = { ...S0, max_hold_min: S0.session_max_hold_min ?? 120 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const start = Date.now(), end = start + hours * 3600e3;
const state = { id: `S${start}`, status: 'läuft', started: start, endsAt: end, hours, currency: S.currency || 'RT',
  start_capital: capital, equity: capital, open: [], closed: [], curve: [{ t: start, equity: capital }], log: [], candidates: [],
  rules: rulesText(S) + `, max. Haltedauer ${S.max_hold_min} min`, updated: start };
const log = (m) => { const line = `${new Date().toISOString().slice(11, 16)} UTC  ${m}`; console.log(line); state.log.push(line); if (state.log.length > 300) state.log.shift(); };

function save(commit) {
  state.updated = Date.now();
  fs.writeFileSync(FILE, JSON.stringify(state));
  if (!commit || NO_GIT) return;
  try {
    execSync(`git add ${FILE} ${HIST} 2>/dev/null || git add ${FILE}`, { stdio: 'ignore', shell: '/bin/bash' });
    execSync(`git commit -m "Session ${state.status}: ${state.equity.toFixed(0)} ${state.currency}" || true`, { stdio: 'ignore' });
    for (let a = 0; a < 3; a++) {
      try { execSync('git pull --rebase --autostash -q && git push -q', { stdio: 'ignore' }); return; } catch { execSync('sleep 3'); }
    }
  } catch (e) { console.log('Speichern fehlgeschlagen: ' + e.message); }
}

let regime = null;
const evaluator = makeEvaluator(S);
const evaluateCandidate = (c) => evaluator(c, regime);

const universe = await refreshUniverse(`${D}/universe.json`, S);
log(`Session gestartet: ${hours} h, ${capital} ${state.currency}, ${universe.length} Aktien im Universum`);
await tg.send(`▶️ <b>Spielgeld-Session gestartet</b>\n${hours} h · Startkapital ${tg.f(capital, 0)} ${state.currency} · endet ${new Date(end).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' })} Uhr`);
let lastScan = 0, round = 0;
while (true) {
  const now = Date.now();
  if (now >= end) break;
  const snap = JSON.parse(JSON.stringify({ open: state.open, closed: state.closed }));
  try {
    if (state.open.length) await settle(state, S, log, now); // hängt selbst einen Kurvenpunkt an
    else state.curve.push({ t: now, equity: Math.round(state.equity * 100) / 100 });
    if (now - lastScan > (S.session_scan_every_min ?? 60) * 60e3) {
      const out = await scan(universe, S, log);
      if (out.error) log(out.error);
      state.candidates = out.top.map((x) => ({ symbol: x.symbol, name: x.name, direction: x.direction, score: x.score, earnings: x.earnings || null }));
      if (!out.marketClosed) lastScan = now; // Börse zu/noch keine Kerze: in 5 min erneut versuchen
      if (!state.candidates.length) log('Keine Kandidaten – US-Börse evtl. geschlossen (15:30–22:00 Uhr)');
    }
    if (state.candidates.length) regime = await getRegime(() => {});
    const evals = [];
    for (const c of state.candidates) { try { const e = await evaluateCandidate(c); if (e) evals.push(e); } catch (e) { log(`${c.symbol}: ${e.message}`); } }
    const before = state.open.length;
    openTrades(state, evals.sort((a, b) => Math.abs(b.score) - Math.abs(a.score)), S, log, now);
    if (state.open.length === before && round % 3 === 0) log(`Runde ${round + 1}: ${evals.length} Kandidaten geprüft, kein grünes Signal`);
  } catch (e) { log('Fehler in Runde: ' + e.message); }
  for (const m of events(snap, state, state.currency)) await tg.send(m);
  round++;
  save(round % 2 === 0); // alle ~10 min ins Repo
  await sleep(Math.max(5000, Math.min(CYCLE, end - Date.now())));
}

// Ende: alles glattstellen
await settle(state, S, log, Date.now());
for (const tr of [...state.open]) {
  try {
    const { bars } = await chart(tr.symbol, '5m', '1d');
    const i = bars.t.length - 1;
    state.closed.push(settleAt(tr, bars.c[i], 'Session-Ende', Date.now(), S));
  } catch (e) { log(`${tr.symbol} konnte nicht glattgestellt werden: ${e.message}`); continue; }
  state.open = state.open.filter((x) => x !== tr);
}
state.equity = capital + state.closed.reduce((s, t) => s + t.pnl, 0);
state.curve.push({ t: Date.now(), equity: Math.round(state.equity * 100) / 100 });
state.status = 'beendet';
const n = state.closed.length, wins = state.closed.filter((t) => t.pnl > 0).length;
log(`Session beendet: ${state.equity.toFixed(2)} ${state.currency} (${(((state.equity - capital) / capital) * 100).toFixed(2)} %), ${n} Trades, ${wins} Gewinner`);
let hist = []; try { hist = JSON.parse(fs.readFileSync(HIST, 'utf8')); } catch {}
hist.push({ id: state.id, started: start, ended: Date.now(), hours, start_capital: capital, end_equity: state.equity, trades: n, wins,
  avgR: n ? state.closed.reduce((s, t) => s + t.r, 0) / n : 0 });
fs.writeFileSync(HIST, JSON.stringify(hist.slice(-100)));
save(true);
const pl = state.equity - capital;
await tg.send(`🏁 <b>Session beendet</b>\nErgebnis ${pl >= 0 ? '+' : ''}${tg.f(pl, 0)} ${state.currency} (${((pl / capital) * 100).toFixed(2)} %) · ${n} Trades, ${wins} Gewinner\n` +
  state.closed.map((t) => `${t.pnl >= 0 ? '✅' : '❌'} ${tg.esc(t.symbol)} ${t.side === 'long' ? 'L' : 'S'} ${t.leverage}x: ${t.pnl >= 0 ? '+' : ''}${tg.f(t.pnl, 0)} (${tg.esc(t.exit_reason)})`).join('\n'));
