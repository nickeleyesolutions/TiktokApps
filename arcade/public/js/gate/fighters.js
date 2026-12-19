// Gate crew fighters: draws gt.clash (visual only, the fight itself is resolved
// in clash.js). Each fighter keeps a cached unitSprite, rebuilt only when its
// look changes; name tags go above the sprite (station 2 sits right above the
// chat zone) and only for the top 3 per crew by KOs and for fresh joiners.
import { W } from '../util.js';
import { TEXT } from '../textcache.js';
import { avatarImage, pixelAvatar, unitSprite } from '../sprites.js';
import { CLASS_COLORS } from './rules.js';

export const FIGHTER_R = 20; // clash.js LAYOUT_R spaces the crew layout for this radius
const PAD = 12; // unitSprite pads the halo around r
const HALF = FIGHTER_R + PAD;
const NAME_FONT = '800 14px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const FRESH = 2; // s a joiner's name tag stays up
const LUNGE = 0.22; // s
const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '.' : s);

// fighter object -> { key, cv, fkey, since, lt, lx, ly }. Weak, so a cleared
// roster takes its sprites with it.
const state = new WeakMap();

function entry(f, time) {
  let st = state.get(f);
  if (!st) state.set(f, (st = { key: '', cv: null, fkey: -1, since: time, lt: -1e9, lx: 0, ly: 0 }));
  if (st.fkey !== f.key) {
    // a new occupant in this slot (joiner, reserve rotation or warden)
    st.fkey = f.key;
    st.since = time;
    st.key = '';
  }
  return st;
}

function sprite(f, st, color, S) {
  const img = f.warden ? null : avatarImage(f.avatar);
  // a warden's face is seeded by gate and slot, not by f.key (which changes on
  // every refill), so it stays stable and does not churn the shared pixel cache
  const seed = f.warden || !f.id ? 'w' + f.gi + ':' + f.slot : f.id;
  // the seed is part of the key: a slot that changes occupant gets a new sprite
  const key = `${S}|${img ? 1 : 0}|${f.cls}|${f.gi}|${seed}`;
  if (st.key !== key) {
    st.key = key;
    st.cv = unitSprite({
      r: FIGHTER_R,
      S,
      img,
      pix: pixelAvatar(seed, color, CLASS_COLORS[f.cls] || '#9fd8ff', f.warden),
      ring: color,
      elite: f.cls >= 3,
      npc: f.warden,
    });
  }
  return st.cv;
}

// A short hop toward the target when the fighter fires (cosmetic).
export function lunge(f, tx, ty, time) {
  if (!f) return;
  const st = entry(f, time);
  st.lt = time;
  st.lx = tx;
  st.ly = ty;
}

// opt.kosOf(id) -> KOs this round (for the name tags); defaults to 0.
export function drawFighters(ctx, clash, gates, S, time, opt = {}) {
  const list = clash.fighters;
  if (!list.length) return;
  const kosOf = opt.kosOf || (() => 0);

  // name tags: top 3 living members per crew by KOs (ties: lower slot)
  const named = new Set();
  const byGi = new Map();
  for (const f of list) {
    if (f.warden || !f.alive || !f.name) continue;
    let arr = byGi.get(f.gi);
    if (!arr) byGi.set(f.gi, (arr = []));
    arr.push(f);
  }
  for (const arr of byGi.values()) {
    if (arr.length > 3) {
      const k = new Map();
      for (const f of arr) k.set(f, Number(kosOf(f.id)) || 0);
      arr.sort((a, b) => k.get(b) - k.get(a) || a.slot - b.slot);
    }
    for (let i = 0; i < arr.length && i < 3; i++) named.add(arr[i]);
  }

  const tags = [];
  for (const f of list) {
    const g = gates[f.gi];
    const color = (g && g.color) || '#9fd8ff';
    const st = entry(f, time);
    const cv = sprite(f, st, color, S);
    let x = f.x;
    let y = f.y;
    const u = (time - st.lt) / LUNGE;
    if (u >= 0 && u < 1 && f.alive) {
      const dx = st.lx - x;
      const dy = st.ly - y;
      const d = Math.hypot(dx, dy) || 1;
      const off = Math.sin(u * Math.PI) * 10;
      x += (dx / d) * off;
      y += (dy / d) * off;
    }
    if (!f.alive) {
      ctx.globalAlpha = 0.18;
      ctx.drawImage(cv, x - HALF, y - HALF, HALF * 2, HALF * 2);
      ctx.globalAlpha = 1;
      continue;
    }
    ctx.drawImage(cv, x - HALF, y - HALF, HALF * 2, HALF * 2);
    if (f.hp < f.max) {
      const w = 30;
      const k = Math.max(0, f.hp / f.max);
      ctx.fillStyle = 'rgba(5,6,15,0.8)';
      ctx.fillRect(x - w / 2 - 1, y + FIGHTER_R + 3, w + 2, 5);
      ctx.fillStyle = k > 0.5 ? '#5effc8' : k > 0.25 ? '#ffd34a' : '#ff4a6a';
      ctx.fillRect(x - w / 2, y + FIGHTER_R + 4, w * k, 3);
    }
    if (f.warden || !f.name) continue;
    // priority: top 3 by KOs first, then the freshest joiners
    if (named.has(f)) tags.push({ f, x, y, p: Infinity });
    else if (time - st.since < FRESH) tags.push({ f, x, y, p: st.since });
  }
  // tags after all sprites, so a neighbour never covers a name; greedy by
  // priority, a tag that would overlap one already drawn is skipped (a burst
  // of joins shows the newest names, not a pile). x is clamped on screen.
  tags.sort((a, b) => b.p - a.p);
  const boxes = [];
  for (const t of tags) {
    const name = short(t.f.name, 12);
    const e = TEXT.get(name, NAME_FONT, 14, '#ffffff', 4, '#05030c');
    const half = e.w / 2;
    const x = Math.min(W - half, Math.max(half, t.x));
    const y = t.y - FIGHTER_R - 11;
    const x0 = x - half + 6;
    const x1 = x + half - 6;
    const y0 = y - 9;
    const y1 = y + 9;
    if (boxes.some((b) => x0 < b[2] && x1 > b[0] && y0 < b[3] && y1 > b[1])) continue;
    boxes.push([x0, y0, x1, y1]);
    TEXT.draw(ctx, name, x, y, NAME_FONT, 14, '#ffffff', 4, '#05030c');
  }
}

// Cached sprite for a crew member in the cutscene stream (same look as a fighter).
const memberCache = new Map();
export function memberSprite(m, color, S) {
  const img = avatarImage(m.avatar);
  const key = `${m.id}|${S}|${img ? 1 : 0}|${m.cls}|${color}`;
  let cv = memberCache.get(key);
  if (cv) return cv;
  cv = unitSprite({
    r: FIGHTER_R,
    S,
    img,
    pix: pixelAvatar(m.id || m.name || '?', color, CLASS_COLORS[m.cls] || '#9fd8ff', false),
    ring: color,
    elite: m.cls >= 3,
    npc: false,
  });
  memberCache.set(key, cv);
  if (memberCache.size > 64) memberCache.delete(memberCache.keys().next().value);
  return cv;
}
export const MEMBER_HALF = HALF;
