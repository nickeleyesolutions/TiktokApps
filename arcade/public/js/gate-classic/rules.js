// Gate Terminal rules: tickets, boarding line, portal strength, departures.
// No DOM here, so scripts/check.mjs can run it in Node.
//
// - Viewers pick a gate in chat (1-13 or a destination word).
// - Any gift is a ticket to their gate. More coins = higher class, and later
//   gifts from the same viewer upgrade the ticket they already hold.
// - Ticket class sets the place in line: ARCHANGEL and up board first, an ARK
//   COMMANDER charters their gate (it departs next, at full strength).
// - Portal strength (gifts, a little from likes, shares, follows) sets how
//   many seats each departure has. It drains over time.
// - Departures cycle: boarding countdown, dial (13 seals lock), open (the
//   seated passengers walk in), close, then the next gate in rotation.
// Everything a gift does is fixed by its size. Nothing here is random.
import { cleanName } from '../util.js';

export const CLASS_NAMES = ['PILGRIM', 'VOYAGER', 'FIRST CLASS', 'ARCHANGEL', 'ARK COMMANDER'];
export const CLASS_COLORS = ['#a9d8ff', '#5effc8', '#ffd34a', '#ff8be0', '#ffffff'];
export const TIER_NAMES = ['FLICKER', 'STABLE', 'RADIANT', 'SERAPHIC', 'OPEN HEAVEN'];
export const TIER_COLORS = ['#6f8bff', '#41e2ff', '#5effc8', '#ffd34a', '#ffffff'];

export function classFor(coins, g) {
  const th = g.classes;
  let c = 0;
  for (let i = 1; i < th.length; i++) if (coins >= th[i]) c = i;
  return c;
}

