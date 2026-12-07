// Persönliche Telegram-Nachrichten (nur an dich). Secrets: TELEGRAM_BOT_TOKEN, optional TELEGRAM_CHAT_ID.
// Fehlt die Chat-ID, wird sie aus der letzten Nachricht an den Bot ermittelt (vorher /start an den Bot schicken).
const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
let chatId = process.env.TELEGRAM_CHAT_ID || '';
export const enabled = !!TOKEN;
const api = (m) => `https://api.telegram.org/bot${TOKEN}/${m}`;

async function findChatId() {
  try {
    const r = await fetch(api('getUpdates'), { signal: AbortSignal.timeout(15000) });
    const js = await r.json();
    const msgs = (js.result || []).map((u) => u.message || u.edited_message).filter(Boolean);
    const last = msgs[msgs.length - 1];
    if (last?.chat?.id) {
      chatId = String(last.chat.id);
      console.log(`Telegram: Chat-ID gefunden: ${chatId} (optional als Secret TELEGRAM_CHAT_ID speichern)`);
    } else console.log('Telegram: keine Chat-ID gefunden – bitte im Telegram-Chat mit deinem Bot /start schicken und erneut testen.');
  } catch (e) { console.log('Telegram getUpdates fehlgeschlagen: ' + e.message); }
  return chatId;
}

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
export { esc };

/** Nachricht senden (HTML: <b>fett</b>). Fehler brechen nie den Lauf ab. */
export async function send(html) {
  if (!TOKEN) return false;
  if (!chatId && !(await findChatId())) return false;
  try {
    const r = await fetch(api('sendMessage'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ chat_id: chatId, text: html.slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true }),
    });
    const js = await r.json();
    if (!js.ok) console.log('Telegram-Fehler: ' + js.description);
    return !!js.ok;
  } catch (e) { console.log('Telegram senden fehlgeschlagen: ' + e.message); return false; }
}

const f = (x, d = 2) => (x == null || !isFinite(x) ? '–' : Number(x).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d }));
export { f };
const dot = (c) => (c === '#22c55e' ? '🟢' : c === '#ef4444' ? '🔴' : '🟡');

export function scanMessage(out, siteUrl) {
  if (out.error) return `⚠️ <b>Scanner-Problem</b>\n${esc(out.error)}`;
  if (out.marketClosed) return `📡 <b>Scanner</b>: US-Börse ist gerade geschlossen – kein Scan. Reguläre Handelszeit: 15:30–22:00 Uhr (deutsche Zeit, Ausnahmen bei Zeitumstellung/Feiertagen).`;
  if (!out.top.length) return `📡 <b>Scanner</b>: ${out.funnel.universe} Aktien geprüft – aktuell keine Kandidaten (Börse zu oder keine stimmigen Signale).`;
  const lines = out.top.map((x, i) => {
    const ci = x.calibration;
    return `${i + 1}. ${dot(x.ampel?.color)} <b>${esc(x.symbol)}</b> ${x.direction > 0 ? 'LONG' : 'SHORT'} · Score ${x.score > 0 ? '+' : ''}${x.score.toFixed(0)}\n` +
      `    Kurs ${f(x.price)} · Stop ${f(x.plan.stop)} · Ziel ${f(x.plan.target)} · CRV ${f(x.plan.rr)} · ${x.bestLev ? x.bestLev + 'x' : 'kein Hebel'}\n` +
      `    hist. ${ci.hitRate != null ? (ci.hitRate * 100).toFixed(0) + ' %' : '–'} / Ø ${ci.avgR != null ? (ci.avgR >= 0 ? '+' : '') + ci.avgR.toFixed(2) + ' R' : '–'} (n=${ci.n})`;
  });
  return `📡 <b>Scanner Top ${out.top.length}</b> (${out.funnel.universe} geprüft)\n\n${lines.join('\n')}\n\n🟢 = stimmig · 🟡 = gemischt · 🔴 = eher nicht${siteUrl ? `\n${siteUrl}` : ''}`;
}
