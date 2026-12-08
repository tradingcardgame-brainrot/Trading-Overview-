// Gemeinsam für Spielgeld-Session und Dauer-Test-Bot: Kandidat mit frischen Kursen neu bewerten.
import { chart } from './yahoo.mjs';
import { cfgFrom } from './scan.mjs';
import { build } from '../site/core/scoring.js';
import { calibrate } from '../site/core/calibration.js';
import { analyze } from '../site/core/analyze.js';
import { konterSignals, calibrateKonter, konterNow } from '../site/core/second.js';

export function makeEvaluator(S) {
  const cache = new Map(); // Backtest je Aktie 1 h zwischenspeichern
  return async function evaluateCandidate(c, regime = null) {
    const { bars } = await chart(c.symbol, '5m', '60d');
    let entry = cache.get(c.symbol);
    if (!entry || Date.now() - entry.t > 3600e3) {
      const d = await chart(c.symbol, '1d', '1y').catch(() => null);
      const cfg = cfgFrom(S, 0, { regime });
      const b0 = build(bars, d?.bars, cfg);
      entry = { t: Date.now(), cal: calibrate(b0, cfg), kcal: calibrateKonter(b0, cfg), daily: d?.bars };
      cache.set(c.symbol, entry);
    }
    if ((Date.now() - bars.t[bars.t.length - 1]) / 60000 > 30) return null; // Markt zu
    const r = analyze(bars, entry.daily, cfgFrom(S, 0, { regime, earnings: c.earnings || null }), entry.cal);
    const ci = r.calibration, kn = konterNow(r.built);
    const ks = kn ? (entry.kcal.byType[kn.type]?.n >= (S.konter_min_n ?? 8) ? entry.kcal.byType[kn.type] : entry.kcal.all) : null;
    return { symbol: c.symbol, price: r.price, direction: r.direction, score: r.score, plan: r.plan, bestLev: r.bestLev?.leverage || null, atr: r.atr,
      patterns: r.active.filter((p) => p.dir === r.direction).map((p) => p.key), regimeAgainst: r.regimeAgainst,
      konter: kn ? { ...kn, stats: { n: ks.n, avgR: ks.avgR, grossR: ks.grossR, hitRate: ks.hitRate, scope: ks === entry.kcal.all ? 'alle Konter-Arten' : 'diese Art' } } : null,
      konterAll: { n: entry.kcal.all.n, avgR: entry.kcal.all.avgR, grossR: entry.kcal.all.grossR },
      calibration: { hitRate: ci.hitRate, avgR: ci.avgR, n: ci.n ?? 0, status: ci.status, grossR: ci.grossR, avgCostR: ci.avgCostR, stopPct: ci.stopPct } };
  };
}
