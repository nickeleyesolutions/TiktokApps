// Crew fight simulation for /gate (DOM-free, deterministic: no Math.random).
// Fighters of the lit gates stand at their crew station, fill an ATB gauge,
// fire at the nearest living enemy, and the hit resolves after a fixed travel
// time. Gift volleys are resolved here too; the page only draws.
//
// env: { weights(): DEFAULT_WEIGHTS-shaped (reads .gate),
//        onKo(attackerGi, killerId|null, victimId|null, source: 'attack'|'seeker'),
//        onAttack(a) }   (a is emitted when an attack is scheduled)

// Crew stations, indexed by position in the lit list. The right station stays
// above y 640 because of the button column.
export const STATIONS = [
  { x: 150, y: 640 },
  { x: 570, y: 560 },
  { x: 360, y: 820 },
];

const BUTTON_X = 632; // buttons sit at x >= 632 from y 640
const BUTTON_Y = 640;
const VOLLEY_GAP = 0.04; // s between seekers of one volley

// Crew layout (deterministic, computed once): each station's slots sit on a
// hex lattice of pitch LAYOUT_GAP, nearest to the station first, so every
// fighter sprite (radius LAYOUT_R, as FIGHTER_R in fighters.js) is apart from
// its neighbours. Slots skip the station mouth, stay on screen, stay out of
// the button column, keep sprite + hp bar + bob above y 860 (chat zone,
// legend box) and leave room for a name tag under the header. Points over the
// portal horizon or near another station are used last.
const LAYOUT_R = 20;
const LAYOUT_GAP = 50; // > 2 * (LAYOUT_R + 5): elite rings never touch either
const LAYOUT_SLOTS = 24;
const MOUTH_R = 34; // station mouth ring in view.js
const BOB = 3;
const HORIZON = { x: 360, y: 610, r: 168, ring: 206 }; // view.js GX, GY, HR, ring edge
function slotFits(x, y) {
  const r = LAYOUT_R;
  if (x - r < 2 || x + r > 718) return false;
  if (y - r - 24 < 300) return false; // name tag room below the header panels
  if (x + r >= BUTTON_X && y + r + BOB >= BUTTON_Y) return false;
  if (y + r + 9 + BOB >= 860) return false; // sprite, hp bar and bob stay above y 860
  return true;
}
function candidates(st) {
  const c = [];
  const rowH = (LAYOUT_GAP * Math.sqrt(3)) / 2;
  for (let j = -8; j <= 8; j++) {
    for (let i = -8; i <= 8; i++) {
      const dx = i * LAYOUT_GAP + (j & 1 ? LAYOUT_GAP / 2 : 0);
      const dy = j * rowH;
      const x = st.x + dx;
      const y = st.y + dy;
      const d = Math.hypot(dx, dy);
      if (d < MOUTH_R + LAYOUT_R + 4 || !slotFits(x, y)) continue;
      const dp = Math.hypot(x - HORIZON.x, y - HORIZON.y);
      let s = d + (dp < HORIZON.r + LAYOUT_R ? 80 : dp < HORIZON.ring ? 25 : 0);
      for (const o of STATIONS) if (o !== st && Math.hypot(x - o.x, y - o.y) < 120) s += 200;
      c.push({ x, y, dx, dy, s });
    }
  }
  c.sort((p, q) => p.s - q.s); // stable: ties keep lattice order
  return c;
}
// Round-robin over the stations, so the crews share out the space between
// them and no slot of one crew comes closer than LAYOUT_GAP to another crew's.
function buildLayout() {
  const cand = STATIONS.map(candidates);
  const out = STATIONS.map(() => []);
  const next = STATIONS.map(() => 0);
  const taken = [];
  for (let k = 0; k < LAYOUT_SLOTS; k++) {
    for (let i = 0; i < STATIONS.length; i++) {
      const list = cand[i];
      while (next[i] < list.length) {
        const p = list[next[i]++];
        if (taken.some((t) => t.i !== i && Math.hypot(t.x - p.x, t.y - p.y) < LAYOUT_GAP)) continue;
        taken.push({ i, x: p.x, y: p.y });
        out[i].push({ x: p.dx, y: p.dy });
        break;
      }
    }
  }
  return out;
}
export const LAYOUT = buildLayout();

