// Datenquellen im Browser:
//  - Twelve Data (kostenloser Key): Kursverlauf 5-min (~64 Handelstage) + Tageskerzen, Echtzeit US.
//  - Finnhub (kostenloser Key): Echtzeit-Trades per WebSocket (US-Aktien) -> aktualisiert die laufende Kerze.
//  - Scanner-Schnappschuss (data/bars/SYMBOL.json): verzögert, 2x täglich, auch für .DE-Aktien.
//  - Demo: simulierte Kurse.
import { demoBars, toDaily } from './core/demo.js';

const TD = 'https://api.twelvedata.com';
const BAR_MS = 5 * 60e3;
export const isUS = (s) => !s.includes('.');

class RateQueue { // Twelve Data Free: max. 8 Anfragen/Minute
  constructor(perMin = 8) { this.perMin = perMin; this.stamps = []; this.chain = Promise.resolve(); this.used = 0; }
  run(fn) {
    const job = this.chain.then(async () => {
      for (;;) {
        const now = Date.now();
        this.stamps = this.stamps.filter((t) => now - t < 61e3);
        if (this.stamps.length < this.perMin) break;
        await new Promise((r) => setTimeout(r, 61e3 - (now - this.stamps[0]) + 50));
      }
      this.stamps.push(Date.now()); this.used++;
      return fn();
    });
    this.chain = job.catch(() => {});
    return job;
  }
}

function parseTD(js) {
  if (js.status === 'error') {
    const m = String(js.message || '');
    if (/plan|upgrad|Grow|Venture|Pro\b/i.test(m)) throw Object.assign(new Error('Diese Aktie ist im kostenlosen Twelve-Data-Plan nicht enthalten.'), { canSnapshot: true });
    if (/symbol|not found|invalid/i.test(m)) throw Object.assign(new Error('Twelve Data kennt dieses Kürzel nicht (deutsche Aktien mit .DE, z. B. SAP.DE).'), { canSnapshot: true });
    if (/credits|limit|minute/i.test(m)) throw new Error('Twelve-Data-Limit erreicht (8 Abrufe/Minute bzw. 800/Tag) – kurz warten.');
    throw new Error(`Twelve Data: ${m}`);
  }
  const vals = (js.values || []).slice().reverse();
  const b = { t: [], o: [], h: [], l: [], c: [], v: [] };
  for (const x of vals) {
    b.t.push(Date.parse(x.datetime.replace(' ', 'T') + (x.datetime.length > 10 ? 'Z' : 'T00:00:00Z')));
    b.o.push(+x.open); b.h.push(+x.high); b.l.push(+x.low); b.c.push(+x.close); b.v.push(+(x.volume || 0));
  }
  return b;
}

export function usRegular(ms) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', weekday: 'short', hour12: false }).formatToParts(new Date(ms));
  const g = (k) => p.find((x) => x.type === k)?.value;
  const wd = g('weekday'), mins = (+g('hour') % 24) * 60 + +g('minute');
  return wd !== 'Sat' && wd !== 'Sun' && mins >= 570 && mins < 960;
}

export class DataFeed {
  constructor(getSettings, onUpdate, onStatus) {
    this.S = getSettings; this.onUpdate = onUpdate; this.onStatus = onStatus;
    this.q = new RateQueue(8); this.store = new Map(); this.ws = null; this.wsSyms = new Set(); this.pollTimer = null;
  }
  get creditsUsed() { return this.q.used; }

  async load(sym) {
    const S = this.S();
    let entry;
    if (S.demo) {
      const b = demoBars(sym, 64);
      entry = { bars: b, daily: toDaily(demoBars(sym, 260)), source: 'demo' };
    } else if (S.tdKey && isUS(sym)) {
      try {
        const js = await this.q.run(() => fetch(`${TD}/time_series?symbol=${encodeURIComponent(sym)}&interval=5min&outputsize=5000&timezone=UTC&apikey=${S.tdKey}`).then((r) => r.json()));
        const bars = parseTD(js);
        const daily = await this._daily(sym, S.tdKey).catch(() => null);
        entry = { bars, daily, source: S.fhKey ? 'live' : 'twelvedata' };
      } catch (err) {
        // Ausweichen auf verzögerte Scanner-Daten statt Fehlermeldung
        entry = await this._snapshot(sym);
        if (!entry) throw err;
        entry.note = err.message + ' Angezeigt werden verzögerte Daten vom Scanner.';
      }
    } else {
      entry = await this._snapshot(sym);
      if (!entry) throw Object.assign(new Error(isUS(sym)
        ? 'Kein Twelve-Data-Key eingetragen (⚙︎) und noch keine verzögerten Scanner-Daten vorhanden.'
        : 'Für deutsche/europäische Aktien gibt es aktuell keine kostenlose Kursquelle, die hier funktioniert (Twelve Data gratis = nur US, Yahoo blockiert GitHub). Bitte US-Werte nutzen.'), { canSnapshot: isUS(sym) });
    }
    if (!entry.bars.t.length) throw new Error('Keine Kursdaten erhalten');
    this.store.set(sym, entry);
    this._syncLive();
    return entry;
  }
  async _daily(sym, key) {
    const ck = `td_daily_${sym}_${new Date().toISOString().slice(0, 10)}`;
    try { const c = localStorage.getItem(ck); if (c) return JSON.parse(c); } catch {}
    const js = await this.q.run(() => fetch(`${TD}/time_series?symbol=${encodeURIComponent(sym)}&interval=1day&outputsize=120&timezone=UTC&apikey=${key}`).then((r) => r.json()));
    const d = parseTD(js);
    try { localStorage.setItem(ck, JSON.stringify(d)); } catch {}
    return d;
  }
  async _snapshot(sym) {
    try {
      const r = await fetch(`data/bars/${encodeURIComponent(sym)}.json?t=${Date.now()}`);
      if (!r.ok) return null;
      const js = await r.json();
      return { bars: js.bars, daily: js.daily, source: 'snapshot', snapshotTime: js.created };
    } catch { return null; }
  }
  remove(sym) { this.store.delete(sym); this._syncLive(); }
  get(sym) { return this.store.get(sym); }

