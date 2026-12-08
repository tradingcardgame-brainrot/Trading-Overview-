// Dauer-Test-Bot: handelt an jedem US-Handelstag von Börsenöffnung bis Börsenschluss mit Spielgeld
// im Spielgeld-Depot (site/data/paper.json) – gleiche Regeln wie Scanner/Session, inkl. Kosten,
// Stop-Nachziehen, Tageslimits und Quartalszahlen-Filter.
// GitHub erlaubt max. 6 h pro Lauf, der US-Handelstag hat 6,5 h -> zwei Läufe pro Tag (Cron),
// der zweite übernimmt den gespeicherten Stand. Aufruf: node scripts/daybot.mjs
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { refreshUniverse } from './universe.mjs';
import { scan, getRegime } from './scan.mjs';
import { newState, settle, openTrades, rulesText, settleAt, whyNot, whyNotKonter } from './paper.mjs';
import { chart } from './yahoo.mjs';
import { makeEvaluator } from './candidates.mjs';
import { tradeEventsText } from './events.mjs';
import * as tg from './notify.mjs';
import { settingsFor, readMode } from './modes.mjs';
import { newMemory, learn, decide, topFeatures, featureText } from '../site/core/learn.js';
import { swingScan, newsBrake, rsi2Exits } from './swingbot.mjs';

const D = 'site/data', PAPER = `${D}/paper.json`, BOT = `${D}/bot.json`, MEM = `${D}/memory.json`;
const CYCLE = (+process.env.SESSION_CYCLE_SEC || 300) * 1000;
const BUDGET = (+process.env.DAYBOT_MAX_MIN || 330) * 60e3; // Laufzeit dieses Laufs (GitHub-Limit 6 h)
const NO_GIT = !!process.env.NO_GIT;
const S0 = JSON.parse(fs.readFileSync('config/settings.json', 'utf8'));
let mode = readMode(!NO_GIT);
let S = settingsFor(S0, mode);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
const t0 = Date.now();

const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', weekday: 'short', hour12: false });
const ny = (ms = Date.now()) => { const p = nyFmt.formatToParts(new Date(ms)); return { m: (+p.find((x) => x.type === 'hour').value % 24) * 60 + +p.find((x) => x.type === 'minute').value, wd: p.find((x) => x.type === 'weekday').value }; };
const OPEN = 570, CLOSE = 960; // 9:30 / 16:00 New York
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const berlin = (ms) => new Date(ms).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });

const state = readJson(PAPER, null) || newState(S);
const setRules = () => (state.rules = `Modus ${S.mode_label}: ` + rulesText(S) + `, max. Haltedauer ${S.max_hold_min} min`);
setRules();
state.currency = S.currency || state.currency;
const prevBot = readJson(BOT, {});
const mem = readJson(MEM, null) || newMemory();
const doLearn = () => { const k = learn(mem, state.closed); if (k) log(`Gedächtnis: ${k} Trade(s) eingelernt (${Object.keys(mem.f).length} Merkmale)`); };
const bot = { day: today, status: 'startet', started: prevBot.day === today ? prevBot.started : t0, run: t0, updated: t0, log: prevBot.day === today ? prevBot.log || [] : [],
  candidates: prevBot.day === today ? prevBot.candidates || [] : [], regime: null, mode, dayStartEquity: prevBot.day === today ? prevBot.dayStartEquity : state.equity, toldStart: prevBot.day === today && prevBot.toldStart };
const log = (m) => { const line = `${berlin(Date.now())}  ${m}`; console.log(line); bot.log.push(line); if (bot.log.length > 200) bot.log.shift(); };

function save(commit) {
  state.updated = bot.updated = Date.now();
  fs.writeFileSync(PAPER, JSON.stringify(state));
  fs.writeFileSync(BOT, JSON.stringify(bot));
  fs.writeFileSync(MEM, JSON.stringify(mem));
  if (!commit || NO_GIT) return;
  try {
    const sh = (c) => execSync(c, { stdio: 'ignore', shell: '/bin/bash' });
    sh('git rebase --abort 2>/dev/null; git merge --abort 2>/dev/null; true'); // evtl. hängengebliebenen Zustand lösen
    sh(`git add ${PAPER} ${BOT} ${MEM} && git commit -q -m "Test-Bot ${bot.status}: ${state.equity.toFixed(0)} ${state.currency}" || true`);
    // Nur die eigenen Dateien gehören dem Bot. Andere Dateien, die beim Scannen entstehen (Aktienliste,
    // Quartalszahlen, Fundamentaldaten), verwirft er – die speichert der Scanner selbst. So gibt es keine Konflikte.
    sh('git reset -q --hard HEAD && git clean -qfd site/data');
    for (let a = 0; a < 5; a++) {
      try { sh('git pull --rebase -q && git push -q'); return; } catch { sh('git rebase --abort 2>/dev/null; true'); execSync(`sleep ${3 * (a + 1)}`); }
    }
    console.log('Push fehlgeschlagen (5 Versuche)');
  } catch (e) { console.log('Speichern fehlgeschlagen: ' + e.message); }
}
async function notify(before) { for (const m of tradeEventsText(before, state, state.currency, '🤖 Test-Bot')) await tg.send(m); }
const snap = () => JSON.parse(JSON.stringify({ open: state.open, closed: state.closed }));