const finite = (v, d = 0) => (Number.isFinite(v) ? v : d);

export class Clash {
  constructor(env) {
    this.env = env;
    this.fighters = [];
    this.reserve = new Map(); // gi -> Member[]
    this.held = new Map(); // gi -> [{ dmg, gi: attackerGi, killerId, source }]
    this.attacks = []; // in flight: { a, killerId, toGi }
    this.lit = [];
    this.time = 0;
    this.nextKey = 1; // one counter for fighters and attacks
  }

  get g() {
    return this.env.weights().gate;
  }

  // ------------------------------------------------------------ roster
  setLit(gis) {
    this.lit = Array.isArray(gis) ? [...gis] : [];
    const on = new Set(this.lit);
    this.fighters = this.fighters.filter((f) => on.has(f.gi));
    for (const gi of [...this.reserve.keys()]) if (!on.has(gi)) this.reserve.delete(gi);
    for (const gi of [...this.held.keys()]) if (!on.has(gi)) this.held.delete(gi);
    this.attacks = this.attacks.filter((r) => on.has(r.a.gi) && on.has(r.toGi));
    const min = Math.max(0, finite(this.g.minFighters));
    for (const gi of this.lit) {
      const st = this.stationOf(gi);
      for (const f of this.fighters) if (f.gi === gi) f.station = st;
      if (!this.reserve.has(gi)) this.reserve.set(gi, []);
      while (this.crewOf(gi).length < min) this.spawn(gi, null);
    }
    this.place();
  }

  add(gi, m) {
    if (!m || !this.lit.includes(gi)) return;
    if (m.id != null && this.has(m.id)) this.remove(m.id);
    const crew = this.crewOf(gi);
    const warden = crew.filter((f) => f.warden).sort((a, b) => a.slot - b.slot)[0];
    if (warden) return this.assign(warden, m);
    if (crew.length < Math.max(0, finite(this.g.maxFightersPerCrew))) return this.spawn(gi, m);
    this.reserveOf(gi).push(m);
  }

  remove(id) {
    if (id == null) return;
    for (const list of this.reserve.values()) {
      const i = list.findIndex((m) => m.id === id);
      if (i >= 0) list.splice(i, 1);
    }
    const f = this.fighters.find((x) => !x.warden && x.id === id);
    if (!f) return;
    const res = this.reserveOf(f.gi);
    if (res.length > 0) return this.assign(f, res.shift());
    if (this.crewOf(f.gi).length - 1 < Math.max(0, finite(this.g.minFighters))) return this.assign(f, null);
    this.fighters.splice(this.fighters.indexOf(f), 1);
  }

  clear() {
    this.fighters = [];
    this.reserve = new Map();
    this.held = new Map();
    this.attacks = [];
    this.lit = [];
    this.time = 0;
  }

  count(gi) {
    let members = 0;
    let alive = 0;
    for (const f of this.fighters) {
      if (f.gi !== gi) continue;
      if (!f.warden) members++;
      if (f.alive) alive++;
    }
    const res = this.reserve.get(gi);
    return { members: members + (res ? res.length : 0), alive };
  }

  // ------------------------------------------------------------ clock
  update(dt) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    const g = this.g;
    this.time += dt;

    // respawn; a member who died in this slot rotates with the reserve head
    // (one promoted into the slot while it was down has not fought yet: stays)
    for (const f of this.fighters) {
      if (f.alive) continue;
      f.respawnT -= dt;
      if (f.respawnT > 0) continue;
      f.alive = true;
      f.respawnT = 0;
      f.max = Math.max(1, finite(g.fighterHp, 1));
      f.hp = f.max;
      const died = f.died;
      f.died = false;
      const res = this.reserveOf(f.gi);
      if (!f.warden && died && res.length > 0) {
        res.push(f.m);
        this.assign(f, res.shift());
      }
    }

    // held damage: each entry lands on the lowest-slot living fighter of that
    // gate; after a KO the next entry takes the next one. With nobody alive
    // the rest stays held, so no gift value is lost.
    for (const [vg, list] of this.held) {
      let i = 0;
      while (i < list.length) {
        const f = this.lowestAlive(vg);
        if (!f) break;
        const h = list[i++];
        this.hit(f, h.dmg, h.gi, h.killerId, h.source);
      }
      if (i) list.splice(0, i);
    }

