// Gate Terminal rules: 90 s crew-vs-crew rounds. No DOM here, so
// scripts/check.mjs can run it in Node.
//
// - Each round lights litCount gates (a trio rotating through all 13).
// - Viewers join a lit gate's crew with an exact pick in chat (1-13, "gate N",
//   or a one-word destination). A tap or share from someone in no crew joins
//   the trailing crew. The last exact pick is the viewer's home gate: when it
//   lights in a later round they are auto-joined, if they did something in the
//   round that just ended or the one before it (absent viewers are not).
// - Taps, chat, shares, follows, KOs and gifts charge the actor's crew gate.
//   At 0 the leading gate locks, the others slam shut, and a cutscene shows
//   the winning crew. Crews empty every round.
// - Actions during lock and cutscene are banked on the viewer and land in the
//   crew they join next round.
// Everything is decided by fixed rules. Nothing here is random.
import { cleanName } from '../util.js';
import { Clash, STATIONS } from './clash.js';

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
      onKo: (gi, killerId, victimId, src) => this.onKo(gi, killerId, victimId, src),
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
  // 'banked' lets the page react (taps in lock and cutscene speed up the warp, cosmetic).
  addFree(v, pts, src) {
    if (!(pts > 0)) return;
    if (this.phase === 'round' && v.crew != null && this.pool.has(v.crew)) {
      this.pool.get(v.crew).free += pts;
      this.emit('charge', v.crew, pts, src);
    } else {
      v.banked.free += pts;
      this.emit('banked', v, pts, src);
    }
  }

  // Gates lit per round: litCount, at most one per station (3) and per gate.
  litK() {
    return Math.max(1, Math.min(this.gates.length, STATIONS.length, Math.round(this.g.litCount) || 3));
  }

  // A KO from the fight. Only while a round runs (lock freezes the standings).
  // The charge goes to the attacker's gate as reported, even if the killer has
  // switched crews since. A warden's kill (killerId null) charges nothing.
  // Seeker KOs go to the gift pool so giftSoftCap applies to them. Only attack
  // KOs count on the killer (helper ranking, name tags), so coins never rank.
  onKo(gi, killerId, victimId, src) {
    if (this.phase !== 'round') return;
    const p = this.pool.get(gi);
    if (killerId != null && p) {
      const pts = Number(this.g.perKO);
      if (pts > 0 && Number.isFinite(pts)) {
        if (src === 'seeker') p.gift += pts;
        else p.free += pts;
        this.emit('charge', gi, pts, 'ko');
      }
      const v = this.viewers.get(killerId);
      if (v && src === 'attack') v.kos++;
    }
    this.emit('ko', gi, killerId ?? null, victimId ?? null, src);
  }

  // ------------------------------------------------------------ viewers
  // Get or create the viewer for an event; every call counts as activity.
  viewer(user) {
    let v = this.viewers.get(user.id);
    if (!v) {
      this.prune();
      v = this.newViewer(user.id, this.safeName(user.name || user.uid), user.avatar || '');
      this.viewers.set(user.id, v);
    } else if (user.avatar && !v.avatar) {
      v.avatar = user.avatar;
    }
    this.touch(v);
    return v;
  }

  // Activity: act orders pruning and the snapshot, lastRound gates the home auto-join.
  touch(v) {
    v.act = ++this.tick;
    v.lastRound = this.round;
  }

  newViewer(id, name, avatar) {
    return {
      id,
      name,
      avatar,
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
      lastRound: -1e9, // round of the last action; finite for JSON, far past = not recent
    };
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
    this.touch(v);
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
    if (!(delta > 0) || !Number.isFinite(delta)) return;
    let coins = Number(e.gift && e.gift.coins);
    if (coins === Infinity || !Number.isFinite(delta * (Number.isFinite(coins) ? coins : 0))) return;
    if (!(coins > 0)) coins = 0; // NaN, missing or negative counts as 0 coins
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

  // ------------------------------------------------------------ commands
  command(c) {
    if (!c) return;
    const g = this.g;
    switch (c.type) {
      case 'gate:round':
        this.startRound();
        break;
      case 'gate:end':
      case 'gate:depart':
        if (this.phase === 'round') this.lockRound();
        break;
      case 'gate:skip':
        if (this.phase === 'lock' || this.phase === 'cutscene') this.startRound();
        break;
      case 'gate:light':
        this.setNextLit(c.gates);
        break;
      case 'gate:dial':
        this.setNextLit([c.n]);
        break;
      case 'gate:charge': {
        const gi = Number(c.gate) - 1;
        const val = Number(c.value);
        if (this.pool.has(gi) && Number.isFinite(val)) this.pool.set(gi, { free: Math.max(0, val), gift: 0 });
        break;
      }
      case 'gate:strength': {
        const val = Number(c.value);
        if (Number.isFinite(val)) for (const gi of this.lit) this.pool.set(gi, { free: Math.max(0, val), gift: 0 });
        break;
      }
      case 'gate:clear':
        for (const crew of this.crews.values()) crew.clear();
        for (const v of this.viewers.values()) v.crew = null;
        this.clash.clear();
        this.clash.setLit(this.lit); // wardens refill
        break;
      case 'gate:time':
        this.timeMsg = String(c.text || '').trim().toUpperCase().slice(0, 32) || g.timeMessage;
        this.emit('timeMsg', this.timeMsg);
        break;
      default:
        break;
    }
  }

  // 1-based gate numbers from the host; dedupe, keep 1..N, pad from the rotation
  // skipping the current trio and the chosen gates.
  setNextLit(list) {
    const N = this.gates.length;
    const k = this.litK();
    const chosen = [];
    for (const x of Array.isArray(list) ? list : []) {
      const n = Number(x);
      if (!Number.isInteger(n) || n < 1 || n > N) continue;
      if (!chosen.includes(n - 1) && chosen.length < k) chosen.push(n - 1);
    }
    if (!chosen.length) return;
    for (const skipLit of [true, false]) {
      for (let j = 0; j < N && chosen.length < k; j++) {
        const gi = (this.pointer + j) % N;
        if (chosen.includes(gi) || (skipLit && this.lit.includes(gi))) continue;
        chosen.push(gi);
      }
    }
    this.nextLit = chosen;
  }

  // ------------------------------------------------------------ status
  // Counters only: no roster is sorted here.
  status() {
    const g = this.g;
    const lead = this.leader();
    const goal = Math.max(g.chargeGoal, lead >= 0 ? this.chargeOf(lead) : 0, 1);
    const lit = this.lit.map((gi) => {
      const gate = this.gates[gi] || {};
      let kos = 0;
      const crew = this.crews.get(gi);
      if (crew) for (const id of crew.keys()) kos += (this.viewers.get(id) || {}).kos || 0;
      return {
        gate: gi + 1,
        dest: gate.name,
        era: gate.era,
        charge: Math.round((100 * this.chargeOf(gi)) / goal),
        fighters: this.members(gi),
        kos,
      };
    });
    const l = this.last;
    return {
      mode: 'gate',
      phase: this.phase,
      round: this.round,
      t: Math.max(0, Math.ceil(this.t)),
      lit,
      leader: lead + 1,
      trailing: this.trailing() + 1,
      sync: this.sync,
      timeMsg: this.timeMsg,
      last: l ? { round: l.round, gate: l.gate + 1, dest: l.dest, era: l.era, fighters: l.fighters, helpers: l.helpers.map((h) => h.name) } : null,
      ascended: this.ascended,
    };
  }

  // ------------------------------------------------------------ snapshot
  // Rows: the 500 most recently active viewers, every viewer holding gift value
  // (badge coins or banked charge; the 2000 most recently active of them), and
  // every crew member. Restore order is first-seen order (seq).
  serialize() {
    const byAct = [...this.viewers.values()].sort((a, b) => b.act - a.act);
    const rows = byAct.slice(0, 500);
    const have = new Set(rows.map((v) => v.id));
    const add = (v) => {
      if (v && !have.has(v.id)) {
        have.add(v.id);
        rows.push(v);
      }
    };
    let held = 0;
    for (const v of byAct) {
      if (held >= 2000) break;
      if (v.coins > 0 || v.banked.free > 0 || v.banked.gift > 0) {
        held++;
        add(v);
      }
    }
    for (const crew of this.crews.values()) for (const id of crew.keys()) add(this.viewers.get(id));
    return {
      v: 2,
      round: this.round,
      phase: this.phase,
      t: this.t,
      time: this.time,
      pointer: this.pointer,
      lit: this.lit.slice(),
      nextLit: this.nextLit ? this.nextLit.slice() : null,
      pool: [...this.pool].map(([gi, p]) => [gi, p.free, p.gift]),
      viewers: rows
        .sort((a, b) => a.seq - b.seq)
        .map((v) => ({
          id: v.id, name: v.name, avatar: v.avatar, coins: v.coins, cls: v.cls, home: v.home, crew: v.crew,
          banked: { free: v.banked.free, gift: v.banked.gift }, taps: v.taps, chats: v.chats, kos: v.kos,
          shares: v.shares, lastChatAt: v.lastChatAt, followed: v.followed, seq: v.seq, act: v.act, lastRound: v.lastRound,
        })),
      crews: [...this.crews].map(([gi, c]) => [gi, [...c.keys()].sort((a, b) => ((this.viewers.get(a) || {}).seq || 0) - ((this.viewers.get(b) || {}).seq || 0))]),
      last: this.last ? JSON.parse(JSON.stringify(this.last)) : null,
      ascended: this.ascended,
      timeMsg: this.timeMsg,
    };
  }

  restore(s) {
    try {
      this.restoreInner(s && typeof s === 'object' ? s : {});
    } catch {
      this.viewers = new Map();
      this.startRound();
    }
  }

  restoreInner(s) {
    const N = this.gates.length;
    const num = (x, d = 0) => (Number.isFinite(Number(x)) ? Number(x) : d);
    const gate = (x) => (Number.isInteger(x) && x >= 0 && x < N ? x : null);
    const max = Math.max(1, Math.round(this.g.maxViewers) || 5000);
    this.viewers = new Map();
    this.crews = new Map();
    this.pool = new Map();
    this.clash.clear();
    this.seq = 0;
    this.tick = 0;
    this.last = null;
    this.nextLit = null;
    if (typeof s.timeMsg === 'string' && s.timeMsg) this.timeMsg = s.timeMsg.slice(0, 32);
    this.ascended = Math.max(0, num(s.ascended));
    this.pointer = ((Math.round(num(s.pointer)) % N) + N) % N;

    if (s.v !== 2) {
      // v1 (old line / banked shape): keep badge coins, then a fresh round
      const add = (id, name, avatar, coins) => {
        if (id == null || this.viewers.size >= max) return;
        let v = this.viewers.get(id);
        if (!v) {
          v = this.newViewer(id, this.safeName(name || String(id)), typeof avatar === 'string' ? avatar : '');
          this.viewers.set(id, v);
        }
        v.coins += Math.max(0, num(coins));
        v.cls = classFor(v.coins, this.g);
      };
      for (const p of Array.isArray(s.line) ? s.line : []) if (p && typeof p === 'object') add(p.id, p.name, p.avatar, p.coins);
      for (const b of Array.isArray(s.banked) ? s.banked : []) if (Array.isArray(b)) add(b[0], '', '', b[1]);
      this.startRound();
      return;
    }

    this.round = Math.max(0, Math.round(num(s.round)));
    this.time = num(s.time);
    const rows = (Array.isArray(s.viewers) ? s.viewers : []).filter((r) => r && r.id != null).slice(-max);
    for (const r of rows) {
      const v = this.newViewer(r.id, this.safeName(r.name || String(r.id)), typeof r.avatar === 'string' ? r.avatar : '');
      v.coins = Math.max(0, num(r.coins));
      v.cls = classFor(v.coins, this.g);
      v.home = gate(r.home);
      v.banked = { free: Math.max(0, num(r.banked && r.banked.free)), gift: Math.max(0, num(r.banked && r.banked.gift)) };
      v.taps = num(r.taps);
      v.chats = num(r.chats);
      v.kos = num(r.kos);
      v.shares = num(r.shares);
      v.lastChatAt = num(r.lastChatAt, -1e9);
      v.followed = !!r.followed;
      v.seq = num(r.seq, v.seq);
      v.act = num(r.act);
      v.lastRound = num(r.lastRound, -1e9); // missing (older snapshot): not recent
      this.seq = Math.max(this.seq, v.seq);
      this.tick = Math.max(this.tick, v.act);
      this.viewers.set(v.id, v);
    }
    const gateList = (a) => (Array.isArray(a) ? a : []).filter((x, i, all) => gate(x) != null && all.indexOf(x) === i).slice(0, this.litK());
    this.lit = gateList(s.lit);
    const nl = gateList(s.nextLit);
    this.nextLit = nl.length ? nl : null;
    this.last = s.last && typeof s.last === 'object' ? s.last : null;
    if (s.phase !== 'round' || !this.lit.length) {
      this.startRound();
      return;
    }
    this.phase = 'round';
    this.t = num(s.t, this.g.roundSeconds);
    this.leadGi = null;
    this.pool = new Map(this.lit.map((gi) => [gi, { free: 0, gift: 0 }]));
    for (const [gi, free, gift] of Array.isArray(s.pool) ? s.pool : []) {
      if (this.pool.has(gi)) this.pool.set(gi, { free: Math.max(0, num(free)), gift: Math.max(0, num(gift)) });
    }
    this.crews = new Map(this.lit.map((gi) => [gi, new Map()]));
    for (const v of this.viewers.values()) v.crew = null;
    this.clash.setLit(this.lit);
    for (const [gi, ids] of Array.isArray(s.crews) ? s.crews : []) {
      const crew = this.crews.get(gi);
      if (!crew || !Array.isArray(ids)) continue;
      for (const id of ids) {
        const v = this.viewers.get(id);
        if (!v || v.crew != null) continue;
        const m = { id: v.id, name: v.name, avatar: v.avatar, cls: v.cls, seq: v.seq };
        crew.set(v.id, m);
        v.crew = gi;
        this.clash.add(gi, m);
      }
    }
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

  // Light the next gates, empty the crews, auto-join viewers whose home gate is
  // lit and who did something in the round that just ended or the one before.
  startRound() {
    const g = this.g;
    const N = this.gates.length;
    const k = this.litK();
    if (this.nextLit) {
      this.lit = this.nextLit.slice();
      // move the rotation past the host's trio so the next automatic trio shares no gate with it
      for (let n = 0; n < N; n++) {
        let clash = false;
        for (let j = 0; j < k; j++) if (this.lit.includes((this.pointer + j) % N)) clash = true;
        if (!clash) break;
        this.pointer = (this.pointer + 1) % N;
      }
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
      if (v.home == null || !this.crews.has(v.home) || !(v.lastRound >= this.round - 2)) continue;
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
    // the page draws the winners through the lock and bursts the losers from this copy
    const roster = this.clash.fighters.slice();
    this.clash.clear();
    this.phase = 'lock';
    this.t = this.g.lockSeconds;
    this.emit('lock', winner, losers, roster);
    for (const gi of losers) this.emit('slam', gi, roster);
  }
}
