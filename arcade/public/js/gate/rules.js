// Gate Terminal rules: 90 s crew-vs-crew rounds. No DOM here, so
// scripts/check.mjs can run it in Node.
//
// - Each round lights litCount gates (a trio rotating through all 13).
// - Viewers join a lit gate's crew with an exact pick in chat (1-13, "gate N",
//   or a one-word destination). A tap or share from someone in no crew joins
//   the trailing crew. The last exact pick is the viewer's home gate: when it
//   lights in a later round they are auto-joined.
// - Taps, chat, shares, follows (and later KOs and gifts) charge the actor's
//   crew gate. At 0 the leading gate locks, the others slam shut, and a
//   cutscene shows the winning crew. Crews empty every round.
// - Actions during lock and cutscene are banked on the viewer and land in the
//   crew they join next round.
// Everything is decided by fixed rules. Nothing here is random.
import { cleanName } from '../util.js';
import { Clash } from './clash.js';

export const CLASS_NAMES = ['PILGRIM', 'VOYAGER', 'FIRST CLASS', 'ARCHANGEL', 'ARK COMMANDER'];
export const CLASS_COLORS = ['#a9d8ff', '#5effc8', '#ffd34a', '#ff8be0', '#ffffff'];

// Badge class from session coins (cosmetic only).
export function classFor(coins, g) {
  const th = g.classes;
  let c = 0;
  for (let i = 1; i < th.length; i++) if (coins >= th[i]) c = i;
  return c;
}

// '11:11'-style moments on a 12-hour clock ("1:11", "2:22" ...).
export function syncLabel(date, g, timeZone) {
  const p = clockParts(date, timeZone);
  const label = `${p.h12}:${p.mm}`;
  return (g.syncTimes || []).includes(label) ? label : '';
}

const fmtCache = new Map();
export function clockParts(date, timeZone) {
  const key = timeZone || '';
  let f = fmtCache.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: false, timeZone: timeZone || undefined });
    } catch {
      f = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: false });
    }
    fmtCache.set(key, f);
  }
  const o = {};
  for (const part of f.formatToParts(date)) o[part.type] = part.value;
  const h24 = Number(o.hour) % 24;
  const h12 = h24 % 12 || 12;
  return { h24, h12, mm: o.minute, ss: o.second, ampm: h24 < 12 ? 'AM' : 'PM' };
}

export class GateTerminal {
  // env: { weights(): DEFAULT_WEIGHTS-shaped, now(): Date, on: {event: fn} }
  constructor(env) {
    this.env = env;
    this.on = env.on || {};
    this.phase = 'round';
    this.t = 0;
    this.round = 0;
    this.pointer = 0;
    this.lit = [];
    this.nextLit = null;
    this.crews = new Map(); // gi -> Map(id -> Member), join order
    this.pool = new Map(); // gi -> {free, gift} charge earned this round
    this.viewers = new Map(); // id -> Viewer, first-seen order
    this.last = null;
    this.ascended = 0;
    this.timeMsg = this.g.timeMessage;
    this.sync = '';
    this.syncT = 0;
    this.time = 0; // internal clock (s), drives the chat cooldown
    this.seq = 0;
    this.tick = 0; // monotonic activity counter (viewer.act)
    this.leadGi = null;
    this.clash = new Clash({
      weights: env.weights,
      onKo: () => {}, // KO charge is wired in with the fight
      onAttack: (a) => this.emit('attack', a),
    });
    this.startRound();
  }

  get w() {
    return this.env.weights();
  }

  get g() {
    return this.w.gate;
  }

  get gates() {
    return this.g.gates;
  }

  emit(name, ...a) {
    const f = this.on[name];
    if (f) f(...a);
  }

  safeName(name) {
    const m = this.w.moderation || {};
    const n = cleanName(name, 14);
    const low = n.toLowerCase();
    return (m.blockedWords || []).some((wd) => wd && low.includes(String(wd).toLowerCase())) ? m.replaceName || 'VIEWER' : n;
  }

  // ------------------------------------------------------------ charge
  // free + G / (1 + G / giftSoftCap): gifts are soft-capped per gate per round.
  chargeOf(gi) {
    const p = this.pool.get(gi);
    if (!p) return 0;
    const G = p.gift;
    const cap = this.g.giftSoftCap;
    if (!(cap > 0)) return p.free + G; // no cap configured: the gift counts in full
    return p.free + G / (1 + G / cap);
  }

