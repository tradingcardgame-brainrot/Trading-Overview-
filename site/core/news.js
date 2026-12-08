// News-Bewertung ohne KI: einfache Finanz-Wortliste auf Überschriften (Englisch, wie bei US-Meldungen üblich).
// Wert je Meldung = (positive − negative Treffer), auf −2…+2 begrenzt; „not/no/fails to“ dreht das Vorzeichen.
// Tageswert = Summe der Meldungen eines Handelstags (bis −6…+6 gekappt).
// Das ist bewusst simpel und nachvollziehbar; ob es etwas vorhersagt, prüft der Forschungs-Lauf.
const POS = ['beat', 'beats', 'tops', 'exceed', 'exceeds', 'surpass', 'record', 'raises', 'raised', 'boost', 'boosts', 'upgrade', 'upgrades', 'upgraded',
  'outperform', 'buy rating', 'strong', 'surge', 'surges', 'soar', 'soars', 'jump', 'jumps', 'rally', 'rallies', 'gain', 'gains', 'growth', 'profit',
  'approval', 'approved', 'approves', 'wins', 'win', 'awarded', 'contract', 'partnership', 'buyback', 'repurchase', 'dividend increase', 'expands', 'launch',
  'breakthrough', 'bullish', 'upbeat', 'optimistic', 'accelerat', 'higher guidance', 'raises guidance', 'raises outlook', 'acquire', 'deal', 'rebound'];
const NEG = ['miss', 'misses', 'missed', 'below estimates', 'cut', 'cuts', 'lowers', 'lowered', 'downgrade', 'downgrades', 'downgraded', 'underperform',
  'sell rating', 'weak', 'plunge', 'plunges', 'sink', 'sinks', 'tumble', 'tumbles', 'drop', 'drops', 'fall', 'falls', 'slump', 'loss', 'losses', 'decline',
  'lawsuit', 'sue', 'sued', 'probe', 'investigation', 'subpoena', 'fraud', 'recall', 'halt', 'halts', 'delay', 'delays', 'layoff', 'layoffs', 'bankruptcy',
  'default', 'warning', 'warns', 'bearish', 'downbeat', 'concern', 'concerns', 'fine', 'fined', 'penalty', 'ban', 'bans', 'tariff', 'tariffs', 'sanction',
  'sanctions', 'antitrust', 'resign', 'resigns', 'short seller', 'dilution', 'offering', 'restatement', 'guidance cut', 'cuts guidance', 'lowers guidance'];
const NEGATE = /\b(not|no|fails? to|without)\b/;
const re = (w) => new RegExp(`\\b${w.replace(/ /g, '\\s+')}`, 'i');
const POSR = POS.map(re), NEGR = NEG.map(re);

export function headlineScore(text) {
  const s = String(text || '').toLowerCase();
  let p = 0, q = 0; for (const r of POSR) if (r.test(s)) p++; for (const r of NEGR) if (r.test(s)) q++;
  let v = Math.max(-2, Math.min(2, p - q));
  if (v && NEGATE.test(s)) v = -v * 0.5;
  return v;
}

/** News-Liste [{t: ms, headline, symbols}] -> Funktion (Tageskerzen-Index) -> Tageswert für ein Symbol. */
export function newsByDay(dayTimes, items, sym) {
  // Meldung zählt für den Handelstag, an dessen Schluss (16:00 NY ≈ 21:00/22:00 UTC) sie bekannt war
  const vals = new Float64Array(dayTimes.length), counts = new Int32Array(dayTimes.length);
  const closeOf = (t) => t + 7 * 3600e3; // Tageskerze (00:00 NY/04-05 UTC) -> grob Börsenschluss
  const sorted = items.filter((x) => !sym || x.symbols?.includes(sym)).sort((a, b) => a.t - b.t);
  let j = 0;
  for (let i = 0; i < dayTimes.length; i++) {
    const end = closeOf(dayTimes[i] + 12 * 3600e3), start = i ? closeOf(dayTimes[i - 1] + 12 * 3600e3) : -Infinity;
    while (j < sorted.length && sorted[j].t <= end) { if (sorted[j].t > start) { vals[i] += headlineScore(sorted[j].headline); counts[i]++; } j++; }
    vals[i] = Math.max(-6, Math.min(6, vals[i]));
  }
  return { at: (i) => vals[i], vals, counts };
}