function ultraWhy(x, now) {
  const d = decide(x, mem, now), f = (v) => (v >= 0 ? '+' : '') + v.toFixed(2);
  const sum = `Signal ${d.sig.toFixed(2)}×½ + Erfahrung ${f(d.exp)}×½ = ${f(d.total)}`;
  if (!d.go) return `${sum} (braucht ${0.15})`;
  if (x.plan.rr < S.paper_min_rr) return `${sum}, aber CRV ${x.plan.rr.toFixed(2)} < ${S.paper_min_rr}`;
  if (!x.bestLev) return `${sum}, aber kein Hebel mit KO hinter Stop`;
  return `${sum} – erfüllt (Limit/Kapital)`;
}

// ---------- 1) Handelstag? Auf Öffnung warten ----------
let { m, wd } = ny();
if (wd === 'Sat' || wd === 'Sun') { console.log('Wochenende – kein Handel.'); process.exit(0); }
if (m >= CLOSE + 5) { // nach Börsenschluss gestartet: nur noch abrechnen
  const before = snap(); await settle(state, S, log); await notify(before);
  bot.status = 'beendet'; save(true); process.exit(0);
}
while (m < OPEN && Date.now() - t0 < 100 * 60e3) {
  if (bot.status !== 'wartet') { bot.status = 'wartet'; log(`Warte auf US-Börsenöffnung (${berlin(Date.now() + (OPEN - m) * 60e3)} Uhr)`); save(true); }
  await sleep(Math.min(60e3, (OPEN - m) * 60e3)); ({ m } = ny());
}
if (m < OPEN) { log('Zu früh gestartet – Abbruch.'); save(true); process.exit(0); }

