// Gate Terminal renderer. Two layers, like the arena:
//   world (2D, gets a soft CPU bloom): sky, sigil, floor, ring, event horizon, hologram,
//     charge arcs, station mouths, slam / lock / cutscene beats, motes
//   hud   (2D, crisp): ticker, clock, banners, legend
// Fighters (fighters.js), projectiles and FX are drawn by main.js between them.
// All coordinates are 720 x 1280 design units. Safe zones (see CLAUDE.md):
// TikTok header y 0-96, chat x 0-470 from y 860, buttons x 632+ from y 640, bottom bar y 1190+.
import { W, H, TAU, clamp, rgba, mix, easeOutBack, easeOutCubic, easeInOutCubic, roundRectPath } from '../util.js';
import { TEXT } from '../textcache.js';
import { glyphCanvas, GLYPH_COUNT } from './glyphs.js';
import { CLASS_COLORS, clockParts } from './rules.js';
import { STATIONS } from './clash.js';
import { memberSprite, MEMBER_HALF } from './fighters.js';

export const GX = 360;
export const GY = 610;
export const R = 190; // ring radius (seal circle)
export const HR = 168; // event horizon radius
const MOUTH_R = 34; // station mouth ring
const ARC_R = R + 30; // charge arcs
const ARC_SPAN = (58 * Math.PI) / 180; // max length of one gate's charge arc
const ARC_START = (16 * Math.PI) / 180; // arc starts this far clockwise past its station
const ST_ANG = STATIONS.map((s) => Math.atan2(s.y - GY, s.x - GX));
const BASE = '#41e2ff'; // horizon colour with no leader
const ORB = (wt, px) => `${wt} ${px}px Orbitron, system-ui, sans-serif`;
const SANS = (wt, px) => `${wt} ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
const LEG = { x: 476, y: 872, w: 156 };
const clock = (t) => {
  const s = Math.ceil(Math.max(0, t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const ramp = (t, a, b) => clamp((t - a) / (b - a), 0, 1);

export class GateView {
  constructor(fx = null) {
    this.fx = fx; // shared FX pool (main.js), for shockwave rings
    this.banners = [];
    this.flash = Object.create(null);
    this.motes = [];
    this.mouths = new Map(); // gi -> { o: open 0..1, s: s since slam (-1 = none), l: s since lock (-1) }
    this.fighters = []; // last drawn roster (clash.clear() swaps the array, this keeps the old one for slam)
    this.lit = [];
    this.cs = null; // cutscene: { result, gi, x0, y0, n, extra, arrived }
    this.lockGi = -1;
    this.burst = 0;
    this.burstCol = '#ffffff';
    this.rot = 0;
    this.sigRot = 0;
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
  banner(text, sub, color, dur = 2.6) {
    this.banners.push({ text, sub: sub || '', color: color || '#ffffff', t: 0, dur });
    if (this.banners.length > 4) this.banners.shift();
  }

  pulse(key) {
    this.flash[key] = 1;
  }

  // A new trio lit: mouths open from nothing.
  round(lit) {
    this.mouths.clear();
    for (const gi of lit || []) this.mouths.set(gi, { o: 0, s: -1, l: -1 });
    this.cs = null;
    this.lockGi = -1;
  }

  mouth(gi) {
    let m = this.mouths.get(gi);
    if (!m) this.mouths.set(gi, (m = { o: 1, s: -1, l: -1 }));
    return m;
  }

  station(gi) {
    const i = this.lit.indexOf(gi);
    return STATIONS[(i < 0 ? 0 : i) % STATIONS.length];
  }

  // The winner locks: its mouth flares and a ring rolls off the portal.
  lock(gi, color) {
    const col = color || '#ffffff';
    this.lockGi = gi;
    this.mouth(gi).l = 0;
    this.burst = 1;
    this.burstCol = col;
    const st = this.station(gi);
    if (this.fx) {
      this.fx.ring(st.x, st.y, col, MOUTH_R, MOUTH_R + 70, 0.6, 5);
      this.fx.ring(GX, GY, col, HR * 0.5, R + 70, 0.9, 8);
    }
  }

  // A losing gate slams shut: the mouth collapses, a shockwave rolls out and
  // its fighters burst into motes that are pulled into the portal.
  slam(gi, color) {
    const col = color || '#ffffff';
    const m = this.mouth(gi);
    m.s = 0;
    const st = this.station(gi);
    if (this.fx) {
      this.fx.ring(st.x, st.y, col, 10, 230, 1.3, 8);
      this.fx.ring(st.x, st.y, '#ffffff', 6, 110, 0.5, 4);
      this.fx.burst(st.x, st.y, col, 28, 340, 5, 0.6);
    }
    for (const f of this.fighters) {
      if (f.gi !== gi) continue;
      for (let k = 0; k < 10; k++) this.mote(col, f.x, f.y, true);
    }
  }

  // Cutscene beats are timed from gt.t in drawWorld; this keeps the result.
  cutscene(result) {
    if (!result) return;
    const st = this.station(result.gate);
    const n = Array.isArray(result.members) ? Math.min(24, result.members.length) : 0;
    this.cs = { result, gi: result.gate, x0: st.x, y0: st.y, n, extra: Math.max(0, (result.fighters | 0) - n), arrived: new Uint8Array(n) };
  }

  // Free mote near the portal, or (x, y given) a mote pulled into the centre.
  mote(color, x, y, pull = false) {
    if (this.motes.length > 420) return;
    let mx = x;
    let my = y;
    let vx;
    let vy;
    if (mx == null) {
      const a = Math.random() * TAU;
      const r = Math.random() * HR * 0.9;
      mx = GX + Math.cos(a) * r;
      my = GY + Math.sin(a) * r;
      vx = Math.cos(a) * 40;
      vy = Math.sin(a) * 40 - 20;
    } else {
      const a = Math.random() * TAU;
      const s = 80 + Math.random() * 180;
      vx = Math.cos(a) * s;
      vy = Math.sin(a) * s;
    }
    this.motes.push({ x: mx, y: my, vx, vy, life: pull ? 2.4 : 1.2 + Math.random() * 1.2, t: 0, color, pull });
  }

  // ------------------------------------------------------------ world layer
  background(ctx, S) {
    const key = `${S}|${R}|${GY}`;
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
      neb(GX, GY, R + 170, '#5a2a9a', 0.25);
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

  // Cutscene clock: { e: seconds in, dur, scale }.
  cutClock(gt, gw) {
    const cs = this.cs;
    if (gt.phase !== 'cutscene' || !cs) return null;
    const empty = !!cs.result.empty;
    const dur = Math.max(0.1, Number(empty ? gw.emptyCutsceneSeconds : gw.cutsceneSeconds) || (empty ? 5 : 12));
    const e = clamp(dur - gt.t, 0, dur);
    const up = easeInOutCubic(ramp(e, 0, 2));
    const settleAt = empty ? dur - 2 : 10;
    const down = easeInOutCubic(ramp(e, settleAt, settleAt + 2));
    return { e, dur, empty, scale: 1 + 0.9 * up * (1 - down), warp: empty ? 0 : ramp(e, 7, 7.25) * (1 - ramp(e, 9.5, 10)), settle: down };
  }

  drawWorld(ctx, gt, w, time, dt, S) {
    const gw = w.gate;
    const gates = gt.gates;
    const phase = gt.phase;
    this.fighters = gt.clash.fighters;
    this.lit = gt.lit;
    if (phase === 'round' && this.cs) this.cs = null;
    const cut = this.cutClock(gt, gw);
    const winGi = phase === 'round' ? -1 : gt.last ? gt.last.gate : this.lockGi;
    const lead = phase === 'round' ? gt.leader() : winGi;
    const leadCol = (gates[lead] && gates[lead].color) || BASE;
    const goal = Math.max(1, Number(gw.chargeGoal) || 1);

    // energy: leader's charge vs chargeGoal (0..1.5), rising in the last 10 s
    let energy;
    if (phase === 'round') {
      energy = clamp(lead >= 0 ? gt.chargeOf(lead) / goal : 0, 0, 1.5);
      if (gt.t < 10) energy += (1 - clamp(gt.t, 0, 10) / 10) * 0.6;
    } else energy = phase === 'lock' ? 1.3 : 1.5;
    const e1 = Math.min(1, energy);
    const col = phase === 'round' ? mix(BASE, leadCol, 0.25 + 0.65 * e1) : leadCol;
    this.background(ctx, S);

    const warp = cut ? cut.warp : 0;
    this.rot += dt * (0.06 + 0.45 * energy + warp * 5);
    this.sigRot += dt * (0.01 + 0.03 * energy);
    const sc = cut ? cut.scale : 1;

    ctx.save();
    if (sc !== 1) {
      ctx.translate(GX, GY);
      ctx.scale(sc, sc);
      ctx.translate(-GX, -GY);
    }

    // sigil: a slow heptagram (seven-pointed star) behind the gate
    ctx.save();
    ctx.translate(GX, GY);
    ctx.rotate(-this.sigRot);
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = rgba('#ffd34a', 0.1 + 0.12 * e1);
    ctx.lineWidth = 1.5;
    const SR = R + 118;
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

    // light pillar behind the gate, grows with energy
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const PW = R + 40;
    const pil = ctx.createLinearGradient(GX - PW, 0, GX + PW, 0);
    const pa = 0.05 + 0.16 * e1 + (phase !== 'round' ? 0.12 : 0);
    pil.addColorStop(0, rgba(col, 0));
    pil.addColorStop(0.5, rgba(col, pa));
    pil.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = pil;
    ctx.fillRect(GX - PW, 120, PW * 2, GY - 120);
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
    ctx.strokeStyle = rgba(col, 0.4 + 0.3 * e1);
    ctx.lineWidth = 2 + e1;
    ctx.beginPath();
    ctx.arc(0, 0, R + 16, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = rgba(col, 0.3 + 0.2 * e1);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, HR, 0, TAU);
    ctx.stroke();

    // glyph band: glow and spin follow the energy
    const gs = 15;
    const gr = (HR + R) / 2 - 1;
    const n = GLYPH_COUNT;
    const glyphCol = phase === 'round' && e1 < 0.35 ? '#8fa6ff' : col;
    ctx.globalAlpha = clamp(0.45 + 0.45 * e1 + warp * 0.2, 0, 1);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * TAU + this.rot;
      const cv = glyphCanvas(k, gs, S, glyphCol);
      const sz = gs * 1.6;
      ctx.save();
      ctx.rotate(a);
      ctx.translate(0, -gr);
      ctx.drawImage(cv, -sz / 2, -sz / 2, sz, sz);
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    // 13 seals: each lit gate glows in its colour; the winner's after the lock;
    // all of them in the winner's colour during the cutscene
    const N = gates.length;
    for (let k = 0; k < N; k++) {
      const a = (k / N) * TAU - Math.PI / 2;
      let sCol = null;
      if (phase === 'round') sCol = gt.lit.includes(k) ? gates[k].color : null;
      else if (phase === 'lock') sCol = k === winGi ? gates[k].color : null;
      else sCol = leadCol;
      const pop = sCol && phase === 'round' && k === lead ? 0.25 + 0.25 * Math.sin(time * 6) : 0;
      ctx.save();
      ctx.rotate(a + Math.PI / 2);
      ctx.translate(0, -(R + 12));
      ctx.scale(1 + pop, 1 + pop);
      ctx.beginPath();
      ctx.moveTo(0, -12);
      ctx.lineTo(8, 0);
      ctx.lineTo(0, 10);
      ctx.lineTo(-8, 0);
      ctx.closePath();
      ctx.fillStyle = sCol || '#1b2244';
      ctx.fill();
      ctx.strokeStyle = sCol ? '#ffffff' : rgba('#9fb4ff', 0.5);
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (sCol) {
        ctx.fillStyle = rgba(sCol, 0.3 + pop * 0.4);
        ctx.beginPath();
        ctx.arc(0, 0, 16 + pop * 10, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }

    // charge arcs: one per lit gate in its colour, from its station clockwise,
    // length = charge relative to max(chargeGoal, leader's charge)
    if (phase === 'round') {
      const top = Math.max(goal, lead >= 0 ? gt.chargeOf(lead) : 0, 1);
      ctx.lineCap = 'round';
      for (let i = 0; i < gt.lit.length && i < STATIONS.length; i++) {
        const gi = gt.lit[i];
        const gc = (gates[gi] && gates[gi].color) || '#ffffff';
        const a0 = ST_ANG[i] + ARC_START;
        ctx.lineWidth = 6;
        ctx.strokeStyle = 'rgba(120,140,220,0.16)';
        ctx.beginPath();
        ctx.arc(0, 0, ARC_R, a0, a0 + ARC_SPAN);
        ctx.stroke();
        const k = clamp(gt.chargeOf(gi) / top, 0, 1);
        if (k > 0.005) {
          ctx.strokeStyle = gc;
          ctx.lineWidth = 6 + (gi === lead ? 1.5 + Math.sin(time * 6) : 0);
          ctx.beginPath();
          ctx.arc(0, 0, ARC_R, a0, a0 + ARC_SPAN * k);
          ctx.stroke();
        }
      }
      ctx.lineCap = 'butt';
    }
    ctx.restore();

    this.drawHorizon(ctx, gt, time, col, energy, phase);

    // burst on lock
    if (this.burst > 0) {
      const b = this.burst;
      this.burst = Math.max(0, b - dt * 1.1);
      const e = easeOutCubic(1 - b);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const br = HR * (0.6 + e * 1.1);
      const bg = ctx.createRadialGradient(GX, GY, 0, GX, GY, br);
      bg.addColorStop(0, rgba('#ffffff', 0.8 * b));
      bg.addColorStop(0.5, rgba(this.burstCol, 0.6 * b));
      bg.addColorStop(1, rgba(this.burstCol, 0));
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.ellipse(GX, GY, br, br * 0.92, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
    if (warp > 0) this.drawWarp(ctx, time, leadCol, warp);
    ctx.restore(); // portal scale

    this.drawMouths(ctx, gt, time, dt, cut);
    if (cut) this.drawStream(ctx, cut, leadCol, time, S);

    // motes
    if (Math.random() < 0.06 * energy + warp * 0.8) this.mote(col);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let k = this.motes.length - 1; k >= 0; k--) {
      const m = this.motes[k];
      m.t += dt;
      let dead = m.t >= m.life;
      if (m.pull && !dead) {
        const dx = GX - m.x;
        const dy = GY - m.y;
        const d = Math.hypot(dx, dy) || 1;
        const kk = m.t < 0.25 ? 0 : 1 - Math.exp(-dt * (1.5 + m.t * 4));
        const sp = 260 + m.t * 420;
        m.vx += ((dx / d) * sp - m.vx) * kk;
        m.vy += ((dy / d) * sp - m.vy) * kk;
        if (d < 14) dead = true;
      }
      if (dead) {
        this.motes[k] = this.motes[this.motes.length - 1];
        this.motes.pop();
        continue;
      }
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      ctx.globalAlpha = m.pull ? Math.min(1, (m.life - m.t) * 2) : 1 - m.t / m.life;
      ctx.fillStyle = m.color;
      const s = m.pull ? 5 : 3;
      ctx.fillRect(m.x - s / 2, m.y - s / 2, s, s);
    }
    ctx.restore();
  }

  drawHorizon(ctx, gt, time, col, energy, phase) {
    const hr = HR - 4;
    const e1 = Math.min(1, energy);
    ctx.save();
    ctx.translate(GX, GY);
    ctx.beginPath();
    ctx.arc(0, 0, HR - 3, 0, TAU);
    ctx.clip();
    ctx.fillStyle = '#04050f';
    ctx.fillRect(-HR, -HR, HR * 2, HR * 2);
    const glow = 0.24 + 0.6 * e1 + (phase === 'round' ? 0 : 0.3);
    // guardian hologram: in the cutscene, the lock, and faintly at full energy
    const img = this.portrait;
    let ha = 0;
    if (img) ha = phase === 'cutscene' ? 0.85 : phase === 'lock' ? 0.5 : energy >= 1 ? 0.3 : 0;
    ctx.globalCompositeOperation = 'lighter';
    const hz = ctx.createRadialGradient(0, -10, 0, 0, 0, hr);
    const e2 = Math.min(1, glow) * (ha > 0 ? 0.55 : 1); // dimmer glow behind the hologram so the face reads
    hz.addColorStop(0, rgba('#ffffff', 0.9 * e2));
    hz.addColorStop(0.25, rgba(col, 0.75 * e2));
    hz.addColorStop(0.75, rgba(mix('#2440c8', col, 0.35), 0.55 * e2));
    hz.addColorStop(1, rgba('#0a0f3a', 0.4 * e2));
    ctx.fillStyle = hz;
    ctx.beginPath();
    ctx.arc(0, 0, hr, 0, TAU);
    ctx.fill();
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
    ctx.globalCompositeOperation = 'lighter';
    // ripples: speed follows the energy
    const rs = 14 + 40 * energy;
    const ra = Math.min(1, 0.25 + 0.75 * e1);
    ctx.lineWidth = 2.2;
    for (let k = 0; k < 6; k++) {
      const rr = (time * rs + k * (hr / 6)) % hr;
      ctx.strokeStyle = rgba('#dff6ff', ra * (ha > 0 ? 0.22 : 0.35) * (1 - rr / hr));
      ctx.beginPath();
      ctx.ellipse(0, Math.sin(time * 2 + k) * 3, rr, rr * (0.92 + 0.08 * Math.sin(time * 3 + k)), 0, 0, TAU);
      ctx.stroke();
    }
    // swirl
    ctx.strokeStyle = rgba(col, ra * 0.45);
    ctx.lineWidth = 3;
    const sw = 1 + energy;
    for (let k = 0; k < 3; k++) {
      const a0 = time * (1.4 - k * 0.3) * sw + k * 2;
      ctx.beginPath();
      ctx.arc(0, 0, hr * (0.35 + k * 0.2), a0, a0 + 1.6);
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
    ctx.restore();
  }

  // Warp tunnel (cutscene 7-10 s): radial streaks rushing out of the centre.
  drawWarp(ctx, time, col, k) {
    const a = new Path2D();
    const b = new Path2D();
    for (let i = 0; i < 72; i++) {
      const ang = i * 2.399963; // golden angle: even spread, no draw
      const ph = (time * (1.6 + (i % 5) * 0.25) + i * 0.137) % 1;
      const r0 = 20 + ph * ph * (R + 90);
      const len = 18 + ph * 90;
      const p = i & 1 ? a : b;
      const c = Math.cos(ang);
      const s = Math.sin(ang);
      p.moveTo(GX + c * r0, GY + s * r0);
      p.lineTo(GX + c * (r0 + len), GY + s * (r0 + len));
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.85 * k;
    ctx.strokeStyle = col;
    ctx.lineWidth = 3;
    ctx.stroke(a);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.stroke(b);
    const gl = ctx.createRadialGradient(GX, GY, 0, GX, GY, HR);
    gl.addColorStop(0, rgba('#ffffff', 0.55 * k));
    gl.addColorStop(1, rgba(col, 0));
    ctx.globalAlpha = 1;
    ctx.fillStyle = gl;
    ctx.beginPath();
    ctx.arc(GX, GY, HR, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  // Station mouths: a small ring per lit gate at its station, in its colour.
  drawMouths(ctx, gt, time, dt, cut) {
    const gates = gt.gates;
    const goal = Math.max(1, Number(gt.g.chargeGoal) || 1);
    ctx.save();
    for (let i = 0; i < gt.lit.length && i < STATIONS.length; i++) {
      const gi = gt.lit[i];
      const st = STATIONS[i];
      const m = this.mouth(gi);
      m.o = Math.min(1, m.o + dt * 2.5);
      if (m.s >= 0) m.s += dt;
      if (m.l >= 0) m.l += dt;
      const gc = (gates[gi] && gates[gi].color) || '#ffffff';
      let r = MOUTH_R * easeOutBack(m.o);
      let alpha = 1;
      if (m.s >= 0) {
        const u = clamp(m.s / 0.45, 0, 1);
        r *= 1 - u * u;
        if (u >= 1) {
          if (!cut) this.drawScar(ctx, st, gc, (m.s - 0.45) / 2.5);
          continue;
        }
      }
      if (cut) alpha = 1 - ramp(cut.e, 0.3, 1.8); // the growing portal takes over
      if (alpha <= 0 || r < 1) continue;
      const k = gt.phase === 'round' ? clamp(gt.chargeOf(gi) / goal, 0, 1.5) : 1.2;
      const lockFlare = m.l >= 0 ? Math.max(0, 1 - m.l / 0.8) : 0;
      ctx.globalAlpha = alpha;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = 'rgba(4,5,15,0.85)';
      ctx.beginPath();
      ctx.arc(st.x, st.y, r, 0, TAU);
      ctx.fill();
      ctx.globalCompositeOperation = 'lighter';
      const ig = ctx.createRadialGradient(st.x, st.y, 0, st.x, st.y, r);
      ig.addColorStop(0, rgba('#ffffff', 0.25 + 0.3 * Math.min(1, k) + lockFlare * 0.5));
      ig.addColorStop(0.5, rgba(gc, 0.3 + 0.3 * Math.min(1, k)));
      ig.addColorStop(1, rgba(gc, 0.05));
      ctx.fillStyle = ig;
      ctx.fill();
      ctx.strokeStyle = gc;
      ctx.lineWidth = 4 + 1.5 * Math.sin(time * 5 + i) * Math.min(1, k) + lockFlare * 4;
      ctx.beginPath();
      ctx.arc(st.x, st.y, r, 0, TAU);
      ctx.stroke();
      // two counter-rotating inner arcs, faster with more charge
      const sp = 1 + 3 * k;
      ctx.lineWidth = 2;
      ctx.strokeStyle = rgba('#ffffff', 0.7);
      ctx.beginPath();
      ctx.arc(st.x, st.y, r * 0.68, time * sp, time * sp + 1.9);
      ctx.stroke();
      ctx.strokeStyle = rgba(gc, 0.9);
      ctx.beginPath();
      ctx.arc(st.x, st.y, r * 0.45, -time * sp * 1.3, -time * sp * 1.3 + 2.4);
      ctx.stroke();
      ctx.strokeStyle = rgba(gc, 0.35);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(st.x, st.y, r + 7, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  // A slammed gate's mark: a dark seal crossed out in its colour, fading (u 0..1).
  drawScar(ctx, st, gc, u) {
    if (u >= 1) return;
    const a = 1 - u;
    ctx.globalAlpha = a;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(4,5,15,0.9)';
    ctx.beginPath();
    ctx.arc(st.x, st.y, 16, 0, TAU);
    ctx.fill();
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = gc;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(st.x - 9, st.y - 9);
    ctx.lineTo(st.x + 9, st.y + 9);
    ctx.moveTo(st.x + 9, st.y - 9);
    ctx.lineTo(st.x - 9, st.y + 9);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Cutscene 2-7 s: the winning crew streams from its station into the horizon
  // (the old walker arc), then "+N" for those not drawn.
  drawStream(ctx, cut, col, time, S) {
    const cs = this.cs;
    if (!cs || cut.empty || !cs.n) return;
    const T = 1.7;
    const step = cs.n > 1 ? Math.min(0.35, 3.3 / (cs.n - 1)) : 0;
    const members = cs.result.members;
    for (let i = 0; i < cs.n; i++) {
      const u = (cut.e - 2 - i * step) / T;
      if (u < 0 || u >= 1) {
        if (u >= 1 && !cs.arrived[i]) {
          cs.arrived[i] = 1;
          for (let k = 0; k < 6; k++) this.mote('#ffffff');
        }
        continue;
      }
      const m = members[i];
      const e = easeOutCubic(u);
      const x = cs.x0 + (GX - cs.x0) * e;
      const y = cs.y0 + (GY - cs.y0) * e - Math.sin(u * Math.PI) * 60;
      const s = 1 - 0.6 * u;
      ctx.globalAlpha = u > 0.7 ? 1 - (u - 0.7) / 0.3 : 1;
      if (m.cls >= 3) this.wings(ctx, x, y, 22 * s, CLASS_COLORS[m.cls] || col, time + i);
      const h = MEMBER_HALF * s;
      ctx.drawImage(memberSprite(m, col, S), x - h, y - h, h * 2, h * 2);
      ctx.globalAlpha = 1;
    }
    if (cs.extra > 0 && cut.e >= 6 && cut.e < 10) {
      const a = Math.min(1, (cut.e - 6) * 3, (10 - cut.e) * 3);
      ctx.globalAlpha = a;
      TEXT.draw(ctx, `+${cs.extra}`, GX, GY + 4, ORB(900, 44), 44, '#ffffff', 6, '#05030c');
      ctx.globalAlpha = 1;
    }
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
    const gw = w.gate;
    for (const k in this.flash) this.flash[k] = Math.max(0, this.flash[k] - dt * 1.5);
    this.drawTicker(ctx, gt, gw, dt);
    this.drawClock(ctx, gt, gw, time, extra.now);
    // Task 7 rewrites: scoreboard (crew bars), timer, legend rows
    this.drawBanners(ctx, dt);
    this.drawLegend(ctx, gt, gw, time);
    if (extra.safe) this.drawSafe(ctx);
  }

  drawTicker(ctx, gt, gw, dt) {
    const items = [];
    if (gw.motto) items.push(`"${gw.motto}"  ${gw.mottoRef || ''}`.trim());
    items.push('TYPE 1 TO 13 IN CHAT TO PICK YOUR GATE');
    // Task 7 rewrites: arrivals / travelers came from the removed boarding model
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

    // countdown / phase. Task 7 rewrites: minimal stub on the round fields
    const phaseTxt = gt.phase === 'round' ? `ROUND ${clock(gt.t)}` : gt.phase === 'lock' ? 'GATE LOCKED' : 'ASCENDING';
    ctx.font = ORB(700, 16);
    ctx.fillStyle = gt.phase === 'round' ? '#5effc8' : '#ffd34a';
    ctx.fillText(phaseTxt, x + 20, y + 106);

    // leader (right)
    const gi = gt.phase === 'round' ? gt.leader() : gt.last ? gt.last.gate : -1;
    const gate = gt.gates[gi];
    ctx.textAlign = 'right';
    if (gate) {
      ctx.font = ORB(700, 14);
      ctx.fillStyle = '#9fb0e8';
      ctx.fillText(gt.phase === 'round' ? 'LEADING' : 'ASCENDING', x + w - 20, y + 22);
      ctx.font = ORB(900, 26);
      ctx.fillStyle = gate.color;
      ctx.fillText(`GATE ${String(gi + 1).padStart(2, '0')}`, x + w - 20, y + 48);
      ctx.font = ORB(700, 17);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(gate.name, x + w - 20, y + 69);
      ctx.font = ORB(700, 15);
      ctx.fillStyle = gate.color;
      ctx.fillText(gate.era, x + w - 20, y + 87);
    }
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