  // ---- Live: Finnhub-WebSocket, sonst Polling über Twelve Data ----
  /** Verbindung direkt beim Start aufbauen (auch ohne offenen Chart). */
  connect() { const S = this.S(); if (S.fhKey && !S.demo && (!this.ws || this.ws.readyState > 1)) this._openWs(S.fhKey); }
  _syncLive() {
    const S = this.S();
    const want = new Set([...this.store.entries()].filter(([s, e]) => e.source === 'live' || e.source === 'twelvedata').map(([s]) => s));
    if (S.fhKey && !S.demo) {
      if (!this.ws || this.ws.readyState > 1) this._openWs(S.fhKey);
      for (const s of want) if (!this.wsSyms.has(s)) this._sub(s, true);
      for (const s of [...this.wsSyms]) if (!want.has(s)) this._sub(s, false);
    }
    clearInterval(this.pollTimer);
    if (!S.fhKey && S.tdKey && want.size && !S.demo) {
      this.pollTimer = setInterval(() => this._poll([...want]), Math.max(1, S.pollMin || 3) * 60e3);
    }
  }
  _openWs(key) {
    this.ws = new WebSocket(`wss://ws.finnhub.io?token=${key}`);
    this.ws.onopen = () => {
      this._fails = 0;
      this.onStatus(usRegular(Date.now()) ? 'Finnhub verbunden – Echtzeit aktiv' : 'Finnhub verbunden ✓ – US-Börse gerade geschlossen, Live-Kurse ca. 15:30–22:00 Uhr', 'ok'); for (const s of this.wsSyms) this.ws.send(JSON.stringify({ type: 'subscribe', symbol: s })); };
    this.ws.onclose = (e) => {
      if (this._badKey) return;
      this._fails = (this._fails || 0) + 1;
      if (this._fails >= 3) { this.onStatus('Finnhub verbindet nicht (3 Versuche) – Key in ⚙︎ prüfen', 'bad'); return; }
      this.onStatus('Finnhub getrennt – neuer Versuch in 5 s', 'warn'); setTimeout(() => this._openWs(key), 5000);
    };
    this.ws.onerror = () => this.onStatus('Finnhub-Verbindung fehlgeschlagen – Key in ⚙︎ prüfen', 'bad');
    this.ws.onmessage = (m) => {
      const js = JSON.parse(m.data);
      if (js.type === 'error') { this._badKey = true; this.onStatus('Finnhub: ' + (js.msg || 'Fehler') + ' – Key in ⚙︎ prüfen', 'bad'); return; }
      if (js.type !== 'trade') return;
      for (const tr of js.data) this.tick(tr.s, tr.p, tr.t, tr.v || 0);
    };
  }
  _sub(s, on) {
    on ? this.wsSyms.add(s) : this.wsSyms.delete(s);
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ type: on ? 'subscribe' : 'unsubscribe', symbol: s }));
  }
  /** Einen Trade in die 5-min-Kerzen einsortieren (nur reguläre US-Handelszeit). */
  tick(sym, price, ms, vol) {
    const e = this.store.get(sym);
    if (!e || !usRegular(ms)) return;
    const b = e.bars, bucket = Math.floor(ms / BAR_MS) * BAR_MS, last = b.t.length - 1;
    if (bucket > b.t[last]) { b.t.push(bucket); b.o.push(price); b.h.push(price); b.l.push(price); b.c.push(price); b.v.push(vol); }
    else if (bucket === b.t[last]) { b.c[last] = price; b.h[last] = Math.max(b.h[last], price); b.l[last] = Math.min(b.l[last], price); b.v[last] += vol; }
    else return;
    e.lastTick = Date.now();
    this.onUpdate(sym);
  }
  async _poll(syms) {
    const S = this.S();
    for (const s of syms) {
      try {
        const js = await this.q.run(() => fetch(`${TD}/time_series?symbol=${encodeURIComponent(s)}&interval=5min&outputsize=3&timezone=UTC&apikey=${S.tdKey}`).then((r) => r.json()));
        const nb = parseTD(js), e = this.store.get(s); if (!e) continue;
        const b = e.bars;
        for (let i = 0; i < nb.t.length; i++) {
          const j = b.t.lastIndexOf(nb.t[i]);
          if (j >= 0) { for (const k of ['o', 'h', 'l', 'c', 'v']) b[k][j] = nb[k][i]; }
          else if (nb.t[i] > b.t[b.t.length - 1]) for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) b[k].push(nb[k][i]);
        }
        this.onUpdate(s);
      } catch (err) { this.onStatus(String(err.message || err), 'bad'); }
    }
  }
  /** Demo: simulierte Ticks, damit man den Live-Modus sieht. */
  demoTick() {
    for (const [s, e] of this.store) {
      if (e.source !== 'demo') continue;
      const b = e.bars, i = b.t.length - 1, p = b.c[i] * Math.exp((Math.random() - 0.5) * 0.0012);
      b.c[i] = p; b.h[i] = Math.max(b.h[i], p); b.l[i] = Math.min(b.l[i], p); b.v[i] += Math.round(Math.random() * 3000);
      this.onUpdate(s);
    }
  }
}
