// Schnell-Scanner: 500–1000 Aktien -> Filter -> Detail-Backtest -> Top 10 für kurzfristige Hebeltrades.
import fs from 'node:fs';
import { chart, pool, stats, prefetch, source } from './yahoo.mjs';
import { build } from '../site/core/scoring.js';
import { calibrate } from '../site/core/calibration.js';
import { analyze, DEFAULT_CFG } from '../site/core/analyze.js';
import { scoreFundamentals } from '../site/core/fundamentals.js';
import { marketRegime } from '../site/core/regime.js';
import { earningsInfo } from '../site/core/earnings.js';
import { ensureFundamentals } from './sec.mjs';
import { earningsCalendar } from './finnhub.mjs';

export function cfgFrom(S, fund = 0, extra = {}) {
  const feePct = (200 * (S.fee_eur ?? 1)) / (S.typical_amount_eur || 500); // Order-Gebühr Kauf+Verkauf in % des Einsatzes
  return { ...DEFAULT_CFG, spreadPct: S.spread_pct, leverage: S.leverage, maxLeverage: S.max_leverage, fundScore: fund, feePct, regimeDamp: S.regime_damp, ...extra };
}
/** Marktlage (SPY + QQQ) – auch von der Session genutzt. */
export async function getRegime(log = console.log) {
  try {
    const [a, b] = await Promise.all([chart('SPY', '5m', '5d'), chart('QQQ', '5m', '5d')]);
    const rg = marketRegime([{ sym: 'SPY', bars: a.bars }, { sym: 'QQQ', bars: b.bars }]);
    if (rg) log(`Marktlage: ${rg.label} (${rg.v.toFixed(2)}; ${rg.rows.map((x) => `${x.sym} ${x.chg != null ? (x.chg >= 0 ? '+' : '') + x.chg.toFixed(2) + ' %' : ''}`).join(', ')})`);
    return rg;
  } catch (e) { log('Marktlage nicht ermittelbar: ' + e.message); return null; }
}
function fundScore(sym) {
  try { return scoreFundamentals(JSON.parse(fs.readFileSync(`site/data/fundamentals/${sym}.json`, 'utf8'))).score; } catch { return 0; }
}
const atrPct = (ind) => (ind.atr[ind.n - 1] / ind.c[ind.n - 1]) * 100;