// ---------- 2) Handeln bis Börsenschluss (oder Laufzeit-Ende -> Folgelauf übernimmt) ----------
const universe = await refreshUniverse(`${D}/universe.json`, S);
let evaluate = makeEvaluator(S);
/** Modus geändert? -> ab sofort mit neuen Regeln handeln (neuer Scan, neue Bewertung). */
async function checkMode() {
  const m2 = readMode(!NO_GIT);
  if (m2 === mode) return false;
  const old = S.mode_label;
  mode = m2; S = settingsFor(S0, mode); bot.mode = mode; setRules();
  evaluate = makeEvaluator(S); lastScan = 0;
  log(`Modus gewechselt: ${old} → ${S.mode_label}`);
  await tg.send(`🎚 <b>Test-Bot: Modus ${tg.esc(S.mode_label)}</b>\n${tg.esc(S0.modes?.[mode]?.info || '')}\nGilt ab sofort für neue Trades.`);
  return true;
}
/** Warten, aber jede Minute auf Moduswechsel prüfen. */
async function waitCycle(ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    await sleep(Math.min(60e3, until - Date.now()));
    if (Date.now() < until - 5e3 && await checkMode()) return;
  }
}
bot.status = 'läuft';
log(`Test-Bot läuft im Modus ${S.mode_label} (Lauf bis spätestens ${berlin(Math.min(t0 + BUDGET, Date.now() + (CLOSE - ny().m) * 60e3))} Uhr), ${universe.length} Aktien, Depot ${state.equity.toFixed(0)} ${state.currency}`);
if (!bot.toldStart) {
  bot.toldStart = true;
  await tg.send(`🤖 <b>Test-Bot startet den Handelstag</b> (Modus ${tg.esc(S.mode_label)})\nSpielgeld-Depot ${tg.f(state.equity, 0)} ${state.currency} · handelt bis Börsenschluss (${berlin(Date.now() + (CLOSE - ny().m) * 60e3)} Uhr) nach den Radar-Regeln.`);
}
save(true);
let lastScan = bot.candidates.length && prevBot.lastScan ? prevBot.lastScan : 0, round = 0, closedDay = false;
while (true) {
  const now = Date.now(); ({ m } = ny(now));
  if (m >= CLOSE) break;
  if (now - t0 > BUDGET) { log('Laufzeit-Grenze von GitHub erreicht – der nächste Lauf übernimmt.'); bot.status = 'Übergabe'; save(true); process.exit(0); }
  await checkMode();
  const before = snap();
  try {
    if (state.open.length) await settle(state, S, log, now);
    doLearn();
    if (S.swing) { // ---- Swing: 1× täglich Tageskerzen prüfen, Einstieg in den ersten 90 min, News-Notbremse, RSI(2)-Ausstieg ----
      if (m >= OPEN + 6 && bot.swingDay !== today) {
        bot.swingCands = await swingScan(universe, S, log, now); bot.swingDay = today;
        bot.candidates = bot.swingCands.map((x) => ({ symbol: x.symbol, direction: x.direction, score: x.score }));
        bot.evals = bot.swingCands.map((x) => ({ symbol: x.symbol, score: Math.round(x.score), avgR: null, n: 0, rr: x.plan.rr, lev: x.bestLev,
          why: `${x.swing.label} ${x.direction > 0 ? 'Long' : 'Short'}, Stop ${x.swing.plan.stopPct.toFixed(1)} %, ${x.bestLev}x${x.swing.news ? `, News ${x.swing.news > 0 ? '+' : ''}${x.swing.news}` : ''}` }));
        bot.evalsAt = now;
      }
      if (bot.swingCands?.length && m < OPEN + 90) {
        const fresh = [];
        for (const x of bot.swingCands) { try { const { bars } = await chart(x.symbol, '5m', '5d'); const p = bars.c[bars.c.length - 1];
          // Preis seit dem Scan zu weit gelaufen (> 0,5 ATR) -> auslassen; sonst Plan mit aktuellem Preis
          if (Math.abs(p - x.price) <= 0.5 * x.atr) fresh.push({ ...x, price: p }); } catch {} }
        const n0 = state.open.length;
        openTrades(state, fresh, S, log, now, mem);
        for (const t of state.open.slice(n0)) { const c = bot.swingCands.find((y) => y.symbol === t.symbol); if (c) bot.evals.find((e) => e.symbol === t.symbol).why = 'offen – ' + c.swing.label; }
        bot.swingCands = bot.swingCands.filter((x) => !state.open.some((t) => t.symbol === x.symbol));
      }
      if (S.news_brake !== false && round % 6 === 0) await newsBrake(state, S, settleAt, log, now);
      if (m >= CLOSE - 10 && bot.rsi2Checked !== today) { bot.rsi2Checked = today; await rsi2Exits(state, S, settleAt, log, now); }
    } else if (m >= OPEN + 6 && now - lastScan > (S.session_scan_every_min ?? 60) * 60e3) { // erst ab 9:36 NY: erste Kerzen abwarten
      const out = await scan(universe, S, log);
      if (out.marketClosed) {
        if (m > OPEN + 25) { log('US-Börse heute geschlossen (Feiertag?) – Bot beendet.'); closedDay = true; break; }
        log('Noch keine frischen Kurse – neuer Versuch in 5 min');
      } else {
        bot.candidates = out.top.map((x) => ({ symbol: x.symbol, name: x.name, direction: x.direction, score: x.score, earnings: x.earnings || null }));
        lastScan = bot.lastScan = now;
        log(`Scan: ${bot.candidates.length} Kandidaten (${bot.candidates.map((x) => x.symbol).join(', ') || '–'})`);
      }
    }
    const regime = bot.candidates.length ? await getRegime(() => {}) : null;
    if (regime) bot.regime = { label: regime.label, v: regime.v, dir: regime.dir };
    if (!S.swing && m < CLOSE - 20) { // in den letzten 20 min keine neuen Daytrades mehr
      const evals = [];
      for (const c of bot.candidates) { try { const e = await evaluate(c, regime); if (e) evals.push(e); } catch (e) { log(`${c.symbol}: ${e.message}`); } }
      const n0 = state.open.length;
      openTrades(state, evals.sort((a, b) => Math.abs(b.score) - Math.abs(a.score)), S, log, now, mem);
      const openSyms = new Set(state.open.map((t) => t.symbol));
      bot.evals = evals.map((x) => ({ symbol: x.symbol, score: Math.round(x.score), avgR: x.calibration.avgR, n: x.calibration.n, rr: x.plan.rr,
        grossR: x.calibration.grossR, costR: x.calibration.avgCostR, stopPct: x.calibration.stopPct,
        lev: x.bestLev, konter: x.konter ? `${x.konter.label} nach ${x.konter.srcLabel}` : null,
        why: openSyms.has(x.symbol) ? 'offen' : S.konter ? whyNotKonter(x, S) || 'erfüllt – Limit/Kapital' : S.learn ? ultraWhy(x, now) : whyNot(x, S) || 'erfüllt – Limit/Kapital' }));
      bot.evalsAt = now;
      if (state.open.length === n0 && (round % 3 === 0 || lastScan === now)) {
        const counts = {}; for (const e of bot.evals) { const k = e.why.split(' (')[0].replace(/[+−-]?\d+(\.\d+)?/g, '#'); counts[k] = (counts[k] || 0) + 1; }
        log(`${evals.length} Kandidaten geprüft – nichts erfüllt. Gründe: ${Object.entries(counts).map(([k, v]) => `${v}× ${k}`).join(', ')}`);
      }
    }
  } catch (e) { log('Fehler in Runde: ' + e.message); }
  await notify(before);
  round++;
  save(round % 2 === 0); // ca. alle 10 min ins Repo
  await waitCycle(Math.max(5000, Math.min(CYCLE, (CLOSE - ny().m) * 60e3 + 30e3)));
}

