// Erfahrungs-Gedächtnis (ohne KI): merkt sich aus jedem abgeschlossenen Spielgeld-Trade, wie Merkmale
// (Aktie, Richtung, Muster, Tageszeit, Marktlage, Signalstärke) gelaufen sind, und schätzt daraus neue Chancen.
//
// Entscheidung im Modus „Ultra High Risk“:  Gesamt = 50 % Signal + 50 % Erfahrung
//   Signal    = |Score| / 100                                  (0,25 … 1)
//   Erfahrung = Ø über alle Merkmale des Kandidaten von
//               Summe R / (n + 5)          <- vorsichtiger Schnitt, wenige Trades zählen wenig
//             + 0,3 / √(n + 1)             <- Neugier-Bonus: Unbekanntes wird ausprobiert, schrumpft mit Erfahrung
//   gehandelt wird ab Gesamt ≥ 0,15
export const LEARN = { k0: 5, explore: 0.3, wSignal: 0.5, wExp: 0.5, threshold: 0.15 };

const nyMin = (ms) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date(ms));
  return (+p.find((x) => x.type === 'hour').value % 24) * 60 + +p.find((x) => x.type === 'minute').value;
};
export const FEATURE_LABEL = { aktie: 'Aktie', richtung: 'Richtung', 'aktie+richtung': 'Aktie + Richtung', markt: 'Marktlage', zeit: 'Tageszeit', score: 'Signalstärke', muster: 'Muster' };

export function features(x, now = Date.now()) {
  const side = x.direction > 0 ? 'long' : 'short', m = nyMin(now), s = Math.abs(x.score);
  const zeit = m < 600 ? 'erste 30 min' : m < 690 ? 'Vormittag' : m < 840 ? 'Mittag' : 'letzte 2 h';
  return [`aktie:${x.symbol}`, `richtung:${side}`, `aktie+richtung:${x.symbol} ${side}`, `markt:${x.regimeAgainst ? 'gegen Markt' : 'mit/neutral'}`,
    `zeit:${zeit}`, `score:${s >= 60 ? '60+' : s >= 40 ? '40–59' : '25–39'}`, ...(x.patterns || []).map((p) => `muster:${p} ${side}`)];
}

export const newMemory = () => ({ v: 1, updated: 0, seen: [], f: {} });

/** Abgeschlossene Trades einlernen (jeder Trade nur einmal). Gibt Anzahl neu gelernter Trades zurück. */
export function learn(mem, closed) {
  const seen = new Set(mem.seen); let k = 0;
  for (const t of closed) {
    if (!t.features || seen.has(t.id) || !isFinite(t.r)) continue;
    for (const f of t.features) {
      const e = (mem.f[f] ||= { n: 0, sum: 0, w: 0 });
      e.n++; e.sum += t.r; if (t.r > 0) e.w++;
    }
    seen.add(t.id); mem.seen.push(t.id); k++;
  }
  if (mem.seen.length > 5000) mem.seen = mem.seen.slice(-5000);
  if (k) mem.updated = Date.now();
  return k;
}

export function estimate(mem, feats, o = LEARN) {
  const parts = feats.map((k) => {
    const e = mem?.f?.[k] || { n: 0, sum: 0, w: 0 };
    return { k, n: e.n, avg: e.n ? e.sum / e.n : null, val: e.sum / (e.n + o.k0) + o.explore / Math.sqrt(e.n + 1) };
  });
  const v = parts.reduce((s, p) => s + p.val, 0) / Math.max(1, parts.length);
  return { v: Math.max(-1, Math.min(1, v)), parts, known: Math.min(...parts.map((p) => p.n)) };
}

export function decide(x, mem, now = Date.now(), o = LEARN) {
  const feats = features(x, now), est = estimate(mem, feats, o);
  const sig = Math.min(1, Math.abs(x.score) / 100);
  const total = o.wSignal * sig + o.wExp * est.v;
  return { sig, exp: est.v, total, go: x.direction !== 0 && total >= o.threshold, feats, parts: est.parts };
}

/** Beste/schlechteste gelernte Merkmale (für App und Telegram). */
export function topFeatures(mem, minN = 3, k = 5) {
  const rows = Object.entries(mem?.f || {}).filter(([, e]) => e.n >= minN).map(([key, e]) => ({ key, n: e.n, avg: e.sum / e.n, win: e.w / e.n }));
  rows.sort((a, b) => b.avg - a.avg);
  return { best: rows.slice(0, k), worst: rows.slice(-k).reverse().filter((r) => r.avg < 0), total: rows.length };
}
export const featureText = (key) => { const [g, v] = key.split(/:(.*)/s); return `${FEATURE_LABEL[g] || g}: ${v}`; };
