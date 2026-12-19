// Gate Terminal renderer. Two layers, like the arena:
//   world (2D, gets a soft CPU bloom): sky, sigil, floor, ring, event horizon, hologram,
//     charge arcs, station mouths, slam / lock / cutscene beats, motes
//   hud   (2D, crisp): ticker, clock + round timer, scoreboard, HOW TO PLAY legend,
//     banners, last-10 s countdown, cutscene card
// Fighters (fighters.js), projectiles and FX are drawn by main.js between them.
// All coordinates are 720 x 1280 design units. Safe zones (see CLAUDE.md):
// TikTok header y 0-96, chat x 0-470 from y 860, buttons x 632+ from y 640, bottom bar y 1190+.
import { W, H, TAU, clamp, rgba, mix, easeOutBack, easeOutCubic, easeInOutCubic, roundRectPath } from '../util.js';
import { TEXT } from '../textcache.js';
import { glyphCanvas, GLYPH_COUNT } from './glyphs.js';
import { CLASS_COLORS, CLASS_NAMES, clockParts } from './rules.js';
import { STATIONS } from './clash.js';
import { memberSprite, MEMBER_HALF } from './fighters.js';

// public/js/gate/clash.js mirrors GX, GY, HR and MOUTH_R in its crew layout: change both together.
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
const MOTE_STEPS = 6; // alpha steps for batched motes
// Sigil star on the unit circle (radius SR = R + 118), in drawing order, and
// for each chord k (point k to k+1) where it enters and leaves the ring band
// (radius R + 16), as fractions of SR.
const SIGIL_PTS = Array.from({ length: 8 }, (_, k) => {
  const a = ((k * 3) % 7) * (TAU / 7) - Math.PI / 2;
  return { x: Math.cos(a), y: Math.sin(a) };
});
const SIGIL_CUT = Array.from({ length: 7 }, (_, k) => {
  const A = SIGIL_PTS[k];
  const B = SIGIL_PTS[k + 1];
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const rb = (R + 16) / (R + 118);
  const a = dx * dx + dy * dy;
  const b = 2 * (A.x * dx + A.y * dy);
  const c = 1 - rb * rb;
  const d = Math.sqrt(Math.max(0, b * b - 4 * a * c));
  const t1 = (-b - d) / (2 * a);
  const t2 = (-b + d) / (2 * a);
  return [
    { x: A.x + dx * t1, y: A.y + dy * t1 },
    { x: A.x + dx * t2, y: A.y + dy * t2 },
  ];
});

export class GateView {
  constructor(fx = null) {
    this.fx = fx; // shared FX pool (main.js), for shockwave rings
    this.banners = [];
    this.flash = Object.create(null); // legend / scoreboard row key -> flash 1..0 (pulse())
    this.fitE = []; // scratch for fit()
    this.fitG = [];
    this.hudA = 1; // HUD alpha this frame (dims in the cutscene)
    this.motes = [];
    this.moteBatch = new Map(); // colour -> Path2D per alpha step, rebuilt each frame
    this.mouths = new Map(); // gi -> { o: open 0..1, s: s since slam (-1 = none), l: s since lock (-1) }
    // the winning crew through the lock: the fighters from the lock event's
    // snapshot (taken before clash.clear()), drifting toward the portal
    this.held = []; // [{ f, x0, y0 }]
    this.heldView = { fighters: [] }; // clash-shaped, for drawFighters
    this.lockT = 0;
    this.warpBoost = 0; // taps in lock and cutscene: decays, cosmetic only
    this.warpT = 0; // warp streak clock, runs faster with the boost
    this.lit = [];
    this.cs = null; // cutscene: { result, gi, x0, y0, n, extra, arrived }
    this.lockGi = -1;
    this.burst = 0;
    this.burstCol = '#ffffff';
    this.rot = 0;
    this.sigRot = 0;
    this.bg = null;
    this.bgKey = '';
    this.back = null; // cached backdrop: bg + light pillar + ring band (portal at scale 1)
    this.backKey = '';
    this.disc = null; // cached horizon disc: base + glow + edge vignette (no hologram)
    this.discKey = '';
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
    this.held = [];
    this.heldView.fighters = [];
  }

