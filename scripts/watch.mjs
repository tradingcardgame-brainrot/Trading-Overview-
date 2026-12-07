// Trade-Wächter: überwacht EINEN deiner echten Trades auf GitHub (auch wenn die App zu ist)
// und schickt dir per Telegram: JETZT KAUFEN / JETZT VERKAUFEN (Ziel, Stop, Knock-out, Haltedauer, Börsenschluss).
// Gestartet von der App über "Trade starten". Kurs: Alpaca (Echtzeit-Trades der Börse IEX), Abfrage alle 30 s.
import * as alp from './alpaca.mjs';
import * as tg from './notify.mjs';
import { manageStop } from '../site/core/manage.js';
import { analyze, DEFAULT_CFG } from '../site/core/analyze.js';

const t = JSON.parse(process.env.TRADE || '{}');
const POLL = (+process.env.WATCH_POLL_SEC || 30) * 1000;
const MAX_MS = (+process.env.WATCH_MAX_MIN || 345) * 60e3;
const now = () => Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const D = t.side === 'long' ? 1 : -1, sym = t.symbol, L = t.leverage || 10;
const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', weekday: 'short', hour12: false });
function nyMin(ms) { const p = nyFmt.formatToParts(new Date(ms)); return { m: (+p.find((x) => x.type === 'hour').value % 24) * 60 + +p.find((x) => x.type === 'minute').value, wd: p.find((x) => x.type === 'weekday').value }; }
const marketOpen = (ms) => { const { m, wd } = nyMin(ms); return wd !== 'Sat' && wd !== 'Sun' && m >= 570 && m < 960; };
const ret = (p, e) => L * ((p - e) / e) * D - (t.spreadPct ?? 1) / 100;
const head = `<b>${tg.esc(sym)} ${D > 0 ? 'LONG' : 'SHORT'} ${L}x</b>`;

if (!sym || !alp.enabled || !tg.enabled) {
  console.log(`Abbruch: Symbol ${sym || '–'}, Alpaca ${alp.enabled ? 'ok' : 'fehlt'}, Telegram ${tg.enabled ? 'ok' : 'fehlt'}`);
  process.exit(0);
}
if (sym.includes('.')) { await tg.send(`⚠️ ${head}: Der Wächter kann nur US-Aktien überwachen.`); process.exit(0); }

let status = t.status === 'wartet' ? 'wartet' : 'aktiv';
let entry = t.entryFill ?? t.entry, entryAt = t.entryAt || now();
const start = now(), created = t.createdAt || start;
let warnedStop = false, warnedClose = false, warnedFlip = false, fails = 0;
const stop0 = t.stop0 ?? t.stop;
let stop = t.stop, best = entry, lastToldStop = stop, lastSignal = 0;
const R0 = () => Math.abs(entry - stop0);
async function checkSignal(ts) { // alle 5 min: kippt das Signal gegen den Trade?
  if (warnedFlip || ts - lastSignal < 5 * 60e3) return;
  lastSignal = ts;
  try {
    const bars = (await alp.barsMany([sym], '5m', 5))[sym];
    if (!bars || bars.t.length < 100) return;
    const r = analyze(bars, null, { ...DEFAULT_CFG, spreadPct: t.spreadPct ?? 1, leverage: L }, null);
    if (r.direction === -D) { warnedFlip = true; await tg.send(`🔄 ${head}: <b>Signal ist gekippt</b> (Score ${r.score > 0 ? '+' : ''}${r.score.toFixed(0)} = ${r.direction > 0 ? 'LONG' : 'SHORT'}). Ausstieg erwägen – Kurs ${tg.f(r.price)}.`); }
  } catch (e) { console.log('Signal-Check: ' + e.message); }
}
await tg.send(`👁 ${head}: Wächter läuft\n${status === 'aktiv' ? `Einstieg ${tg.f(entry)}` : `wartet auf ${t.entryMode === 'limit' ? 'Limit' : 'Ausbruch'} bei ${tg.f(t.entry)}`} · Stop ${tg.f(t.stop)} · Ziel ${tg.f(t.target)} · KO ~${tg.f(t.ko)} · max. ${t.holdMin} min${t.atr ? '\nStop wird ab +1 R automatisch nachgezogen – du bekommst dann eine Nachricht.' : ''}`);