// ---------- 3) Börsenschluss: alles glattstellen, Tagesbilanz ----------
const before = snap();
if (!closedDay && !S.swing) await sleep((+process.env.DAYBOT_CLOSE_WAIT_SEC || 90) * 1000); // letzte Kerzen abwarten
await settle(state, S, log, Date.now());
doLearn();
for (const tr of [...state.open]) {
  if (tr.swing) continue; // Swing-Positionen bleiben über Nacht offen
  try {
    const { bars } = await chart(tr.symbol, '5m', '5d');
    state.closed.push(settleAt(tr, bars.c[bars.t.length - 1], 'Handelsschluss', Date.now(), S));
    state.open = state.open.filter((x) => x !== tr);
  } catch (e) { log(`${tr.symbol} konnte nicht glattgestellt werden: ${e.message}`); }
}
state.equity = state.start_capital + state.closed.reduce((s, t) => s + t.pnl, 0);
doLearn();
await notify(before);
bot.status = 'beendet';
const day = state.closed.filter((t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(t.opened)) === today);
const pl = day.reduce((s, t) => s + t.pnl, 0), wins = day.filter((t) => t.pnl > 0).length;
const avgR = day.length ? day.reduce((s, t) => s + t.r, 0) / day.length : 0;
log(`Handelstag beendet: ${day.length} Trades, ${pl >= 0 ? '+' : ''}${pl.toFixed(0)} ${state.currency}`);
save(true);
if (!closedDay) await tg.send(`🏁 <b>Test-Bot: Handelstag beendet</b> (Modus ${tg.esc(S.mode_label)})\n${day.length} Trades · ${wins} Gewinner · Ø ${avgR >= 0 ? '+' : ''}${avgR.toFixed(2)} R · ${pl >= 0 ? '+' : ''}${tg.f(pl, 0)} ${state.currency}\n` +
  `Depot ${tg.f(state.equity, 0)} ${state.currency} (insgesamt ${state.closed.length} Trades)` +
  (state.open.some((t) => t.swing) ? `\n📌 Über Nacht gehalten: ${state.open.filter((t) => t.swing).map((t) => `${tg.esc(t.symbol)} ${t.side === 'long' ? 'L' : 'S'} (${tg.esc(t.swing.label)}, bis ${new Date(t.swing.expires).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })})`).join(', ')}` : '') +
  (() => { const tf = topFeatures(mem, 5, 3); return tf.best.length ? `\n🧠 Gelernt – läuft gut: ${tf.best.map((r) => `${tg.esc(featureText(r.key))} (${r.avg >= 0 ? '+' : ''}${r.avg.toFixed(2)} R, n=${r.n})`).join(' · ')}` +
    (tf.worst.length ? `\nläuft schlecht: ${tf.worst.map((r) => `${tg.esc(featureText(r.key))} (${r.avg.toFixed(2)} R, n=${r.n})`).join(' · ')}` : '') : ''; })() +
  (day.length ? '\n' + day.map((t) => `${t.pnl >= 0 ? '✅' : '❌'} ${tg.esc(t.symbol)} ${t.side === 'long' ? 'L' : 'S'} ${t.leverage}x [${tg.esc(S0.modes?.[t.mode]?.label || 'Safe')}]: ${t.r >= 0 ? '+' : ''}${t.r.toFixed(2)} R (${tg.esc(t.exit_reason)})`).join('\n') : ''));
