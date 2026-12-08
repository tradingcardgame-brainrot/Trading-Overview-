// Einstieg für GitHub Actions:  node scripts/run.mjs scan|settle|site
//  scan   = offene Spielgeld-Trades abrechnen, 500–1000 Aktien scannen, Top 10, neue Trades eröffnen
//  settle = nur offene Trades abrechnen (nach Börsenschluss)
//  site   = nur Universum + verzögerte Kurs-Schnappschüsse aktualisieren (bei Code-Änderungen)
import fs from 'node:fs';
import { refreshUniverse } from './universe.mjs';
import { scan } from './scan.mjs';
import { newState, settle, openTrades, rulesText } from './paper.mjs';
import { chart, pool, stats } from './yahoo.mjs';
import * as tg from './notify.mjs';
import { ensureFundamentals } from './sec.mjs';
import { tradeEventsText } from './events.mjs';

const REPO = process.env.GITHUB_REPOSITORY || '';
const SITE = REPO ? `https://${REPO.split('/')[0]}.github.io/${REPO.split('/')[1]}/` : '';
export const tradeEvents = (b, a, cur) => tradeEventsText(b, a, cur);

const mode = process.argv[2] || 'scan';
const D = 'site/data';
fs.mkdirSync(`${D}/bars`, { recursive: true });
// Status der Schlüssel (nur ja/nein, nie Werte) – wird in der App unter ⚙︎ angezeigt
const keyStatus = { alpaca_key_id: !!process.env.ALPACA_KEY_ID, alpaca_secret_key: !!process.env.ALPACA_SECRET_KEY,
  telegram_bot_token: !!process.env.TELEGRAM_BOT_TOKEN, telegram_chat_id: !!process.env.TELEGRAM_CHAT_ID, finnhub_key: !!process.env.FINNHUB_KEY, updated: Date.now() };
console.log('Secrets gefunden:', JSON.stringify(keyStatus));
fs.writeFileSync(`${D}/status.json`, JSON.stringify(keyStatus));

if (mode === 'notify-test') {
  if (!tg.enabled) { console.log('Kein Secret TELEGRAM_BOT_TOKEN hinterlegt.'); process.exit(0); }
  const ok = await tg.send(`👋 <b>Trade Radar ist verbunden.</b>\nAb jetzt bekommst du hier deine Wächter-Alarme, die Scanner-Top-10 und die Spielgeld-Ergebnisse.${SITE ? '\n' + SITE : ''}`);
  console.log(ok ? 'Telegram-Testnachricht gesendet ✓' : 'Telegram-Testnachricht fehlgeschlagen');
  process.exit(0);
}
const S = JSON.parse(fs.readFileSync('config/settings.json', 'utf8'));
if (mode === 'research') { await import('./research.mjs'); process.exit(0); }
if (mode === 'research-swing') { await import('./research-swing.mjs'); process.exit(0); }
const readJson = (p, d) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };

if (mode === 'report') { // Wochenbericht per Telegram (freitags nach US-Börsenschluss)
  const msg = weeklyReport(readJson(`${D}/paper.json`, null), readJson(`${D}/sessions.json`, []), readJson(`${D}/scan_history.json`, []));
  console.log(msg.replace(/<[^>]+>/g, ''));
  if (tg.enabled) await tg.send(msg);
  process.exit(0);
}
function modeLines(cl) {
  const by = {}; for (const t of cl) (by[t.mode || 'safe'] ||= []).push(t);
  const keys = Object.keys(by); if (keys.length < 2 && (keys[0] || 'safe') === 'safe') return '';
  return 'Nach Modus:\n' + keys.map((k) => { const a = by[k], r = a.reduce((s, t) => s + t.r, 0) / a.length;
    return `• ${tg.esc(S.modes?.[k]?.label || k)}: ${a.length} Trades · Ø ${r >= 0 ? '+' : ''}${r.toFixed(2)} R · ${Math.round((a.filter((t) => t.pnl > 0).length / a.length) * 100)} % Treffer`; }).join('\n') + '\n';
}
export function weeklyReport(P, sessions, scans, now = Date.now()) {
  const since = now - 7 * 864e5, cur = P?.currency || 'RT';
  const cl = (P?.closed || []).filter((t) => (t.closed || t.opened) >= since);
  const n = cl.length, wins = cl.filter((t) => t.pnl > 0).length, sum = cl.reduce((s, t) => s + t.pnl, 0);
  const avgR = n ? cl.reduce((s, t) => s + t.r, 0) / n : 0;
  const sorted = cl.slice().sort((a, b) => b.r - a.r);
  const line = (t) => `${tg.esc(t.symbol)} ${t.side === 'long' ? 'L' : 'S'} ${t.r >= 0 ? '+' : ''}${t.r.toFixed(2)} R (${tg.esc(t.exit_reason)})`;
  const reasons = {}; for (const t of cl) reasons[t.exit_reason] = (reasons[t.exit_reason] || 0) + 1;
  const ss = sessions.filter((x) => x.started >= since);
  const sc = scans.filter((x) => x.created >= since);
  const freq = {}; for (const x of sc) for (const y of x.top) freq[y.s] = (freq[y.s] || 0) + 1;
  const topSyms = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([s, k]) => `${s} (${k}×)`).join(', ');
  const verdict = n < 20 ? '🟡 Noch zu wenige Trades für eine Aussage (Faustregel: ab ca. 30).' : avgR > 0.05 ? '🟢 Positiver Schnitt nach Kosten.' : avgR < -0.05 ? '🔴 Negativer Schnitt nach Kosten – Regeln/Spread prüfen.' : '🟡 Etwa ±0 nach Kosten.';
  return `📊 <b>Wochenbericht Trade Radar</b> (${new Date(since).toLocaleDateString('de-DE')} – ${new Date(now).toLocaleDateString('de-DE')})\n\n` +
    `<b>Spielgeld-Depot</b>: ${n} Trades · Treffer ${n ? Math.round((wins / n) * 100) : 0} % · Ø ${avgR >= 0 ? '+' : ''}${avgR.toFixed(2)} R · ${sum >= 0 ? '+' : ''}${tg.f(sum, 0)} ${cur}\n` +
    `Kontostand ${tg.f(P?.equity ?? 0, 0)} ${cur} (Start ${tg.f(P?.start_capital ?? 0, 0)})\n` +
    (n ? `Ausstiege: ${Object.entries(reasons).map(([k, v]) => `${tg.esc(k)} ${v}`).join(', ')}\n` : '') +
    (n ? `Bester: ${line(sorted[0])}\nSchlechtester: ${line(sorted[n - 1])}\n` : '') +
    modeLines(cl) +
    `\n<b>Sessions</b>: ${ss.length}${ss.length ? ' · Ergebnis ' + ss.map((x) => `${(((x.end_equity - x.start_capital) / x.start_capital) * 100).toFixed(1)} %`).join(', ') : ''}\n` +
    `<b>Scans</b>: ${sc.length}${topSyms ? ' · am häufigsten oben: ' + topSyms : ''}\n\n${verdict}\n` +
    `<i>Deine echten Trades aus der App stehen nur im Journal auf dem Handy (nicht auf GitHub).</i>${SITE ? '\n' + SITE : ''}`;
}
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

