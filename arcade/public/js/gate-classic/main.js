// Gate Terminal stage (/gate-classic). A second show format on the same server:
// the arena stays at /, this page is what LIVE Studio or OBS captures at
// /gate-classic?obs&lite. Same events, same director, same weights file.
// URL params: ?demo (local mock crowd)  ?preview (no status reports)  ?obs  ?lite (same as without: no WebGL here)  ?nobloom  ?safe (show TikTok UI zones)  ?res=720|1080
import { W, H, clamp, speakable } from '../util.js';
import { DEFAULT_WEIGHTS } from '../shared/defaults.js';
import { deepMerge, clone } from '../shared/objpath.js';
import { createNormalizer } from '../shared/normalizer.js';
import { MockDriver } from '../shared/mock.js';
import { Sfx, Voice } from '../audio.js';
import { setServerMode } from '../sprites.js';
import { TEXT } from '../textcache.js';
import { clearGlyphCache } from './glyphs.js';
import { GateTerminal, CLASS_NAMES, CLASS_COLORS, TIER_NAMES, TIER_COLORS } from './rules.js';
import { GateView } from './view.js';
import { followShow } from '../shared/shows.js';

const params = new URLSearchParams(location.search);
const serverMode = typeof window.io === 'function' && !params.has('demo');
// ?lite is accepted for parity with the arena URL; this page never uses WebGL.
const noBloom = params.has('nobloom');
const urlRes = params.get('res');
const safe = params.has('safe');
// a director preview tab: shows the show but never reports status, so it cannot
// overwrite the numbers of the real stage in LIVE Studio
const preview = params.has('preview');
setServerMode(serverMode);

let weights = clone(DEFAULT_WEIGHTS);
const stage = document.getElementById('stage');
const world = document.getElementById('world');
const hud = document.getElementById('hud');
const wctx = world.getContext('2d', { alpha: false });
const hctx = hud.getContext('2d');
const sfx = new Sfx();
const voice = new Voice();
const view = new GateView();

const say = (text, prio = 1) => weights.gateClassic.voice && voice.say(text, prio);
const gateName = (i) => (gt.gates[i] ? gt.gates[i].name : '');
const gt = new GateTerminal({
  weights: () => weights,
  now: () => new Date(),
  on: {
    choose: ({ name, gate }) => {
      view.pulse('pick');
      if (sfx.ready && sfx.gate('pick', 120)) sfx.tone(660, 990, 0.08, 'triangle', 0.04);
    },
    ticket: (p, upgraded) => {
      view.ticket(p, upgraded);
      view.pulse(upgraded ? 'upgrade' : 'gift');
      view.pulse('cls' + p.cls);
      if (sfx.ready && sfx.gate('ticket', 120)) {
        sfx.tone(880, 880, 0.12, 'triangle', 0.07);
        sfx.tone(1320, 1320, 0.18, 'triangle', 0.06, 0.09);
        if (p.cls >= 3) sfx.tone(1760, 1760, 0.3, 'sine', 0.05, 0.2);
      }
      const dest = gateName(p.gate);
      if (upgraded) say(`${speakable(p.name)}, upgraded to ${CLASS_NAMES[p.cls].toLowerCase()}.`, p.cls >= 3 ? 2 : 1);
      else say(`${speakable(p.name)}, ${CLASS_NAMES[p.cls].toLowerCase()} pass to ${dest.toLowerCase()}.`, p.cls >= 3 ? 2 : 1);
    },
    charter: (p, queued) => {
      if (queued) {
        view.banner('ARK CHARTER QUEUED', `${p.name.toUpperCase()} · GATE ${p.gate + 1} AFTER THE CURRENT CHARTER`, '#ffffff', 3.5);
        say(`Ark commander ${speakable(p.name)}. Gate ${p.gate + 1} charters after the current one.`, 3);
        return;
      }
      view.banner('ARK CHARTERED', `${p.name.toUpperCase()} · GATE ${p.gate + 1}`, '#ffffff', 3.5);
      say(`Ark commander ${speakable(p.name)} charters gate ${p.gate + 1}. Full strength.`, 3);
    },
    full: () => {
      view.pulse('power');
    },
    charge: (pts, src) => {
      if (src === 'like' || src === 'share' || src === 'follow') view.pulse('power');
    },
    tier: (t, up) => {
      if (!up || t < 1) return;
      view.banner(`PORTAL ${TIER_NAMES[t]}`, `${weights.gateClassic.capacity[t] >= weights.gateClassic.maxLine ? 'ALL ABOARD' : weights.gateClassic.capacity[t] + ' SEATS PER DEPARTURE'}`, TIER_COLORS[t]);
      say(`Portal strength, ${TIER_NAMES[t].toLowerCase()}.`, 2);
      if (sfx.ready) for (let k = 0; k < 3; k++) sfx.tone(440 * (1 + k * 0.5), 440 * (1 + k * 0.5), 0.25, 'sine', 0.05, k * 0.1);
    },
    sync: (label) => {
      const m = Number(weights.gateClassic.syncMul) || 1;
      if (m <= 1) return;
      view.banner(`${label} SYNC`, `GIFTS CHARGE x${m} THIS MINUTE`, '#ff8be0', 4);
      say(`${label.replace(':', ' ')}. Sync minute. The portal charges ${m === 2 ? 'double' : m + ' times'}.`, 3);
    },
    dial: (gi, standby) => {
      const g = gt.gates[gi];
      view.banner(standby ? 'STANDBY DIAL' : `DIALING GATE ${gi + 1}`, `${g.name} · ${g.era}`, g.color, 3);
      say(standby ? `Standby dial. Gate ${gi + 1}, ${g.name.toLowerCase()}.` : `Gate ${gi + 1}, ${g.name.toLowerCase()}, ${g.era.toLowerCase()}. Dialing.`, 2);
    },
    seal: (i) => {
      view.seal(i);
      if (sfx.ready) {
        sfx.tone(190, 120, 0.16, 'square', 0.05);
        sfx.noise(0.12, 0.06, 1800, 400, 'bandpass');
      }
    },
    open: (d) => {
      view.open(d, gt.gates);
      if (sfx.ready) {
        sfx.noise(1.4, 0.22, 300, 3200, 'bandpass');
        sfx.tone(70, 40, 1.2, 'sine', 0.18);
      }
      const n = d.passengers.length;
      if (n) {
        const first = d.passengers[0].name;
        view.banner('GATE OPEN', n === 1 ? first.toUpperCase() : `${first.toUpperCase()} +${n - 1}`, '#ffffff', 3);
        say(n === 1 ? `Gate open. ${speakable(first)}, step through.` : `Gate open. ${speakable(first)} and ${n - 1} more, step through.`, 2);
        if (d.left) setTimeout(() => say(`${d.left} still in line. Raise the portal to add seats.`, 1), 4500);
      }
    },
    board: (p) => {
      view.boardLate(p);
      say(`${speakable(p.name)}, step through.`, 1);
    },
    close: (d) => {
      if (d.passengers.length) say('Safe travels.', 1);
    },
    timeMsg: (m) => view.banner('THE TIME IS NOW', m, '#ffd34a', 3.5),
  },
});

