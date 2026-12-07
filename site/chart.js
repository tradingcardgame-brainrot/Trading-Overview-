// Canvas-Chart ohne externe Bibliothek: Kerzen, EMA 9/21/50, VWAP, Bollinger, Grenzen,
// Stop/Ziel, Muster-Marker, Volumen, RSI, MACD. Ampelmodus färbt jede Linie je Kerze.
import { seriesColors, levelColors, patternColor, rrColor, G, Y, R } from './core/colors.js';

const BG = '#0d1117', GRID = '#1f2630', TXT = '#9aa4b2', UP = '#26a69a', DN = '#ef5350';
const CLASSIC = { ema9: '#facc15', ema21: '#fb923c', ema50: '#c084fc', vwap: '#38bdf8', bb: '#6366f1', rsi: '#c4b5fd', macd: null, vol: null };

export class Chart {
  constructor(canvas, onHover) {
    this.cv = canvas; this.ctx = canvas.getContext('2d');
    this.visible = 90; this.offset = 0; this.res = null; this.mode = 'ampel'; this.hoverX = null; this.onHover = onHover;
    this._bind();
  }
  _bind() {
    const cv = this.cv;
    let drag = null;
    cv.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(e.deltaY > 0 ? 1.15 : 1 / 1.15); }, { passive: false });
    cv.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, off: this.offset }; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', (e) => {
      const r = cv.getBoundingClientRect();
      this.hoverX = e.clientX - r.left;
      if (drag && (e.pointerType !== 'mouse' || e.buttons)) {
        const bw = (this.plotW || 1) / this.visible;
        const n = this.res ? this.res.built.ind.n : 0;
        this.offset = Math.max(0, Math.min(n - 20, drag.off + Math.round((e.clientX - drag.x) / bw)));
      }
      this.draw();
    });
    const end = () => { drag = null; };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', () => { this.hoverX = null; drag = null; this.draw(); });
  }
  zoom(f) { this.visible = Math.max(30, Math.min(600, Math.round(this.visible * f))); this.draw(); }
  set(res, mode) { this.res = res; this.mode = mode; this.colors = null; this.draw(); }

  draw() {
    const res = this.res, cv = this.cv, ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
    if (!res) return;
    const ind = res.built.ind, n = ind.n;
    const amp = this.mode === 'ampel';
    if (!this.colors || this.colors.n !== n || this.colors.D !== res.D) this.colors = { ...seriesColors(ind, res.D), n, D: res.D };
    const C = this.colors;
    const small = W < 380;
    const axisW = small ? 44 : 54, labelW = small ? 0 : (W < 700 ? 112 : 128);
    const plotW = W - axisW - labelW; this.plotW = plotW;
    const end = n - this.offset, start = Math.max(0, end - this.visible);
    const cnt = end - start, bw = plotW / this.visible;
    const X = (i) => (i - start + 0.5) * bw + (this.visible - cnt) * bw;
    const timeH = 14;
    const hs = small ? [0.66, 0, 0.16, 0.18] : [0.6, 0.1, 0.14, 0.16];
    const avail = H - timeH;
    const panes = []; let y0 = 0;
    for (const f of hs) { panes.push([y0, avail * f]); y0 += avail * f; }

    // ---------- Preis-Panel ----------
    const [py, ph] = panes[0];
    let lo = Infinity, hi = -Infinity;
    for (let i = start; i < end; i++) { lo = Math.min(lo, ind.l[i]); hi = Math.max(hi, ind.h[i]); }
    const pad = (hi - lo) * 0.1 || 1; lo -= pad; hi += pad;
    const Yp = (v) => py + ph - ((v - lo) / (hi - lo)) * ph;
    this._grid(ctx, py, ph, lo, hi, plotW, axisW, Yp);
    ctx.save(); ctx.beginPath(); ctx.rect(0, py, plotW, ph); ctx.clip();
    // Tagesgrenzen
    ctx.strokeStyle = '#2d3642'; ctx.setLineDash([2, 3]);
    for (let i = start + 1; i < end; i++) if (ind.sess[i] !== ind.sess[i - 1]) { ctx.beginPath(); ctx.moveTo(X(i) - bw / 2, 0); ctx.lineTo(X(i) - bw / 2, avail); ctx.stroke(); }
    ctx.setLineDash([]);
    // Bollinger-Füllung
    ctx.fillStyle = 'rgba(120,130,160,0.07)'; ctx.beginPath();
    let first = true;
    for (let i = start; i < end; i++) { if (!isFinite(ind.bbUp[i])) continue; first ? ctx.moveTo(X(i), Yp(ind.bbUp[i])) : ctx.lineTo(X(i), Yp(ind.bbUp[i])); first = false; }
    for (let i = end - 1; i >= start; i--) if (isFinite(ind.bbLo[i])) ctx.lineTo(X(i), Yp(ind.bbLo[i]));
    ctx.fill();
    const line = (arr, key, lw, dash, Yf) => {
      ctx.lineWidth = lw; ctx.setLineDash(dash || []);
      for (let i = Math.max(start, 1); i < end; i++) {
        if (!isFinite(arr[i]) || !isFinite(arr[i - 1])) continue;
        if (key === 'vwap' && ind.sess[i] !== ind.sess[i - 1]) continue;
        ctx.strokeStyle = amp ? C[key][i] : CLASSIC[key];
        ctx.globalAlpha = key === 'bb' ? 0.45 : 0.95;
        ctx.beginPath(); ctx.moveTo(X(i - 1), Yf(arr[i - 1])); ctx.lineTo(X(i), Yf(arr[i])); ctx.stroke();
      }
      ctx.setLineDash([]); ctx.globalAlpha = 1;
    };
    line(ind.bbUp, 'bb', 0.8, [1, 2], Yp); line(ind.bbLo, 'bb', 0.8, [1, 2], Yp);
    // Kerzen
    for (let i = start; i < end; i++) {
      const up = ind.c[i] >= ind.o[i]; ctx.strokeStyle = ctx.fillStyle = up ? UP : DN;
      ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(X(i), Yp(ind.h[i])); ctx.lineTo(X(i), Yp(ind.l[i])); ctx.stroke();
      const top = Yp(Math.max(ind.o[i], ind.c[i])), bot = Yp(Math.min(ind.o[i], ind.c[i]));
      ctx.fillRect(X(i) - bw * 0.35, top, Math.max(1, bw * 0.7), Math.max(1, bot - top));
    }
    line(ind.ema50, 'ema50', 2.4, null, Yp);
    line(ind.ema21, 'ema21', 1.6, null, Yp);
    line(ind.ema9, 'ema9', 1, null, Yp);
    line(ind.vwap, 'vwap', 1.6, [5, 3], Yp);

    ctx.restore();
    // Grenzen, Stop, Ziel
    for (const [p, s] of res.levels) if (s >= 2 && p > lo && p < hi) {
      ctx.strokeStyle = 'rgba(160,170,185,0.25)'; ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, Yp(p)); ctx.lineTo(plotW, Yp(p)); ctx.stroke(); ctx.setLineDash([]);
    }
    const lc = levelColors(res, res.plan, res.D);
    const chosen = res.lev.find((r) => r.leverage === res.cfgLeverage) || res.bestLev;
    const labels = [];
    const hl = (y, color, txt, lw, dash) => {
      if (y == null || !isFinite(y)) return;
      const yy = Yp(y); if (yy < py - 2 || yy > py + ph + 2) { labels.push({ y: yy < py ? py + 6 : py + ph - 6, color, txt: txt + (yy < py ? ' ↑' : ' ↓') }); return; }
      ctx.strokeStyle = color; ctx.lineWidth = lw; ctx.setLineDash(dash || []);
      ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke(); ctx.setLineDash([]);
      labels.push({ y: yy, color, txt });
    };
    const p = res.plan, tgtIsLevel = p.target === res.support || p.target === res.resistance;
    hl(res.support, amp ? lc.support : UP, `Unterst. ${fmt(res.support)}${tgtIsLevel && p.target === res.support ? ' =Ziel' : ''}`, 2.2);
    hl(res.resistance, amp ? lc.resistance : DN, `Widerst. ${fmt(res.resistance)}${tgtIsLevel && p.target === res.resistance ? ' =Ziel' : ''}`, 2.2);
    hl(p.stop, amp ? (chosen && chosen.ok ? G : R) : '#ff8a80', `Stop ${fmt(p.stop)}`, 1.2, [6, 3]);
    if (!tgtIsLevel) hl(p.target, amp ? rrColor(p.rr) : '#b9f6ca', `Ziel ${fmt(p.target)}`, 1.2, [6, 3]);
    if (chosen && amp) hl(chosen.ko, R, `KO ${chosen.leverage}x ${fmt(chosen.ko)}`, 1, [2, 2]);
    const ut = res.userTrade;
    if (ut) { // eigener Trade: kräftige weiße/blaue Linien
      hl(ut.entryFill ?? ut.entry, '#e5e7eb', `${ut.status === 'aktiv' ? 'Mein Einstieg' : 'Warte auf'} ${fmt(ut.entryFill ?? ut.entry)}`, 2, [8, 4]);
      hl(ut.stop, '#f87171', `Mein Stop ${fmt(ut.stop)}`, 2, [8, 4]);
      hl(ut.target, '#4ade80', `Mein Ziel ${fmt(ut.target)}`, 2, [8, 4]);
    }
    // Linien-Namen am rechten Rand
    if (labelW) for (const [arr, key, name] of [[ind.ema9, 'ema9', 'EMA 9'], [ind.ema21, 'ema21', 'EMA 21'], [ind.ema50, 'ema50', 'EMA 50'], [ind.vwap, 'vwap', 'VWAP']]) {
      const y = Yp(arr[end - 1]); if (y > py && y < py + ph) labels.push({ y, color: amp ? C[key][end - 1] : CLASSIC[key], txt: name, thin: true });
    }
    labels.sort((a, b) => a.y - b.y);
    let prev = -1e9;
    ctx.font = `${small ? 9 : 10}px -apple-system,sans-serif`; ctx.textBaseline = 'middle';
    for (const L of labels) {
      L.ty = Math.max(L.y, prev + 12); prev = L.ty;
      while (labelW && ctx.measureText(L.txt).width > labelW - 6 && L.txt.length > 4) L.txt = L.txt.slice(0, -1);
      const x0 = labelW ? plotW + 3 : plotW - ctx.measureText(L.txt).width - 4;
      ctx.fillStyle = 'rgba(13,17,23,0.85)'; ctx.fillRect(x0 - 2, L.ty - 6, ctx.measureText(L.txt).width + 4, 12);
      ctx.fillStyle = L.color; ctx.font = `${L.thin ? '' : 'bold '}${small ? 9 : 10}px -apple-system,sans-serif`; ctx.fillText(L.txt, x0, L.ty);
    }
    // Muster-Marker
    ctx.save(); ctx.beginPath(); ctx.rect(0, py, plotW, ph); ctx.clip();
    const pats = res.built.pats, cal = res.calibrationFull;
    ctx.font = `${small ? 8 : 9}px -apple-system,sans-serif`; ctx.textAlign = 'center';
    for (let i = start; i < end; i++) {
      let upT = [], dnT = [], upC = Y, dnC = Y;
      for (const k in pats) {
        const d = pats[k][i]; if (!d) continue;
        const c = amp ? patternColor(d, res.D, cal?.patterns?.[k]) : d > 0 ? UP : DN;
        if (d > 0) { upT.push(k); upC = c; } else { dnT.push(k); dnC = c; }
      }
      const tag = (ks) => ks.map((k) => SHORT[k]).join('·');
      const txt = bw > 5 && i >= end - 40;
      if (upT.length) { ctx.fillStyle = upC; ctx.fillText('▲', X(i), Yp(ind.l[i]) + 9); if (txt) ctx.fillText(tag(upT), X(i), Yp(ind.l[i]) + 19); }
      if (dnT.length) { ctx.fillStyle = dnC; ctx.fillText('▼', X(i), Yp(ind.h[i]) - 8); if (txt) ctx.fillText(tag(dnT), X(i), Yp(ind.h[i]) - 18); }
    }
    ctx.textAlign = 'left';
    ctx.restore();

    // ---------- Volumen ----------
    if (panes[1][1] > 4) {
      const [vy, vh] = panes[1];
      let vm = 0; for (let i = start; i < end; i++) vm = Math.max(vm, ind.v[i]);
      for (let i = start; i < end; i++) {
        ctx.fillStyle = amp ? C.vol[i] : ind.c[i] >= ind.o[i] ? UP : DN; ctx.globalAlpha = 0.6;
        const hgt = (ind.v[i] / (vm || 1)) * (vh - 4); ctx.fillRect(X(i) - bw * 0.35, vy + vh - hgt, Math.max(1, bw * 0.7), hgt);
      }
      ctx.globalAlpha = 1; this._sep(ctx, vy, W); this._tag(ctx, 'Vol', vy);
    }
    // ---------- RSI ----------
    const [ry, rh] = panes[2];
    const Yr = (v) => ry + rh - (v / 100) * rh;
    this._sep(ctx, ry, W);
    for (const [lvl, cc] of [[70, '#5b2a2a'], [30, '#1f4a3f'], [50, '#2a313c']]) { ctx.strokeStyle = cc; ctx.beginPath(); ctx.moveTo(0, Yr(lvl)); ctx.lineTo(plotW, Yr(lvl)); ctx.stroke(); }
    line(ind.rsi, 'rsi', 1.4, null, Yr);
    this._tag(ctx, `RSI ${ind.rsi[end - 1].toFixed(0)}`, ry, amp ? C.rsi[end - 1] : TXT);
    // ---------- MACD ----------
    const [my, mh] = panes[3];
    let mm = 1e-9; for (let i = start; i < end; i++) mm = Math.max(mm, Math.abs(ind.macd[i]), Math.abs(ind.macdSig[i]), Math.abs(ind.macdHist[i]));
    const Ym = (v) => my + mh / 2 - (v / mm) * (mh / 2 - 3);
    this._sep(ctx, my, W);
    for (let i = start; i < end; i++) {
      ctx.fillStyle = amp ? C.macd[i] : ind.macdHist[i] >= 0 ? UP : DN; ctx.globalAlpha = 0.75;
      const y1 = Ym(ind.macdHist[i]), y2 = Ym(0); ctx.fillRect(X(i) - bw * 0.35, Math.min(y1, y2), Math.max(1, bw * 0.7), Math.abs(y2 - y1));
    }
    ctx.globalAlpha = 1;
    const plain = (arr, color) => { ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.beginPath(); for (let i = start; i < end; i++) (i === start ? ctx.moveTo : ctx.lineTo).call(ctx, X(i), Ym(arr[i])); ctx.stroke(); };
    plain(ind.macd, '#7dd3fc'); plain(ind.macdSig, '#fdba74');
    this._tag(ctx, 'MACD', my, amp ? C.macd[end - 1] : TXT);

    // ---------- Zeitachse ----------
    ctx.fillStyle = TXT; ctx.font = '9px -apple-system,sans-serif';
    const step = Math.max(1, Math.round(cnt / (W / 70)));
    for (let i = start; i < end; i += step) if (X(i) > 14) ctx.fillText(timeLabel(ind.t[i], i > 0 && ind.sess[i] !== ind.sess[i - 1]), X(i) - 12, H - 4);

    // ---------- Fadenkreuz ----------
    if (this.hoverX != null && this.hoverX < plotW) {
      const i = Math.min(end - 1, Math.max(start, Math.floor(this.hoverX / bw - (this.visible - cnt)) + start));
      ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.beginPath(); ctx.moveTo(X(i), 0); ctx.lineTo(X(i), avail); ctx.stroke();
      const tx = `${timeLabel(ind.t[i], true)}  O ${fmt(ind.o[i])} H ${fmt(ind.h[i])} T ${fmt(ind.l[i])} S ${fmt(ind.c[i])}  RSI ${ind.rsi[i].toFixed(0)}`;
      ctx.font = '10px -apple-system,sans-serif'; const w = ctx.measureText(tx).width + 8;
      ctx.fillStyle = 'rgba(20,26,34,0.92)'; ctx.fillRect(4, 4, w, 16); ctx.fillStyle = '#e5e7eb'; ctx.fillText(tx, 8, 12);
    }
  }
  _grid(ctx, py, ph, lo, hi, plotW, axisW, Yp) {
    ctx.strokeStyle = GRID; ctx.fillStyle = TXT; ctx.lineWidth = 1; ctx.font = '9px -apple-system,sans-serif'; ctx.textBaseline = 'middle';
    const step = niceStep((hi - lo) / 6);
    for (let v = Math.ceil(lo / step) * step; v < hi; v += step) {
      const y = Yp(v); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(plotW, y); ctx.stroke();
      ctx.fillText(fmt(v), this.cv.clientWidth - axisW + 4, y);
    }
  }
  _sep(ctx, y, W) { ctx.strokeStyle = '#2a313c'; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  _tag(ctx, t, y, color = TXT) { ctx.fillStyle = color; ctx.font = 'bold 9px -apple-system,sans-serif'; ctx.textBaseline = 'top'; ctx.fillText(t, 4, y + 2); ctx.textBaseline = 'middle'; }
}

const SHORT = { orb: 'ORB', vwap_cross: 'VWAP', ema_cross: 'EMA', engulfing: 'ENG', hammer_star: 'HAM', inside_bar: 'IB', bb_squeeze: 'SQZ', vol_breakout: 'VOL', rsi_div: 'DIV', double_tb: 'DTB' };
export function fmt(x, d) {
  if (x == null || !isFinite(x)) return '–';
  const dd = d ?? (Math.abs(x) >= 1000 ? 1 : Math.abs(x) >= 10 ? 2 : 3);
  return x.toLocaleString('de-DE', { minimumFractionDigits: dd, maximumFractionDigits: dd });
}
function niceStep(raw) { const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; }
function timeLabel(ms, withDate) {
  const d = new Date(ms);
  const hm = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return withDate ? d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) + ' ' + hm : hm;
}