  // Raw charge of one gift of this coin value: chargePerCoin * coins^chargeExp.
  giftPoints(coins) {
    const c = Math.max(0, Number(coins) || 0);
    return this.g.chargePerCoin * Math.pow(c, this.g.chargeExp);
  }

  // Seekers fired per gift: last seekerSteps row with min <= coins, else 0.
  seekersFor(coins) {
    let n = 0;
    for (const [min, k] of this.g.seekerSteps || []) if (coins >= min) n = k;
    return n;
  }

  members(gi) {
    const c = this.crews.get(gi);
    return c ? c.size : 0;
  }

  // Highest charge, then more members, then lower gate number.
  leader() {
    let best = -1;
    for (const gi of this.lit) {
      if (best < 0) {
        best = gi;
        continue;
      }
      const dc = this.chargeOf(gi) - this.chargeOf(best);
      const dm = this.members(gi) - this.members(best);
      if (dc > 0 || (dc === 0 && (dm > 0 || (dm === 0 && gi < best)))) best = gi;
    }
    return best;
  }

  // Lowest charge, then fewer members, then lower gate number.
  trailing() {
    let best = -1;
    for (const gi of this.lit) {
      if (best < 0) {
        best = gi;
        continue;
      }
      const dc = this.chargeOf(gi) - this.chargeOf(best);
      const dm = this.members(gi) - this.members(best);
      if (dc < 0 || (dc === 0 && (dm < 0 || (dm === 0 && gi < best)))) best = gi;
    }
    return best;
  }

  // Free-action points: into the viewer's crew gate during a round, else banked.
  addFree(v, pts, src) {
    if (!(pts > 0)) return;
    if (this.phase === 'round' && v.crew != null && this.pool.has(v.crew)) {
      this.pool.get(v.crew).free += pts;
      this.emit('charge', v.crew, pts, src);
    } else {
      v.banked.free += pts;
    }
  }

  // ------------------------------------------------------------ viewers
  // Get or create the viewer for an event; every call counts as activity.
  viewer(user) {
    let v = this.viewers.get(user.id);
    if (!v) {
      this.prune();
      v = {
        id: user.id,
        name: this.safeName(user.name || user.uid),
        avatar: user.avatar || '',
        coins: 0,
        cls: classFor(0, this.g),
        home: null,
        crew: null,
        banked: { free: 0, gift: 0 },
        taps: 0,
        chats: 0,
        kos: 0,
        shares: 0,
        lastChatAt: -1e9, // finite, so a snapshot round-trips through JSON
        followed: false,
        seq: ++this.seq,
        act: 0,
      };
      this.viewers.set(user.id, v);
    } else if (user.avatar && !v.avatar) {
      v.avatar = user.avatar;
    }
    v.act = ++this.tick;
    return v;
  }

  // Make room for one more viewer: drop the least recently active viewers
  // that are not in a crew until the map is under maxViewers.
  prune() {
    const max = Math.max(1, Math.round(this.g.maxViewers) || 5000);
    while (this.viewers.size >= max) {
      let out = null;
      for (const v of this.viewers.values()) if (v.crew == null && (!out || v.act < out.act)) out = v;
      if (!out) return; // everyone is in a crew: keep them all
      this.viewers.delete(out.id);
    }
  }

  // Move a viewer into crew gi (one membership at most); banked charge lands there.
  join(v, gi, how) {
    const crew = this.crews.get(gi);
    if (!crew || v.crew === gi) return;
    if (v.crew != null) {
      const old = this.crews.get(v.crew);
      if (old) old.delete(v.id);
      this.clash.remove(v.id);
    }
    const m = { id: v.id, name: v.name, avatar: v.avatar, cls: v.cls, seq: v.seq };
    crew.set(v.id, m);
    v.crew = gi;
    this.clash.add(gi, m);
    const b = v.banked;
    if (b.free > 0 || b.gift > 0) {
      const p = this.pool.get(gi);
      p.free += b.free;
      p.gift += b.gift;
      this.emit('charge', gi, b.free + b.gift, 'banked');
      v.banked = { free: 0, gift: 0 };
    }
    this.emit('join', m, gi, how);
  }

