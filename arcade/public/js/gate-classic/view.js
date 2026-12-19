// Gate Terminal renderer. Two layers, like the arena:
//   world (2D, gets a soft CPU bloom): sky, sigil, floor, ring, event horizon, hologram, motes
//   hud   (2D, crisp): ticker, clock, departure board, lounge, legend, boarding passes, walkers
// All coordinates are 720 x 1280 design units. Safe zones (see CLAUDE.md):
// TikTok header y 0-96, chat x 0-470 from y 860, buttons x 632+ from y 640, bottom bar y 1190+.
import { W, H, TAU, clamp, rgba, easeOutBack, easeOutCubic, roundRectPath, fmt } from '../util.js';
import { TEXT } from '../textcache.js';
import { avatarImage, pixelAvatar } from '../sprites.js';
import { glyphCanvas, GLYPH_COUNT } from './glyphs.js';
import { CLASS_NAMES, CLASS_COLORS, TIER_NAMES, TIER_COLORS, clockParts } from './rules.js';

export const GX = 360;
export const GY = 596;
export const R = 132; // ring radius (seal circle)
const HR = R - 22; // event horizon radius
const ORB = (wt, px) => `${wt} ${px}px Orbitron, system-ui, sans-serif`;
const SANS = (wt, px) => `${wt} ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
const SEAT_Y = 824;
const LEG = { x: 476, y: 872, w: 156 };
const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '.' : s);
const clock = (t) => {
  const s = Math.ceil(Math.max(0, t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export class GateView {
  constructor() {
    this.cards = [];
    this.card = null;
    this.banners = [];
    this.flash = Object.create(null);
    this.motes = [];
    this.walkers = [];
    this.seatOf = new Map();
    this.sealPop = new Float32Array(32);
    this.burst = 0;
    this.rot = 0;
    this.page = 0;
    this.pageT = 0;
    this.flip = 1;
    this.bg = null;
    this.bgKey = '';
    this.portrait = null;
    this.portraitName = '';
    this.tickerX = 0;
    this.tickerText = '';
    this.tickerW = 0;
  }

  setPortrait(name, serverMode) {
    if (name === this.portraitName) return;
    this.portraitName = name;
    this.portrait = null;
    if (!name || !serverMode) return;
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (this.portraitName === name) this.portrait = img;
    };
    img.src = '/assets/' + encodeURIComponent(name);
  }

  // ------------------------------------------------------------ events
  ticket(p, upgraded, seat) {
    const existing = this.cards.find((c) => c.p.id === p.id);
    if (existing) {
      existing.upgraded = existing.upgraded || upgraded;
      existing.cls = p.cls;
      return;
    }
    if (this.card && this.card.p.id === p.id) {
      this.card.cls = p.cls;
      this.card.upgraded = this.card.upgraded || upgraded;
      this.card.t = Math.min(this.card.t, 0.5);
      return;
    }
    this.cards.push({ p, cls: p.cls, upgraded, seat, t: 0 });
    if (this.cards.length > 12) {
      // over the cap: drop the lowest class waiting (oldest among ties), never a bigger pass
      let k = 0;
      for (let i = 1; i < this.cards.length; i++) if (this.cards[i].cls < this.cards[k].cls) k = i;
      this.cards.splice(k, 1);
    }
  }

  banner(text, sub, color, dur = 2.6) {
    this.banners.push({ text, sub: sub || '', color: color || '#ffffff', t: 0, dur });
    if (this.banners.length > 4) this.banners.shift();
  }

  pulse(key) {
    this.flash[key] = 1;
  }

  seal(i) {
    this.sealPop[i] = 1;
  }

  open(d, gates) {
    this.burst = 1;
    this.walkers = d.passengers.map((p, i) => {
      const s = this.seatOf.get(p.id) || { x: 700, y: SEAT_Y };
      return { p, x0: s.x, y0: s.y, t: -0.5 - i * 0.32 };
    });
    const g = gates[d.gate];
    for (let i = 0; i < 40; i++) this.mote(g.color, 1.6);
  }

  // someone who joined while the gate was open walks straight in from the end of the lounge
  boardLate(p) {
    this.walkers.push({ p, x0: 600, y0: SEAT_Y - 16, t: 0 });
  }

  mote(color, speed = 1) {
    if (this.motes.length > 220) return;
    const a = Math.random() * TAU;
    const r = Math.random() * HR * 0.9;
    this.motes.push({ x: GX + Math.cos(a) * r, y: GY + Math.sin(a) * r, vx: Math.cos(a) * 40 * speed, vy: Math.sin(a) * 40 * speed - 20, life: 1.2 + Math.random() * 1.2, t: 0, color });
  }

  // ------------------------------------------------------------ world layer
  background(ctx, S) {
    const key = String(S);
    if (this.bgKey !== key) {
      this.bgKey = key;
      const c = document.createElement('canvas');
      c.width = Math.round(W * S);
      c.height = Math.round(H * S);
      const g = c.getContext('2d');
      g.scale(S, S);
      const sky = g.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, '#04030f');
      sky.addColorStop(0.45, '#0a0826');
      sky.addColorStop(0.62, '#120a2e');
      sky.addColorStop(1, '#03020a');
      g.fillStyle = sky;
      g.fillRect(0, 0, W, H);
      // nebula washes (wide and soft: encoder friendly)
      const neb = (x, y, r, col, a) => {
        const rg = g.createRadialGradient(x, y, 0, x, y, r);
        rg.addColorStop(0, rgba(col, a));
        rg.addColorStop(1, rgba(col, 0));
        g.fillStyle = rg;
        g.fillRect(x - r, y - r, r * 2, r * 2);
      };
      neb(150, 420, 320, '#3a1d8a', 0.35);
      neb(600, 760, 340, '#0d4f7a', 0.3);
      neb(GX, GY, 300, '#5a2a9a', 0.25);
      // stars (fixed seed so it never flickers between reloads)
      let s = 1234567;
      const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
      for (let i = 0; i < 260; i++) {
        const x = rnd() * W;
        const y = rnd() * 760;
        const r = rnd() < 0.08 ? 1.6 : 0.9;
        g.fillStyle = `rgba(220,230,255,${0.25 + rnd() * 0.6})`;
        g.beginPath();
        g.arc(x, y, r, 0, TAU);
        g.fill();
      }
      // floor: perspective lines toward the gate
      const fy = GY + R + 26;
      const fl = g.createLinearGradient(0, fy, 0, H);
      fl.addColorStop(0, 'rgba(40,60,140,0.25)');
      fl.addColorStop(1, 'rgba(5,6,20,0.9)');
      g.fillStyle = fl;
      g.fillRect(0, fy, W, H - fy);
      g.strokeStyle = 'rgba(90,170,255,0.16)';
      g.lineWidth = 1.5;
      for (let k = -9; k <= 9; k++) {
        g.beginPath();
        g.moveTo(GX + k * 18, fy);
        g.lineTo(GX + k * 150, H);
        g.stroke();
      }
      for (let k = 1; k <= 7; k++) {
        const y = fy + Math.pow(k / 7, 1.8) * (H - fy);
        g.globalAlpha = 0.5 + k * 0.05;
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(W, y);
        g.stroke();
      }
      g.globalAlpha = 1;
      this.bg = c;
    }
    ctx.drawImage(this.bg, 0, 0, W, H);
  }

  drawWorld(ctx, gt, w, time, dt, S) {
    const gw = w.gateClassic;
    const gates = gt.gates;
    const d = gt.departing;
    const gi = d ? d.gate : gt.nextGate();
    const gate = gates[gi] || gates[0];
    const col = gate.color || '#41e2ff';
    const tierCol = TIER_COLORS[gt.tier];
    const phase = gt.phase;
    const dialing = phase === 'dial';
    const open = phase === 'open';
    const closing = phase === 'close';
    this.background(ctx, S);

    // sigil: a slow heptagram (seven-pointed star) behind the gate
    this.rot += dt * (dialing ? 0.9 : open ? 0.25 : 0.06);
    ctx.save();
    ctx.translate(GX, GY);
    ctx.rotate(-this.rot * 0.15);
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = rgba('#ffd34a', 0.1 + gt.strength / 600 + (open ? 0.12 : 0));
    ctx.lineWidth = 1.5;
    const SR = 250;
    ctx.beginPath();
    for (let k = 0; k <= 7; k++) {
      const a = ((k * 3) % 7) * (TAU / 7) - Math.PI / 2;
      if (k === 0) ctx.moveTo(Math.cos(a) * SR, Math.sin(a) * SR);
      else ctx.lineTo(Math.cos(a) * SR, Math.sin(a) * SR);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, SR, 0, TAU);
    ctx.arc(0, 0, SR + 12, 0, TAU);
    ctx.stroke();
    ctx.restore();

    // light pillar behind the gate, grows with strength
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const pil = ctx.createLinearGradient(GX - 160, 0, GX + 160, 0);
    const pa = 0.05 + (gt.strength / 100) * 0.18 + (open ? 0.15 : 0);
    pil.addColorStop(0, rgba(col, 0));
    pil.addColorStop(0.5, rgba(col, pa));
    pil.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = pil;
    ctx.fillRect(GX - 160, 120, 320, GY - 120);
    ctx.restore();

    // ring body
    ctx.save();
    ctx.translate(GX, GY);
    const band = ctx.createRadialGradient(0, 0, HR, 0, 0, R + 16);
    band.addColorStop(0, '#0c1024');
    band.addColorStop(0.35, '#2a3462');
    band.addColorStop(0.7, '#141a38');
    band.addColorStop(1, '#3d4a86');
    ctx.fillStyle = band;
    ctx.beginPath();
    ctx.arc(0, 0, R + 16, 0, TAU);
    ctx.arc(0, 0, HR, 0, TAU, true);
    ctx.fill('evenodd');
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = rgba(col, 0.55);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, R + 16, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = rgba(col, 0.35);
    ctx.beginPath();
    ctx.arc(0, 0, HR, 0, TAU);
    ctx.stroke();

    // glyph band
    const gs = 15;
    const gr = (HR + R) / 2 - 2;
    const n = GLYPH_COUNT;
    const glyphCol = dialing || open ? col : '#8fa6ff';
    for (let k = 0; k < n; k++) {
      const a = (k / n) * TAU + this.rot;
      const cv = glyphCanvas(k, gs, S, glyphCol);
      const sz = gs * 1.6;
      ctx.save();
      ctx.rotate(a);
      ctx.translate(0, -gr);
      ctx.globalAlpha = dialing || open ? 0.95 : 0.55;
      ctx.drawImage(cv, -sz / 2, -sz / 2, sz, sz);
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    // 13 seals
    const N = gates.length;
    const lit = dialing ? d.lit : open ? N : closing ? Math.round(N * clamp(gt.t / gw.closeSeconds, 0, 1)) : 0;
    const charge = Math.round((gt.strength / 100) * N);
    for (let k = 0; k < N; k++) {
      const a = (k / N) * TAU - Math.PI / 2;
      const pop = this.sealPop[k];
      this.sealPop[k] = Math.max(0, pop - dt * 2.5);
      const on = k < lit;
      const charged = !on && k < charge;
      const sc = 1 + pop * 0.6;
      ctx.save();
      ctx.rotate(a + Math.PI / 2);
      ctx.translate(0, -(R + 12));
      ctx.scale(sc, sc);
      ctx.beginPath();
      ctx.moveTo(0, -12);
      ctx.lineTo(8, 0);
      ctx.lineTo(0, 10);
      ctx.lineTo(-8, 0);
      ctx.closePath();
      ctx.fillStyle = on ? col : charged ? rgba(tierCol, 0.55) : '#1b2244';
      ctx.fill();
      ctx.strokeStyle = on ? '#ffffff' : rgba('#9fb4ff', 0.5);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (on || charged) {
        ctx.fillStyle = rgba(on ? col : tierCol, on ? 0.35 + pop * 0.4 : 0.15);
        ctx.beginPath();
        ctx.arc(0, 0, 16 + pop * 10, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }

    // strength arc
    ctx.lineCap = 'round';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(120,140,220,0.18)';
    ctx.beginPath();
    ctx.arc(0, 0, R + 30, 0, TAU);
    ctx.stroke();
    if (gt.strength > 0.5) {
      ctx.strokeStyle = tierCol;
      ctx.lineWidth = 5 + (gt.tier >= 3 ? Math.sin(time * 6) * 1.5 : 0);
      ctx.beginPath();
      ctx.arc(0, 0, R + 30, -Math.PI / 2, -Math.PI / 2 + (gt.strength / 100) * TAU);
      ctx.stroke();
    }
    ctx.restore();

    // event horizon
    let hr = HR - 4;
    if (closing) hr *= clamp(gt.t / gw.closeSeconds, 0, 1);
    ctx.save();
    ctx.translate(GX, GY);
    ctx.beginPath();
    ctx.arc(0, 0, HR - 3, 0, TAU);
    ctx.clip();
    ctx.fillStyle = '#04050f';
    ctx.fillRect(-HR, -HR, HR * 2, HR * 2);
    const energy = open || closing ? 1 : dialing ? 0.15 + 0.5 * (d.lit / N) : 0.08 + gt.strength / 400;
    // guardian hologram: inside the open gate, and faintly whenever strength is SERAPHIC+
    const img = this.portrait;
    let ha = 0;
    if (img && hr > 10) ha = open ? 0.85 : closing ? 0.7 : dialing ? 0.15 + 0.4 * (d.lit / N) : gt.tier >= 3 ? 0.3 : 0;
    if (hr > 2) {
      ctx.globalCompositeOperation = 'lighter';
      const hz = ctx.createRadialGradient(0, -10, 0, 0, 0, hr);
      const e2 = energy * (ha > 0 ? 0.55 : 1); // dimmer glow behind the hologram so the face reads
      hz.addColorStop(0, rgba('#ffffff', 0.9 * e2));
      hz.addColorStop(0.25, rgba(col, 0.75 * e2));
      hz.addColorStop(0.75, rgba('#2440c8', 0.55 * e2));
      hz.addColorStop(1, rgba('#0a0f3a', 0.4 * e2));
      ctx.fillStyle = hz;
      ctx.beginPath();
      ctx.arc(0, 0, hr, 0, TAU);
      ctx.fill();
    }
    if (ha > 0) {
      const a = ha * (0.88 + 0.12 * Math.sin(time * 13) * Math.sin(time * 3.1));
      const iw = HR * 2.2;
      const ih = (img.height / img.width) * iw;
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = a;
      ctx.drawImage(img, -iw / 2, -HR * 0.86, iw, ih);
      // cool holographic tint + a moving scan band
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.18 * a;
      ctx.fillStyle = col;
      ctx.fillRect(-HR, -HR, HR * 2, HR * 2);
      ctx.globalAlpha = 1;
      const sy = ((time * 70) % (HR * 2.4)) - HR * 1.2;
      const sb = ctx.createLinearGradient(0, sy - 18, 0, sy + 18);
      sb.addColorStop(0, rgba(col, 0));
      sb.addColorStop(0.5, rgba(col, 0.3 * a));
      sb.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = sb;
      ctx.fillRect(-HR, sy - 18, HR * 2, 36);
    }
    if (hr > 2) {
      ctx.globalCompositeOperation = 'lighter';
      // ripples
      ctx.lineWidth = 2.2;
      for (let k = 0; k < 6; k++) {
        const rr = (time * (open ? 46 : 14) + k * (hr / 6)) % hr;
        ctx.strokeStyle = rgba('#dff6ff', energy * (ha > 0 ? 0.22 : 0.35) * (1 - rr / hr));
        ctx.beginPath();
        ctx.ellipse(0, Math.sin(time * 2 + k) * 3, rr, rr * (0.92 + 0.08 * Math.sin(time * 3 + k)), 0, 0, TAU);
        ctx.stroke();
      }
      // swirl
      ctx.strokeStyle = rgba(col, energy * 0.45);
      ctx.lineWidth = 3;
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        ctx.arc(0, 0, hr * (0.35 + k * 0.2), time * (1.4 - k * 0.3) + k * 2, time * (1.4 - k * 0.3) + k * 2 + 1.6);
        ctx.stroke();
      }
      // edge vignette so the image sits inside the ring
      ctx.globalCompositeOperation = 'source-over';
      const vg = ctx.createRadialGradient(0, 0, hr * 0.6, 0, 0, hr);
      vg.addColorStop(0, 'rgba(4,5,15,0)');
      vg.addColorStop(1, 'rgba(4,5,15,0.65)');
      ctx.fillStyle = vg;
      ctx.beginPath();
      ctx.arc(0, 0, hr, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // burst on open
    if (this.burst > 0) {
      const b = this.burst;
      this.burst = Math.max(0, b - dt * 1.1);
      const e = easeOutCubic(1 - b);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const br = HR * (0.6 + e * 1.1);
      const bg = ctx.createRadialGradient(GX, GY, 0, GX, GY, br);
      bg.addColorStop(0, rgba('#ffffff', 0.8 * b));
      bg.addColorStop(0.5, rgba(col, 0.6 * b));
      bg.addColorStop(1, rgba(col, 0));
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.ellipse(GX, GY, br, br * 0.92, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }

    // motes
    if ((open && Math.random() < 0.7) || (gt.tier >= 2 && Math.random() < 0.08 * gt.tier)) this.mote(open ? col : tierCol, open ? 1.3 : 0.6);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let k = this.motes.length - 1; k >= 0; k--) {
      const m = this.motes[k];
      m.t += dt;
      if (m.t >= m.life) {
        this.motes[k] = this.motes[this.motes.length - 1];
        this.motes.pop();
        continue;
      }
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      ctx.globalAlpha = 1 - m.t / m.life;
      ctx.fillStyle = m.color;
      ctx.fillRect(m.x - 1.5, m.y - 1.5, 3, 3);
    }
    ctx.restore();
  }

  // ------------------------------------------------------------ HUD layer
  glass(ctx, x, y, w, h, r = 12, edge = 'rgba(150,175,255,0.35)', fill = 'rgba(8,10,30,0.72)') {
    roundRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = edge;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  drawHud(ctx, gt, w, time, dt, S, extra = {}) {
    const gw = w.gateClassic;
    for (const k in this.flash) this.flash[k] = Math.max(0, this.flash[k] - dt * 1.5);
    this.drawTicker(ctx, gt, gw, dt);
    this.drawClock(ctx, gt, gw, time, extra.now);
    this.drawBoard(ctx, gt, gw, time, dt);
    this.drawStrength(ctx, gt);
    this.drawLounge(ctx, gt, gw, time, S);
    this.drawWalkers(ctx, gt, dt, S);
    this.drawBanners(ctx, dt);
    this.drawLegend(ctx, gt, gw, time);
    this.drawCard(ctx, gt, dt, S);
    if (extra.safe) this.drawSafe(ctx);
  }

  drawTicker(ctx, gt, gw, dt) {
    const items = [];
    if (gw.motto) items.push(`"${gw.motto}"  ${gw.mottoRef || ''}`.trim());
    items.push('TYPE 1 TO 13 IN CHAT TO PICK YOUR GATE');
    if (gt.traveled) items.push(`${fmt(gt.traveled)} TRAVELERS HAVE CROSSED`);
    for (const a of gt.arrivals.slice(0, 4)) items.push(`${a.name.toUpperCase()} ARRIVED AT ${a.dest} · ${a.era}`);
    items.push('PASSES, CLASSES AND GATES ARE ON-SCREEN THANK-YOU EFFECTS ONLY');
    const text = items.join('     ✦     ') + '     ✦     ';
    ctx.font = ORB(700, 14);
    if (text !== this.tickerText) {
      this.tickerText = text;
      this.tickerW = ctx.measureText(text).width;
    }
    ctx.fillStyle = 'rgba(4,3,16,0.78)';
    ctx.fillRect(0, 100, W, 26);
    ctx.fillStyle = 'rgba(255,211,74,0.5)';
    ctx.fillRect(0, 100, W, 1);
    ctx.fillRect(0, 125, W, 1);
    this.tickerX = (this.tickerX + dt * 55) % this.tickerW;
    ctx.fillStyle = '#ffe9a8';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (let x = -this.tickerX; x < W; x += this.tickerW) ctx.fillText(text, x, 113.5);
  }

  drawClock(ctx, gt, gw, time, now) {
    const x = 24;
    const y = 132;
    const w = 672;
    const h = 118;
    const sync = !!gt.sync;
    this.glass(ctx, x, y, w, h, 14, sync ? rgba('#ff8be0', 0.7 + 0.3 * Math.sin(time * 6)) : 'rgba(150,175,255,0.35)');
    const p = clockParts(now || new Date(), gw.timeZone);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.font = ORB(900, 14);
    ctx.fillStyle = '#ffd34a';
    const title = String(gw.title || '').toUpperCase().slice(0, 22);
    if (title) ctx.fillText(title, x + 20, y + 22);
    const tw = title ? ctx.measureText(title + '  ').width : 0;
    ctx.font = ORB(700, 14);
    ctx.fillStyle = '#9fb0e8';
    ctx.fillText(gw.timeZone ? 'NOW · ' + gw.timeZone.split('/').pop().replace(/_/g, ' ').toUpperCase() : 'NOW', x + 20 + tw, y + 22);
    const hm = `${p.h12}:${p.mm}`;
    ctx.font = ORB(900, 58);
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#05030c';
    ctx.strokeText(hm, x + 18, y + 78);
    ctx.fillStyle = sync ? '#ff8be0' : '#e9f3ff';
    if (sync) {
      ctx.shadowColor = '#ff8be0';
      ctx.shadowBlur = 18;
    }
    ctx.fillText(hm, x + 18, y + 78);
    ctx.shadowBlur = 0;
    const hmW = ctx.measureText(hm).width;
    ctx.font = ORB(700, 24);
    ctx.fillStyle = '#9fd8ff';
    ctx.fillText(':' + p.ss, x + 22 + hmW, y + 78);
    ctx.font = ORB(700, 14);
    ctx.fillText(p.ampm, x + 26 + hmW, y + 48);

    // countdown / phase
    const phaseTxt = gt.phase === 'boarding' ? `DEPARTS IN ${clock(gt.t)}` : gt.phase === 'dial' ? 'DIALING...' : gt.phase === 'open' ? 'GATE OPEN · BOARDING' : 'SAFE TRAVELS';
    ctx.font = ORB(700, 16);
    ctx.fillStyle = gt.phase === 'boarding' ? '#5effc8' : '#ffd34a';
    ctx.fillText(phaseTxt, x + 20, y + 106);

    // next departure (right)
    const gi = gt.departing ? gt.departing.gate : gt.nextGate();
    const gate = gt.gates[gi];
    ctx.textAlign = 'right';
    ctx.font = ORB(700, 13);
    ctx.fillStyle = '#9fb0e8';
    ctx.fillText(gt.phase === 'boarding' ? 'NEXT DEPARTURE' : 'NOW DEPARTING', x + w - 20, y + 22);
    ctx.font = ORB(900, 26);
    ctx.fillStyle = gate.color;
    ctx.fillText(`GATE ${String(gi + 1).padStart(2, '0')}`, x + w - 20, y + 48);
    ctx.font = ORB(700, 17);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(gate.name, x + w - 20, y + 69);
    ctx.font = ORB(700, 15);
    ctx.fillStyle = gate.color;
    ctx.fillText(gate.era, x + w - 20, y + 87);
    // the time message
    ctx.font = ORB(900, 16);
    ctx.fillStyle = '#ffd34a';
    ctx.fillText(`✦ ${gt.timeMsg} ✦`, x + w - 20, y + 106);
    if (sync) {
      ctx.textAlign = 'center';
      ctx.font = ORB(900, 14);
      ctx.fillStyle = '#ff8be0';
      ctx.fillText(`${gt.sync} SYNC · GIFTS CHARGE x${gw.syncMul}`, x + w / 2 + 40, y + 22);
    }
  }

  // Row 0 = the next departure. Rows 1-4 page through the other 12 gates in rotation order.
  drawBoard(ctx, gt, gw, time, dt) {
    const x = 24;
    const y = 256;
    const w = 672;
    const N = gt.gates.length;
    const next = gt.departing ? gt.departing.gate : gt.nextGate();
    const rest = [];
    for (let k = 1; k < N; k++) rest.push((next + k) % N);
    const per = 3;
    const pages = Math.max(1, Math.ceil(rest.length / per));
    this.pageT += dt;
    if (this.pageT > 5) {
      this.pageT = 0;
      this.page = (this.page + 1) % pages;
      this.flip = 0;
    }
    this.flip = Math.min(1, this.flip + dt * 2.2);
    const rows = [next, ...rest.slice(this.page * per, this.page * per + per)];
    this.glass(ctx, x, y, w, 150, 12);
    ctx.textBaseline = 'middle';
    ctx.font = ORB(700, 13);
    ctx.fillStyle = '#8c9ad0';
    ctx.textAlign = 'left';
    ctx.fillText('GATE', x + 16, y + 16);
    ctx.fillText('DESTINATION', x + 70, y + 16);
    ctx.fillText('ERA', x + 372, y + 16);
    ctx.textAlign = 'right';
    ctx.fillText(`DEPARTURES ${this.page + 1}/${pages}`, x + w - 16, y + 16);
    const waiting = gt.waiting();
    const crew = gt.crew();
    for (let r = 0; r < rows.length; r++) {
      const gi = rows[r];
      const g = gt.gates[gi];
      const ry = y + 44 + r * 30;
      const f = r === 0 ? 1 : easeOutBack(clamp(this.flip * 1.6 - r * 0.12, 0, 1));
      ctx.save();
      ctx.translate(0, ry);
      ctx.scale(1, Math.max(0.05, f));
      if (r === 0) {
        ctx.fillStyle = rgba(g.color, 0.14 + 0.08 * Math.sin(time * 4));
        ctx.fillRect(x + 6, -14, w - 12, 28);
      }
      roundRectPath(ctx, x + 12, -12, 40, 24, 5);
      ctx.fillStyle = '#05060f';
      ctx.fill();
      ctx.strokeStyle = rgba(g.color, 0.6);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.font = ORB(900, 17);
      ctx.fillStyle = g.color;
      ctx.fillText(String(gi + 1).padStart(2, '0'), x + 32, 1);
      ctx.textAlign = 'left';
      ctx.font = ORB(700, 16);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(short(g.name, 18), x + 70, 1);
      ctx.font = SANS(800, 15);
      ctx.fillStyle = g.color;
      ctx.fillText(short(g.era, 18), x + 372, 1);
      ctx.textAlign = 'right';
      let st;
      let sc = '#8c9ad0';
      if (r === 0) {
        st = gt.phase === 'boarding' ? (gt.charter === gi ? (gt.charterBy != null ? 'CHARTERED' : 'PRIORITY') : 'BOARDING') : gt.phase === 'dial' ? 'DIALING' : gt.phase === 'open' ? 'GATE OPEN' : 'DEPARTED';
        sc = gt.phase === 'boarding' ? (Math.sin(time * 5) > -0.3 ? '#5effc8' : '#1d6b52') : '#ffd34a';
      } else if (waiting[gi]) {
        st = `${waiting[gi]} IN LINE`;
        sc = '#ffd34a';
      } else if (crew[gi]) {
        st = `${crew[gi]} PICKED`;
        sc = '#9fd8ff';
      } else st = 'ON TIME';
      ctx.font = ORB(700, 14);
      ctx.fillStyle = sc;
      ctx.fillText(st, x + w - 16, 1);
      ctx.restore();
    }
  }

  drawStrength(ctx, gt) {
    const col = TIER_COLORS[gt.tier];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const txt = `PORTAL ${Math.round(gt.strength)}%  ·  ${TIER_NAMES[gt.tier]}  ·  ${gt.capacity() >= gt.g.maxLine ? 'ALL ABOARD' : gt.capacity() + ' SEATS'}`;
    ctx.font = ORB(900, 15);
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#05030c';
    ctx.strokeText(txt, GX, 418);
    ctx.fillStyle = col;
    ctx.fillText(txt, GX, 418);
  }

  avatar(ctx, p, x, y, r, S) {
    const img = avatarImage(p.avatar);
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.clip();
    if (img) ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
    else {
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(pixelAvatar(p.id || p.name, CLASS_COLORS[p.cls] || '#9fd8ff', '#6f8bff'), x - r, y - r, r * 2, r * 2);
    }
    ctx.restore();
    ctx.strokeStyle = CLASS_COLORS[p.cls] || '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.stroke();
  }

  wings(ctx, x, y, s, col, time) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = rgba(col, 0.45);
    const flap = Math.sin(time * 4) * 0.12;
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(x + side * s * 0.7, y);
      ctx.scale(side, 1);
      ctx.rotate(-flap);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(s * 0.6, -s * 1.1, s * 1.5, -s * 0.9, s * 1.7, -s * 1.2);
      ctx.bezierCurveTo(s * 1.3, -s * 0.4, s * 1.2, 0, s * 0.6, s * 0.35);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  drawLounge(ctx, gt, gw, time, S) {
    const seats = Math.max(3, Math.min(10, gw.seats | 0));
    const order = gt.ordered();
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = ORB(900, 14);
    ctx.fillStyle = '#9fb0e8';
    ctx.fillText('BOARDING LINE', 34, 776);
    ctx.textAlign = 'right';
    ctx.font = ORB(700, 14);
    ctx.fillStyle = '#ffd34a';
    ctx.fillText(`${order.length} IN LINE  ·  ${fmt(gt.traveled)} CROSSED`, 616, 776);
    this.seatOf.clear();
    // stays left of TikTok's side buttons (x 632+ from y 640)
    const x0 = 64;
    const x1 = 596;
    const step = (x1 - x0) / (seats - 1);
    const walking = new Set(this.walkers.map((wk) => wk.p.id));
    for (let k = 0; k < seats; k++) {
      const x = x0 + k * step;
      const y = SEAT_Y;
      const more = k === seats - 1 && order.length > seats;
      const p = more ? null : order[k];
      const col = p ? CLASS_COLORS[p.cls] : '#3a4370';
      // chair
      roundRectPath(ctx, x - 22, y - 36, 44, 40, 10);
      ctx.fillStyle = p ? rgba(col, 0.2) : 'rgba(30,36,80,0.45)';
      ctx.fill();
      ctx.strokeStyle = rgba(col, p ? 0.9 : 0.5);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      roundRectPath(ctx, x - 27, y + 4, 54, 9, 4);
      ctx.fillStyle = rgba(col, p ? 0.7 : 0.35);
      ctx.fill();
      if (more) {
        ctx.textAlign = 'center';
        ctx.font = ORB(900, 16);
        ctx.fillStyle = '#ffd34a';
        ctx.fillText(`+${order.length - seats + 1}`, x, y - 16);
        ctx.font = SANS(800, 14);
        ctx.fillStyle = '#ffffff';
        ctx.fillText('IN LINE', x, y + 28);
        continue;
      }
      if (!p) {
        ctx.textAlign = 'center';
        ctx.font = SANS(700, 14);
        ctx.fillStyle = '#6a76b0';
        ctx.fillText('OPEN', x, y - 16);
        continue;
      }
      this.seatOf.set(p.id, { x, y: y - 16 });
      if (walking.has(p.id)) continue;
      if (p.cls >= 3) this.wings(ctx, x, y - 16, 20, col, time + k);
      this.avatar(ctx, p, x, y - 16, 17, S);
      if (p.cls >= 4) {
        ctx.fillStyle = '#ffd34a';
        ctx.beginPath();
        ctx.moveTo(x - 10, y - 36);
        ctx.lineTo(x - 10, y - 44);
        ctx.lineTo(x - 5, y - 39);
        ctx.lineTo(x, y - 46);
        ctx.lineTo(x + 5, y - 39);
        ctx.lineTo(x + 10, y - 44);
        ctx.lineTo(x + 10, y - 36);
        ctx.closePath();
        ctx.fill();
      }
      // gate tag
      const g = gt.gates[p.gate];
      roundRectPath(ctx, x + 4, y - 42, 30, 18, 5);
      ctx.fillStyle = '#05060f';
      ctx.fill();
      ctx.strokeStyle = g.color;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.font = ORB(900, 14);
      ctx.fillStyle = g.color;
      ctx.fillText(String(p.gate + 1), x + 19, y - 32);
      ctx.font = SANS(800, 14);
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#05030c';
      const nm = short(p.name, 9);
      ctx.strokeText(nm, x, y + 28);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(nm, x, y + 28);
    }
  }

  drawWalkers(ctx, gt, dt, S) {
    for (let k = this.walkers.length - 1; k >= 0; k--) {
      const wk = this.walkers[k];
      wk.t += dt;
      if (wk.t < 0) {
        this.avatar(ctx, wk.p, wk.x0, wk.y0, 17, S);
        continue;
      }
      const T = 1.7;
      const u = Math.min(1, wk.t / T);
      if (u >= 1) {
        this.walkers.splice(k, 1);
        for (let i = 0; i < 12; i++) this.mote('#ffffff', 2);
        continue;
      }
      const e = easeOutCubic(u);
      const x = wk.x0 + (GX - wk.x0) * e;
      const y = wk.y0 + (GY - wk.y0) * e - Math.sin(u * Math.PI) * 60;
      const r = 17 * (1 - 0.7 * u);
      ctx.globalAlpha = u > 0.7 ? 1 - (u - 0.7) / 0.3 : 1;
      if (wk.p.cls >= 3) this.wings(ctx, x, y, 20 * (1 - 0.6 * u), CLASS_COLORS[wk.p.cls], wk.t);
      this.avatar(ctx, wk.p, x, y, r, S);
      ctx.globalAlpha = 1;
    }
    if (gt.phase !== 'open' && gt.phase !== 'close' && this.walkers.length) this.walkers.length = 0;
  }

  drawBanners(ctx, dt) {
    const b = this.banners[0];
    if (!b) return;
    b.t += dt;
    if (b.t > b.dur) {
      this.banners.shift();
      return;
    }
    const a = Math.min(1, b.t * 4, (b.dur - b.t) * 3);
    const s = 0.85 + 0.15 * easeOutBack(Math.min(1, b.t * 3));
    ctx.save();
    ctx.globalAlpha = a;
    ctx.translate(GX, GY - 6);
    ctx.scale(s, s);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = ORB(900, 24);
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#05030c';
    ctx.strokeText(b.text, 0, 0);
    ctx.fillStyle = b.color;
    ctx.fillText(b.text, 0, 0);
    if (b.sub) {
      ctx.font = ORB(700, 15);
      ctx.lineWidth = 5;
      ctx.strokeText(b.sub, 0, 30);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(b.sub, 0, 30);
    }
    ctx.restore();
  }

  drawLegend(ctx, gt, gw, time) {
    const { x, y, w } = LEG;
    const th = gw.classes;
    const rows = [
      ['pick', 'TYPE 1 TO 13', 'pick your gate'],
      ['gift', 'ANY GIFT', '= on-screen pass'],
      ['upgrade', 'GIFT MORE', '= class upgrade'],
    ];
    const ladder = [
      ['PILGRIM', th[0]],
      ['VOYAGER', th[1]],
      ['FIRST', th[2]],
      ['ARCHANGEL', th[3]],
      ['ARK', th[4]],
    ];
    const h = 30 + rows.length * 38 + ladder.length * 21 + 46;
    this.glass(ctx, x, y, w, h, 12, 'rgba(255,211,74,0.45)', 'rgba(8,8,26,0.8)');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = ORB(900, 14);
    ctx.fillStyle = '#ffd34a';
    ctx.fillText('HOW TO BOARD', x + w / 2, y + 17);
    let yy = y + 34;
    const row = (key, big, small) => {
      const f = this.flash[key] || 0;
      if (f > 0) {
        roundRectPath(ctx, x + 5, yy - 2, w - 10, 36, 7);
        ctx.fillStyle = rgba('#ffd34a', 0.28 * f);
        ctx.fill();
      }
      ctx.textAlign = 'left';
      ctx.font = SANS(900, 15);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(big, x + 12, yy + 9);
      ctx.font = SANS(700, 14);
      ctx.fillStyle = '#b9c4f0';
      ctx.fillText(small, x + 12, yy + 26);
      yy += 38;
    };
    for (const r of rows) row(...r);
    for (let i = 0; i < ladder.length; i++) {
      const [nm, coins] = ladder[i];
      const f = this.flash['cls' + i] || 0;
      if (f > 0) {
        roundRectPath(ctx, x + 5, yy - 1, w - 10, 20, 6);
        ctx.fillStyle = rgba(CLASS_COLORS[i], 0.3 * f);
        ctx.fill();
      }
      ctx.fillStyle = CLASS_COLORS[i];
      ctx.beginPath();
      ctx.arc(x + 17, yy + 9, 5, 0, TAU);
      ctx.fill();
      const ct = (coins >= 1000 ? Math.round(coins / 100) / 10 + 'K' : String(coins)) + '+';
      ctx.font = SANS(700, 14);
      const cw = ctx.measureText(ct).width;
      ctx.textAlign = 'left';
      ctx.font = SANS(800, 14);
      // squeeze a long class name rather than shrink the coin number below 14 px
      const room = w - 12 - cw - 6 - 26;
      const nw = ctx.measureText(nm).width;
      if (nw > room) {
        ctx.save();
        ctx.translate(x + 26, yy + 9);
        ctx.scale(room / nw, 1);
        ctx.fillText(nm, 0, 0);
        ctx.restore();
      } else ctx.fillText(nm, x + 26, yy + 9);
      ctx.textAlign = 'right';
      ctx.font = SANS(700, 14);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(ct, x + w - 12, yy + 9);
      yy += 21;
    }
    yy += 4;
    row('power', 'LIKE · SHARE', '= portal power');
  }

  drawCard(ctx, gt, dt, S) {
    if (!this.card && this.cards.length) this.card = this.cards.shift();
    const c = this.card;
    if (!c) return;
    const dur = this.cards.length > 3 ? 1.6 : 3;
    c.t += dt;
    if (c.t > dur) {
      this.card = null;
      return;
    }
    const inE = easeOutBack(Math.min(1, c.t / 0.35));
    const out = c.t > dur - 0.3 ? easeOutCubic((c.t - (dur - 0.3)) / 0.3) : 0;
    const p = c.p;
    const col = CLASS_COLORS[c.cls];
    const g = gt.gates[p.gate] || gt.gates[0];
    const cw = 520;
    const ch = 112;
    const x = 100 + (1 - inE) * 640 - out * 760;
    const y = 436;
    ctx.save();
    roundRectPath(ctx, x, y, cw, ch, 12);
    const bg = ctx.createLinearGradient(x, y, x + cw, y);
    bg.addColorStop(0, '#120c2c');
    bg.addColorStop(1, '#0a1432');
    ctx.fillStyle = bg;
    ctx.shadowColor = col;
    ctx.shadowBlur = 22;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = col;
    roundRectPath(ctx, x, y, 12, ch, 6);
    ctx.fill();
    if (c.cls >= 3) this.wings(ctx, x + 56, y + 54, 26, col, c.t * 2);
    this.avatar(ctx, p, x + 56, y + 54, 30, S);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.font = ORB(700, 12);
    ctx.fillStyle = '#9fb0e8';
    ctx.fillText(c.upgraded ? 'BOARDING PASS · UPGRADED' : 'BOARDING PASS', x + 100, y + 20);
    ctx.font = SANS(900, 24);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(short(p.name, 16), x + 100, y + 46);
    ctx.font = ORB(700, 14);
    ctx.fillStyle = g.color;
    ctx.fillText(short(`GATE ${p.gate + 1} · ${g.name} · ${g.era}`, 34), x + 100, y + 72);
    ctx.font = ORB(900, 16);
    ctx.fillStyle = col;
    ctx.fillText(CLASS_NAMES[c.cls], x + 100, y + 96);
    // stub
    ctx.setLineDash([4, 5]);
    ctx.strokeStyle = 'rgba(160,180,255,0.5)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x + cw - 96, y + 10);
    ctx.lineTo(x + cw - 96, y + ch - 10);
    ctx.stroke();
    ctx.setLineDash([]);
    const order = gt.ordered();
    const seat = order.findIndex((q) => q.id === p.id) + 1;
    ctx.textAlign = 'center';
    ctx.font = ORB(700, 12);
    ctx.fillStyle = '#9fb0e8';
    ctx.fillText(seat > 0 ? 'IN LINE' : 'STATUS', x + cw - 48, y + 30);
    ctx.font = ORB(900, seat > 0 ? 32 : 15);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(seat > 0 ? '#' + seat : 'ABOARD', x + cw - 48, y + 66);
    ctx.restore();
  }

  drawSafe(ctx) {
    ctx.save();
    ctx.fillStyle = 'rgba(255,0,80,0.18)';
    ctx.fillRect(0, 0, W, 96);
    ctx.fillRect(0, 860, 470, H - 860);
    ctx.fillRect(632, 640, W - 632, H - 640);
    ctx.fillRect(0, 1190, W, H - 1190);
    ctx.restore();
  }
}
