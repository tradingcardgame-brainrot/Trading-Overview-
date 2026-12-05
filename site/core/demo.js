// Simulierte Kurse (Zufallspfad mit Trendphasen) für den Demo-Modus – keine echten Daten.
function rng(seedStr) {
  let s = 0;
  for (const ch of seedStr) s = (s * 31 + ch.charCodeAt(0)) >>> 0;
  s = s || 1;
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const g = () => Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u());
  return { u, g };
}

export function demoBars(symbol, days = 64, endMs = Date.now(), regimes = true) {
  const r = rng(symbol), perDay = 78, vol = 0.0018;
  const dayList = [];
  const d = new Date(endMs);
  d.setUTCHours(0, 0, 0, 0);
  while (dayList.length < days) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) dayList.unshift(d.getTime());
    d.setUTCDate(d.getUTCDate() - 1);
  }
  const t = [], o = [], h = [], l = [], c = [], v = [];
  let price = 20 + (symbol.length * 37) % 300, drift = 0, left = 0;
  for (const day of dayList) {
    const gap = r.g() * 0.008;
    for (let i = 0; i < perDay; i++) {
      const ts = day + (14.5 * 60 + 5 * i) * 60000;
      if (ts > endMs) break;
      if (regimes && left-- <= 0) { drift = r.g() * 0.0004; left = 30 + Math.floor(r.u() * 270); }
      const ret = drift + r.g() * vol + (i === 0 ? gap : 0);
      const op = i === 0 ? price * Math.exp(gap) : price;
      const cl = price * Math.exp(ret);
      const tod = i < perDay / 2 ? 2 - i / (perDay / 2) : 1 + (i - perDay / 2) / (perDay / 2) * 0.8;
      t.push(ts); o.push(op); c.push(cl);
      h.push(Math.max(op, cl) * (1 + Math.abs(r.g()) * vol * 0.6));
      l.push(Math.min(op, cl) * (1 - Math.abs(r.g()) * vol * 0.6));
      v.push(Math.round(Math.exp(10 + 0.4 * r.g()) * tod * (1 + 30 * Math.abs(ret))));
      price = cl;
    }
  }
  return { t, o, h, l, c, v };
}

export function toDaily(b) {
  const out = { t: [], o: [], h: [], l: [], c: [], v: [] };
  let key = null;
  for (let i = 0; i < b.t.length; i++) {
    const k = new Date(b.t[i]).toISOString().slice(0, 10);
    if (k !== key) {
      key = k;
      out.t.push(Date.parse(k)); out.o.push(b.o[i]); out.h.push(b.h[i]); out.l.push(b.l[i]); out.c.push(b.c[i]); out.v.push(b.v[i]);
    } else {
      const j = out.t.length - 1;
      out.h[j] = Math.max(out.h[j], b.h[i]); out.l[j] = Math.min(out.l[j], b.l[i]); out.c[j] = b.c[i]; out.v[j] += b.v[i];
    }
  }
  return out;
}