  // Top helpers of crew gi this round: taps, chat and KOs (coins never count).
  helpers(gi, n = 3) {
    const crew = this.crews.get(gi);
    if (!crew) return [];
    const hw = this.g.helperWeights || {};
    const rows = [];
    for (const id of crew.keys()) {
      const v = this.viewers.get(id);
      if (!v) continue;
      const score = v.taps * (hw.taps || 0) + v.chats * (hw.chats || 0) + v.kos * (hw.kos || 0);
      rows.push({ id, name: this.safeName(v.name), score, seq: v.seq });
    }
    rows.sort((a, b) => b.score - a.score || a.seq - b.seq);
    return rows.slice(0, n).map(({ id, name, score }) => ({ id, name, score }));
  }

  // ------------------------------------------------------------ input
  handle(e) {
    if (!e || !this.g.enabled || !e.user) return;
    switch (e.type) {
      case 'chat':
        this.onChat(e);
        break;
      case 'like':
        this.onLike(e);
        break;
      case 'share':
        this.onShare(e);
        break;
      case 'follow':
        this.onFollow(e);
        break;
      case 'gift':
        this.onGift(e);
        break;
      default:
        break;
    }
  }

  // Which gate does this chat line pick? 1-based number, "gate 7", or a destination word.
  parseChoice(text) {
    return this.parseChoiceEx(text).i;
  }

