// Gate Terminal stage (/gate). A second show format on the same server:
// the arena stays at /, this page is what LIVE Studio or OBS captures at
// /gate?obs&lite. Same events, same director, same weights file.
// URL params: ?demo (local mock crowd)  ?preview (no status reports)  ?obs  ?lite (same as without: no WebGL here)  ?nobloom  ?safe (show TikTok UI zones)  ?res=720|1080
import { W, H, clamp, rand } from '../util.js';
import { DEFAULT_WEIGHTS } from '../shared/defaults.js';
import { deepMerge, clone } from '../shared/objpath.js';
import { createNormalizer } from '../shared/normalizer.js';
import { MockDriver } from '../shared/mock.js';
import { Sfx, Voice } from '../audio.js';
import { setServerMode } from '../sprites.js';
import { TEXT } from '../textcache.js';
import { FX } from '../fx.js';
import { Projectiles } from '../seekers.js';
import { clearGlyphCache } from './glyphs.js';
import { GateTerminal, CLASS_COLORS } from './rules.js';
import { GateView, GX, GY } from './view.js';
import { drawFighters, lunge } from './fighters.js';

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
const fx = new FX();
const proj = new Projectiles();
const view = new GateView(fx);
const FONT = 'Orbitron, system-ui, sans-serif';

// Projectiles adapter: targets are clash fighter keys (PORTAL = the centre).
// Visual only: the sim in clash.js has already decided every hit.
const PORTAL = -1;
const INFO = { x: 0, y: 0, r: 16, alive: false };
const byKey = new Map();
const proxy = {
  targetInfo(key) {
    INFO.alive = false;
    if (key === PORTAL) {
      INFO.x = GX;
      INFO.y = GY;
      INFO.alive = true;
      return INFO;
    }
    // a fighter that just went down still takes the hit where it fell
    const f = byKey.get(key);
    if (f) {
      INFO.x = f.x;
      INFO.y = f.y;
      INFO.alive = true;
    }
    return INFO;
  },
  retarget: () => null,
  onProjectileHit(o) {
    if (o.kind === 1) fx.burst(o.x, o.y, o.color, 6, 170, 3, 0.3);
    else fx.burst(o.x, o.y, o.color, 4, 120, 3, 0.2);
  },
};
function indexFighters() {
  byKey.clear();
  for (const f of gt.clash.fighters) byKey.set(f.key, f);
}
const koSeen = new Set(); // fighters already given a KO burst this frame

const say = (text, prio = 1) => weights.gate.voice && voice.say(text, prio);
const gateColor = (i) => (gt.gates[i] && gt.gates[i].color) || '#ffffff';
const gt = new GateTerminal({
  weights: () => weights,
  now: () => new Date(),
  on: {
    // Task 8 adds voice lines and sounds for the round events below.
    round: (lit) => {
      view.round(lit);
      proj.clear();
    },
    // legend and scoreboard rows flash on the matching action
    charge: (gi, pts, src) => {
      if (src === 'tap' || src === 'share') view.pulse(src);
    },
    join: (m, gi, how) => {
      view.pulse('row' + gi);
      if (how === 'pick') view.pulse('pick');
      else if (how === 'tap' || how === 'share') view.pulse(how);
    },
    remember: () => view.pulse('pick'),
    attack: (a) => {
      const col = gateColor(a.gi);
      const travel = Math.max(0.05, Number(weights.gate.attackTravel) || 0.35);
      if (a.fromKey != null) lunge(byKey.get(a.fromKey), a.tx, a.ty, time);
      if (a.source === 'seeker') {
        const delay = Math.max(0, a.lands - gt.clash.time - travel);
        const ang = Math.atan2(a.ty - a.fy, a.tx - a.fx) + (Math.random() < 0.5 ? -1 : 1) * rand(0.9, 1.7);
        proj.seeker(a.fx, a.fy, ang, a.toKey, a.dmg, null, col, { delay, launch: rand(200, 320), speed: 900, turn: 7, ignition: 0.12 });
      } else {
        // speed chosen so the bolt arrives when the sim lands the hit
        const d = Math.hypot(a.tx - a.fx, a.ty - a.fy);
        proj.bolt(a.fx, a.fy, a.tx, a.ty, a.toKey, a.dmg, null, col, Math.max(500, d / travel));
      }
    },
    ko: (gi) => {
      // the victim is the fighter that went down in this update with a full respawn timer
      const r = Number(weights.gate.respawnSeconds);
      const full = Math.max(0, Number.isFinite(r) ? r : 0);
      for (const f of gt.clash.fighters) {
        if (f.alive || f.respawnT !== full || koSeen.has(f)) continue;
        koSeen.add(f);
        const vc = gateColor(f.gi);
        fx.explosion(f.x, f.y, vc, 0.6);
        fx.text(f.x, f.y - 28, 'KO', gateColor(gi), 16);
      }
    },
    gift: (v, gi, n, name, up) => {
      view.pulse('gift');
      if (up) view.pulse('cls' + v.cls);
      if (gi !== null || !(n > 0)) return;
      // lock / cutscene: a celebration volley into the portal (cosmetic; the value is banked)
      const col = gt.last ? gateColor(gt.last.gate) : '#ffd34a';
      const k = Math.min(Math.ceil(n), Math.max(1, Math.floor(Number(weights.gate.maxVolley) || 48)));
      for (let i = 0; i < k; i++) {
        const x = rand(140, 580);
        proj.seeker(x, 900, -Math.PI / 2 + rand(-0.6, 0.6), PORTAL, 0, null, col, { delay: i * 0.04, launch: rand(220, 360), speed: 900, turn: 6, ignition: 0.15 });
      }
    },
    lock: (winner) => {
      proj.clear();
      view.lock(winner, gateColor(winner));
    },
    slam: (gi) => view.slam(gi, gateColor(gi)),
    cutscene: (result) => view.cutscene(result),
    sync: (label) => {
      const m = Number(weights.gate.syncMul) || 1;
      if (m <= 1) return;
      view.banner(`${label} SYNC`, `GIFTS CHARGE x${m} THIS MINUTE`, '#ff8be0', 4);
      say(`${label.replace(':', ' ')}. Sync minute. The portal charges ${m === 2 ? 'double' : m + ' times'}.`, 3);
    },
    timeMsg: (m) => view.banner('THE TIME IS NOW', m, '#ffd34a', 3.5),
  },
});
indexFighters();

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
  fx.max = level >= 1 ? 1800 : 3500;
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
  view.setPortrait(weights.gate.portrait, serverMode);
  if (weights.gate.timeMessage !== lastTimeWeight) {
    if (lastTimeWeight !== null) gt.timeMsg = String(weights.gate.timeMessage || '').toUpperCase().slice(0, 32);
    lastTimeWeight = weights.gate.timeMessage;
  }
  setSoundtrack(weights.audio.soundtrack);
  layout();
}