// ---------------------------------------------------------------- layout
// Auto quality (render.autoQuality): level 1 = bloom off, level 2 = render at 720.
// Steps down after 3 s under 85% of the target frame rate, back up after 12 s above 97%.
const quality = { level: 0, low: 0, high: 0 };
function autoQuality(dt) {
  if (!weights.render.autoQuality || document.hidden) {
    if (quality.level && !weights.render.autoQuality) setQuality(0);
    return;
  }
  const target = weights.render.fps || 60;
  const inst = 1 / Math.max(1e-3, dt);
  if (inst < target * 0.85) {
    quality.low += dt;
    quality.high = 0;
  } else if (inst > target * 0.97) {
    quality.high += dt;
    quality.low = Math.max(0, quality.low - dt);
  }
  if (quality.low > 3 && quality.level < 2) setQuality(quality.level + 1);
  else if (quality.high > 12 && quality.level > 0) setQuality(quality.level - 1);
}
function setQuality(level) {
  quality.level = level;
  quality.low = quality.high = 0;
  layout();
}

let S = 1;
function layout() {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const scale = Math.min(vw / W, vh / H);
  const cssW = Math.max(1, Math.floor(W * scale));
  const cssH = Math.max(1, Math.floor(H * scale));
  stage.style.width = cssW + 'px';
  stage.style.height = cssH + 'px';
  const res = urlRes || weights.render.resolution;
  let pxW = res === 'auto' || !res ? Math.round(cssW * (window.devicePixelRatio || 1)) : Number(res);
  pxW = clamp(pxW || 720, 360, 2160);
  if (quality.level >= 2) pxW = Math.min(pxW, 720);
  const pxH = Math.round((pxW * H) / W);
  if (world.width !== pxW || world.height !== pxH) {
    world.width = hud.width = pxW;
    world.height = hud.height = pxH;
    clearGlyphCache();
  }
  S = pxW / W;
  TEXT.setScale(S);
}
window.addEventListener('resize', layout);