  // exact = a number, "gate N", or a message that is only a destination word
  // ("moon", "gate moon"). Only exact picks move a pass someone already holds, so
  // "omg this is heaven" does not move a seat.
  parseChoiceEx(text) {
    const s = String(text || '').toLowerCase().trim();
    const n = s.match(/^(?:gate\s*|#)?(\d{1,2})$/);
    const N = this.gates.length;
    if (n) {
      const i = Number(n[1]) - 1;
      return { i: i >= 0 && i < N ? i : -1, exact: true };
    }
    const all = s.split(/[^a-z0-9']+/).filter(Boolean);
    const words = all.slice(0, 4);
    if (!words.length) return { i: -1, exact: false };
    const exact = all.length === 1 || (all.length === 2 && all[0] === 'gate');
    for (let i = 0; i < N; i++) {
      const keys = this.gates[i].keys || [];
      if (words.some((wd) => keys.includes(wd))) return { i, exact };
    }
    return { i: -1, exact: false };
  }

  onChat(e) {
    const g = this.g;
    const { i, exact } = this.parseChoiceEx(e.text);
    if (i >= 0 && exact) {
      // exact pick: sets the home gate, joins if lit; never charges, never counts as chat
      const v = this.viewer(e.user);
      v.home = i;
      if (this.phase === 'round' && this.crews.has(i)) this.join(v, i, 'pick');
      else this.emit('remember', v, i);
      return;
    }
    const v = this.viewers.get(e.user.id);
    if (!v) return;
    v.act = ++this.tick;
    if (v.crew == null || this.phase !== 'round') return;
    if (this.time - v.lastChatAt < g.chatCooldown) return;
    v.lastChatAt = this.time;
    v.chats++;
    this.addFree(v, g.perChat, 'chat');
  }

  onLike(e) {
    const c = Number(e.count);
    const n = Number.isFinite(c) && c > 0 ? Math.min(1000, c) : 0;
    if (!n) return;
    const v = this.viewer(e.user);
    if (this.phase === 'round') {
      if (v.crew == null) this.join(v, this.trailing(), 'tap');
      v.taps += n;
    }
    this.addFree(v, n * this.g.perTap, 'tap');
  }

  onShare(e) {
    const v = this.viewer(e.user);
    if (this.phase === 'round') {
      if (v.crew == null) this.join(v, this.trailing(), 'share');
      v.shares++;
    }
    this.addFree(v, this.g.perShare, 'share');
  }

  // Gifts: deterministic charge into the gift pool of the viewer's gate; banked
  // outside a round. Streak packets (delta) multiply, never exponentiate.
  onGift(e) {
    const delta = e.delta;
    if (!(delta > 0)) return;
    const coins = Number(e.gift && e.gift.coins) || 0;
    const v = this.viewer(e.user);
    const before = v.cls;
    v.coins += delta * coins;
    v.cls = classFor(v.coins, this.g);
    const pts = delta * this.giftPoints(coins) * (this.sync ? this.g.syncMul : 1);
    const n = delta * this.seekersFor(coins);
    const name = (e.gift && e.gift.name) || '';
    const up = v.cls > before;
    if (this.phase === 'round') {
      if (v.crew == null) this.join(v, this.trailing(), 'gift');
      const gi = v.crew;
      if (pts > 0) {
        this.pool.get(gi).gift += pts;
        this.emit('charge', gi, pts, 'gift');
      }
      if (n > 0) this.clash.volley(gi, v.id, n, this.g.seekerDamage);
      this.emit('gift', v, gi, n, name, up);
    } else {
      if (pts > 0) v.banked.gift += pts;
      this.emit('gift', v, null, n, name, up);
    }
  }

  // First follow per viewer per session; banked if the viewer has no crew yet.
  onFollow(e) {
    const v = this.viewer(e.user);
    if (v.followed) return;
    v.followed = true;
    this.addFree(v, this.g.perFollow, 'follow');
  }

  // ------------------------------------------------------------ clock
  update(dt) {
    const g = this.g;
    this.time += dt;
    if (!g.enabled) return;
    if ((this.syncT -= dt) <= 0) {
      this.syncT = 1;
      const s = syncLabel(this.env.now(), g, g.timeZone);
      if (s !== this.sync) {
        this.sync = s;
        if (s) this.emit('sync', s);
      }
    }
    const prev = this.t;
    this.t -= dt;
    switch (this.phase) {
      case 'round': {
        this.clash.update(dt);
        if (prev > 10 && this.t <= 10) this.emit('ten');
        const lead = this.leader();
        if (lead !== this.leadGi && this.chargeOf(lead) > 0) {
          this.leadGi = lead;
          this.emit('lead', lead);
        }
        if (this.t <= 0) this.lockRound();
        break;
      }
      case 'lock':
        if (this.t <= 0) {
          this.phase = 'cutscene';
          this.t = this.last && this.last.empty ? g.emptyCutsceneSeconds : g.cutsceneSeconds;
          this.emit('cutscene', this.last);
        }
        break;
      case 'cutscene':
        if (this.t <= 0) this.startRound();
        break;
      default:
        this.startRound();
    }
  }

  // Light the next gates, empty the crews, auto-join viewers whose home gate is lit.
  startRound() {
    const g = this.g;
    const N = this.gates.length;
    const k = Math.max(1, Math.min(N, Math.round(g.litCount) || 3));
    if (this.nextLit) {
      this.lit = this.nextLit.slice();
    } else {
      this.lit = Array.from({ length: k }, (_, j) => (this.pointer + j) % N);
      this.pointer = (this.pointer + k) % N;
    }
    this.nextLit = null;
    this.round++;
    this.phase = 'round';
    this.t = g.roundSeconds;
    this.leadGi = null;
    this.pool = new Map(this.lit.map((gi) => [gi, { free: 0, gift: 0 }]));
    this.crews = new Map(this.lit.map((gi) => [gi, new Map()]));
    for (const v of this.viewers.values()) {
      v.crew = null;
      v.taps = 0;
      v.chats = 0;
      v.kos = 0;
      v.shares = 0;
    }
    this.clash.clear();
    this.clash.setLit(this.lit);
    this.emit('round', this.lit.slice());
    for (const v of this.viewers.values()) {
      if (v.home == null || !this.crews.has(v.home)) continue;
      this.join(v, v.home, 'home');
      this.emit('homeLit', v, v.home);
    }
  }

  // The leader locks, the others slam shut; the result is kept for the cutscene.
  lockRound() {
    const winner = this.leader();
    const losers = this.lit.filter((gi) => gi !== winner);
    const crew = this.crews.get(winner) || new Map();
    const gate = this.gates[winner] || {};
    this.last = {
      round: this.round,
      gate: winner,
      dest: gate.name,
      era: gate.era,
      fighters: crew.size,
      members: [...crew.values()].slice(0, 24),
      helpers: this.helpers(winner).map(({ name, score }) => ({ name, score })),
      empty: crew.size === 0,
    };
    this.ascended += crew.size;
    this.clash.clear();
    this.phase = 'lock';
    this.t = this.g.lockSeconds;
    this.emit('lock', winner, losers);
    for (const gi of losers) this.emit('slam', gi);
  }
}