async function finish(price, reason, emoji) {
  const r = ret(price, entry);
  await tg.send(`${emoji} ${head}: <b>JETZT VERKAUFEN – ${tg.esc(reason)}</b>\nKurs ${tg.f(price)} · Schein ca. ${r >= 0 ? '+' : ''}${(r * 100).toFixed(1)} %${t.amount ? ` (≈ ${t.amount * r - 2 * (t.feeEur || 0) >= 0 ? '+' : ''}${tg.f(t.amount * r - 2 * (t.feeEur || 0), 0)} € nach Gebühren)` : ''}`);
  console.log(`Ende: ${reason} @ ${price}`);
  process.exit(0);
}

while (now() - start < MAX_MS) {
  const ts = now();
  if (!marketOpen(ts)) {
    if (status === 'aktiv' && marketOpen(entryAt)) {
      const q = await alp.latestPrice(sym).catch(() => null);
      await finish(q?.p ?? entry, 'Börse geschlossen', '🔔');
    }
    if (ts - start > 20 * 60e3 && status === 'wartet') { await tg.send(`⏸ ${head}: Börse geschlossen – Wächter beendet (Einstieg nicht erreicht).`); process.exit(0); }
    await sleep(60e3); continue; // vor Handelsbeginn warten
  }
  let q = null;
  try { q = await alp.latestPrice(sym); fails = 0; } catch (e) { fails++; console.log('Kursabruf: ' + e.message); if (fails === 10) await tg.send(`⚠️ ${head}: Kursabruf klappt seit 5 min nicht (${tg.esc(e.message)}). Bitte selbst im Blick behalten.`); }
  if (q) {
    const p = q.p;
    if (status === 'wartet') {
      const hit = t.entryMode === 'limit' ? (p - t.entry) * D <= 0 : (p - t.entry) * D >= 0;
      if (hit) {
        status = 'aktiv'; entry = p; entryAt = ts; best = p;
        await tg.send(`🟦 ${head}: <b>JETZT KAUFEN</b> – ${t.entryMode === 'limit' ? 'Limit' : 'Ausbruch'} erreicht\nKurs ${tg.f(p)} · Knock-out ${D > 0 ? 'Long' : 'Short'} ~${L}x, KO ~${tg.f(t.ko)} · Einsatz ~${tg.f(t.amount, 0)} €\nStop ${tg.f(t.stop)} · Ziel ${tg.f(t.target)}`);
      } else if (ts - created > t.holdMin * 60e3) {
        await tg.send(`⏹ ${head}: Einstieg bei ${tg.f(t.entry)} nicht erreicht – Trade verworfen.`); process.exit(0);
      }
    } else {
      if ((p - t.ko) * D <= 0) await finish(p, 'Knock-out-Schwelle erreicht', '💥');
      if ((p - stop) * D <= 0) await finish(p, stop === stop0 ? 'Stop erreicht' : 'nachgezogener Stop erreicht', '🛑');
      if ((p - t.target) * D >= 0) await finish(p, 'Ziel erreicht', '🎯');
      if (ts - entryAt > t.holdMin * 60e3) await finish(p, 'Haltedauer abgelaufen', '⏰');
      const toStop = Math.abs(entry - stop), left = (p - stop) * D;
      if (!warnedStop && stop === stop0 && toStop > 0 && left < 0.3 * toStop) { warnedStop = true; await tg.send(`⚠️ ${head}: Kurs ${tg.f(p)} nähert sich dem Stop ${tg.f(stop)}.`); }
      // Stop nachziehen: ab +1 R auf Einstieg, ab +1,5 R mitlaufend (1 ATR Abstand)
      best = D > 0 ? Math.max(best, p) : Math.min(best, p);
      const m = manageStop({ side: t.side, entry, stop0, stop, best }, t.atr || 0);
      if (m.stop !== stop) {
        stop = m.stop;
        if (Math.abs(stop - lastToldStop) >= 0.25 * R0() || m.why === 'breakeven' && lastToldStop === stop0) {
          lastToldStop = stop;
          await tg.send(`🔒 ${head}: <b>Stop nachziehen auf ${tg.f(stop)}</b> (${m.why === 'breakeven' ? 'Einstieg – Trade ist abgesichert' : 'läuft mit dem Kurs'}). Kurs ${tg.f(p)}, +${m.favR.toFixed(1).replace('.', ',')} R erreicht. In Trade Republic die Stop-Order anpassen.`);
        }
      }
      await checkSignal(ts);
      if (!warnedClose && 960 - nyMin(ts).m <= 10) { warnedClose = true; await tg.send(`🔔 ${head}: Börsenschluss in 10 min – Daytrade jetzt verkaufen (Kurs ${tg.f(p)}).`); }
    }
  }
  await sleep(POLL);
}
await tg.send(`⏱ ${head}: Wächter-Laufzeit (max. ~6 h bei GitHub) erreicht – bitte selbst im Blick behalten.`);