let lastTimeWeight = null;
function applyWeights(w) {
  weights = deepMerge(clone(DEFAULT_WEIGHTS), w || {});
  voice.enabled = !!weights.audio.tts;
  voice.minGap = weights.audio.ttsMinGapSeconds * 1000;
  voice.configure({ style: weights.audio.voice, pitch: weights.audio.voicePitch, rate: weights.audio.voiceRate });
  sfx.setVolume(weights.audio.master);
  view.setPortrait(weights.gateClassic.portrait, serverMode);
  if (weights.gateClassic.timeMessage !== lastTimeWeight) {
    if (lastTimeWeight !== null) gt.timeMsg = String(weights.gateClassic.timeMessage || '').toUpperCase().slice(0, 32);
    lastTimeWeight = weights.gateClassic.timeMessage;
  }
  setSoundtrack(weights.audio.soundtrack);
  layout();
}

// ---------------------------------------------------------------- input
const SNAP = 'classic:snapshot';
function hotReload() {
  try {
    localStorage.setItem(SNAP, JSON.stringify({ t: Date.now(), state: gt.serialize() }));
  } catch {
    /* storage blocked */
  }
  location.reload();
}
function onEvent(e) {
  if (e) gt.handle(e);
}
function onCommand(c) {
  if (!c || typeof c.type !== 'string') return;
  if (c.type === 'hotReload') return hotReload();
  if (c.type === 'announce' && c.text) {
    view.banner(String(c.text).toUpperCase().slice(0, 28), '', '#ffd34a', 3.5);
    say(String(c.text), 3);
    return;
  }
  if (c.type.startsWith('classic:')) gt.command(c);
}

let socket = null;
let mock = null;
if (serverMode) {
  socket = window.io({ query: { role: 'stage', mode: 'gate-classic', key: params.get('key') || '' } });
  followShow({ socket, params, me: 'classic' });
  socket.on('weights', applyWeights);
  socket.on('evt', onEvent);
  socket.on('evts', (list) => Array.isArray(list) && list.forEach(onEvent));
  socket.on('cmd', onCommand);
  let seenVersion = null;
  socket.on('version', (v) => {
    if (seenVersion && v && v !== seenVersion) hotReload();
    seenVersion = v;
  });
} else {
  const norm = createNormalizer();
  mock = new MockDriver((kind, raw) => onEvent(norm.normalize(kind, raw)));
}

// ---------------------------------------------------------------- audio
const soundtrack = { el: null, name: '', retry: 0 };
function setSoundtrack(name) {
  if (!serverMode) name = '';
  if (name === soundtrack.name) return;
  soundtrack.name = name;
  if (soundtrack.el) {
    soundtrack.el.pause();
    soundtrack.el.removeAttribute('src');
    soundtrack.el.load();
    soundtrack.el = null;
  }
  if (!name) return;
  const a = new Audio('/assets/' + encodeURIComponent(name));
  a.loop = true;
  a.volume = 0;
  soundtrack.el = a;
  a.play().catch(() => {});
}
// Ambient drone (two detuned sines through a lowpass), swells while the gate is open.
const drone = { g: null, f: null };
function updateAudio(dt) {
  const a = soundtrack.el;
  if (a) {
    if (a.paused && (soundtrack.retry -= dt) <= 0) {
      soundtrack.retry = 2;
      a.play().catch(() => {});
    }
    const target = weights.audio.soundtrackVolume * weights.audio.master * (gt.phase === 'open' ? 0.55 : 1);
    a.volume = clamp(a.volume + (target - a.volume) * Math.min(1, dt * 3), 0, 1);
  }
  if (!sfx.ready) return;
  if (!drone.g) {
    const c = sfx.ctx;
    drone.g = c.createGain();
    drone.g.gain.value = 0;
    drone.f = c.createBiquadFilter();
    drone.f.type = 'lowpass';
    drone.f.frequency.value = 400;
    for (const hz of [55, 55.4, 82.4]) {
      const o = c.createOscillator();
      o.type = 'sine';
      o.frequency.value = hz;
      o.connect(drone.f);
      o.start();
    }
    drone.f.connect(drone.g);
    drone.g.connect(sfx.master);
  }
  const on = weights.audio.music && !soundtrack.el;
  const lvl = on ? weights.audio.musicVolume * (0.25 + 0.35 * (gt.strength / 100) + (gt.phase === 'open' ? 0.5 : gt.phase === 'dial' ? 0.25 : 0)) : 0;
  const now = sfx.ctx.currentTime;
  drone.g.gain.setTargetAtTime(lvl * 0.5, now, 0.4);
  drone.f.frequency.setTargetAtTime(gt.phase === 'open' ? 1400 : 300 + gt.strength * 6, now, 0.5);
}