// ---------------------------------------------------------------- input
const SNAP = 'gate:snapshot';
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
  if (c.type.startsWith('gate:')) gt.command(c);
}

let socket = null;
let mock = null;
if (serverMode) {
  socket = window.io({ query: { role: 'stage', mode: 'gate', key: params.get('key') || '' } });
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
// Ambient drone (two detuned sines through a lowpass), swells in the cutscene.
const drone = { g: null, f: null };
function updateAudio(dt) {
  const a = soundtrack.el;
  if (a) {
    if (a.paused && (soundtrack.retry -= dt) <= 0) {
      soundtrack.retry = 2;
      a.play().catch(() => {});
    }
    const target = weights.audio.soundtrackVolume * weights.audio.master * (gt.phase === 'cutscene' ? 0.55 : 1);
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
  // Task 8 rewires the drone; for now it follows the leader's charge (0..100)
  const lead = gt.leader();
  const energy = lead >= 0 ? clamp((100 * gt.chargeOf(lead)) / Math.max(1, Number(weights.gate.chargeGoal) || 1), 0, 100) : 0;
  const lvl = on ? weights.audio.musicVolume * (0.25 + 0.35 * (energy / 100) + (gt.phase === 'cutscene' ? 0.5 : gt.phase === 'lock' ? 0.25 : 0)) : 0;
  const now = sfx.ctx.currentTime;
  drone.g.gain.setTargetAtTime(lvl * 0.5, now, 0.4);
  drone.f.frequency.setTargetAtTime(gt.phase === 'cutscene' ? 1400 : 300 + energy * 6, now, 0.5);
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
const perf = { update: 0, fight: 0, world: 0, hud: 0 };
const mark = (k, ms) => (perf[k] += (ms - perf[k]) * 0.05);
const kosOf = (id) => {
  const v = gt.viewers.get(id);
  return v ? v.kos : 0;
};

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
  koSeen.clear();
  gt.update(dt);
  let t1 = performance.now();
  mark('update', t1 - t0);

  // world: portal, then fighters, projectiles and FX, then bloom
  wctx.setTransform(S, 0, 0, S, 0, 0);
  wctx.globalAlpha = 1;
  wctx.globalCompositeOperation = 'source-over';
  view.drawWorld(wctx, gt, weights, time, dt, S);
  t0 = performance.now();
  const worldMs = t0 - t1;
  indexFighters();
  drawFighters(wctx, gt.clash, gt.gates, S, time, { kosOf });
  proj.maxActive = Math.max(50, Number(weights.seekers.maxActive) || 700);
  proj.update(dt, proxy, fx, !!weights.seekers.smoke && quality.level < 1);
  proj.draw(wctx);
  fx.update(dt);
  fx.drawWorld(wctx);
  t1 = performance.now();
  mark('fight', t1 - t0);
  if (weights.post.enabled && !noBloom && quality.level < 1) bloom();
  t0 = performance.now();
  mark('world', worldMs + (t0 - t1));

  hctx.setTransform(1, 0, 0, 1, 0, 0);
  hctx.clearRect(0, 0, hud.width, hud.height);
  hctx.setTransform(S, 0, 0, S, 0, 0);
  view.drawHud(hctx, gt, weights, time, dt, S, { now: new Date(), safe });
  fx.drawTexts(hctx, FONT);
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
  window.__gate = { gt, view, fx, proj, weights: () => weights, mock, fps: () => fps, perf: perfSummary, quality: () => quality.level, CLASS_COLORS };
}

boot();
