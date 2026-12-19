// Gate Terminal stage (/gate). A second show format on the same server:
// the arena stays at /, this page is what LIVE Studio or OBS captures at
// /gate?obs&lite. Same events, same director, same weights file.
// URL params: ?demo (local mock crowd)  ?preview (no status reports)  ?obs  ?lite (same as without: no WebGL here)  ?nobloom  ?safe (show TikTok UI zones)  ?res=720|1080
import { W, H, clamp, rand, speakable } from '../util.js';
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
const sound = () => sfx.ready;
// Gate names and eras for speech: words in lower case so they are not spelled
// out, BC / AD kept as letters.
const spoken = (s) =>
  String(s || '')
    .split(/\s+/)
    .map((w) => (/^(BC|AD)$/.test(w) ? w : w.toLowerCase()))
    .join(' ')
    .trim();
// "Gates 3, 7 and 11 are open." (1-based numbers)
function openLine(lit) {
  const n = lit.map((gi) => gi + 1);
  if (n.length === 1) return `Gate ${n[0]} is open. Pick your crew.`;
  return `Gates ${n.slice(0, -1).join(', ')} and ${n[n.length - 1]} are open. Pick your crew.`;
}
let leadSaidAt = -Infinity; // gt.time of the last "takes the lead" line
let slamN = 0; // slams in this lock, staggers the impacts
// "{name}, your gate is lit." waits for the round line to finish (frame-driven,
// so nothing is left over after a hot reload); the highest class wins the slot.
let homeCall = null;
// The constructor's first round is a placeholder until boot() has tried the
// hot-reload restore: its voice line, chime and visuals wait (bootRound), so a
// mid-round restore never announces gates it then replaces.
let booted = false;
let bootRound = null;
function onRound(lit, announce) {
  view.round(lit);
  proj.clear();
  if (!announce) return;
  say(openLine(lit), 3);
  // the lit-trio chime: one rising tone per lit gate
  if (sound()) lit.forEach((gi, k) => sfx.tone(523 * Math.pow(2, (k * 4) / 12), 523 * Math.pow(2, (k * 4) / 12), 0.32, 'triangle', 0.07, k * 0.14));
}
const gt = new GateTerminal({
  weights: () => weights,
  now: () => new Date(),
  on: {
    round: (lit) => {
      if (booted) onRound(lit, true);
      else bootRound = lit.slice();
    },
    homeLit: (v) => {
      const cls = (v && v.cls) | 0;
      if (!homeCall || homeCall.round !== gt.round || cls > homeCall.cls) homeCall = { round: gt.round, name: v.name, cls };
    },
    lead: (gi) => {
      const gap = Number(weights.gate.leadVoiceGap);
      if (gt.time - leadSaidAt < (gap >= 0 ? gap : 8)) return;
      leadSaidAt = gt.time;
      say(`Gate ${gi + 1} takes the lead.`, 1);
    },
    ten: () => say('Ten seconds.', 2),
    // legend and scoreboard rows flash on the matching action
    charge: (gi, pts, src) => {
      if (src === 'tap' || src === 'share') view.pulse(src);
    },
    // lock / cutscene: the action is banked for the next round; taps and shares
    // still flash their row and speed up the portal spin and warp (cosmetic, bounded)
    banked: (v, pts, src) => {
      if (src !== 'tap' && src !== 'share') return;
      view.pulse(src);
      view.boostWarp(src === 'share' ? 0.6 : 0.15);
    },
    join: (m, gi, how) => {
      if (sound()) sfx.play('join');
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
      // a short click, throttled so a pile-up of KOs stays one sound
      if (sound() && sfx.gate('ko', 80)) {
        sfx.tone(1800, 700, 0.04, 'square', 0.04);
        sfx.noise(0.03, 0.05, 5000, 2500, 'highpass');
      }
    },
    gift: (v, gi, n, name, up) => {
      if (sound()) sfx.play('coin');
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
    lock: (winner, losers, roster) => {
      proj.clear();
      slamN = 0;
      view.lock(winner, gateColor(winner), roster);
      say(`Gate ${winner + 1} locks in.`, 3);
    },
    slam: (gi, roster) => {
      view.slam(gi, gateColor(gi), roster);
      // low impact per losing gate, a beat apart
      if (sound()) {
        const d = 0.14 * slamN++;
        sfx.tone(90, 40, 0.5, 'sawtooth', 0.16, d);
        sfx.noise(0.35, 0.18, 1400, 80, 'lowpass', d);
      }
    },
    cutscene: (result) => {
      view.cutscene(result);
      if (!result) return;
      if (result.empty) say('The gate opens with no crew aboard.', 3);
      else say(`Ascending to ${spoken(result.dest)}, ${spoken(result.era)}.`, 3);
      if (sound()) {
        // the warp: a noise sweep on the warp beat (7 of 12 s; at once for an empty crew)
        const at = result.empty ? 0 : (7 / 12) * Math.max(0, gt.t);
        sfx.noise(1.4, 0.22, 300, 3200, 'bandpass', at);
        sfx.tone(70, 40, 1.2, 'sine', 0.18, at);
      }
    },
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
  followShow({ socket, params, me: 'time' });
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
// Music intensity: 0.4 at the start of a round rising to 1 at the bell, a step
// up in the last 10 s, held at the top through the lock, eased in the cutscene.
function intensity() {
  if (gt.phase === 'round') {
    const R = Math.max(1, Number(weights.gate.roundSeconds) || 90);
    return clamp(0.4 + 0.6 * (1 - gt.t / R), 0.4, 1) + (gt.t <= 10 ? 0.2 : 0);
  }
  return gt.phase === 'lock' ? 1.2 : 0.8;
}
function voiceBusy() {
  try {
    return voice.ok && !!window.speechSynthesis.speaking;
  } catch {
    return false;
  }
}
// Music ducks under the announcer in the cutscene.
const duck = () => (gt.phase !== 'cutscene' ? 1 : voiceBusy() ? 0.35 : 0.7);

// Frame-driven voice follow-ups (never a timer, so a hot reload cannot replay one).
function updateVoice() {
  const c = homeCall;
  if (!c) return;
  if (gt.phase !== 'round' || gt.round !== c.round || gt.t <= 10) {
    homeCall = null;
    return;
  }
  const R = Number(weights.gate.roundSeconds) || 90;
  if (R - gt.t < 4 || voiceBusy()) return;
  homeCall = null;
  say(`${speakable(c.name)}, your gate is lit.`, 1);
}

// Ambient drone (two detuned sines through a lowpass), follows the round intensity.
const drone = { g: null, f: null };
function updateAudio(dt) {
  updateVoice();
  const I = intensity();
  const dk = duck();
  const a = soundtrack.el;
  if (a) {
    if (a.paused && (soundtrack.retry -= dt) <= 0) {
      soundtrack.retry = 2;
      a.play().catch(() => {});
    }
    const target = weights.audio.soundtrackVolume * weights.audio.master * (0.55 + 0.45 * Math.min(1, I / 1.2)) * dk;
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
  const lvl = on ? weights.audio.musicVolume * I * dk : 0;
  const now = sfx.ctx.currentTime;
  drone.g.gain.setTargetAtTime(lvl * 0.5, now, 0.4);
  drone.f.frequency.setTargetAtTime(gt.phase === 'cutscene' ? 1400 : 300 + 700 * (I - 0.4), now, 0.5);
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
  const held = view.lockCrew(gt); // the winning crew through the lock (the clash is already cleared)
  if (held) drawFighters(wctx, held, gt.gates, S, time, { kosOf });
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
  let midRound = false;
  try {
    const raw = localStorage.getItem(SNAP);
    if (raw) {
      localStorage.removeItem(SNAP);
      const snap = JSON.parse(raw);
      if (Date.now() - snap.t < 60000) {
        bootRound = null;
        gt.restore(snap.state);
        // no round event from restore: the snapshot's round goes on
        midRound = !bootRound;
      }
    }
  } catch {
    /* no snapshot */
  }
  booted = true;
  if (bootRound) {
    // fresh page, or a restore that started a new round: announce the gates that are lit now
    onRound(gt.lit.slice(), true);
  } else if (midRound) {
    // the restored round continues: sync the visuals, no announcement, and no
    // "takes the lead" line for the first leader the page sees again
    onRound(gt.lit.slice(), false);
    leadSaidAt = gt.time;
  }
  bootRound = null;
  if (document.fonts && document.fonts.load) {
    await Promise.race([Promise.all([document.fonts.load('900 20px Orbitron'), document.fonts.load('700 20px Orbitron')]).catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
  }
  window.addEventListener('pointerdown', () => sfx.ensure(), { passive: true });
  window.addEventListener('keydown', () => sfx.ensure());
  sfx.ensure();
  if (serverMode) {
    if (!preview) setInterval(() => socket.emit('status', { ...gt.status(), fps: Math.round(fps), res: `${world.width}x${world.height}`, audio: sfx.ready, perf: perfSummary(), quality: quality.level }), 1000);
  } else {
    // offline demo crowd, through the same normalizer as live events:
    // picks of a lit gate every 1.8 s, taps every 0.7 s, a gift every 9 s.
    // ?chaos=low|medium|extreme adds the mock chaos crowd on top.
    if (params.get('chaos')) mock.chaos(params.get('chaos'));
    const DEMO_GIFTS = [['rose', 5], ['finger', 3], ['doughnut', 1], ['hearts', 1], ['galaxy', 1]];
    let demoGift = 0;
    setInterval(() => {
      const lit = gt.lit;
      if (!lit.length) return;
      const gi = lit[Math.floor(Math.random() * lit.length)];
      const r = Math.random();
      const key = (gt.gates[gi] && gt.gates[gi].keys && gt.gates[gi].keys[0]) || '';
      mock.chat(null, r < 0.15 && key ? key : r < 0.3 ? `gate ${gi + 1}` : String(gi + 1));
    }, 1800);
    setInterval(() => mock.likes(null, 4 + Math.floor(Math.random() * 16)), 700);
    setInterval(() => {
      const [key, n] = DEMO_GIFTS[demoGift++ % DEMO_GIFTS.length];
      mock.gift(key, null, n);
    }, 9000);
  }
  last = performance.now();
  requestAnimationFrame(frame);
  window.__gate = { gt, view, fx, proj, weights: () => weights, mock, fps: () => fps, perf: perfSummary, quality: () => quality.level, CLASS_COLORS };
}

boot();