// ---------------------------------------------------------------- bloom (CPU)
const bl = { a: null, b: null };
function bloom() {
  const w4 = Math.max(1, Math.round(world.width / 4));
  if (!bl.a || bl.a.width !== w4) {
    bl.a = document.createElement('canvas');
    bl.a.width = w4;
    bl.a.height = Math.max(1, Math.round(world.height / 4));
    bl.b = document.createElement('canvas');
    bl.b.width = Math.max(1, Math.round(world.width / 16));
    bl.b.height = Math.max(1, Math.round(world.height / 16));
  }
  const ac = bl.a.getContext('2d');
  const bc = bl.b.getContext('2d');
  ac.globalCompositeOperation = 'copy';
  ac.drawImage(world, 0, 0, bl.a.width, bl.a.height);
  bc.globalCompositeOperation = 'copy';
  bc.drawImage(bl.a, 0, 0, bl.b.width, bl.b.height);
  wctx.setTransform(1, 0, 0, 1, 0, 0);
  wctx.globalCompositeOperation = 'lighter';
  wctx.globalAlpha = 0.32;
  wctx.drawImage(bl.a, 0, 0, world.width, world.height);
  wctx.globalAlpha = 0.4;
  wctx.drawImage(bl.b, 0, 0, world.width, world.height);
  wctx.globalAlpha = 1;
  wctx.globalCompositeOperation = 'source-over';
}

// ---------------------------------------------------------------- frame
let last = performance.now();
let time = 0;
let frames = 0;
let fpsT = 0;
let fps = 0;
let audioRetry = 1;
const perf = { update: 0, world: 0, hud: 0 };
const mark = (k, ms) => (perf[k] += (ms - perf[k]) * 0.05);

function frame(now) {
  requestAnimationFrame(frame);
  const cap = 1000 / (weights.render.fps || 60) - 2;
  if (now - last < cap) return;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  frames++;
  fpsT += dt;
  if (fpsT >= 1) {
    fps = frames / fpsT;
    frames = fpsT = 0;
  }
  time += dt;
  autoQuality(dt);
  if (!sfx.ready && (audioRetry -= dt) <= 0) {
    audioRetry = 2;
    sfx.ensure();
  }
  updateAudio(dt);
  let t0 = performance.now();
  gt.update(dt);
  let t1 = performance.now();
  mark('update', t1 - t0);
  wctx.setTransform(S, 0, 0, S, 0, 0);
  wctx.globalAlpha = 1;
  wctx.globalCompositeOperation = 'source-over';
  view.drawWorld(wctx, gt, weights, time, dt, S);
  if (weights.post.enabled && !noBloom && quality.level < 1) bloom();
  t0 = performance.now();
  mark('world', t0 - t1);
  hctx.setTransform(1, 0, 0, 1, 0, 0);
  hctx.clearRect(0, 0, hud.width, hud.height);
  hctx.setTransform(S, 0, 0, S, 0, 0);
  view.drawHud(hctx, gt, weights, time, dt, S, { now: new Date(), safe });
  mark('hud', performance.now() - t0);
}

function perfSummary() {
  const o = {};
  let total = 0;
  for (const k in perf) {
    o[k] = Math.round(perf[k] * 100) / 100;
    total += perf[k];
  }
  o.total = Math.round(total * 100) / 100;
  return o;
}

async function boot() {
  applyWeights(weights);
  try {
    const raw = localStorage.getItem(SNAP);
    if (raw) {
      localStorage.removeItem(SNAP);
      const snap = JSON.parse(raw);
      if (Date.now() - snap.t < 60000) gt.restore(snap.state);
    }
  } catch {
    /* no snapshot */
  }
  if (document.fonts && document.fonts.load) {
    await Promise.race([Promise.all([document.fonts.load('900 20px Orbitron'), document.fonts.load('700 20px Orbitron')]).catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
  }
  window.addEventListener('pointerdown', () => sfx.ensure(), { passive: true });
  window.addEventListener('keydown', () => sfx.ensure());
  sfx.ensure();
  if (serverMode) {
    if (!preview) setInterval(() => socket.emit('status', { ...gt.status(), fps: Math.round(fps), res: `${world.width}x${world.height}`, audio: sfx.ready, perf: perfSummary(), quality: quality.level }), 1000);
  } else {
    // offline demo: a small crowd that picks gates and sends gifts
    mock.chaos(params.get('chaos') || 'low');
    setInterval(() => mock.chat(null, String(1 + Math.floor(Math.random() * 13))), 1800);
  }
  last = performance.now();
  requestAnimationFrame(frame);
  window.__gate = { gt, view, weights: () => weights, mock, fps: () => fps, perf: perfSummary, CLASS_COLORS };
}

boot();