export async function scan(universe, S, log = console.log) {
  const t0 = Date.now();
  if (source === 'alpaca') {
    const n0 = universe.length;
    universe = universe.filter((u) => !u.s.includes('.'));
    log(`Kursquelle Alpaca: ${universe.length} US-Aktien (${n0 - universe.length} nicht-US übersprungen)`);
    // Vorabprüfung: ist die US-Börse überhaupt offen? (spart ~4 min Abruf, wenn nicht)
    try {
      const { bars } = await chart('SPY', '5m', '5d');
      const n = bars.t.length, age = n ? (Date.now() - bars.t[n - 1]) / 60000 : 1e9;
      if (age > 30) {
        log(`US-Börse geschlossen (letzte SPY-Kerze vor ${Math.round(age)} min) – Scan übersprungen.`);
        return { created: Date.now(), durationS: Math.round((Date.now() - t0) / 1000), marketClosed: true,
          funnel: { universe: universe.length, stage1Pass: 0, stage2: 0, rejects: { 'Markt geschlossen': universe.length } },
          errors: 0, settings: { spread_pct: S.spread_pct, leverage: S.leverage }, top: [], source, error: null, checked: 0 };
      }
    } catch (e) { log('SPY-Vorabprüfung fehlgeschlagen (' + e.message + ') – scanne trotzdem.'); }
    try { await prefetch(universe.map((u) => u.s), '5m', '5d'); } catch (e) { log('Alpaca-Abruf fehlgeschlagen: ' + e.message); }
  } else log('Kursquelle Yahoo (keine Alpaca-Schlüssel hinterlegt)');
  const regime = await getRegime(log);
  const earn = await earningsCalendar(8, log);
  if (earn) try { fs.writeFileSync('site/data/earnings.json', JSON.stringify({ created: Date.now(), list: earn })); } catch {}
  // ---- Stufe 1: alle Aktien, 5 Tage 5-min-Kerzen ----
  const deadline = t0 + (S.stage1_max_min ?? 10) * 60e3;
  const okBefore = stats.ok;
  const { results: s1, stopped } = await pool(universe, S.concurrency || 6, async (u) => {
    const { bars, meta } = await chart(u.s, '5m', '5d');
    const n = bars.t.length;
    if (n < 150) return { s: u.s, reject: 'zu wenig Daten' };
    const ageMin = (Date.now() - bars.t[n - 1]) / 60000;
    if (ageMin > 30) return { s: u.s, reject: 'Markt geschlossen' };
    const price = bars.c[n - 1];
    if (price < S.min_price) return { s: u.s, reject: 'Kurs zu niedrig' };
    let dv = 0; for (let i = 0; i < n; i++) dv += bars.c[i] * bars.v[i];
    const days = new Set(bars.t.map((t) => new Date(t).toISOString().slice(0, 10))).size || 1;
    if (dv / days < S.min_dollar_volume) return { s: u.s, reject: 'zu wenig Umsatz' };
    const ei = earningsInfo(u.s, earn);
    if (ei && ei.risk !== 'gering' && S.skip_earnings !== false) return { s: u.s, reject: 'Quartalszahlen heute/morgen' };
    const c = cfgFrom(S, fundScore(u.s), { regime });
    const b = build(bars, null, c);
    const ap = atrPct(b.ind);
    if (ap < S.min_atr_pct || ap > S.max_atr_pct) return { s: u.s, reject: 'Schwankung unpassend' };
    const r = analyze(bars, null, c, null, b);
    if (!r.direction) return { s: u.s, reject: 'kein Signal' };
    if (r.plan.rr < 1) return { s: u.s, reject: 'CRV < 1' };
    if (!r.bestLev) return { s: u.s, reject: 'kein Hebel mit KO hinter Stop' };
    return { s: u.s, name: meta.name || u.n, pass: true, score: r.score };
  }, {
    // Abbruch: nach 30 Abrufen kein einziger Erfolg (Quelle blockiert) oder Zeitbudget aufgebraucht
    stopIf: (done) => (done >= 30 && stats.ok === okBefore) || Date.now() > deadline,
    progress: (d, n) => log(`  … ${d}/${n} geprüft (ok ${stats.ok}, Fehler ${stats.fail}${Object.keys(stats.http).length ? ', HTTP ' + JSON.stringify(stats.http) : ''})`),
  });
  const blocked = stats.ok === okBefore;
  if (stopped) log(blocked ? `ABBRUCH: Kursquelle liefert nichts (${stats.lastError})` : 'Zeitbudget Stufe 1 erreicht – Rest übersprungen');
  const errors = s1.filter((x) => x?.error).length;
  const passed = s1.filter((x) => x?.pass).sort((a, b) => Math.abs(b.score) - Math.abs(a.score)).slice(0, S.stage2_size || 40);
  log(`Stufe 1: ${universe.length} geprüft, ${s1.filter((x) => x?.pass).length} bestanden, ${errors} Fehler (${((Date.now() - t0) / 1000).toFixed(0)} s)`);

  // ---- Stufe 2: Detail mit 60 Tagen Historie + Tagestrend + Backtest ----
  if (source === 'alpaca' && passed.length) {
    try { await prefetch(passed.map((x) => x.s), '5m', '60d'); await prefetch(passed.map((x) => x.s), '1d', '1y'); } catch (e) { log('Alpaca-Abruf Stufe 2 fehlgeschlagen: ' + e.message); }
  }
  if (passed.length) await ensureFundamentals(passed.map((x) => x.s), log).catch((e) => log('Fundamentaldaten: ' + e.message));
  const { results: s2 } = await pool(passed, Math.min(4, S.concurrency || 4), async (x) => {
    const [{ bars, meta }, d] = await Promise.all([chart(x.s, '5m', '60d'), chart(x.s, '1d', '1y').catch(() => null)]);
    const fund = fundScore(x.s);
    const c = cfgFrom(S, fund, { regime, earnings: earningsInfo(x.s, earn) });
    const b = build(bars, d?.bars, c);
    const cal = calibrate(b, c);
    const r = analyze(bars, d?.bars, c, cal, b);
    const ci = r.calibration;
    const shrunk = ci.n ? ci.avgR * (ci.n / (ci.n + 30)) : -1;
    const rank = shrunk + 0.002 * Math.abs(r.score) + 0.05 * Math.min(r.plan.rr, 3) + (ci.status === 'ok' ? 0 : -0.5);
    return {
      symbol: x.s, name: x.name || meta.name, price: r.price, direction: r.direction, score: r.score,
      calibration: { hitRate: ci.hitRate, avgR: ci.avgR, n: ci.n ?? 0, status: ci.status, ciLow: ci.ciLow, ciHigh: ci.ciHigh },
      plan: r.plan, side: r.side, atr: r.atr, bestLev: r.bestLev?.leverage || null, ko: r.bestLev?.ko || null,
      ampel: r.ampel, patterns: [...new Set(r.active.map((a) => a.short))], rank,
      support: r.support, resistance: r.resistance, lastBar: r.lastTime,
      rawScore: r.rawScore, regimeAgainst: r.regimeAgainst, earnings: r.earnings, fund,
      managed: cal.managed ? { avgR: cal.managed.avgR, n: cal.managed.n } : null, plain: cal.plain ? { avgR: cal.plain.avgR, n: cal.plain.n } : null,
      _bars: bars, _daily: d?.bars,
    };
  });
  const good = s2.filter((x) => x && !x.error && x.direction && x.plan.rr >= (S.scan_min_rr ?? 1.2) && x.bestLev);
  const top = good.sort((a, b) => b.rank - a.rank).slice(0, S.top_n || 10);
  log(`Stufe 2: ${passed.length} im Detail, Top ${top.length}: ${top.map((x) => x.symbol).join(', ')} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  const rejects = {};
  for (const x of s1) if (x?.reject) rejects[x.reject] = (rejects[x.reject] || 0) + 1;
  return {
    created: Date.now(), durationS: Math.round((Date.now() - t0) / 1000),
    funnel: { universe: universe.length, stage1Pass: s1.filter((x) => x?.pass).length, stage2: passed.length, rejects },
    errors, settings: { spread_pct: S.spread_pct, leverage: S.leverage, fee_eur: S.fee_eur ?? 1 }, top,
    regime: regime ? { v: regime.v, dir: regime.dir, label: regime.label, rows: regime.rows.map(({ sym, v, chg }) => ({ sym, v, chg })) } : null,
    earningsSource: earn ? 'finnhub' : null,
    source, error: blocked ? (source === 'yahoo'
      ? 'Yahoo blockiert Anfragen von GitHub-Servern (HTTP 429). Lösung: kostenlose Alpaca-Schlüssel als GitHub-Secrets hinterlegen (siehe README).'
      : `Alpaca liefert keine Daten: ${stats.lastError}`) : null,
    checked: s1.filter(Boolean).length,
  };
}