    this.place();

    // land attacks whose travel time is up (in landing order, then key)
    const due = [];
    let w = 0;
    for (const r of this.attacks) {
      if (r.a.lands <= this.time) due.push(r);
      else this.attacks[w++] = r;
    }
    this.attacks.length = w;
    if (due.length > 1) due.sort((p, q) => p.a.lands - q.a.lands || p.a.key - q.a.key);
    for (const r of due) this.land(r);

    // ATB: fill, fire at the nearest living enemy
    const secs = Math.max(0.05, finite(g.attackSeconds, 1));
    const travel = Math.max(0, finite(g.attackTravel));
    const dmg = Math.max(0, finite(g.fighterDamage));
    for (const f of this.fighters) {
      if (!f.alive) continue;
      f.atb += dt / secs;
      if (f.atb < 1) continue;
      const t = this.nearest(f.x, f.y, (x) => x.gi !== f.gi);
      if (!t) {
        f.atb = 1; // wait with a full gauge
        continue;
      }
      f.atb -= 1;
      if (f.atb >= 1) f.atb = 0;
      this.fire(f.gi, f.key, f.id, t, 'attack', dmg, f.x, f.y, this.time + travel);
    }
  }

  // ------------------------------------------------------------ gifts
  volley(gi, viewerId, n, dmg) {
    if (!(n > 0) || !Number.isFinite(n) || !(dmg > 0) || !Number.isFinite(dmg)) return;
    const g = this.g;
    const max = Math.max(1, Math.floor(finite(g.maxVolley, 1)));
    const k = Math.min(Math.ceil(n), max);
    const per = (dmg * n) / k; // total damage is always dmg * n
    const enemies = this.fighters
      .filter((f) => f.alive && f.gi !== gi && this.lit.includes(f.gi))
      .sort((a, b) => a.hp - b.hp || a.gi - b.gi || a.slot - b.slot);
    if (!enemies.length) {
      const others = this.lit.filter((x) => x !== gi);
      if (others.length) this.hold(Math.min(...others), per * k, gi, viewerId ?? null, 'seeker');
      return;
    }
    const own = this.fighters.find((f) => f.id != null && f.id === viewerId && f.gi === gi);
    const st = STATIONS[this.stationOf(gi)] || STATIONS[0];
    const fx = own ? own.x : st.x;
    const fy = own ? own.y : st.y;
    const travel = Math.max(0, finite(g.attackTravel));
    for (let i = 0; i < k; i++) {
      const t = enemies[i % enemies.length];
      this.fire(gi, own ? own.key : null, viewerId ?? null, t, 'seeker', per, fx, fy, this.time + travel + i * VOLLEY_GAP);
    }
  }

  // ------------------------------------------------------------ internals
  stationOf(gi) {
    const i = this.lit.indexOf(gi);
    return (i < 0 ? 0 : i) % STATIONS.length;
  }

  crewOf(gi) {
    return this.fighters.filter((f) => f.gi === gi);
  }

  lowestAlive(gi) {
    let best = null;
    for (const f of this.fighters) if (f.gi === gi && f.alive && (!best || f.slot < best.slot)) best = f;
    return best;
  }

  reserveOf(gi) {
    let r = this.reserve.get(gi);
    if (!r) this.reserve.set(gi, (r = []));
    return r;
  }

  has(id) {
    if (this.fighters.some((f) => !f.warden && f.id === id)) return true;
    for (const list of this.reserve.values()) if (list.some((m) => m.id === id)) return true;
    return false;
  }

  // New fighter (m = null: a warden) in the gate's lowest free slot.
  spawn(gi, m) {
    const used = new Set(this.crewOf(gi).map((f) => f.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const max = Math.max(1, finite(this.g.fighterHp, 1));
    const f = {
      key: 0, gi, station: this.stationOf(gi), slot,
      id: null, warden: true, name: '', avatar: '', cls: 0, m: null,
      hp: max, max, atb: (slot * 0.137) % 1, x: 0, y: 0, alive: true, respawnT: 0, died: false,
    };
    this.assign(f, m);
    this.fighters.push(f);
    this.pos(f);
  }

  // Put a member (or a warden, m = null) into a fighter's slot. The slot keeps
  // its gauge and respawn state; a living slot comes in at full hp. The new
  // occupant has not died here, so it is not rotated out on respawn.
  assign(f, m) {
    f.key = this.nextKey++;
    f.died = false;
    f.m = m || null;
    f.warden = !m;
    f.id = m ? m.id : null;
    f.name = m ? m.name || '' : '';
    f.avatar = m ? m.avatar || '' : '';
    f.cls = m ? finite(m.cls) : 0;
    f.max = Math.max(1, finite(this.g.fighterHp, 1));
    if (f.alive) f.hp = f.max;
  }

  place() {
    for (const f of this.fighters) this.pos(f);
  }

  pos(f) {
    const st = STATIONS[f.station] || STATIONS[0];
    const lay = LAYOUT[f.station] || LAYOUT[0];
    const off = lay[f.slot];
    if (off) {
      f.x = st.x + off.x;
      f.y = st.y + off.y;
    } else {
      // more slots than the layout holds (maxFightersPerCrew raised): an outer spiral
      const r = 150 + 9 * Math.floor(f.slot / 4);
      const a = f.slot * 2.4;
      f.x = st.x + Math.cos(a) * r;
      f.y = Math.min(st.y + Math.sin(a) * r, 860 - LAYOUT_R - 9 - BOB);
    }
    f.y += BOB * Math.sin(this.time * 2 + f.slot);
    if (f.y >= BUTTON_Y && f.x >= BUTTON_X) f.x = BUTTON_X - 1;
  }

  // Nearest living fighter of a lit gate passing ok(); ties: lower gi, then lower slot.
  nearest(x, y, ok) {
    let best = null;
    let bd = Infinity;
    for (const f of this.fighters) {
      if (!f.alive || !ok(f) || !this.lit.includes(f.gi)) continue;
      const d = (f.x - x) ** 2 + (f.y - y) ** 2;
      if (d < bd || (d === bd && (f.gi < best.gi || (f.gi === best.gi && f.slot < best.slot)))) {
        best = f;
        bd = d;
      }
    }
    return best;
  }

  fire(gi, fromKey, killerId, t, source, dmg, fx, fy, lands) {
    const a = { key: this.nextKey++, gi, fromKey, toKey: t.key, source, dmg, fx, fy, tx: t.x, ty: t.y, lands };
    this.attacks.push({ a, killerId, toGi: t.gi });
    this.env.onAttack(a);
  }

  land(r) {
    const { a } = r;
    let t = this.fighters.find((f) => f.key === a.toKey);
    if (!t || !t.alive) {
      t = this.nearest(a.tx, a.ty, (f) => f.gi === r.toGi);
      if (!t) t = this.nearest(a.tx, a.ty, (f) => f.gi !== a.gi);
    }
    if (!t) {
      const gi = this.lit.includes(r.toGi) ? r.toGi : Math.min(...this.lit.filter((x) => x !== a.gi));
      if (Number.isFinite(gi)) this.hold(gi, a.dmg, a.gi, r.killerId, a.source);
      return;
    }
    this.hit(t, a.dmg, a.gi, r.killerId, a.source);
  }

  hit(f, dmg, gi, killerId, source) {
    f.hp -= dmg;
    if (f.hp > 0) return;
    f.hp = 0;
    f.alive = false;
    f.died = true;
    f.atb = 0;
    f.respawnT = Math.max(0, finite(this.g.respawnSeconds));
    this.env.onKo(gi, killerId ?? null, f.id, source);
  }

  // Bank damage for the next fighter of gate vg that becomes alive. Entries
  // merge by (attacker gate, killer, source), so alternating gifters do not
  // grow the list: one entry per (attacker gate, killer, source).
  hold(vg, dmg, gi, killerId, source) {
    let list = this.held.get(vg);
    if (!list) this.held.set(vg, (list = []));
    const same = list.find((h) => h.gi === gi && h.killerId === killerId && h.source === source);
    if (same) same.dmg += dmg;
    else list.push({ dmg, gi, killerId, source });
  }
}