export function tierFor(strength, g) {
  const th = g.tiers;
  let t = 0;
  for (let i = 1; i < th.length; i++) if (strength >= th[i]) t = i;
  return t;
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
    this.pointer = 0;
    this.phase = 'boarding';
    this.t = this.g.firstDepart;
    this.departing = null;
    this.line = [];
    this.choices = new Map();
    this.strength = 0;
    this.tier = 0;
    this.timeMsg = this.g.timeMessage;
    this.arrivals = [];
    this.traveled = 0;
    this.seq = 0;
    this.charter = null;
    this.charterBy = null; // viewer id for an Ark charter, null for a host priority dial
    this.charterQueue = [];
    this.banked = new Map(); // coins of passes dropped from a full line, by viewer id
    this.sync = '';
    this.syncT = 0;
    this.time = 0;
  }

  get w() {
    return this.env.weights();
  }

  get g() {
    return this.w.gateClassic;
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

  // ------------------------------------------------------------ input
  handle(e) {
    if (!e || !this.g.enabled) return;
    const g = this.g;
    switch (e.type) {
      case 'chat':
        this.onChat(e);
        break;
      case 'gift':
        this.onGift(e);
        break;
      case 'like':
        this.charge(Math.max(0, Number(e.count) || 0) * g.perLike, 'like');
        break;
      case 'share':
        this.charge(g.perShare, 'share');
        break;
      case 'follow':
        this.charge(g.perFollow, 'follow');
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
    const { i, exact } = this.parseChoiceEx(e.text);
    if (i < 0 || !e.user) return;
    const id = e.user.id;
    const prev = this.choices.get(id);
    this.choices.delete(id);
    this.choices.set(id, i); // refresh insertion order (oldest drop first)
    if (this.choices.size > 2000) this.choices.delete(this.choices.keys().next().value);
    // a ticket holder who changes gate moves their seat (unless already walking in)
    const p = this.line.find((x) => x.id === id);
    if (p && p.gate !== i) {
      if (!exact) return; // loose keyword mention: remember the pick, keep the seat
      // a charter belongs to its holder and follows them to the new gate
      if (this.charter === p.gate && this.charterBy === id && !(this.departing && this.departing.gate === p.gate && this.phase !== 'boarding')) this.charter = i;
      p.gate = i;
    }
    if (prev !== i) this.emit('choose', { name: this.safeName(e.user.name || e.user.uid), gate: i, ticket: !!p });
  }

  giftPoints(coins) {
    const g = this.g;
    return g.strengthPerCoin * Math.pow(Math.max(0, coins), g.strengthExp);
  }

  onGift(e) {
    if (!(e.delta > 0) || !e.gift || !e.user) return; // streak end: value already counted
    const g = this.g;
    const coins = e.delta * Math.max(0, Number(e.gift.coins) || 0);
    if (coins <= 0) return;
    this.charge(this.giftPoints(coins) * (this.sync ? g.syncMul : 1), 'gift');
    const id = e.user.id;
    let p = this.line.find((x) => x.id === id);
    const before = p ? p.cls : -1;
    if (p) {
      p.coins += coins;
      p.cls = classFor(p.coins, g);
    } else {
      const chosen = this.choices.get(id);
      const banked = this.banked.get(id) || 0;
      this.banked.delete(id);
      p = {
        id,
        name: this.safeName(e.user.name || e.user.uid),
        avatar: e.user.avatar || '',
        gate: chosen != null && chosen < this.gates.length ? chosen : this.defaultGate(),
        coins: coins + banked,
        cls: classFor(coins + banked, g),
        seq: ++this.seq,
        picked: chosen != null,
      };
      this.line.push(p);
      if (this.line.length > g.maxLine && this.dropLowest() === p) {
        // line full of higher passes: the gift still charged the portal, and its
        // coins wait in the bank so the next gift from this viewer counts them
        this.emit('full', p);
        return;
      }
    }
    const upgraded = before >= 0 && p.cls > before;
    if (before < 0) this.lateBoard(p);
    if (p.cls >= 4 && (before < 4) && g.charter) this.addCharter(p);
    if (before < 0 || upgraded) this.emit('ticket', p, upgraded, e.gift.name || '');
  }

  // An ARK COMMANDER pass charters its gate: it departs next with every seat open.
  // A second one while a charter is pending waits its turn (queued, never dropped).
  addCharter(p) {
    const g = this.g;
    this.strength = 100;
    const boardingNow = this.departing && this.phase !== 'boarding' && this.departing.gate === p.gate && this.departing.passengers.includes(p);
    if (boardingNow) {
      this.emit('charter', p, false);
      return; // already stepping through this gate
    }
    if (this.charter == null || this.charterBy == null) {
      this.charter = p.gate;
      this.charterBy = p.id;
      if (this.phase === 'boarding') this.t = Math.min(this.t, g.charterSeconds);
      this.emit('charter', p, false);
    } else if (this.charterBy !== p.id && !this.charterQueue.includes(p.id)) {
      this.charterQueue.push(p.id);
      this.emit('charter', p, true);
    }
  }

  nextCharter() {
    while (this.charterQueue.length) {
      const id = this.charterQueue.shift();
      const p = this.line.find((x) => x.id === id);
      if (p) {
        this.charter = p.gate;
        this.charterBy = id;
        return;
      }
    }
  }

  // Keep the line bounded without ever dropping a higher class for a lower one.
  dropLowest() {
    let k = -1;
    for (let i = 0; i < this.line.length; i++) {
      const p = this.line[i];
      if (k < 0 || p.cls < this.line[k].cls || (p.cls === this.line[k].cls && p.seq > this.line[k].seq)) k = i;
    }
    if (k < 0) return null;
    const [out] = this.line.splice(k, 1);
    this.banked.delete(out.id);
    this.banked.set(out.id, out.coins);
    if (this.banked.size > 2000) this.banked.delete(this.banked.keys().next().value);
    return out;
  }

  charge(points, src) {
    if (!(points > 0)) return;
    this.strength = Math.min(100, this.strength + points);
    this.emit('charge', points, src);
  }

  // ------------------------------------------------------------ order
  // Next gate to depart: a charter, else the gate of the earliest ARCHANGEL+,
  // else the next gate in rotation that has passengers, else the rotation gate.
  nextGate() {
    if (this.charter != null) return this.charter;
    let vip = null;
    for (const p of this.line) if (p.cls >= 3 && (!vip || p.cls > vip.cls || (p.cls === vip.cls && p.seq < vip.seq))) vip = p;
    if (vip) return vip.gate;
    const N = this.gates.length;
    for (let k = 0; k < N; k++) {
      const i = (this.pointer + k) % N;
      if (this.line.some((p) => p.gate === i)) return i;
    }
    return this.pointer % N;
  }

  // Gate for a pass from someone who has not picked one: the gate that is
  // dialing, or open with seats left (they can still catch it), else the gate
  // after the one leaving now.
  defaultGate() {
    const d = this.departing;
    const seatsLeft = d && this.phase === 'open' && this.t >= 2 && d.passengers.length < (this.charter === d.gate ? Infinity : this.capacity());
    if (d && (this.phase === 'dial' || seatsLeft)) return d.gate;
    if (d && this.phase !== 'boarding') {
      const N = this.gates.length;
      for (let k = 1; k <= N; k++) {
        const i = (this.departing.gate + k) % N;
        if (this.line.some((p) => p.gate === i)) return i;
      }
      return (this.departing.gate + 1) % N;
    }
    return this.nextGate();
  }

  // A new pass for the gate that is open right now boards at once while seats are left.
  lateBoard(p) {
    const d = this.departing;
    if (this.phase !== 'open' || !d || p.gate !== d.gate || this.t < 2) return;
    const cap = this.charter === d.gate ? Infinity : this.capacity();
    if (d.passengers.length >= cap) return;
    d.passengers.push(p);
    this.line = this.line.filter((x) => x !== p);
    this.emit('board', p);
  }

  capacity() {
    const caps = this.g.capacity;
    return caps[Math.min(caps.length - 1, this.tier)];
  }

  // Boarding order across the whole line: departure order of the gate, then class, then arrival.
  ordered() {
    const N = this.gates.length;
    const next = this.phase === 'boarding' ? this.nextGate() : this.departing ? this.departing.gate : this.pointer;
    const rank = (i) => (i === next ? -1 : (i - this.pointer + N) % N);
    return this.line.slice().sort((a, b) => rank(a.gate) - rank(b.gate) || b.cls - a.cls || a.seq - b.seq);
  }

  crew() {
    const c = new Array(this.gates.length).fill(0);
    for (const i of this.choices.values()) if (i < c.length) c[i]++;
    return c;
  }

  waiting() {
    const c = new Array(this.gates.length).fill(0);
    for (const p of this.line) if (p.gate < c.length) c[p.gate]++;
    return c;
  }

  // ------------------------------------------------------------ clock
  update(dt) {
    const g = this.g;
    this.time += dt;
    if (!g.enabled) return;
    this.strength = Math.max(0, this.strength - g.decayPerSec * dt);
    const tier = tierFor(this.strength, g);
    if (tier !== this.tier) {
      const up = tier > this.tier;
      this.tier = tier;
      this.emit('tier', tier, up);
    }
    if ((this.syncT -= dt) <= 0) {
      this.syncT = 1;
      const s = syncLabel(this.env.now(), g, g.timeZone);
      if (s !== this.sync) {
        this.sync = s;
        if (s) this.emit('sync', s);
      }
    }
    this.t -= dt;
    switch (this.phase) {
      case 'boarding':
        if (this.t <= 0) this.startDial();
        break;
      case 'dial': {
        const n = this.gates.length;
        const lit = Math.min(n, Math.floor((1 - Math.max(0, this.t) / g.dialSeconds) * (n + 1)));
        while (this.departing.lit < lit) this.emit('seal', this.departing.lit++, n);
        if (this.t <= 0) this.open();
        break;
      }
      case 'open':
        if (this.t <= 0) this.close();
        break;
      case 'close':
        if (this.t <= 0) {
          this.pointer = (this.departing.gate + 1) % this.gates.length;
          this.departing = null;
          this.phase = 'boarding';
          this.t = this.charter != null ? Math.min(g.departEvery, g.charterSeconds) : g.departEvery;
        }
        break;
      default:
        this.phase = 'boarding';
        this.t = g.departEvery;
    }
  }

  startDial() {
    const gi = this.nextGate();
    this.departing = { gate: gi, lit: 0, passengers: [], standby: !this.line.some((p) => p.gate === gi) };
    this.phase = 'dial';
    this.t = this.g.dialSeconds;
    this.emit('dial', gi, this.departing.standby);
  }

  open() {
    const d = this.departing;
    const cap = this.charter === d.gate ? Infinity : this.capacity();
    const mine = this.line.filter((p) => p.gate === d.gate).sort((a, b) => b.cls - a.cls || a.seq - b.seq);
    d.passengers = mine.slice(0, cap);
    d.left = mine.length - d.passengers.length;
    d.chartered = this.charter === d.gate;
    const boarding = new Set(d.passengers);
    this.line = this.line.filter((p) => !boarding.has(p));
    this.phase = 'open';
    this.t = d.passengers.length ? this.g.openSeconds : this.g.standbyOpenSeconds;
    this.emit('open', d);
  }

  close() {
    const d = this.departing;
    const gate = this.gates[d.gate];
    for (const p of d.passengers) {
      this.arrivals.unshift({ name: p.name, gate: d.gate, dest: gate.name, era: gate.era, cls: p.cls });
      this.traveled++;
    }
    this.arrivals = this.arrivals.slice(0, 30);
    if (d.chartered && this.charter === d.gate) {
      this.charter = null;
      this.charterBy = null;
      this.nextCharter();
    }
    this.phase = 'close';
    this.t = this.g.closeSeconds;
    this.emit('close', d);
  }

  // ------------------------------------------------------------ control
  command(c) {
    const g = this.g;
    switch (c.type) {
      case 'classic:depart':
        if (this.phase === 'boarding') this.t = Math.min(this.t, 0.01);
        break;
      case 'classic:dial': {
        const i = Number(c.n) - 1;
        if (i >= 0 && i < this.gates.length && this.phase === 'boarding') {
          // host priority dial: departs next, not announced as an Ark charter
          if (this.charterBy != null && this.charter != null) this.charterQueue.unshift(this.charterBy);
          this.charter = i;
          this.charterBy = null;
          this.t = Math.min(this.t, 3);
        }
        break;
      }
      case 'classic:time':
        this.timeMsg = String(c.text || '').toUpperCase().slice(0, 32) || g.timeMessage;
        this.emit('timeMsg', this.timeMsg);
        break;
      case 'classic:strength':
        this.strength = Math.max(0, Math.min(100, Number(c.value) || 0));
        break;
      case 'classic:clear':
        this.line = [];
        this.charter = null;
        this.charterBy = null;
        this.charterQueue = [];
        break;
      default:
        break;
    }
  }

  // A reload mid-departure must not lose anyone: passengers already walking in
  // (open) count as arrived, and the rotation moves past the gate that left.
  serialize() {
    let { pointer, arrivals, traveled, charter, charterBy } = this;
    const d = this.departing;
    if (d && (this.phase === 'open' || this.phase === 'close')) {
      if (this.phase === 'open') {
        const gate = this.gates[d.gate];
        arrivals = d.passengers.map((p) => ({ name: p.name, gate: d.gate, dest: gate.name, era: gate.era, cls: p.cls })).reverse().concat(arrivals).slice(0, 30);
        traveled += d.passengers.length;
        if (d.chartered && charter === d.gate) {
          charter = null;
          charterBy = null;
        }
      }
      pointer = (d.gate + 1) % this.gates.length;
    }
    return {
      pointer,
      line: this.line,
      choices: [...this.choices.entries()].slice(-500),
      banked: [...this.banked.entries()].slice(-500),
      strength: this.strength,
      timeMsg: this.timeMsg,
      arrivals,
      traveled,
      seq: this.seq,
      charter,
      charterBy,
      charterQueue: this.charterQueue,
    };
  }

  restore(s) {
    if (!s) return;
    const N = this.gates.length;
    this.pointer = (Number(s.pointer) || 0) % N;
    this.line = Array.isArray(s.line) ? s.line.filter((p) => p && p.gate < N) : [];
    this.choices = new Map(Array.isArray(s.choices) ? s.choices : []);
    this.strength = Number(s.strength) || 0;
    this.tier = tierFor(this.strength, this.g);
    this.timeMsg = s.timeMsg || this.g.timeMessage;
    this.arrivals = Array.isArray(s.arrivals) ? s.arrivals : [];
    this.traveled = Number(s.traveled) || 0;
    this.seq = Number(s.seq) || this.line.length;
    this.charter = s.charter != null && s.charter < N ? s.charter : null;
    this.charterBy = this.charter != null && s.charterBy != null ? s.charterBy : null;
    this.charterQueue = Array.isArray(s.charterQueue) ? s.charterQueue.slice(0, 50) : [];
    this.banked = new Map(Array.isArray(s.banked) ? s.banked : []);
    if (this.charter == null) this.nextCharter();
    this.phase = 'boarding';
    this.t = Math.min(this.g.departEvery, 12);
  }

  status() {
    const next = this.departing ? this.departing.gate : this.nextGate();
    const gate = this.gates[next] || {};
    return {
      mode: 'gate-classic',
      phase: this.phase,
      t: Math.max(0, Math.round(this.t)),
      gate: next + 1,
      dest: gate.name,
      era: gate.era,
      line: this.line.length,
      strength: Math.round(this.strength),
      tier: TIER_NAMES[this.tier],
      capacity: this.capacity(),
      traveled: this.traveled,
      sync: this.sync,
      timeMsg: this.timeMsg,
      charter: this.charter != null && this.charterBy != null ? this.charter + 1 : null,
      priority: this.charter != null && this.charterBy == null ? this.charter + 1 : null,
      front: this.ordered().slice(0, 5).map((p) => `${p.name} (${CLASS_NAMES[p.cls]}, gate ${p.gate + 1})`),
    };
  }
}
