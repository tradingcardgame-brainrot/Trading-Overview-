// Telegram-Texte für eröffnete/geschlossene Spielgeld-Trades (Scanner-Depot und Test-Bot).
import * as tg from './notify.mjs';
export function tradeEventsText(before, after, cur, label = 'Spielgeld') {
  const msgs = [];
  const openedIds = new Set(before.open.map((t) => t.id)), closedBefore = new Set(before.closed.map((t) => t.id));
  for (const t of after.open) if (!openedIds.has(t.id))
    msgs.push(`💼 <b>${label}: ${tg.esc(t.symbol)} ${t.side === 'long' ? 'LONG' : 'SHORT'} ${t.leverage}x eröffnet</b>\nEinstieg ${tg.f(t.entry)} · Stop ${tg.f(t.stop)} · Ziel ${t.target != null ? tg.f(t.target) : 'Schluss > SMA5'} · Einsatz ${tg.f(t.amount, 0)} ${cur}` +
      (t.swing ? `\n📅 Swing: ${tg.esc(t.swing.label)} – Haltedauer bis ${new Date(t.swing.expires).toLocaleDateString('de-DE', { weekday: 'long', day: '2-digit', month: '2-digit' })}, Stop bewusst weit` : '') +
      (t.konter ? `\n🔁 Konter: ${tg.esc(t.konter.type === 'falle' ? 'Falle' : t.konter.type === 'uebertreibung' ? 'Übertreibung' : 'Zweite Welle')} nach Muster „${tg.esc(t.konter.src)}“` : '') +
      (t.decision ? `\n🎲 Signal ${t.decision.sig.toFixed(2)} + Erfahrung ${t.decision.exp >= 0 ? '+' : ''}${t.decision.exp.toFixed(2)} → ${t.decision.total.toFixed(2)}` : ''));
  for (const t of after.closed) if (!closedBefore.has(t.id))
    msgs.push(`${t.pnl >= 0 ? '✅' : '❌'} <b>${label}: ${tg.esc(t.symbol)} geschlossen (${tg.esc(t.exit_reason)})</b>\nErgebnis ${t.pnl >= 0 ? '+' : ''}${tg.f(t.pnl, 0)} ${cur} (${t.r >= 0 ? '+' : ''}${t.r.toFixed(2)} R) · Depot ${tg.f(after.equity, 0)} ${cur}`);
  return msgs;
}