  // Taps in lock and cutscene speed up the portal spin and the warp (bounded).
  boostWarp(k) {
    if (k > 0) this.warpBoost = Math.min(2, this.warpBoost + k);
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

  // The winner locks: its mouth flares and a ring rolls off the portal. Its
  // fighters (from roster, the lock snapshot) stay on screen through the lock.
  lock(gi, color, roster) {
    const col = color || '#ffffff';
    this.lockGi = gi;
    this.lockT = 0;
    this.held = (Array.isArray(roster) ? roster : []).filter((f) => f.gi === gi).map((f) => ({ f, x0: f.x, y0: f.y }));
    this.heldView.fighters = this.held.map((h) => h.f);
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
  // its fighters (from roster, the lock snapshot) burst into motes pulled into the portal.
  slam(gi, color, roster) {
    const col = color || '#ffffff';
    const m = this.mouth(gi);
    m.s = 0;
    const st = this.station(gi);
    if (this.fx) {
      this.fx.ring(st.x, st.y, col, 10, 230, 1.3, 8);
      this.fx.ring(st.x, st.y, '#ffffff', 6, 110, 0.5, 4);
      this.fx.burst(st.x, st.y, col, 28, 340, 5, 0.6);
    }
    for (const f of Array.isArray(roster) ? roster : []) {
      if (f.gi !== gi) continue;
      for (let k = 0; k < 10; k++) this.mote(col, f.x, f.y, true);
    }
  }

  // The winners drawn through the lock (main.js passes this to drawFighters), or null.
  lockCrew(gt) {
    return gt.phase === 'lock' && this.held.length ? this.heldView : null;
  }

  // Cutscene beats are timed from gt.t in drawWorld; this keeps the result.
  cutscene(result) {
    // the winners held through the lock go into the portal as motes
    for (const h of this.held) for (let k = 0; k < 4; k++) this.mote(this.burstCol, h.f.x, h.f.y, true);
    this.held = [];
    this.heldView.fighters = [];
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
      const g = c.getContext('2d', { alpha: false });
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

  // Cutscene clock: { e: seconds in, dur, s: beat time, empty, scale, warp, settle }.
  // The beats are designed for a 12 s cutscene; s = e * 12 / dur maps any
  // length (director slider 5..20 s) onto them, so a short cutscene still
  // settles instead of snapping. The empty cutscene keeps its own timing (s = e).
  // dur is fixed when the cutscene starts, so a slider move mid-cutscene cannot jump it.
  cutClock(gt, gw) {
    const cs = this.cs;
    if (gt.phase !== 'cutscene' || !cs) return null;
    const empty = !!cs.result.empty;
    if (!(cs.dur > 0)) {
      const want = Number(empty ? gw.emptyCutsceneSeconds : gw.cutsceneSeconds) || (empty ? 5 : 12);
      cs.dur = Math.max(0.1, want, gt.t);
    }
    const dur = cs.dur;
    const e = clamp(dur - gt.t, 0, dur);
    if (empty) {
      const up = easeInOutCubic(ramp(e, 0, Math.min(2, dur * 0.4)));
      const down = easeInOutCubic(ramp(e, Math.max(dur * 0.6, dur - 2), dur));
      return { e, dur, s: e, empty, scale: 1 + 0.9 * up * (1 - down), warp: 0, settle: down };
    }
    const s = (e * 12) / dur;
    const up = easeInOutCubic(ramp(s, 0, 2));
    const down = easeInOutCubic(ramp(s, 10, 12));
    return { e, dur, s, empty, scale: 1 + 0.9 * up * (1 - down), warp: ramp(s, 7, 7.25) * (1 - ramp(s, 9.5, 10)), settle: down };
  }

  // Sky (background()), light pillar and ring band, cached at render scale and
  // rebuilt only when the pillar colour or alpha (quantized energy) changes.
  backdrop(ctx, S, col, pa) {
    const pw = Math.round(W * S);
    const ph = Math.round(H * S);
    const key = `${S}|${col}|${pa}`;
    if (!this.back || this.back.width !== pw || this.back.height !== ph) {
      this.back = document.createElement('canvas');
      this.back.width = pw;
      this.back.height = ph;
      this.backKey = '';
    }
    if (this.backKey !== key) {
      this.backKey = key;
      const g = this.back.getContext('2d', { alpha: false });
      g.setTransform(S, 0, 0, S, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      this.background(g, S);
      this.drawPillar(g, col, pa);
      this.drawBand(g);
    }
    ctx.drawImage(this.back, 0, 0, W, H);
  }

  drawPillar(ctx, col, pa) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const PW = R + 40;
    const pil = ctx.createLinearGradient(GX - PW, 0, GX + PW, 0);
    pil.addColorStop(0, rgba(col, 0));
    pil.addColorStop(0.5, rgba(col, pa));
    pil.addColorStop(1, rgba(col, 0));
    ctx.fillStyle = pil;
    ctx.fillRect(GX - PW, 120, PW * 2, GY - 120);
    ctx.restore();
  }

  // ring body: the opaque band between the horizon and the seals
  drawBand(ctx) {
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
    ctx.restore();
  }

  // sigil: a slow heptagram (seven-pointed star) behind the gate. Over the
  // cached backdrop (outer = true) the band is already drawn, so the star's
  // chords stop at the band edge, where the band and horizon would cover them.
  drawSigil(ctx, e1, outer) {
    ctx.save();
    ctx.translate(GX, GY);
    ctx.rotate(-this.sigRot);
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = rgba('#ffd34a', 0.1 + 0.12 * e1);
    ctx.lineWidth = 1.5;
    const SR = R + 118;
    const P = SIGIL_PTS;
    ctx.beginPath();
    if (!outer) {
      for (let k = 0; k <= 7; k++) {
        if (k === 0) ctx.moveTo(P[k].x * SR, P[k].y * SR);
        else ctx.lineTo(P[k].x * SR, P[k].y * SR);
      }
    } else {
      // vertex k: the end of chord k-1 outside the band, the vertex, the start of chord k
      for (let k = 0; k < 7; k++) {
        const v = P[k];
        const inK = SIGIL_CUT[(k + 6) % 7][1];
        const outK = SIGIL_CUT[k][0];
        if (k === 0) {
          // the open star starts and ends here: no join at this tip
          ctx.moveTo(v.x * SR, v.y * SR);
          ctx.lineTo(outK.x * SR, outK.y * SR);
          ctx.moveTo(inK.x * SR, inK.y * SR);
          ctx.lineTo(v.x * SR, v.y * SR);
        } else {
          ctx.moveTo(inK.x * SR, inK.y * SR);
          ctx.lineTo(v.x * SR, v.y * SR);
          ctx.lineTo(outK.x * SR, outK.y * SR);
        }
      }
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, SR, 0, TAU);
    ctx.arc(0, 0, SR + 12, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  drawWorld(ctx, gt, w, time, dt, S) {
    const gw = w.gate;
    const gates = gt.gates;
    const phase = gt.phase;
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
    // colours and the cached layers step in 1/32 of the energy, so the caches rebuild rarely
    const eq = Math.round(e1 * 32) / 32;
    const col = phase === 'round' ? mix(BASE, leadCol, 0.25 + 0.65 * eq) : leadCol;

    // the winners drift toward the portal through the lock (positions on the
    // snapshot copies only; the sim has already cleared them)
    if (phase === 'lock' && this.held.length) {
      this.lockT += dt;
      const u = easeInOutCubic(clamp(this.lockT / Math.max(0.1, Number(gw.lockSeconds) || 3), 0, 1)) * 0.6;
      for (const h of this.held) {
        h.f.x = h.x0 + (GX - h.x0) * u;
        h.f.y = h.y0 + (GY - h.y0) * u;
      }
    }
    this.warpBoost *= Math.exp(-1.5 * dt);
    const boost = phase === 'round' ? 0 : this.warpBoost;
    const warp = cut ? cut.warp : 0;
    this.warpT += dt * (1 + 1.5 * boost);
    this.rot += dt * (0.06 + 0.45 * energy + warp * 5 + boost * 1.5);
    this.sigRot += dt * (0.01 + 0.03 * energy);
    const sc = cut ? cut.scale : 1;
    // light pillar behind the gate, grows with energy
    const pa = 0.05 + 0.16 * eq + (phase !== 'round' ? 0.12 : 0);
    // At portal scale 1 the sky, pillar and ring band come from one cached
    // canvas (one blit); the sigil goes on top, drawn only outside the band.
    const cached = sc === 1;
    if (cached) this.backdrop(ctx, S, col, pa);
    else this.background(ctx, S);

    ctx.save();
    if (sc !== 1) {
      ctx.translate(GX, GY);
      ctx.scale(sc, sc);
      ctx.translate(-GX, -GY);
    }
    this.drawSigil(ctx, e1, cached);
    if (!cached) {
      this.drawPillar(ctx, col, pa);
      this.drawBand(ctx);
    }

    // ring edges
    ctx.save();
    ctx.translate(GX, GY);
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

    this.drawHorizon(ctx, gt, time, col, energy, phase, eq, cached, S);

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
    // taps in the cutscene also show faint warp streaks outside the warp beat
    const wk = Math.max(warp, cut ? Math.min(0.4, boost * 0.3) : 0);
    if (wk > 0.01) this.drawWarp(ctx, this.warpT, leadCol, wk);
    ctx.restore(); // portal scale

    this.drawMouths(ctx, gt, time, dt, cut);
    if (cut) this.drawStream(ctx, cut, leadCol, time, S);

    // motes: one Path2D per colour and alpha step (CLAUDE.md rule 9)
    if (Math.random() < 0.06 * energy + warp * 0.8) this.mote(col);
    const batch = this.moteBatch;
    for (const steps of batch.values()) steps.fill(null);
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
      const a = m.pull ? Math.min(1, (m.life - m.t) * 2) : 1 - m.t / m.life;
      if (a <= 0) continue;
      const step = Math.min(MOTE_STEPS - 1, Math.floor(a * MOTE_STEPS));
      let steps = batch.get(m.color);
      if (!steps) {
        if (batch.size > 32) batch.clear(); // colours come from the gate list: a small set
        batch.set(m.color, (steps = new Array(MOTE_STEPS).fill(null)));
      }
      const p = steps[step] || (steps[step] = new Path2D());
      const s = m.pull ? 5 : 3;
      p.rect(m.x - s / 2, m.y - s / 2, s, s);
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const [color, steps] of batch) {
      ctx.fillStyle = color;
      for (let i = 0; i < MOTE_STEPS; i++) {
        if (!steps[i]) continue;
        ctx.globalAlpha = (i + 1) / MOTE_STEPS;
        ctx.fill(steps[i]);
      }
    }
    ctx.restore();
  }

  // The horizon disc without the hologram (base, glow and edge vignette) is
  // cached for its colour and glow; ripples and swirl go on top, faded by the
  // same vignette so the result matches drawing them under it.
  horizonDisc(col, e2, S) {
    const key = `${S}|${col}|${e2}`;
    if (this.discKey === key && this.disc) return this.disc;
    const size = 2 * Math.ceil(HR * S) + 4;
    if (!this.disc || this.disc.width !== size) {
      this.disc = document.createElement('canvas');
      this.disc.width = this.disc.height = size;
    }
    this.discKey = key;
    const g = this.disc.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, size, size);
    g.setTransform(S, 0, 0, S, size / 2, size / 2);
    const hr = HR - 4;
    g.fillStyle = '#04050f';
    g.beginPath();
    g.arc(0, 0, HR - 3, 0, TAU);
    g.fill();
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = this.horizonGlow(g, col, e2, hr);
    g.beginPath();
    g.arc(0, 0, hr, 0, TAU);
    g.fill();
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = this.horizonVignette(g, hr);
    g.beginPath();
    g.arc(0, 0, hr, 0, TAU);
    g.fill();
    return this.disc;
  }

  horizonGlow(ctx, col, e2, hr) {
    const hz = ctx.createRadialGradient(0, -10, 0, 0, 0, hr);
    hz.addColorStop(0, rgba('#ffffff', 0.9 * e2));
    hz.addColorStop(0.25, rgba(col, 0.75 * e2));
    hz.addColorStop(0.75, rgba(mix('#2440c8', col, 0.35), 0.55 * e2));
    hz.addColorStop(1, rgba('#0a0f3a', 0.4 * e2));
    return hz;
  }

  horizonVignette(ctx, hr) {
    const vg = ctx.createRadialGradient(0, 0, hr * 0.6, 0, 0, hr);
    vg.addColorStop(0, 'rgba(4,5,15,0)');
    vg.addColorStop(1, 'rgba(4,5,15,0.65)');
    return vg;
  }

  drawHorizon(ctx, gt, time, col, energy, phase, eq, cached, S) {
    const hr = HR - 4;
    const e1 = Math.min(1, energy);
    const glow = 0.24 + 0.6 * eq + (phase === 'round' ? 0 : 0.3);
    // guardian hologram: in the cutscene, the lock, and faintly at full energy
    const img = this.portrait;
    let ha = 0;
    if (img) ha = phase === 'cutscene' ? 0.85 : phase === 'lock' ? 0.5 : energy >= 1 ? 0.3 : 0;
    const fast = cached && ha === 0;
    // the edge vignette's darkening at radius r (0 inside 0.6 hr, 0.65 at hr)
    const vig = (r) => (fast ? 1 - 0.65 * clamp((r / hr - 0.6) / 0.4, 0, 1) : 1);
    ctx.save();
    ctx.translate(GX, GY);
    if (fast) {
      const disc = this.horizonDisc(col, Math.min(1, glow), S);
      const ds = disc.width / S;
      ctx.drawImage(disc, -ds / 2, -ds / 2, ds, ds);
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, HR - 3, 0, TAU);
      ctx.clip();
      ctx.fillStyle = '#04050f';
      ctx.fillRect(-HR, -HR, HR * 2, HR * 2);
      ctx.globalCompositeOperation = 'lighter';
      const e2 = Math.min(1, glow) * (ha > 0 ? 0.55 : 1); // dimmer glow behind the hologram so the face reads
      ctx.fillStyle = this.horizonGlow(ctx, col, e2, hr);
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
    ctx.globalCompositeOperation = 'lighter';
    // ripples: speed follows the energy
    const rs = 14 + 40 * energy;
    const ra = Math.min(1, 0.25 + 0.75 * e1);
    ctx.lineWidth = 2.2;
    for (let k = 0; k < 6; k++) {
      const rr = (time * rs + k * (hr / 6)) % hr;
      ctx.strokeStyle = rgba('#dff6ff', ra * (ha > 0 ? 0.22 : 0.35) * (1 - rr / hr) * vig(rr));
      ctx.beginPath();
      ctx.ellipse(0, Math.sin(time * 2 + k) * 3, rr, rr * (0.92 + 0.08 * Math.sin(time * 3 + k)), 0, 0, TAU);
      ctx.stroke();
    }
    // swirl
    ctx.lineWidth = 3;
    const sw = 1 + energy;
    for (let k = 0; k < 3; k++) {
      const a0 = time * (1.4 - k * 0.3) * sw + k * 2;
      ctx.strokeStyle = rgba(col, ra * 0.45 * vig(hr * (0.35 + k * 0.2)));
      ctx.beginPath();
      ctx.arc(0, 0, hr * (0.35 + k * 0.2), a0, a0 + 1.6);
      ctx.stroke();
    }
    // edge vignette so the image sits inside the ring (in the cached disc on the fast path)
    if (!fast) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = this.horizonVignette(ctx, hr);
      ctx.beginPath();
      ctx.arc(0, 0, hr, 0, TAU);
      ctx.fill();
    }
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
      if (cut) alpha = 1 - ramp(cut.s, 0.3, 1.8); // the growing portal takes over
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
      const u = (cut.s - 2 - i * step) / T;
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
    if (cs.extra > 0 && cut.s >= 6 && cut.s < 10) {
      const a = Math.min(1, (cut.s - 6) * 3, (10 - cut.s) * 3);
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

  // Cached text (TEXT) laid out in a row and squeezed horizontally, never
  // shrunk, when it would run past maxW. parts: [[str, font, size, color], ...].
  // align 'left' | 'center' | 'right' at x; y is the vertical centre.
  // parts: [text, font, size, color, gapAfter?]; gapAfter is extra space in design px
  fit(ctx, parts, x, y, maxW, align = 'left', outline = 0) {
    let tw = 0;
    const es = this.fitE;
    const gaps = this.fitG;
    es.length = 0;
    gaps.length = 0;
    for (const [str, font, size, color, gap] of parts) {
      const e = TEXT.get(str, font, size, color, outline, '#05030c');
      es.push(e);
      gaps.push(gap > 0 ? gap : 0);
      tw += e.w - outline * 2 - 4 + (gap > 0 ? gap : 0);
    }
    const sx = tw > maxW ? maxW / tw : 1;
    let cx = align === 'left' ? x : align === 'right' ? x - tw * sx : x - (tw * sx) / 2;
    for (let i = 0; i < es.length; i++) {
      const e = es[i];
      const pad = outline + 2;
      ctx.drawImage(e.cv, cx - pad * sx, y - e.h / 2, e.w * sx, e.h);
      cx += (e.w - pad * 2 + gaps[i]) * sx;
    }
    return tw * sx;
  }

  drawHud(ctx, gt, w, time, dt, S, extra = {}) {
    const gw = w.gate;
    for (const k in this.flash) this.flash[k] = Math.max(0, this.flash[k] - dt * 1.5);
    // cutscene: everything outside the card dims to 35%
    const cut = this.cutClock(gt, gw);
    let dim = 1;
    if (cut) {
      const u = (cut.e * 12) / cut.dur;
      dim = 1 - 0.65 * ramp(u, 0, 0.5) * (1 - ramp(u, 11.6, 12));
    }
    this.hudA = dim;
    ctx.globalAlpha = dim;
    this.drawTicker(ctx, gt, gw, dt);
    this.drawClock(ctx, gt, gw, time, extra.now);
    this.drawScoreboard(ctx, gt, gw, time);
    this.drawLegend(ctx, gt, gw);
    ctx.globalAlpha = 1;
    const countdown = gt.phase === 'round' && gt.t > 0 && gt.t <= 10;
    // cutscene: below the card (y 300-560) and the helpers (y 620-720), left of the buttons
    if (cut) this.drawBanners(ctx, dt, 762, 340, 500);
    else this.drawBanners(ctx, dt, countdown ? 470 : GY - 6);
    if (countdown) this.drawCountdown(ctx, gt);
    if (cut) this.drawCutCard(ctx, gt, cut);
    if (extra.safe) this.drawSafe(ctx);
  }

  drawTicker(ctx, gt, gw, dt) {
    const items = [];
    if (gw.motto) items.push(`"${gw.motto}"  ${gw.mottoRef || ''}`.trim());
    items.push('TYPE A LIT GATE NUMBER TO JOIN ITS CREW');
    items.push("TAP TO JOIN THE CREW THAT'S BEHIND");
    items.push('TAPS, CHAT AND SHARES CHARGE YOUR GATE');
    const l = gt.last;
    if (l && !l.empty && l.dest) items.push(`ROUND ${l.round}: CREW OF ${l.fighters} ASCENDED TO ${l.dest}`);
    if (gt.ascended > 0) items.push(`${gt.ascended} CREW MEMBERS HAVE ASCENDED`);
    items.push('On-screen game. Crews, badges and gates are visual effects.');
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

  // Clock panel y 132-250. Left: show title, NOW, the big wall clock (and the
  // sync minute). Right: ROUND n, m:ss of the phase, the time message.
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
    const zone = gw.timeZone ? 'NOW · ' + gw.timeZone.split('/').pop().replace(/_/g, ' ').toUpperCase() : 'NOW';
    ctx.fillText(zone, x + 20 + tw, y + 22, Math.max(40, 300 - tw));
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
    if (sync) {
      ctx.font = ORB(900, 14);
      ctx.fillStyle = '#ff8be0';
      ctx.fillText(`${gt.sync} SYNC · GIFTS CHARGE x${gw.syncMul}`, x + 20, y + 106, 300);
    }

    // right: round and the phase clock
    const rx = x + w - 20;
    const phase = gt.phase;
    const last10 = phase === 'round' && gt.t <= 10;
    ctx.textAlign = 'right';
    ctx.font = ORB(700, 15);
    ctx.fillStyle = phase === 'round' ? '#9fb0e8' : '#ffd34a';
    const label = phase === 'round' ? `ROUND ${gt.round}` : `ROUND ${gt.round} · ${phase === 'lock' ? 'LOCKING' : 'ASCENDING'}`;
    ctx.fillText(label, rx, y + 24);
    const mss = clock(gt.t);
    ctx.font = ORB(900, 44);
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#05030c';
    ctx.strokeText(mss, rx, y + 76);
    ctx.fillStyle = last10 ? (Math.ceil(gt.t) % 2 ? '#ff4a6a' : '#ffffff') : phase === 'round' ? '#5effc8' : '#ffd34a';
    ctx.fillText(mss, rx, y + 76);
    // the time message, y 238
    ctx.font = ORB(900, 16);
    ctx.fillStyle = '#ffd34a';
    ctx.fillText(`✦ ${gt.timeMsg} ✦`, rx, y + 106, sync ? 300 : 340);
  }

  // Scoreboard y 256-370: one row per lit gate at y 286, 318, 350.
  drawScoreboard(ctx, gt, gw, time) {
    const x = 24;
    const y = 256;
    const w = 672;
    const h = 114;
    this.glass(ctx, x, y, w, h, 14);
    const gates = gt.gates;
    const phase = gt.phase;
    const lead = phase === 'round' ? gt.leader() : gt.last ? gt.last.gate : -1;
    const goal = Math.max(1, Number(gw.chargeGoal) || 1);
    const top = Math.max(goal, lead >= 0 ? gt.chargeOf(lead) : 0);
    const base = this.hudA;
    for (let i = 0; i < gt.lit.length && i < 3; i++) {
      const gi = gt.lit[i];
      const g = gates[gi] || {};
      const gc = g.color || '#ffffff';
      const ry = 286 + i * 32;
      const isLead = gi === lead && (phase !== 'round' || gt.chargeOf(gi) > 0);
      const shut = phase !== 'round' && gi !== lead;
      ctx.globalAlpha = base * (shut ? 0.45 : 1);
      const f = this.flash['row' + gi] || 0;
      if (isLead || f > 0) {
        roundRectPath(ctx, x + 6, ry - 14, w - 12, 28, 8);
        ctx.fillStyle = rgba(gc, 0.14 + (isLead ? 0.06 : 0) + 0.25 * f);
        ctx.fill();
      }
      // gate tag, NAME · ERA, crew count
      this.fit(ctx, [[`[${gi + 1}]`, ORB(900, 18), 18, gc]], x + 36, ry, 52, 'center');
      this.fit(ctx, [[g.name || '', ORB(700, 16), 16, '#ffffff'], [' · ', ORB(700, 16), 16, '#9fb0e8'], [g.era || '', ORB(700, 16), 16, gc]], x + 68, ry, 290, 'left');
      this.fit(ctx, [['CREW ', ORB(700, 14), 14, '#9fb0e8'], [String(gt.members(gi)), ORB(900, 16), 16, '#ffffff']], x + 452, ry, 86, 'right');
      // charge bar
      const bx = x + 462;
      const bw = 142;
      ctx.fillStyle = 'rgba(120,140,220,0.18)';
      ctx.fillRect(bx, ry - 6, bw, 12);
      const k = clamp(gt.chargeOf(gi) / top, 0, 1);
      if (k > 0) {
        ctx.fillStyle = gc;
        ctx.fillRect(bx, ry - 6, bw * k, 12);
        if (isLead && phase === 'round') {
          ctx.fillStyle = rgba('#ffffff', 0.5 + 0.4 * Math.sin(time * 6));
          ctx.fillRect(bx + bw * k - 3, ry - 6, 3, 12);
        }
      }
      // leader marker
      if (isLead) this.fit(ctx, [[phase === 'round' ? 'LEAD' : 'LOCK', ORB(900, 14), 14, gc]], x + w - 30, ry, 46, 'center');
      else if (shut) this.fit(ctx, [['SHUT', ORB(900, 14), 14, '#9fb0e8']], x + w - 30, ry, 46, 'center');
    }
    ctx.globalAlpha = base;
  }

  // Last 10 s of a round: big numerals over the portal centre.
  drawCountdown(ctx, gt) {
    const n = Math.ceil(gt.t);
    const frac = clamp(n - gt.t, 0, 1); // 0 when the number appears
    const pop = 1 + 0.45 * (1 - easeOutCubic(Math.min(1, frac * 4)));
    const col = n <= 3 ? '#ff4a6a' : '#ffffff';
    ctx.globalAlpha = 1 - 0.4 * frac;
    TEXT.draw(ctx, String(n), GX, GY, ORB(900, 120), 120, col, 10, '#05030c', 'center', pop);
    ctx.globalAlpha = 1;
  }

  // Cutscene card (x 60-620). Title at beat 7-12 s (y 300-560), top helpers at
  // 10-12 s (y 620-720). Empty crew: the title with "NO CREW ABOARD", no helpers.
  drawCutCard(ctx, gt, cut) {
    const cs = this.cs;
    if (!cs) return;
    const r = cs.result;
    const g = gt.gates[r.gate] || {};
    const gc = g.color || '#ffd34a';
    const s = cut.s;
    let ta;
    let ha = 0;
    if (cut.empty) {
      const t0 = Math.min(1, cut.dur * 0.2);
      ta = ramp(cut.e, t0, t0 + 0.4) * (1 - ramp(cut.e, cut.dur - 0.25, cut.dur));
    } else {
      const out = 1 - ramp(s, 11.6, 12);
      ta = ramp(s, 7, 7.4) * out;
      ha = ramp(s, 10, 10.4) * out;
    }
    const cx = 340;
    if (ta > 0) {
      ctx.save();
      ctx.globalAlpha = ta;
      const sc = 0.92 + 0.08 * easeOutBack(ta);
      ctx.translate(cx, 430);
      ctx.scale(sc, sc);
      ctx.translate(-cx, -430);
      this.glass(ctx, 60, 300, 560, 260, 18, rgba(gc, 0.8), 'rgba(6,6,22,0.82)');
      ctx.fillStyle = rgba(gc, 0.6);
      ctx.fillRect(110, 352, 460, 2);
      ctx.fillRect(110, 484, 460, 2);
      this.fit(ctx, [[`ROUND ${r.round}`, ORB(700, 15), 15, '#9fb0e8']], cx, 330, 500, 'center');
      this.fit(ctx, [[`GATE ${r.gate + 1} · ${r.dest || g.name || ''}`, ORB(900, 30), 30, '#ffffff']], cx, 390, 520, 'center', 4);
      this.fit(ctx, [[r.era || g.era || '', ORB(900, 44), 44, gc]], cx, 446, 520, 'center', 5);
      const line = cut.empty ? 'THE GATE OPENS, NO CREW ABOARD' : `CREW OF ${r.fighters} ASCENDS`;
      this.fit(ctx, [[line, ORB(900, 24), 24, '#ffd34a']], cx, 522, 520, 'center', 4);
      ctx.restore();
    }
    const helpers = Array.isArray(r.helpers) ? r.helpers.slice(0, 3) : [];
    if (ha > 0 && helpers.length) {
      ctx.save();
      ctx.globalAlpha = ha;
      const dy = 16 * (1 - easeOutCubic(ha));
      ctx.translate(0, dy);
      this.glass(ctx, 60, 620, 560, 100, 16, rgba(gc, 0.7), 'rgba(6,6,22,0.82)');
      this.fit(ctx, [['TOP HELPERS', ORB(900, 16), 16, '#ffd34a']], cx, 642, 500, 'center');
      const n = helpers.length;
      const cw = 560 / n;
      for (let i = 0; i < n; i++) {
        const name = String(helpers[i].name || '').toUpperCase();
        this.fit(ctx, [[String(i + 1), ORB(900, 18), 18, gc, 12], [name, ORB(900, 20), 20, '#ffffff']], 60 + cw * (i + 0.5), 688, cw - 20, 'center', 3);
      }
      ctx.restore();
    }
  }

  // bx / bw: centre and max width (the cutscene moves banners below the card, x 80-600)
  drawBanners(ctx, dt, by, bx = GX, bw = 560) {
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
    ctx.translate(bx, by);
    ctx.scale(s, s);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = ORB(900, 24);
    ctx.lineWidth = 6;
    ctx.strokeStyle = '#05030c';
    ctx.strokeText(b.text, 0, 0, bw);
    ctx.fillStyle = b.color;
    ctx.fillText(b.text, 0, 0, bw);
    if (b.sub) {
      ctx.font = ORB(700, 15);
      ctx.lineWidth = 5;
      ctx.strokeText(b.sub, 0, 30, bw);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(b.sub, 0, 30, bw);
    }
    ctx.restore();
  }

  // HOW TO PLAY legend: the only readable box below y 860 (x 476-632, y 872-1167).
  // A row flashes when someone does what it says (main.js calls pulse(key)).
  drawLegend(ctx, gt, gw) {
    const { x, y, w } = LEG;
    const th = gw.classes || [];
    const lit = gt.lit.map((gi) => gi + 1).join(' · ');
    const rows = [
      ['pick', `TYPE ${lit}`, ['= JOIN A CREW']],
      ['tap', 'TAP', ['= JOIN THE CREW', "THAT'S BEHIND", '+ CHARGE']],
      ['share', 'SHARE', ['= BIG CHARGE']],
      ['gift', 'GIFT', ['= SEEKERS + BADGE']],
    ];
    // 30 + 6 + rows (11 lines of LH, GAP after each row) + 5 ladder rows = 293 <= 295
    const LH = 16;
    const LAD = 17;
    const GAP = 3;
    let h = 30 + 6;
    for (const r of rows) h += (1 + r[2].length) * LH + GAP;
    h += Math.min(th.length, CLASS_NAMES.length) * LAD;
    this.glass(ctx, x, y, w, h, 12, 'rgba(255,211,74,0.45)', 'rgba(8,8,26,0.8)');
    const inner = w - 24;
    this.fit(ctx, [['HOW TO PLAY', ORB(900, 14), 14, '#ffd34a']], x + w / 2, y + 16, inner, 'center');
    let yy = y + 30;
    for (const [key, big, small] of rows) {
      const rh = (1 + small.length) * LH;
      const f = this.flash[key] || 0;
      if (f > 0) {
        roundRectPath(ctx, x + 5, yy - 1, w - 10, rh + 2, 7);
        ctx.fillStyle = rgba('#ffd34a', 0.3 * f);
        ctx.fill();
      }
      this.fit(ctx, [[big, SANS(900, 15), 15, '#ffffff']], x + 12, yy + LH / 2, inner);
      for (let i = 0; i < small.length; i++) this.fit(ctx, [[small[i], SANS(700, 14), 14, '#b9c4f0']], x + 12, yy + LH * (i + 1.5), inner);
      yy += rh + GAP;
    }
    // badge ladder: name and the session coins where it starts (badge only)
    for (let i = 0; i < th.length && i < CLASS_NAMES.length; i++) {
      const coins = Number(th[i]) || 0;
      const f = this.flash['cls' + i] || 0;
      if (f > 0) {
        roundRectPath(ctx, x + 5, yy, w - 10, LAD, 6);
        ctx.fillStyle = rgba(CLASS_COLORS[i], 0.3 * f);
        ctx.fill();
      }
      ctx.fillStyle = CLASS_COLORS[i];
      ctx.beginPath();
      ctx.arc(x + 17, yy + LAD / 2, 5, 0, TAU);
      ctx.fill();
      const ct = (coins >= 1000 ? Math.round(coins / 100) / 10 + 'K' : String(coins)) + '+';
      const cw = this.fit(ctx, [[ct, SANS(700, 14), 14, '#ffffff']], x + w - 12, yy + LAD / 2, 60, 'right');
      this.fit(ctx, [[CLASS_NAMES[i].split(' ')[0], SANS(800, 14), 14, CLASS_COLORS[i]]], x + 26, yy + LAD / 2, w - 12 - cw - 6 - 26);
      yy += LAD;
    }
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