if (process.env.ALPACA_KEY_ID) { // kurzer Verbindungstest der Kursquelle
  try { const { latestPrice } = await import('./alpaca.mjs'); const q = await latestPrice('AAPL'); console.log(`Alpaca-Test: AAPL letzter Kurs ${q?.p} (${q ? new Date(q.t).toISOString() : '–'}) ✓`); }
  catch (e) { console.log('Alpaca-Test fehlgeschlagen: ' + e.message); }
}
const universe = await refreshUniverse(`${D}/universe.json`, S);
console.log(`Modus: ${mode}, Universum: ${universe.length} Aktien`);
let state = readJson(`${D}/paper.json`, null) || newState(S);
state.rules = rulesText(S); state.currency = S.currency || state.currency;

const before = JSON.parse(JSON.stringify({ open: state.open, closed: state.closed }));
// Läuft der Dauer-Test-Bot, gehört ihm das Spielgeld-Depot -> hier nicht doppelt handeln/schreiben
const bot = readJson(`${D}/bot.json`, {});
const botActive = S.daily_bot !== false && ['läuft', 'wartet', 'Übergabe', 'startet'].includes(bot.status) && Date.now() - (bot.updated || 0) < 25 * 60e3;
const touchPaper = S.daily_bot === false ? true : mode === 'settle' && !botActive;
if (touchPaper && (mode === 'scan' || mode === 'settle')) await settle(state, S);
let top = readJson(`${D}/scan_latest.json`, { top: [] }).top;
if (mode === 'scan') {
  const res = scan(universe, S);
  const out = await res;
  top = out.top;
  if (touchPaper) openTrades(state, top, S);
  const slim = { ...out, top: top.map(({ _bars, _daily, ...x }) => x) };
  writeJson(`${D}/scan_latest.json`, slim);
  if (S.telegram_scan !== false) await tg.send(tg.scanMessage(slim, SITE));
  const hist = readJson(`${D}/scan_history.json`, []);
  hist.push({ created: out.created, top: slim.top.map((x) => ({ s: x.symbol, d: x.direction, score: x.score, avgR: x.calibration.avgR })) });
  writeJson(`${D}/scan_history.json`, hist.slice(-200));
  for (const x of top) writeJson(`${D}/bars/${x.symbol}.json`, { created: Date.now(), bars: round(x._bars), daily: x._daily ? round(x._daily) : null });
}
if (touchPaper) {
  writeJson(`${D}/paper.json`, state);
  for (const m of tradeEvents(before, state, state.currency)) await tg.send(m);
}
const extra = (process.env.SNAPSHOT_SYMBOLS || '').split(/[\s,;]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
await snapshots([...(S.snapshot_symbols || []), ...extra, ...(mode === 'scan' ? [] : top.map((x) => x.symbol))]);
if (extra.length) await ensureFundamentals(extra, console.log).catch((e) => console.log('Fundamentaldaten: ' + e.message));
console.log(`Fertig. Depot: ${state.equity.toFixed(2)} ${state.currency}, offen: ${state.open.length}, abgeschlossen: ${state.closed.length}`);
