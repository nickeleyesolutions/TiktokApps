// npm run check
// 1) unit tests for the event normalizer (gift streak math)
// 2) a fast-forward headless battle driven by the mock crowd, asserting the
//    game rules hold (no NaN, execution gate never skipped, rounds finish)
// Runs in plain Node: the battle logic has no DOM dependency outside drawing.
import assert from 'node:assert/strict';
import { createNormalizer } from '../public/js/shared/normalizer.js';
import { DEFAULT_WEIGHTS, SCHEMA } from '../public/js/shared/defaults.js';
import { clone, deepMerge, setPath, getPath } from '../public/js/shared/objpath.js';

let passed = 0;
const test = (name, fn) => {
  fn();
  passed++;
  console.log('  ok  ' + name);
};

console.log('normalizer');
test('streak gifts emit only new gifts, end marker has delta 0', () => {
  const n = createNormalizer();
  const user = { userId: '1', displayId: 'kat', nickname: 'Kat' };
  const g = (rc, end) => n.normalize('gift', { user, giftId: '5655', repeatCount: rc, repeatEnd: end ? 1 : 0, groupId: 'g1', gift: { name: 'Rose', diamondCount: 1, type: 1 } });
  const a = g(1, false);
  assert.equal(a.delta, 1);
  assert.equal(g(1, false), null, 'duplicate in-progress event is ignored');
  const c = g(4, false);
  assert.equal(c.delta, 3);
  assert.equal(c.total, 4);
  const end = g(4, true);
  assert.equal(end.delta, 0);
  assert.equal(end.end, true);
  assert.equal(end.total, 4);
});
test('single streakable gift (sent once) counts once', () => {
  const n = createNormalizer();
  const user = { userId: '2', displayId: 'z' };
  const first = n.normalize('gift', { user, giftId: '1', repeatCount: 1, repeatEnd: false, groupId: 'x', gift: { name: 'Rose', diamondCount: 1, type: 1 } });
  const last = n.normalize('gift', { user, giftId: '1', repeatCount: 1, repeatEnd: true, groupId: 'x', gift: { name: 'Rose', diamondCount: 1, type: 1 } });
  assert.equal(first.delta + last.delta, 1);
});
test('joining mid-streak counts the whole streak once', () => {
  const n = createNormalizer();
  const e = n.normalize('gift', { user: { userId: '3' }, giftId: '1', repeatCount: 12, repeatEnd: true, groupId: 'q', gift: { name: 'Rose', diamondCount: 1, type: 1 } });
  assert.equal(e.delta, 12);
});
test('non-streak gifts use repeatCount once', () => {
  const n = createNormalizer();
  const e = n.normalize('gift', { user: { userId: '4' }, giftId: '9', repeatCount: 1, repeatEnd: true, gift: { name: 'Galaxy', diamondCount: 1000, type: 2 } });
  assert.equal(e.delta, 1);
  assert.equal(e.gift.coins, 1000);
  assert.equal(e.gift.streakable, false);
});
test('user fields: displayId, avatar, identity flags', () => {
  const n = createNormalizer();
  const e = n.normalize('chat', { content: 'a', user: { userId: '7', displayId: 'neo', nickname: 'Neo', avatarThumb: { urlList: ['https://p16-sign.tiktokcdn-us.com/x.webp'] } }, userIdentity: { isModeratorOfAnchor: true } });
  assert.equal(e.user.uid, 'neo');
  assert.equal(e.user.name, 'Neo');
  assert.equal(e.user.isMod, true);
  assert.match(e.user.avatar, /tiktokcdn/);
  assert.equal(e.text, 'a');
});
test('README-style field names are accepted too', () => {
  const n = createNormalizer();
  const e = n.normalize('chat', { comment: 'b', user: { uniqueId: 'old', profilePictureUrl: 'https://x.tiktokcdn.com/a.jpg' } });
  assert.equal(e.user.uid, 'old');
  assert.equal(e.text, 'b');
});
test('setPath refuses prototype keys', () => {
  const o = {};
  assert.equal(setPath(o, '__proto__.x', 1), false);
  assert.equal({}.x, undefined);
  setPath(o, 'a.b', 2);
  assert.equal(getPath(o, 'a.b'), 2);
});

// ------------------------------------------------------ headless simulation
console.log('\nheadless battle (fast-forward)');
const timers = [];
let now = 0;
let seq = 0;
globalThis.setTimeout = (fn, ms = 0) => {
  const t = { id: ++seq, at: now + ms, fn };
  timers.push(t);
  return t.id;
};
globalThis.clearTimeout = (id) => {
  const i = timers.findIndex((t) => t.id === id);
  if (i >= 0) timers.splice(i, 1);
};
globalThis.setInterval = (fn, ms) => {
  const id = ++seq;
  const tick = () => {
    fn();
    const t = { id, at: now + ms, fn: tick };
    timers.push(t);
  };
  timers.push({ id, at: now + ms, fn: tick });
  return id;
};
globalThis.clearInterval = (id) => {
  for (let i = timers.length - 1; i >= 0; i--) if (timers[i].id === id) timers.splice(i, 1);
};
globalThis.performance = globalThis.performance || { now: () => now };

const { MockDriver } = await import('../public/js/shared/mock.js');
const { FX } = await import('../public/js/fx.js');
const { Projectiles } = await import('../public/js/seekers.js');
const { Battle } = await import('../public/js/combat.js');
const { THEMES } = await import('../public/js/shared/defaults.js');

const weights = deepMerge(clone(DEFAULT_WEIGHTS), {});
const theme = THEMES['azure-inferno'];

// ---- rule tests on a fresh battle (no crowd)
{
  const tenv = { weights: () => weights, theme: () => theme, fx: new FX(), proj: new Projectiles(), sfx: { play() {} }, voice: { say() {} }, onHall: () => {} };
  const b = new Battle(tenv);
  const n = createNormalizer();
  const send = (kind, raw) => b.handle(n.normalize(kind, raw));
  const user = (id, sub) => ({ userId: id, displayId: 'u' + id, nickname: 'U' + id });
  console.log('\nrules');
  test('subscriber units get the HP multiplier', () => {
    send('chat', { user: user('s1'), content: 'a', userIdentity: { isSubscriberOfAnchor: true } });
    send('chat', { user: user('p1'), content: 'a', userIdentity: {} });
    const sub = b.users.get('s1').unit;
    const plain = b.users.get('p1').unit;
    const base = (u) => u.max / b.clsStat(u.rec, 'hp');
    assert.ok(Math.abs(base(sub) - base(plain) * weights.subs.hpMul) < 1e-9);
  });
  test('underdog multiplier applies only past the HP gap', () => {
    assert.equal(b.underdogMul('A'), 1);
    b.teams.A.core.hp = b.teams.A.core.max * 0.4;
    assert.equal(b.underdogMul('A'), weights.underdog.mul);
    assert.equal(b.underdogMul('B'), 1);
    b.teams.A.core.hp = b.teams.A.core.max;
  });
  test('first gift is flagged once, orbital variant picked by coins', () => {
    send('gift', { user: user('g1'), giftId: '1', repeatCount: 1, repeatEnd: 1, gift: { name: 'Lion', diamondCount: 29999, type: 2 } });
    assert.equal(b.users.get('g1').gifted, true);
    const c = b.cine || b.cineQueue[b.cineQueue.length - 1];
    assert.equal(c.variant, 'orbital');
    b.cine = null;
    b.cineQueue.length = 0;
  });
  test('top 3 gifters per team become commanders, ranked by coins', () => {
    for (const [id, coins] of [['c1', 30], ['c2', 500], ['c3', 100], ['c4', 5]]) {
      send('chat', { user: user(id), content: 'b', userIdentity: {} });
      b.users.get(id).coins = coins;
    }
    b.cmdT = 0;
    b.updateCommanders(0.016);
    assert.deepEqual(b.commanders.B.map((c) => c.rec.id), ['g1', 'c2', 'c3'], 'the Lion gifter (auto-assigned to B) outranks everyone');
  });
  test('coins climb the dimension ladder and perks apply', () => {
    assert.equal(b.asc.level, 1);
    b.asc.energy = weights.ascension.thresholds[2] + 1; // straight to D3
    b.updateAscension(0.016);
    b.updateAscension(0.016);
    assert.equal(b.asc.level, 3);
    b.asc.energy = 0;
    for (let i = 0; i < 400; i++) b.updateAscension(0.1);
    assert.ok(b.asc.level < 3, 'energy drain lowers the dimension');
  });
  test('rift race: first team to the goal gets the buff', () => {
    b.rift.idx = 0; // like storm
    b.riftIncoming();
    assert.equal(b.rift.phase, 'incoming');
    b.updateRift(weights.rifts.warnSeconds + 0.1);
    assert.equal(b.rift.phase, 'active');
    const goal = b.rift.goal;
    send('like', { user: user('s1'), count: goal - 1 });
    assert.equal(b.rift.phase, 'active');
    send('like', { user: user('s1'), count: 1 });
    assert.equal(b.rift.winner, 'A');
    assert.equal(b.teams.A.buffs.hyper, weights.rifts.buffSeconds);
  });
  test('rift with nobody at the goal collapses without a winner', () => {
    b.rift.phase = 'idle';
    b.rift.idx = 1;
    b.riftIncoming();
    b.updateRift(weights.rifts.warnSeconds + 0.1);
    b.updateRift(weights.rifts.durationSeconds + 0.1);
    assert.equal(b.rift.phase, 'result');
    assert.equal(b.rift.winner, null);
  });
  test('a like enlists the viewer on the underdog side and fires heart missiles', () => {
    const before = b.proj.list.length;
    send('like', { user: user('l1'), count: 20 });
    const rec = b.users.get('l1');
    assert.ok(rec.team === 'A' || rec.team === 'B');
    assert.ok(b.proj.list.length > before, 'heart missiles launched');
  });
  test('any chat message enlists, typing A/B picks the side', () => {
    send('chat', { user: user('m1'), content: 'hello everyone', userIdentity: {} });
    assert.ok(b.users.get('m1').team);
    send('chat', { user: user('m2'), content: 'b', userIdentity: {} });
    assert.equal(b.users.get('m2').team, 'B');
  });
  test('randonaut attractor: first team to the like goal claims it', () => {
    b.rando.spawn('attractor');
    b.rando.update(3); // finish the quantum-lock scan
    assert.equal(b.rando.phase, 'live');
    const goal = weights.randonaut.claimLikes;
    b.rando.onLike('B', goal);
    assert.equal(b.rando.phase, 'idle');
  });
  test('randonaut void swallows projectiles inside it', () => {
    b.rando.spawn('void');
    b.rando.update(3);
    const ev = b.rando.ev;
    const o = b.proj.seeker(ev.x, ev.y, 0, { kind: 'core', team: 'A' }, 1, { team: 'B' }, '#fff', {});
    assert.ok(o);
    b.rando.update(0.016);
    assert.ok(!b.proj.list.includes(o) || o.x !== ev.x, 'seeker absorbed');
    b.rando.end(null);
  });
  test('chat intentions steer the anomaly theme', () => {
    for (let i = 0; i < 4; i++) b.rando.onChat('#ice please');
    b.rando.spawn('anomaly');
    assert.equal(b.rando.ev.theme, 'ice');
    b.rando.end(null);
  });
  test('moderation hides blocked names', () => {
    assert.equal(b.safeName('NiceName'), 'NiceName');
    assert.equal(b.safeName('xX_f.u.c.k_Xx'), weights.moderation.replaceName);
  });
  test('kill streaks: second KO within the window is a double kill', () => {
    const killer = b.ensureUser({ id: 'k1', uid: 'killer', name: 'Killer' });
    let called = 0;
    const orig = b.killCallout.bind(b);
    b.killCallout = (...a) => { called = a[2]; return orig(...a); };
    for (const id of ['v1', 'v2']) {
      send('chat', { user: user(id), content: 'b', userIdentity: {} });
      b.koUnit(b.users.get(id).unit, { team: 'A', rec: killer, kind: 'bolt' });
    }
    assert.equal(called, 2);
    b.killCallout = orig;
  });
  test('killing a bounty target pays the other team', () => {
    const victim = b.users.get('c2').unit;
    b.teams.B.bounty = victim;
    const before = b.teams.A.stacks.bravery;
    b.koUnit(victim, { team: 'A', kind: 'bolt' });
    assert.equal(b.teams.B.bounty, null);
    assert.equal(b.teams.A.stacks.bravery, before + weights.bounty.braveryReward);
  });
  test('classes: id picks a stable class, chat word switches it, knight armor applies', () => {
    send('chat', { user: user('c9'), content: 'hello', userIdentity: {} });
    const rec = b.users.get('c9');
    const first = rec.cls;
    assert.ok(first);
    send('chat', { user: user('c9'), content: 'knight', userIdentity: {} });
    assert.equal(rec.cls, 'knight');
    assert.equal(rec.unit.cls, 'knight');
    assert.ok(Math.abs(rec.unit.max - weights.combat.unitHp * weights.classes.knight.hp) < 1e-9);
    const hp = rec.unit.hp;
    b.damageUnit(rec.unit, 10, { team: 'B', kind: 'bolt' });
    assert.ok(Math.abs(hp - rec.unit.hp - 10 * (1 - weights.classes.knight.armor)) < 1e-9);
    send('chat', { user: user('c9'), content: 'mage', userIdentity: {} });
    assert.equal(rec.cls, 'knight', 'switch cooldown holds');
  });
  test('crowd vote: majority wins, one vote per viewer', () => {
    const cr = b.crowd;
    cr.openPoll();
    const [o1, o2] = cr.poll.opts;
    for (const id of ['v10', 'v11']) send('chat', { user: user(id), content: o2.word.toLowerCase(), userIdentity: {} });
    send('chat', { user: user('v12'), content: o1.word.toLowerCase(), userIdentity: {} });
    send('chat', { user: user('v12'), content: o1.word.toLowerCase(), userIdentity: {} });
    assert.equal(cr.poll.votes[o2.id], 2);
    assert.equal(cr.poll.votes[o1.id], 1);
    let applied = null;
    const orig = cr.apply.bind(cr);
    cr.apply = (o) => (applied = o.id);
    cr.update(weights.polls.durationSeconds + 1);
    cr.apply = orig;
    assert.equal(applied, o2.id);
    assert.equal(cr.poll, null);
  });
  test('room goals: each like step rewards both teams once', () => {
    const cr = b.crowd;
    const need = cr.goalTarget('like') - cr.goals.like;
    b.teams.A.buffs.hyper = 0;
    cr.add('like', need - 1);
    assert.equal(b.teams.A.buffs.hyper, 0);
    cr.add('like', 1);
    assert.equal(b.teams.A.buffs.hyper, weights.goals.like.seconds);
    assert.equal(b.teams.B.buffs.hyper, weights.goals.like.seconds);
    assert.equal(cr.step.like, 1);
  });
}
const env = {
  weights: () => weights,
  theme: () => theme,
  fx: new FX(),
  proj: new Projectiles(),
  sfx: { play() {}, ready: false },
  voice: { say() {} },
  onHall: () => {},
};
const battle = new Battle(env);
const norm = createNormalizer();
let events = 0;
const mock = new MockDriver((kind, raw) => {
  const e = norm.normalize(kind, raw);
  if (e) {
    events++;
    battle.handle(e);
  }
});
mock.join('A', 6);
mock.join('B', 6);
mock.chaos('medium');

const step = 1 / 60;
const minutes = 20;
let rounds = 0;
let lastRound = battle.round;
let worstMs = 0;
let slow = 0;
let totalMs = 0;
let frames = 0;
let gateOpens = 0;
const wasGate = { A: false, B: false };
for (let f = 0; f < minutes * 60 * 60; f++) {
  now += step * 1000;
  timers.sort((a, b) => a.at - b.at);
  while (timers.length && timers[0].at <= now) timers.shift().fn();
  const t0 = process.hrtime.bigint();
  battle.update(step);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  totalMs += ms;
  frames++;
  if (ms > worstMs) worstMs = ms;
  if (ms > 8) slow++;
  if (battle.round !== lastRound) {
    rounds++;
    lastRound = battle.round;
  }
  for (const k of ['A', 'B']) {
    const t = battle.teams[k];
    const c = t.core;
    assert.ok(Number.isFinite(c.hp), `core ${k} hp is not finite`);
    for (const u of t.units) assert.ok(Number.isFinite(u.hp) && Number.isFinite(u.x) && Number.isFinite(u.y), `unit ${u.name} has NaN`);
    if (battle.phase === 'battle' && !t.executing) {
      const gateHp = (c.max * weights.execution.gatePct) / 100;
      if (t.gate.active) assert.ok(c.hp >= 1, `core ${k} died inside the gate without an execution`);
      else assert.ok(c.hp >= gateHp - 1e-6, `core ${k} fell below the gate (${c.hp}) without opening it`);
    }
    if (t.gate.active && !wasGate[k]) gateOpens++;
    wasGate[k] = t.gate.active;
  }
  assert.ok(env.proj.list.length <= weights.seekers.maxActive);
  assert.ok(env.fx.p.length <= env.fx.max);
}
mock.stop();
console.log(`  ok  ${minutes} simulated minutes, ${events} events, ${rounds} rounds finished, ${gateOpens} execution gates opened`);
console.log(`  ok  battle.update: avg ${(totalMs / frames).toFixed(3)} ms, worst ${worstMs.toFixed(2)} ms per frame (budget at 60 fps: 16.7 ms), ${slow} of ${frames} frames over 8 ms`);
assert.ok(rounds >= 1, 'expected at least one finished round');
passed += 2;

// ------------------------------------------------------ gate terminal rules
console.log('gate terminal');
{
  const { GateTerminal, classFor, syncLabel } = await import('../public/js/gate/rules.js');
  const mk = (over = {}) => {
    const w = deepMerge(clone(DEFAULT_WEIGHTS), { gate: over });
    const log = [];
    const on = new Proxy({}, { get: (_t, k) => (...a) => log.push([k, ...a]) });
    let now = new Date(2026, 11, 19, 15, 0, 0);
    const gt = new GateTerminal({ weights: () => w, now: () => now, on });
    return { gt, w, log, setNow: (d) => (now = d) };
  };
  const u = (id) => ({ id, uid: id, name: id, avatar: '' });
  const gift = (id, coins, delta = 1) => ({ type: 'gift', user: u(id), gift: { id: 'x', name: 'G', coins, streakable: delta > 1 }, delta, total: delta });
  const chat = (id, text) => ({ type: 'chat', user: u(id), text });
  const like = (id, n) => ({ type: 'like', user: u(id), count: n });
  const share = (id) => ({ type: 'share', user: u(id) });
  const run = (gt, secs) => {
    for (let i = 0; i < secs * 20; i++) gt.update(0.05);
  };

  test('gate: chat picks by number, "gate N" and destination word; junk is ignored', () => {
    const { gt } = mk();
    assert.equal(gt.parseChoice('7'), 6);
    assert.equal(gt.parseChoice('gate 13'), 12);
    assert.equal(gt.parseChoice('#2'), 1);
    assert.equal(gt.parseChoice('take me to orion please'), 9);
    assert.equal(gt.parseChoice('14'), -1);
    assert.equal(gt.parseChoice('0'), -1);
    assert.equal(gt.parseChoice('hello'), -1);
  });
  test('gate: badge class follows coin thresholds; sync minutes on a 12-hour clock', () => {
    const { gt, w, setNow } = mk();
    assert.equal(classFor(1, w.gate), 0);
    assert.equal(classFor(99, w.gate), 1);
    assert.equal(classFor(100, w.gate), 2);
    assert.equal(classFor(29999, w.gate), 4);
    assert.equal(syncLabel(new Date(2026, 0, 1, 23, 11), w.gate), '11:11');
    assert.equal(syncLabel(new Date(2026, 0, 1, 14, 22), w.gate), '2:22');
    assert.equal(syncLabel(new Date(2026, 0, 1, 14, 23), w.gate), '');
    setNow(new Date(2026, 0, 1, 11, 11, 30));
    gt.update(0.05);
    assert.equal(gt.sync, '11:11');
  });
  test('gate: lit trio rotates through all 13 gates', () => {
    const { gt, w } = mk();
    const seen = new Set();
    for (let r = 0; r < 5; r++) {
      gt.lit.forEach((i) => seen.add(i));
      assert.equal(gt.lit.length, 3);
      run(gt, w.gate.roundSeconds + w.gate.lockSeconds + w.gate.emptyCutsceneSeconds + 1);
    }
    assert.equal(seen.size, 13);
  });
  test('gate: exact pick of a lit gate joins; loose words and unlit picks do not', () => {
    const { gt, log } = mk();
    const [a, b] = gt.lit;
    gt.handle(chat('v1', String(a + 1)));
    assert.equal(gt.viewers.get('v1').crew, a);
    gt.handle(chat('v1', 'omg ' + gt.gates[b].keys[0] + ' lol'));
    assert.equal(gt.viewers.get('v1').crew, a, 'loose word keeps the crew');
    const unlit = [...Array(13).keys()].find((i) => !gt.lit.includes(i));
    gt.handle(chat('v2', String(unlit + 1)));
    assert.equal(gt.viewers.get('v2').crew, null);
    assert.equal(gt.viewers.get('v2').home, unlit);
    assert.ok(log.some(([k]) => k === 'remember'));
  });
  test('gate: switching crews many times leaves one membership; earned charge stays', () => {
    const { gt } = mk();
    const [a, b, c] = gt.lit;
    gt.handle(chat('v', String(a + 1)));
    gt.handle(like('v', 10));
    const before = gt.chargeOf(a);
    for (const g of [b, c, a, b, c, b]) gt.handle(chat('v', String(g + 1)));
    const n = [...gt.crews.values()].reduce((s, m) => s + (m.has('v') ? 1 : 0), 0);
    assert.equal(n, 1);
    assert.equal(gt.viewers.get('v').crew, b);
    assert.equal(gt.chargeOf(a), before);
  });
  test('gate: first like joins the trailing crew (charge, members, gate number); later likes only charge', () => {
    const { gt, w } = mk();
    const [a, b] = [...gt.lit].sort((x, y) => x - y);
    gt.handle(chat('x', String(a + 1)));
    gt.handle(like('x', 5)); // a now leads
    gt.handle(like('t1', 1));
    assert.equal(gt.viewers.get('t1').crew, b, 'tie on charge and members: lower gate number');
    gt.handle(like('t1', 20));
    assert.equal(gt.viewers.get('t1').crew, b);
    assert.ok(Math.abs(gt.chargeOf(b) - 21 * w.gate.perTap) < 1e-9);
  });
  test('gate: a share from someone in no crew joins the trailing crew and charges it', () => {
    const { gt, w } = mk();
    const lo = Math.min(...gt.lit);
    gt.handle(share('s'));
    assert.equal(gt.viewers.get('s').crew, lo);
    assert.equal(gt.chargeOf(lo), w.gate.perShare);
  });
  test('gate: chat from a crew member charges at most once per chatCooldown', () => {
    const { gt, w } = mk({ perKO: 0 });
    const a = gt.lit[0];
    gt.handle(chat('v', String(a + 1)));
    gt.handle(chat('v', 'hello'));
    gt.handle(chat('v', 'hello again'));
    assert.equal(gt.chargeOf(a), w.gate.perChat);
    run(gt, w.gate.chatCooldown + 0.1);
    gt.handle(chat('v', 'and again'));
    assert.equal(gt.chargeOf(a), 2 * w.gate.perChat);
  });
  test('gate: at 0 the leader locks (tie-break charge, members, gate number), losers slam, crews empty', () => {
    const { gt, w, log } = mk({ perKO: 0 });
    const [a, b] = [...gt.lit].sort((x, y) => x - y);
    gt.handle(chat('p', String(b + 1)));
    gt.handle(chat('q', String(a + 1)));
    gt.handle(like('p', 3));
    gt.handle(like('q', 3)); // equal charge, equal members
    run(gt, w.gate.roundSeconds + 0.1);
    const lock = log.find(([k]) => k === 'lock');
    assert.equal(lock[1], a);
    assert.equal(log.filter(([k]) => k === 'slam').length, 2);
    assert.equal(gt.phase, 'lock');
    run(gt, w.gate.lockSeconds + 0.1);
    assert.equal(gt.phase, 'cutscene');
    assert.equal(gt.last.gate, a);
    assert.deepEqual(gt.last.members.map((m) => m.id), ['q']);
    run(gt, w.gate.cutsceneSeconds + 0.1);
    assert.equal(gt.phase, 'round');
    assert.equal([...gt.crews.values()].reduce((s, m) => s + m.size, 0), 0);
  });
  test('gate: home gate auto-joins when it lights', () => {
    const { gt, w, log } = mk();
    const next = gt.pointer % 13; // first gate of the next trio
    gt.handle(chat('h', String(next + 1)));
    run(gt, w.gate.roundSeconds + w.gate.lockSeconds + w.gate.emptyCutsceneSeconds + 0.5);
    assert.ok(gt.lit.includes(next));
    assert.equal(gt.viewers.get('h').crew, next);
    assert.ok(log.some(([k, v]) => k === 'homeLit' && v.id === 'h'));
  });
  const nextRound = (gt) => {
    const r = gt.round;
    for (let i = 0; i < 20 * 200 && gt.round === r; i++) gt.update(0.05);
  };
  test('gate: home auto-join only for viewers who acted in the round that ended or the one before', () => {
    const { gt, log } = mk();
    // rotation: round 1 lights 1-3, round 2 4-6, round 3 7-9, round 4 10-12
    gt.handle(chat('old', '10')); // acts in round 1 only
    gt.handle(chat('two', '10')); // acts in rounds 1 and 2
    gt.handle(chat('recent', '10')); // acts in rounds 1 and 3
    nextRound(gt);
    gt.handle(chat('two', 'hello'));
    nextRound(gt);
    gt.handle(chat('recent', 'still here'));
    nextRound(gt);
    assert.equal(gt.round, 4);
    assert.ok(gt.lit.includes(9));
    assert.equal(gt.viewers.get('old').crew, null, 'acted 3 rounds ago: not auto-joined');
    assert.equal(gt.viewers.get('two').crew, 9, 'acted 2 rounds ago (the round before the one that ended): auto-joined');
    assert.equal(gt.viewers.get('recent').crew, 9, 'acted last round: auto-joined');
    assert.ok(!log.some(([k, v]) => k === 'homeLit' && v.id === 'old'));
    assert.equal(gt.viewers.get('old').home, 9, 'the home gate is still remembered');
  });
  test('gate: absent home viewers do not keep a newcomer off screen', () => {
    const { gt } = mk();
    for (let i = 0; i < 300; i++) gt.handle(chat('g' + i, String((i % 13) + 1)));
    for (let r = 0; r < 4; r++) nextRound(gt);
    assert.equal(gt.round, 5);
    for (const gi of gt.lit) assert.equal(gt.members(gi), 0, 'nobody absent is auto-joined');
    gt.handle(chat('NEW', String(gt.lit[0] + 1)));
    assert.ok(gt.clash.fighters.some((f) => f.id === 'NEW'), 'the newcomer is on screen at once');
  });
  test('gate: snapshot keeps the last-action round; a missing value restores as not recent', () => {
    const A = mk(), B = mk(), C = mk();
    const next = A.gt.pointer % 13; // first gate of the next trio
    A.gt.handle(chat('h', String(next + 1)));
    const s = JSON.parse(JSON.stringify(A.gt.serialize()));
    const row = s.viewers.find((r) => r.id === 'h');
    assert.equal(row.lastRound, A.gt.round);
    const s2 = JSON.parse(JSON.stringify(s));
    for (const r of s2.viewers) delete r.lastRound;
    B.gt.restore(s);
    C.gt.restore(s2);
    nextRound(B.gt);
    nextRound(C.gt);
    assert.equal(B.gt.viewers.get('h').crew, next);
    assert.equal(C.gt.viewers.get('h').crew, null);
  });
  test('gate: snapshot keeps active and gift-holding viewers, not just the newest 500', () => {
    const { gt, w } = mk();
    gt.handle(chat('early', '13')); // first seen first
    gt.handle(chat('whale', '13'));
    run(gt, w.gate.roundSeconds + 0.1); // lock
    gt.handle(gift('early', 100)); // banked, then never active again
    gt.handle(gift('whale', 29999));
    for (let i = 0; i < 600; i++) gt.handle(chat('v' + i, '13')); // home picks: nothing banked
    gt.handle(chat('whale', 'still here')); // the whale is the most recently active
    const B = mk().gt;
    B.restore(JSON.parse(JSON.stringify(gt.serialize())));
    for (const id of ['whale', 'early']) {
      const a = gt.viewers.get(id), b = B.viewers.get(id);
      assert.ok(b, id + ' kept');
      assert.equal(b.coins, a.coins);
      assert.equal(b.cls, a.cls);
      assert.deepEqual(b.banked, a.banked);
    }
    assert.ok(B.viewers.has('v599') && !B.viewers.has('v0'), 'the rest are the 500 most recently active');
    const ids = [...B.viewers.keys()];
    assert.ok(ids.indexOf('early') < ids.indexOf('whale') && ids.indexOf('whale') < ids.indexOf('v599'), 'restore order is first-seen order');
  });
  test('gate: litCount is clamped to the 3 stations', () => {
    const { gt } = mk({ litCount: 5 });
    assert.equal(gt.lit.length, 3);
    gt.command({ type: 'gate:light', gates: [1, 2, 3, 4, 5] });
    assert.equal(gt.nextLit.length, 3);
    gt.command({ type: 'gate:end' });
    nextRound(gt);
    assert.deepEqual(gt.lit, [0, 1, 2]);
    nextRound(gt);
    assert.equal(gt.lit.length, 3);
    const s = gt.serialize();
    s.lit = [3, 4, 5, 6, 7];
    const B = mk({ litCount: 5 }).gt;
    B.restore(s);
    assert.ok(B.lit.length <= 3);
  });
  test('gate: a tap during lock/cutscene emits banked (cosmetic warp boost)', () => {
    const { gt, w, log } = mk();
    run(gt, w.gate.roundSeconds + 0.1); // lock
    gt.handle(like('b', 4));
    const e = log.find(([k]) => k === 'banked');
    assert.ok(e, JSON.stringify(log.slice(-3)));
    assert.equal(e[1].id, 'b');
    assert.ok(Math.abs(e[2] - 4 * w.gate.perTap) < 1e-9);
    assert.equal(e[3], 'tap');
  });
  test('gate: lock and slam carry a fighter snapshot taken before the clash clears', () => {
    const { gt, log } = mk({ perKO: 0 });
    const [a] = gt.lit;
    gt.handle(chat('win', String(a + 1)));
    gt.handle(like('win', 10));
    const before = gt.clash.fighters;
    gt.command({ type: 'gate:end' });
    assert.equal(gt.clash.fighters.length, 0, 'the clash is cleared at the bell');
    const lock = log.find(([k]) => k === 'lock');
    const roster = lock[3];
    assert.ok(Array.isArray(roster) && roster !== before && roster !== gt.clash.fighters, 'a separate array');
    assert.ok(roster.some((f) => f.gi === a && f.id === 'win'), 'the winner\'s fighters are in it');
    const slams = log.filter(([k]) => k === 'slam');
    assert.equal(slams.length, 2);
    for (const [, gi, r] of slams) {
      assert.equal(r, roster);
      assert.ok(r.some((f) => f.gi === gi), 'losers burst from the snapshot');
    }
  });
  test('gate: taps and shares during lock/cutscene are banked and land in the next crew', () => {
    const { gt, w } = mk();
    run(gt, w.gate.roundSeconds + 0.1); // lock
    gt.handle(like('b', 10));
    gt.handle(share('b'));
    assert.equal(gt.viewers.get('b').crew, null, 'no joining outside a round');
    run(gt, w.gate.lockSeconds + w.gate.emptyCutsceneSeconds + 0.2); // next round
    const gi = gt.lit[0];
    gt.handle(chat('b', String(gi + 1)));
    assert.ok(Math.abs(gt.chargeOf(gi) - (10 * w.gate.perTap + w.gate.perShare)) < 1e-9);
    assert.deepEqual(gt.viewers.get('b').banked, { free: 0, gift: 0 });
  });
  test('gate: viewers stay bounded by maxViewers; crew members are never pruned', () => {
    const { gt, w } = mk({ maxViewers: 50 });
    gt.handle(chat('c', String(gt.lit[0] + 1))); // crew member, then inactive longest
    run(gt, w.gate.roundSeconds + 0.1); // lock: likes bank, nobody joins
    for (let i = 0; i < 200; i++) gt.handle(like('L' + i, 1));
    assert.ok(gt.viewers.size <= 50, `size ${gt.viewers.size}`);
    assert.ok(gt.viewers.has('c'), 'crew member kept');
    assert.ok(gt.viewers.has('L199'), 'newest viewer kept');
  });
  test('gate: helpers ranked by taps, chat and KOs; names cleaned', () => {
    const { gt, w } = mk();
    w.moderation = { ...(w.moderation || {}), blockedWords: ['badword'], replaceName: 'VIEWER' };
    const a = gt.lit[0];
    gt.handle(chat('quiet', String(a + 1)));
    gt.handle({ type: 'chat', user: { ...u('tap'), name: 'xxbadwordxx' }, text: String(a + 1) });
    gt.handle(like('tap', 50));
    const h = gt.helpers(a);
    assert.equal(h[0].name, 'VIEWER');
    assert.equal(h[0].score, 50 * w.gate.helperWeights.taps);
  });
  test('gate: a streak split into packets gives the same charge and seekers as one packet', () => {
    const A = mk(), B = mk();
    for (const { gt } of [A, B]) gt.handle(chat('g', String(gt.lit[0] + 1)));
    for (let i = 0; i < 10; i++) A.gt.handle(gift('g', 1, 1));
    B.gt.handle(gift('g', 1, 10));
    assert.equal(A.gt.chargeOf(A.gt.lit[0]), B.gt.chargeOf(B.gt.lit[0]));
    const s = (log) => log.filter(([k]) => k === 'gift').reduce((t, e) => t + e[3], 0);
    assert.equal(s(A.log), s(B.log));
  });
  test('gate: delta 0 (streak end) does nothing', () => {
    const { gt, log } = mk();
    gt.handle(gift('g', 100, 0));
    assert.ok(!log.some(([k]) => k === 'gift'));
    assert.equal(gt.viewers.has('g') ? gt.viewers.get('g').coins : 0, 0);
  });
  test('gate: gift soft cap: 8 active free-action viewers beat one 1,000-coin gift; a gift still beats 30 taps', () => {
    const { gt, w } = mk({ chatCooldown: 0, perKO: 0 });
    const [a, b] = gt.lit;
    for (let i = 0; i < 8; i++) { gt.handle(chat('f' + i, String(a + 1))); gt.handle(like('f' + i, 40)); for (let k = 0; k < 5; k++) gt.handle(chat('f' + i, 'go')); }
    gt.handle(chat('whale', String(b + 1)));
    gt.handle(gift('whale', 1000));
    assert.ok(gt.chargeOf(a) > gt.chargeOf(b));
    assert.ok(gt.giftPoints(100) > 30 * w.gate.perTap);
  });
  test('gate: gift outside a crew joins the trailing crew; badge class follows session coins', () => {
    const { gt, log } = mk();
    gt.handle(gift('n', 1000));
    assert.equal(gt.viewers.get('n').crew, Math.min(...gt.lit), 'all tied: trailing is the lowest gate number');
    assert.equal(gt.viewers.get('n').cls, 3);
    assert.ok(log.some(([k, v, , , , up]) => k === 'gift' && v.id === 'n' && up === true));
  });
  test('gate: helper ranking ignores coins', () => {
    const { gt, log } = mk();
    const a = gt.lit[0];
    gt.handle(chat('rich', String(a + 1)));
    gt.handle(chat('tapper', String(a + 1)));
    gt.handle(like('tapper', 1));
    gt.handle(gift('rich', 29999, 3));
    run(gt, 2); // the seekers land and KO fighters
    const seekerKos = log.filter(([n, , killer, , src]) => n === 'ko' && killer === 'rich' && src === 'seeker').length;
    const attackKos = log.filter(([n, , killer, , src]) => n === 'ko' && killer === 'rich' && src === 'attack').length;
    assert.ok(seekerKos > 0, 'the gift seekers KO someone');
    assert.equal(attackKos, 0, 'in 2 s only the seekers land KOs (deterministic)');
    assert.equal(gt.viewers.get('rich').kos, 0, 'seeker KOs do not count as the gifter\'s KOs');
    assert.equal(gt.helpers(a)[0].id, 'tapper');
    gt.command({ type: 'gate:end' });
    assert.equal(gt.last.helpers[0].name, 'tapper');
  });
  test('gate: gifts, taps and shares during lock/cutscene are banked and land in the next crew', () => {
    const { gt, w } = mk();
    run(gt, w.gate.roundSeconds + 0.1); // lock
    gt.handle(gift('b', 100));
    gt.handle(like('b', 10));
    run(gt, w.gate.lockSeconds + w.gate.emptyCutsceneSeconds + 0.2); // next round
    const gi = gt.lit[0];
    gt.handle(chat('b', String(gi + 1)));
    const G = gt.giftPoints(100);
    assert.ok(Math.abs(gt.chargeOf(gi) - (10 * w.gate.perTap + G / (1 + G / w.gate.giftSoftCap))) < 1e-9);
    assert.deepEqual(gt.viewers.get('b').banked, { free: 0, gift: 0 });
  });
  test('gate: giftSoftCap <= 0 means no cap (no NaN)', () => {
    for (const cap of [0, -5]) {
      const { gt } = mk({ giftSoftCap: cap });
      const a = gt.lit[0];
      gt.handle(chat('g', String(a + 1)));
      gt.handle(gift('g', 100));
      const c = gt.chargeOf(a);
      assert.ok(Number.isFinite(c));
      assert.ok(Math.abs(c - gt.giftPoints(100)) < 1e-9);
    }
  });
  test('gate: like counts are finite and bounded (NaN/negative = 0, at most 1000 per event)', () => {
    const { gt, w } = mk();
    const a = gt.lit[0];
    gt.handle(chat('l', String(a + 1)));
    for (const n of [NaN, Infinity, -4, 'x']) gt.handle(like('l', n));
    assert.equal(gt.chargeOf(a), 0);
    gt.handle(like('l', 1e9));
    assert.ok(Math.abs(gt.chargeOf(a) - 1000 * w.gate.perTap) < 1e-9);
  });
  test('gate: gate:light pads from rotation without repeating the current trio', () => {
    const { gt, w } = mk();
    const cur = [...gt.lit];
    gt.command({ type: 'gate:light', gates: [cur[0] + 1, 99, cur[0] + 1] });
    gt.command({ type: 'gate:end' });
    run(gt, w.gate.lockSeconds + w.gate.emptyCutsceneSeconds + 0.2);
    assert.equal(gt.lit[0], cur[0], 'host-chosen gate is honoured');
    assert.equal(new Set(gt.lit).size, 3);
    assert.ok(gt.lit.slice(1).every((i) => !cur.includes(i)), 'padding skips the current trio');
  });
  test('gate: the trio after a host-chosen trio shares no gate with it', () => {
    const { gt, w } = mk();
    gt.command({ type: 'gate:light', gates: [9] });
    gt.command({ type: 'gate:end' });
    run(gt, w.gate.lockSeconds + w.gate.emptyCutsceneSeconds + 0.2);
    const host = [...gt.lit];
    assert.deepEqual(host.slice(0, 1), [8]);
    gt.command({ type: 'gate:end' });
    run(gt, w.gate.lockSeconds + w.gate.emptyCutsceneSeconds + 0.2);
    assert.equal(new Set(gt.lit).size, 3);
    assert.ok(gt.lit.every((i) => !host.includes(i)), 'no gate repeats back to back');
  });
  test('gate: round, end, skip, charge, clear commands', () => {
    const { gt } = mk();
    gt.command({ type: 'gate:charge', gate: gt.lit[1] + 1, value: 80 });
    assert.equal(gt.status().leader, gt.lit[1] + 1);
    gt.command({ type: 'gate:end' }); assert.equal(gt.phase, 'lock');
    gt.command({ type: 'gate:skip' }); assert.equal(gt.phase, 'round');
    gt.handle(chat('c', String(gt.lit[0] + 1)));
    gt.command({ type: 'gate:clear' });
    assert.equal(gt.viewers.get('c').crew, null);
    const r = gt.round; gt.command({ type: 'gate:round' }); assert.equal(gt.round, r + 1);
  });
  test('gate: gate:strength, gate:dial and gate:time', () => {
    const { gt, log } = mk();
    gt.command({ type: 'gate:strength', value: 40 });
    for (const gi of gt.lit) assert.equal(gt.chargeOf(gi), 40);
    gt.command({ type: 'gate:dial', n: 7 });
    assert.deepEqual(gt.nextLit[0], 6);
    gt.command({ type: 'gate:time', text: '  ' + 'x'.repeat(40) });
    assert.equal(gt.timeMsg.length, 32);
    assert.ok(log.some((l) => l[0] === 'timeMsg' && l[1] === gt.timeMsg));
    gt.command({ type: 'gate:time', text: '' });
    assert.equal(gt.timeMsg, gt.g.timeMessage);
  });
  test('gate: status values are finite and shaped for the server', () => {
    const { gt } = mk();
    gt.handle(chat('s', String(gt.lit[2] + 1)));
    const s = gt.status();
    assert.equal(s.mode, 'gate');
    for (const k of ['round', 't', 'leader', 'trailing', 'ascended']) assert.ok(Number.isFinite(s[k]), k);
    assert.equal(s.lit.length, 3);
    for (const l of s.lit) for (const k of ['gate', 'charge', 'fighters', 'kos']) assert.ok(Number.isFinite(l[k]), k);
    assert.equal(s.last, null);
    gt.command({ type: 'gate:end' });
    const s2 = gt.status();
    assert.equal(s2.last.round, 1);
    assert.ok(Array.isArray(s2.last.helpers) && typeof s2.last.dest === 'string');
  });
  test('gate: snapshot mid-round and mid-cutscene loses nobody', () => {
    const A = mk(), B = mk(), C = mk();
    A.gt.handle(chat('m', String(A.gt.lit[1] + 1))); A.gt.handle(like('m', 7)); A.gt.handle(gift('m', 100));
    B.gt.restore(JSON.parse(JSON.stringify(A.gt.serialize())));
    assert.equal(B.gt.viewers.get('m').crew, A.gt.lit[1]);
    assert.equal(B.gt.chargeOf(A.gt.lit[1]), A.gt.chargeOf(A.gt.lit[1]));
    assert.equal(B.gt.t, A.gt.t);
    assert.equal(B.gt.viewers.get('m').act, A.gt.viewers.get('m').act, 'activity counter survives');
    assert.equal(B.gt.viewers.get('m').seq, A.gt.viewers.get('m').seq);
    run(A.gt, A.w.gate.roundSeconds + A.w.gate.lockSeconds + 0.2); // in cutscene
    C.gt.restore(JSON.parse(JSON.stringify(A.gt.serialize())));
    assert.equal(C.gt.phase, 'round');
    assert.equal(C.gt.last.members[0].id, 'm');
    assert.equal(C.gt.viewers.get('m').coins, 100);
  });
  test('gate: snapshot is JSON-safe and keeps pruning order and home gates', () => {
    const A = mk({ maxViewers: 3 }), B = mk({ maxViewers: 3 });
    A.gt.handle(chat('h', String(A.gt.lit[0] + 1)));
    A.gt.handle(like('h', 1));
    const s = A.gt.serialize();
    assert.deepEqual(JSON.parse(JSON.stringify(s)), s, 'no Infinity or Map in the snapshot');
    B.gt.restore(JSON.parse(JSON.stringify(s)));
    assert.equal(B.gt.viewers.get('h').home, A.gt.lit[0]);
    assert.equal(B.gt.crews.get(A.gt.lit[0]).size, 1);
  });
  test('gate: a v1 snapshot restores safely and keeps badge coins', () => {
    const { gt } = mk();
    gt.restore({ pointer: 4, line: [{ id: 'old', name: 'Old', avatar: '', gate: 2, coins: 1000, cls: 3, seq: 1 }], choices: [['old', 2]], banked: [['b', 10]], strength: 50, charter: null });
    assert.equal(gt.phase, 'round');
    assert.equal(gt.viewers.get('old').coins, 1000);
    assert.equal(gt.viewers.get('b').coins, 10);
    assert.equal(gt.lit.length, 3);
    for (const bad of [{}, { line: null, banked: 'x' }, { line: [null, 5, { id: 'z' }], banked: [null, ['q']] }, null, 7]) {
      const t = mk().gt;
      t.restore(bad);
      assert.equal(t.phase, 'round');
      assert.equal(t.lit.length, 3);
    }
  });
  test('gate: non-finite gifts never reach charge, seekers or coins', () => {
    const { gt } = mk();
    const a = gt.lit[0];
    gt.handle(chat('i', String(a + 1)));
    gt.handle({ type: 'gift', user: u('i'), gift: { id: 'x', name: 'G', coins: 100 }, delta: Infinity, total: 1 });
    gt.handle({ type: 'gift', user: u('i'), gift: { id: 'x', name: 'G', coins: Infinity }, delta: 1, total: 1 });
    gt.handle({ type: 'gift', user: u('i'), gift: { id: 'x', name: 'G', coins: 1e200 }, delta: 1e200, total: 1 });
    assert.equal(gt.chargeOf(a), 0);
    assert.equal(gt.viewers.get('i').coins, 0);
    gt.handle({ type: 'gift', user: u('i'), gift: { id: 'x', name: 'G', coins: -5 }, delta: 1, total: 1 });
    gt.handle({ type: 'gift', user: u('i'), gift: { id: 'x', name: 'G', coins: NaN }, delta: 1, total: 1 });
    assert.equal(gt.viewers.get('i').coins, 0);
    assert.equal(gt.chargeOf(a), 0);
  });
  test('gate: a gift during a sync minute adds syncMul times the points', () => {
    const A = mk(), B = mk();
    for (const t of [A, B]) t.gt.handle(chat('y', String(t.gt.lit[0] + 1)));
    B.gt.sync = '11:11';
    A.gt.handle(gift('y', 100, 3));
    B.gt.handle(gift('y', 100, 3));
    const a = A.gt.pool.get(A.gt.lit[0]).gift, b = B.gt.pool.get(B.gt.lit[0]).gift;
    assert.ok(a > 0);
    assert.ok(Math.abs(b - a * A.w.gate.syncMul) < 1e-9);
  });
  test('gate: a gift event with gift: {} is harmless', () => {
    const { gt } = mk();
    const a = gt.lit[0];
    gt.handle(chat('e', String(a + 1)));
    gt.handle({ type: 'gift', user: u('e'), gift: {}, delta: 1, total: 1 });
    gt.handle({ type: 'gift', user: u('e'), delta: 1, total: 1 });
    assert.ok(Number.isFinite(gt.chargeOf(a)));
    assert.equal(gt.chargeOf(a), 0);
    assert.equal(gt.viewers.get('e').coins, 0);
  });
  test('gate: attack KOs charge the free pool, seeker KOs the gift pool', () => {
    const { gt, w } = mk();
    const a = gt.lit[0];
    gt.handle(chat('k', String(a + 1)));
    gt.onKo(a, 'k', null, 'attack');
    assert.equal(gt.pool.get(a).free, w.gate.perKO);
    gt.onKo(a, 'k', null, 'seeker');
    assert.equal(gt.pool.get(a).gift, w.gate.perKO);
    assert.equal(gt.viewers.get('k').kos, 1, 'only the attack KO counts for the helper ranking');
  });
  test('gate: a warden KO adds no charge; KOs in lock add nothing; a KO emits ko', () => {
    const { gt, w, log } = mk();
    const a = gt.lit[0];
    gt.handle(chat('k', String(a + 1)));
    gt.onKo(a, null, 'k', 'attack');
    assert.equal(gt.chargeOf(a), 0, 'warden kill: no charge');
    gt.onKo(a, 'k', null, 'attack');
    assert.ok(log.some(([n, gi, killer, victim, src]) => n === 'ko' && gi === a && killer === 'k' && victim === null && src === 'attack'));
    gt.command({ type: 'gate:end' });
    const before = gt.viewers.get('k').kos;
    const n = log.length;
    gt.onKo(a, 'k', null, 'seeker');
    assert.equal(gt.viewers.get('k').kos, before, 'lock freezes the standings');
    assert.equal(log.length, n, 'nothing emitted in lock');
    assert.equal(gt.pool.get(a).gift, 0);
    assert.equal(gt.pool.get(a).free, w.gate.perKO);
  });
  test('gate: KO charge lands on the reported gate even after a crew switch or prune', () => {
    const { gt, w } = mk();
    const [a, b] = gt.lit;
    gt.handle(chat('k', String(a + 1)));
    gt.handle(chat('k', String(b + 1))); // switched crews after the shot
    gt.onKo(a, 'k', null, 'attack');
    assert.equal(gt.pool.get(a).free, w.gate.perKO);
    assert.equal(gt.pool.get(b).free, 0);
    assert.equal(gt.viewers.get('k').kos, 1);
    gt.onKo(a, 'gone', null, 'attack'); // viewer no longer remembered
    assert.equal(gt.pool.get(a).free, 2 * w.gate.perKO);
    assert.equal(gt.viewers.has('gone'), false);
  });
  test('gate: seeker KO charge goes through the gift soft cap', () => {
    const { gt, w } = mk({ perKO: 50 });
    const a = gt.lit[0];
    for (let i = 0; i < 10; i++) gt.onKo(a, 'k', null, 'seeker');
    const G = 10 * w.gate.perKO;
    assert.ok(Math.abs(gt.chargeOf(a) - G / (1 + G / w.gate.giftSoftCap)) < 1e-9);
  });
  test('gate: the fight runs in a round and its KOs charge the gates', () => {
    const { gt, w, log } = mk();
    const a = gt.lit[0];
    gt.handle(chat('f', String(a + 1)));
    run(gt, 20);
    assert.ok(log.some(([n]) => n === 'attack'), 'fighters attack');
    const mine = log.filter(([n, , killer]) => n === 'ko' && killer === 'f');
    assert.equal(gt.viewers.get('f').kos, mine.length);
    if (mine.length) assert.ok(gt.chargeOf(a) >= mine.length * w.gate.perKO - 1e-9);
    gt.handle(gift('f', 10000, 5)); // 48 seekers of 15: every enemy takes more than its hp
    run(gt, 3);
    assert.ok(log.some(([n, , killer, , src]) => n === 'ko' && killer === 'f' && src === 'seeker'), 'gift seekers KO');
  });
  test('gate: same event sequence gives the same winner (fight included)', () => {
    const play = () => { const { gt, w } = mk(); const [a, b, c] = gt.lit; gt.handle(chat('x', String(a + 1))); gt.handle(gift('x', 1000)); gt.handle(chat('y', String(b + 1))); gt.handle(like('y', 200)); gt.handle(share('z')); run(gt, w.gate.roundSeconds + 0.1); return gt.last.gate; };
    assert.equal(play(), play());
  });
  test('gate: empty room for 20 rounds stays sane', () => {
    const { gt, w } = mk();
    for (let r = 0; r < 20; r++) run(gt, w.gate.roundSeconds + w.gate.lockSeconds + w.gate.emptyCutsceneSeconds + 0.2);
    const s = gt.status();
    assert.ok(gt.round >= 20 && gt.last.empty);
    assert.equal(gt.clash.fighters.length, 3 * w.gate.minFighters);
    assert.ok(s.lit.every((l) => Number.isFinite(l.charge)));
  });
  test('gate: fight sim cost stays small with full crews', () => {
    const { gt } = mk();
    for (const gi of gt.lit) for (let i = 0; i < 40; i++) gt.handle(chat(`c${gi}_${i}`, String(gi + 1)));
    for (let i = 0; i < 30; i++) gt.handle(gift('c' + gt.lit[0] + '_0', 1000));
    const t0 = performance.now();
    for (let i = 0; i < 1800; i++) gt.update(1 / 60);
    const ms = (performance.now() - t0) / 1800;
    console.log(`      gate update avg ${ms.toFixed(3)} ms`);
    assert.ok(ms < 1, 'rules + sim under 1 ms per frame');
  });
  test('gate: clash soak keeps projectiles <= maxActive and particles <= fx.max', () => {
    // the page's adapter (main.js): attacks become bolts and seekers, hits and KOs burst into particles
    const w = clone(DEFAULT_WEIGHTS);
    const fxs = new FX();
    const proj = new Projectiles();
    proj.maxActive = Math.max(50, Number(w.seekers.maxActive) || 700);
    const pos = new Map();
    let gt = null;
    const adapter = {
      targetInfo: (key) => {
        const f = pos.get(key);
        return f ? { x: f.x, y: f.y, r: 16, alive: true } : { x: 0, y: 0, r: 16, alive: false };
      },
      retarget: () => null,
      onProjectileHit: (o) => fxs.burst(o.x, o.y, o.color, 6, 170, 3, 0.3),
    };
    let peakP = 0, peakF = 0, spawned = 0;
    gt = new GateTerminal({
      weights: () => w,
      now: () => new Date(2026, 11, 19, 15, 0, 0),
      on: {
        attack: (a) => {
          spawned++;
          if (a.source === 'seeker') proj.seeker(a.fx, a.fy, -Math.PI / 2, a.toKey, a.dmg, null, '#ffffff', { delay: 0, launch: 260, speed: 900, turn: 7, ignition: 0.12 });
          else proj.bolt(a.fx, a.fy, a.tx, a.ty, a.toKey, a.dmg, null, '#ffffff', 900);
        },
        ko: () => {
          for (let k = 0; k < 4; k++) fxs.explosion(360, 600, '#ffffff', 0.6);
        },
      },
    });
    for (const gi of gt.lit) for (let i = 0; i < 40; i++) gt.handle(chat(`s${gi}_${i}`, String(gi + 1)));
    for (let s = 0; s < 60 * 20; s++) {
      if (s % 20 === 0) for (const gi of gt.lit) gt.handle(gift(`s${gi}_0`, 29999, 3)); // 48 seekers per crew every 1/3 s
      gt.update(1 / 60);
      pos.clear();
      for (const f of gt.clash.fighters) pos.set(f.key, f);
      proj.update(1 / 60, adapter, fxs, true);
      fxs.update(1 / 60);
      peakP = Math.max(peakP, proj.list.length);
      peakF = Math.max(peakF, fxs.p.length);
      assert.ok(proj.list.length <= proj.maxActive, `projectiles ${proj.list.length} > ${proj.maxActive}`);
      assert.ok(fxs.p.length <= fxs.max, `particles ${fxs.p.length} > ${fxs.max}`);
    }
    console.log(`      soak: ${spawned} attacks, peak projectiles ${peakP}/${proj.maxActive}, peak particles ${peakF}/${fxs.max}`);
    assert.ok(spawned > proj.maxActive, 'the soak asks for more attacks than the pool holds');
  });

  const { Clash } = await import('../public/js/gate/clash.js');
  const mkClash = () => { const w = clone(DEFAULT_WEIGHTS); const kos = []; const atk = []; const c = new Clash({ weights: () => w, onKo: (...a) => kos.push(a), onAttack: (a) => atk.push(a) }); return { c, w, kos, atk }; };
  const step = (c, s) => { for (let i = 0; i < s * 20; i++) c.update(0.05); };
  test('clash: wardens fill each lit gate; joiners replace wardens; extras go to reserve', () => {
    const { c, w } = mkClash();
    c.setLit([0, 4, 8]);
    assert.equal(c.fighters.filter((f) => f.gi === 4).length, w.gate.minFighters);
    c.add(4, { id: 'a', name: 'A', avatar: '', cls: 0 });
    assert.equal(c.fighters.filter((f) => f.gi === 4 && f.warden).length, w.gate.minFighters - 1);
    for (let i = 0; i < 20; i++) c.add(4, { id: 'm' + i, name: 'M', avatar: '', cls: 0 });
    assert.equal(c.fighters.filter((f) => f.gi === 4).length, w.gate.maxFightersPerCrew);
    assert.ok(c.reserve.get(4).length > 0);
  });
  test('clash: same inputs give the same KOs (deterministic)', () => {
    const run1 = () => { const { c, kos } = mkClash(); c.setLit([1, 2, 3]); c.add(1, { id: 'x', name: 'X', avatar: '', cls: 0 }); c.volley(1, 'x', 12, 6); step(c, 20); return JSON.stringify(kos); };
    assert.equal(run1(), run1());
    assert.ok(JSON.parse(run1()).length > 0);
  });
  test('clash: a huge volley is bounded and keeps its total damage', () => {
    const { c, w, atk } = mkClash();
    c.setLit([1, 2, 3]);
    c.volley(1, 'x', 99 * 24, w.gate.seekerDamage);
    const mine = atk.filter((a) => a.source === 'seeker');
    assert.ok(mine.length <= w.gate.maxVolley);
    assert.ok(Math.abs(mine.reduce((s, a) => s + a.dmg, 0) - 99 * 24 * w.gate.seekerDamage) < 1e-6);
  });
  test('clash: KOs report the killer gate and source; seeker KOs are tagged seeker', () => {
    const { c, kos } = mkClash();
    c.setLit([5, 6, 7]);
    c.volley(5, 'g', 24, 100);
    step(c, 3);
    assert.ok(kos.some(([gi, , , src]) => gi === 5 && src === 'seeker'));
  });
  test('clash: no readable fighter sits in the button column', () => {
    const { c } = mkClash();
    c.setLit([0, 1, 2]);
    for (let i = 0; i < 12; i++) c.add(1, { id: 'r' + i, name: 'R', avatar: '', cls: 0 });
    step(c, 5);
    assert.ok(c.fighters.every((f) => !(f.y >= 640 && f.x >= 632)));
  });
  const mem = (id) => ({ id, name: id.toUpperCase(), avatar: '', cls: 0 });
  const seekerHits = (c) => { const box = { dmg: 0 }; const hit = c.hit.bind(c); c.hit = (f, d, gi, k, src) => { if (src === 'seeker') box.dmg += d; return hit(f, d, gi, k, src); }; return box; };
  test('clash: held seeker damage from several gifters is all applied, none dropped', () => {
    const { c, w, kos } = mkClash();
    w.gate.minFighters = 0;
    c.setLit([1, 2]);
    c.volley(1, 'p', 10, 6); // gate 2 is empty: 60 held for p
    c.volley(1, 'q', 10, 6); // and 60 for q
    assert.equal(c.held.get(2).reduce((s, h) => s + h.dmg, 0), 120);
    const box = seekerHits(c);
    c.add(2, mem('x')); // one fighter: p's 60 KOs it, q's 60 waits for the respawn
    c.update(0.05);
    assert.equal(box.dmg, 60);
    assert.equal(c.held.get(2).reduce((s, h) => s + h.dmg, 0), 60, 'the rest stays held');
    step(c, w.gate.respawnSeconds + 0.2);
    assert.equal(box.dmg, 120, 'total applied equals total held');
    assert.deepEqual(kos.filter((k) => k[3] === 'seeker').map((k) => k[1]), ['p', 'q']);
  });
  test('clash: held entries go to the next living fighter after a KO', () => {
    const { c, w, kos } = mkClash();
    w.gate.minFighters = 0;
    c.setLit([1, 2]);
    c.volley(1, 'p', 10, 6);
    c.volley(1, 'q', 10, 6);
    const box = seekerHits(c);
    c.add(2, mem('x'));
    c.add(2, mem('y'));
    c.update(0.05);
    assert.equal(box.dmg, 120);
    assert.deepEqual(kos.map((k) => [k[1], k[2]]), [['p', 'x'], ['q', 'y']]);
  });
  test('clash: alternating gifters into an empty gate keep the held list small', () => {
    const { c, w } = mkClash();
    w.gate.minFighters = 0;
    c.setLit([1, 2, 3]);
    for (let i = 0; i < 500; i++) c.volley(1, i % 2 ? 'p' : 'q', 1, 6);
    const list = c.held.get(2);
    assert.ok(list.length <= 2, `held list has ${list.length} entries`);
    assert.equal(list.reduce((s, h) => s + h.dmg, 0), 500 * 6);
  });
  test('clash: a reserve member promoted into a KO\'d slot fights before rotating out', () => {
    const { c, w } = mkClash();
    w.gate.minFighters = 1;
    w.gate.maxFightersPerCrew = 1;
    w.gate.fighterDamage = 0;
    c.setLit([1, 2]);
    for (const id of ['a', 'b', 'c']) c.add(1, mem(id)); // a fights, b and c wait
    const slot = () => c.fighters.find((f) => f.gi === 1);
    c.hit(slot(), 1000, 2, null, 'attack');
    c.remove('a'); // b takes the dead slot without having died there
    assert.equal(slot().id, 'b');
    step(c, w.gate.respawnSeconds + 0.2);
    assert.equal(slot().id, 'b', 'b gets its turn');
    assert.deepEqual(c.reserve.get(1).map((m) => m.id), ['c']);
    c.hit(slot(), 1000, 2, null, 'attack'); // b dies in its slot: now it rotates
    step(c, w.gate.respawnSeconds + 0.2);
    assert.equal(slot().id, 'c');
    assert.deepEqual(c.reserve.get(1).map((m) => m.id), ['b']);
  });
  test('clash: a warden attack KO reports killer null; a seeker KO reports the gifter', () => {
    const { c, kos } = mkClash();
    c.setLit([1, 2]);
    step(c, 30);
    const atk = kos.filter((k) => k[3] === 'attack');
    assert.ok(atk.length > 0, 'wardens fight');
    assert.ok(atk.every(([, killer, victim]) => killer === null && victim === null));
    kos.length = 0;
    c.volley(1, 'gifter', 24, 100); // the gifter has no fighter on screen
    step(c, 2);
    const sk = kos.filter((k) => k[3] === 'seeker');
    assert.ok(sk.length > 0);
    assert.ok(sk.every(([gi, killer]) => gi === 1 && killer === 'gifter'));
  });
  test('clash: remove(): reserve head takes the slot, else a warden below minFighters, else gone', () => {
    const { c, w } = mkClash();
    w.gate.minFighters = 1;
    w.gate.maxFightersPerCrew = 2;
    c.setLit([1, 2]);
    for (const id of ['a', 'b', 'c']) c.add(1, mem(id)); // a, b fight; c waits
    const crew = () => c.fighters.filter((f) => f.gi === 1);
    const slotA = crew().find((f) => f.id === 'a').slot;
    c.remove('a');
    assert.equal(crew().find((f) => f.slot === slotA).id, 'c', 'reserve head takes the slot');
    assert.equal(c.reserve.get(1).length, 0);
    c.remove('c'); // 2 fighters, min 1: the slot goes
    assert.equal(crew().length, 1);
    c.remove('b'); // last fighter, below min: becomes a warden
    assert.equal(crew().length, 1);
    assert.ok(crew()[0].warden && crew()[0].id === null);
    assert.equal(c.count(1).members, 0);
  });
  test('gate: commands for Ascension Classic are ignored', () => {
    const { gt } = mk();
    const before = JSON.stringify(gt.status());
    for (const type of ['classic:depart', 'classic:dial', 'classic:time', 'classic:strength', 'classic:clear']) gt.command({ type, gate: 3, value: 0, text: 'X' });
    assert.equal(JSON.stringify(gt.status()), before);
  });
}

console.log('chat bot wording');
{
  const { buildGateMessages } = await import('../src/chatbot.js');
  const w = clone(DEFAULT_WEIGHTS);
  const long = w.gate.gates.reduce((a, g) => (g.name.length > a.name.length ? g : a));
  const s = { mode: 'gate', phase: 'cutscene', round: 12, t: 9, lit: [{ gate: 3, dest: long.name, era: long.era, charge: 40, fighters: 9, kos: 3 }, { gate: 7, dest: 'X', era: 'Y', charge: 20, fighters: 2, kos: 0 }, { gate: 11, dest: 'Z', era: 'W', charge: 5, fighters: 0, kos: 0 }], leader: 3, trailing: 11, sync: '', timeMsg: 'TIME TO MANIFEST', last: { round: 11, gate: 3, dest: long.name, era: long.era, fighters: 9, helpers: ['averyveryverylongname1', 'averyveryverylongname2', 'averyveryverylongname3'] }, ascended: 40 };
  test('chat bot: gate lines are short, gift is mentioned once, no banned words', () => {
    for (const phase of ['round', 'lock', 'cutscene']) {
      const msgs = buildGateMessages({ ...s, phase }, w);
      assert.ok(msgs.length > 0);
      for (const m of msgs) {
        assert.ok(m.text.length <= 150, m.text);
        assert.ok(!/\b(bet|jackpot|raffle|lottery|ticket|payment|donate)\b/i.test(m.text), m.text);
        assert.ok(!/gift[^.]*\bto win\b/i.test(m.text), m.text);
      }
      assert.equal(msgs.filter((m) => /gift|coin/i.test(m.text)).length, 1, 'exactly one gift line');
    }
    // helper names with a banned word are never posted; "bet" only as a separate token
    const bad = { ...s, phase: 'lock', round: 11, last: { ...s.last, helpers: ['JackpotJoe', 'Bettina', 'Free Bet', 'alphabet', 'TicketKing', 'bet_king', 'xRAFFLEx', 'lotteryfan', 'PaymentPal', 'donatello'] } };
    const res = buildGateMessages(bad, w).find((m) => m.prio === 3);
    assert.ok(res && res.text.includes('Top helpers: Bettina, alphabet.'), JSON.stringify(res));
    assert.ok(!/jackpot|raffle|lottery|ticket|payment|donat|(^|[^a-z])bet([^a-z]|$)/i.test(res.text), res.text);
    // the new round lines (interface of Task 9)
    const cut = buildGateMessages(s, w);
    const win = cut.find((m) => m.prio === 3);
    assert.ok(win && win.text.startsWith(`Round 11: Gate 3 (${long.name.toUpperCase()}) wins`), JSON.stringify(cut));
    const rnd = buildGateMessages({ ...s, phase: 'round', last: { ...s.last, round: 5 } }, w);
    assert.ok(!rnd.some((m) => m.prio === 3), 'an old result is not announced again');
    const rnd60 = buildGateMessages({ ...s, phase: 'round', t: 60, last: { ...s.last, round: 5 } }, w);
    const lit = rnd60.find((m) => m.prio === 2);
    assert.ok(lit && lit.text.startsWith('Gates 3, 7 and 11 are lit (60s left).'), JSON.stringify(rnd60));
    assert.ok(!rnd.some((m) => / $/.test(m.text)));
  });
  test('chat bot: the lit line only while more than 20 s are left', () => {
    const at = (t) => buildGateMessages({ ...s, phase: 'round', t, last: { ...s.last, round: 5 } }, w).some((m) => m.prio === 2);
    assert.equal(at(21), true);
    assert.equal(at(20), false);
    assert.equal(at(1), false);
  });
  test('chat bot: the result line from the lock until 30 s into the next round', () => {
    const R = w.gate.roundSeconds;
    const has = (st) => buildGateMessages({ ...s, ...st }, w).some((m) => m.prio === 3);
    assert.equal(has({ phase: 'round', round: 11, t: 2 }), false, 'its own round still running');
    assert.equal(has({ phase: 'lock', round: 11, t: 3 }), true);
    assert.equal(has({ phase: 'cutscene', round: 11, t: 9 }), true);
    assert.equal(has({ phase: 'round', round: 12, t: R }), true);
    assert.equal(has({ phase: 'round', round: 12, t: R - 30 }), true);
    assert.equal(has({ phase: 'round', round: 12, t: R - 31 }), false);
    assert.equal(has({ phase: 'round', round: 13, t: R }), false);
  });
  await (async () => {
    // the round line's countdown must not make it a new message every 45 s
    const { ChatBot } = await import('../src/chatbot.js');
    const bot = new ChatBot({ env: {} });
    const posted = [];
    bot.conn = { sendMessage: async (t) => posted.push(t) };
    const at = (t) => ({ ...s, phase: 'round', t, last: { ...s.last, round: 5 } });
    const first = bot.pick(at(60), w);
    assert.equal(first.prio, 2, JSON.stringify(first));
    await bot.send(first.text, first.key);
    const again = bot.pick(at(30), w);
    assert.equal(posted.length, 1);
    assert.notEqual(buildGateMessages(at(30), w).find((m) => m.prio === 2).text, first.text, 'the texts differ only by the countdown');
    test('chat bot: a round line with a new countdown counts as a repeat; prio 1 lines get a turn', () => {
      assert.equal(again.prio, 1, JSON.stringify(again));
      assert.ok(!again.text.startsWith('Gates '), again.text);
    });
    const other = bot.pick({ ...at(50), lit: s.lit.map((l) => ({ ...l, gate: l.gate + 1 })) }, w);
    test('chat bot: a new set of lit gates is a new round line', () => assert.equal(other.prio, 2, JSON.stringify(other)));
    await bot.stop();
  })();
}

// ------------------------------------------------------ owner commands (gate)
console.log('\nowner commands');
{
  const { gateOwnerCommand } = await import('../src/gateCommands.js');
  const p = (line) => {
    const [cmd, ...rest] = line.trim().split(/\s+/);
    return gateOwnerCommand(cmd.toLowerCase(), rest);
  };
  test('owner: !strength needs a finite value >= 0, else it is ignored', () => {
    for (const bad of ['strength', 'strength max', 'strength -5', 'strength Infinity', 'strength NaN', 'strength 1e400']) assert.equal(p(bad), null, bad);
    assert.deepEqual(p('strength 80'), { type: 'gate:strength', value: 80 });
    assert.deepEqual(p('strength 0'), { type: 'gate:strength', value: 0 });
    assert.deepEqual(p('strength 12.5'), { type: 'gate:strength', value: 12.5 });
  });
  test('owner: !charge needs a gate 1-13 and a finite value >= 0', () => {
    for (const bad of ['charge', 'charge 7', 'charge 7 x', 'charge 7 -1', 'charge 14 80', 'charge 0 80', 'charge 2.5 80', 'charge x 80']) assert.equal(p(bad), null, bad);
    assert.deepEqual(p('charge 7 80'), { type: 'gate:charge', gate: 7, value: 80 });
    assert.deepEqual(p('charge 13 0'), { type: 'gate:charge', gate: 13, value: 0 });
  });
  test('owner: !light takes up to 3 distinct gates 1-13; nothing valid is ignored', () => {
    assert.deepEqual(p('light 3 7 11'), { type: 'gate:light', gates: [3, 7, 11] });
    assert.deepEqual(p('light 3 3 99 x 7'), { type: 'gate:light', gates: [3, 7] });
    assert.deepEqual(p('light 3,7'), { type: 'gate:light', gates: [3, 7] });
    assert.deepEqual(p('light 1 2 3 4'), { type: 'gate:light', gates: [1, 2, 3] });
    for (const bad of ['light', 'light x', 'light 0 14 -1']) assert.equal(p(bad), null, bad);
  });
  test('owner: other gate commands parse; arena commands are not gate commands', () => {
    assert.deepEqual(p('round'), { type: 'gate:round' });
    assert.deepEqual(p('end'), { type: 'gate:end' });
    assert.deepEqual(p('depart'), { type: 'gate:end' });
    assert.deepEqual(p('skip'), { type: 'gate:skip' });
    assert.deepEqual(p('dial 7'), { type: 'gate:dial', n: 7 });
    assert.deepEqual(p('time THE GREAT RESTORATION'), { type: 'gate:time', text: 'THE GREAT RESTORATION' });
    for (const other of ['boss', 'gate b', 'hh', 'set a 1']) assert.equal(p(other), undefined, other);
  });
}

// ------------------------------------------------------ ascension classic rules (the old portal)
console.log('gate classic');
{
  const { GateTerminal, classFor, tierFor, syncLabel } = await import('../public/js/gate-classic/rules.js');
  const mk = (over = {}) => {
    const w = deepMerge(clone(DEFAULT_WEIGHTS), { gateClassic: over });
    const log = [];
    const on = new Proxy({}, { get: (_t, k) => (...a) => log.push([k, ...a]) });
    let now = new Date(2026, 11, 19, 15, 0, 0);
    const gt = new GateTerminal({ weights: () => w, now: () => now, on });
    return { gt, w, log, setNow: (d) => (now = d) };
  };
  const u = (id) => ({ id, uid: id, name: id, avatar: '' });
  const gift = (id, coins, delta = 1) => ({ type: 'gift', user: u(id), gift: { id: 'x', name: 'G', coins, streakable: delta > 1 }, delta, total: delta });
  const chat = (id, text) => ({ type: 'chat', user: u(id), text });
  const run = (gt, secs) => {
    for (let i = 0; i < secs * 20; i++) gt.update(0.05);
  };

  test('classic: chat picks by number, "gate N" and destination word; junk is ignored', () => {
    const { gt } = mk();
    assert.equal(gt.parseChoice('7'), 6);
    assert.equal(gt.parseChoice('gate 13'), 12);
    assert.equal(gt.parseChoice('#2'), 1);
    assert.equal(gt.parseChoice('take me to orion please'), 9);
    assert.equal(gt.parseChoice('14'), -1);
    assert.equal(gt.parseChoice('0'), -1);
    assert.equal(gt.parseChoice('hello'), -1);
  });
  test('classic: class follows coin thresholds and gifts upgrade one ticket', () => {
    const { gt, w, log } = mk();
    assert.equal(classFor(1, w.gateClassic), 0);
    assert.equal(classFor(99, w.gateClassic), 1);
    assert.equal(classFor(100, w.gateClassic), 2);
    assert.equal(classFor(29999, w.gateClassic), 4);
    gt.handle(chat('kat', '5'));
    gt.handle(gift('kat', 1, 5));
    gt.handle(gift('kat', 1, 6)); // streak continues: 11 coins
    assert.equal(gt.line.length, 1, 'one ticket per viewer');
    assert.equal(gt.line[0].gate, 4);
    assert.equal(gt.line[0].coins, 11);
    assert.equal(gt.line[0].cls, 1);
    assert.ok(log.some((l) => l[0] === 'ticket' && l[2] === true), 'upgrade announced');
    gt.handle({ ...gift('kat', 1, 0), delta: 0 });
    assert.equal(gt.line[0].coins, 11, 'streak end adds nothing');
  });
  test('classic: changing gate in chat moves an existing ticket', () => {
    const { gt } = mk();
    gt.handle(gift('z', 1));
    gt.handle(chat('z', '9'));
    assert.equal(gt.line[0].gate, 8);
  });
  test('classic: archangel boards first, departure takes only that gate, capacity by tier', () => {
    const { gt, w } = mk({ firstDepart: 1 });
    for (let i = 0; i < 6; i++) {
      gt.handle(chat('p' + i, '2'));
      gt.handle(gift('p' + i, 1));
    }
    gt.handle(chat('angel', '4'));
    gt.handle(gift('angel', 1000));
    assert.equal(gt.nextGate(), 3, 'archangel gate departs next');
    gt.strength = 0; // FLICKER: 3 seats
    gt.update(0); // settle tier
    run(gt, 1 + w.gateClassic.dialSeconds + 0.2);
    assert.equal(gt.phase, 'open');
    assert.equal(gt.departing.gate, 3);
    assert.deepEqual(gt.departing.passengers.map((p) => p.id), ['angel']);
    run(gt, w.gateClassic.openSeconds + w.gateClassic.closeSeconds + 0.2);
    assert.equal(gt.phase, 'boarding');
    assert.equal(gt.arrivals[0].name, 'angel');
    // next: gate 2 (pointer moved past 4, wraps to the first gate with passengers)
    assert.equal(gt.nextGate(), 1);
    gt.command({ type: 'classic:depart' });
    gt.strength = 0;
    run(gt, w.gateClassic.dialSeconds + 0.2);
    assert.equal(gt.departing.passengers.length, w.gateClassic.capacity[0], 'seats limited by strength tier');
    assert.equal(gt.line.length, 6 - w.gateClassic.capacity[0], 'the rest keep their place');
  });
  test('classic: ark commander charters the gate at full strength, unlimited seats', () => {
    const { gt, w, log } = mk({ capacity: [3, 3, 3, 3, 3] });
    for (let i = 0; i < 20; i++) {
      gt.handle(chat('q' + i, '11'));
      gt.handle(gift('q' + i, 1));
    }
    gt.handle(chat('whale', '11'));
    gt.handle(gift('whale', 29999));
    assert.equal(gt.charter, 10);
    assert.equal(Math.round(gt.strength), 100);
    assert.ok(gt.t <= w.gateClassic.charterSeconds);
    assert.ok(log.some((l) => l[0] === 'charter'));
    run(gt, w.gateClassic.charterSeconds + w.gateClassic.dialSeconds + 0.3);
    assert.equal(gt.departing.passengers.length, 21, 'charter takes everyone at that gate, past the 3-seat cap');
    assert.equal(gt.departing.passengers[0].id, 'whale');
    assert.equal(gt.status().charter, 11);
  });
  test('classic: a second ark commander queues, then charters after the first leaves', () => {
    const { gt, w, log } = mk();
    gt.handle(chat('w1', '3'));
    gt.handle(gift('w1', 29999));
    gt.handle(chat('w2', '8'));
    gt.handle(gift('w2', 29999));
    assert.equal(gt.charter, 2);
    assert.ok(log.some((l) => l[0] === 'charter' && l[1].id === 'w2' && l[2] === true), 'queued charter announced as queued');
    run(gt, w.gateClassic.charterSeconds + w.gateClassic.dialSeconds + w.gateClassic.openSeconds + 0.3);
    assert.equal(gt.phase, 'close');
    assert.equal(gt.charter, 7, 'queued charter takes over');
    run(gt, w.gateClassic.closeSeconds + 0.2);
    assert.ok(gt.t <= w.gateClassic.charterSeconds + 0.01, 'and departs soon');
  });
  test('classic: a charter bought while its gate is open (and full) survives the close', () => {
    const { gt, w } = mk({ firstDepart: 1, capacity: [1, 1, 1, 1, 1] });
    gt.handle(chat('a', '3'));
    gt.handle(gift('a', 1));
    run(gt, 1 + w.gateClassic.dialSeconds + 0.2);
    assert.equal(gt.phase, 'open');
    gt.handle(chat('whale', '3'));
    gt.handle(gift('whale', 29999));
    assert.ok(!gt.departing.passengers.some((p) => p.id === 'whale'), 'no seat left');
    assert.equal(gt.charter, 2);
    run(gt, w.gateClassic.openSeconds + w.gateClassic.closeSeconds + 0.3);
    assert.equal(gt.phase, 'boarding');
    assert.equal(gt.charter, 2, 'charter kept');
    assert.ok(gt.t <= w.gateClassic.charterSeconds + 0.01);
    run(gt, w.gateClassic.charterSeconds + w.gateClassic.dialSeconds + 0.2);
    assert.equal(gt.departing.gate, 2);
    assert.ok(gt.departing.passengers.some((p) => p.id === 'whale'));
  });
  test('classic: host !dial is a priority dial, not reported as an ark charter', () => {
    const { gt } = mk();
    gt.command({ type: 'classic:dial', n: 5 });
    assert.equal(gt.nextGate(), 4);
    assert.equal(gt.status().charter, null);
    assert.equal(gt.status().priority, 5);
  });
  test('classic: loose keyword chat keeps a held seat; exact picks move it and the charter follows', () => {
    const { gt } = mk();
    gt.handle(chat('w', '11'));
    gt.handle(gift('w', 29999));
    gt.handle(chat('w', 'omg this is heaven'));
    assert.equal(gt.line[0].gate, 10, 'sentence with a gate word does not move the seat');
    assert.equal(gt.charter, 10);
    gt.handle(chat('w', 'moon'));
    assert.equal(gt.line[0].gate, gt.parseChoice('moon'));
    assert.equal(gt.charter, gt.line[0].gate, 'charter follows its holder');
    gt.handle(chat('w', '2'));
    assert.equal(gt.charter, 1);
  });
  test('classic: strength is sublinear, capped, drains, and likes add a little', () => {
    const { gt, w } = mk();
    gt.handle(gift('a', 1));
    const one = gt.strength;
    gt.strength = 0;
    gt.handle(gift('b', 100));
    assert.ok(gt.strength < one * 100 && gt.strength > one, 'sublinear');
    gt.handle(gift('c', 100000));
    assert.equal(gt.strength, 100, 'capped');
    run(gt, 10);
    assert.ok(Math.abs(gt.strength - (100 - 10 * w.gateClassic.decayPerSec)) < 0.01, 'drains');
    gt.strength = 0;
    gt.handle({ type: 'like', user: u('l'), count: 100 });
    assert.ok(Math.abs(gt.strength - 100 * w.gateClassic.perLike) < 1e-9);
    assert.equal(tierFor(96, w.gateClassic), 4);
  });
  test('classic: sync minutes on a 12-hour clock double gift charge', () => {
    const { gt, w, setNow } = mk();
    assert.equal(syncLabel(new Date(2026, 0, 1, 23, 11), w.gateClassic), '11:11');
    assert.equal(syncLabel(new Date(2026, 0, 1, 14, 22), w.gateClassic), '2:22');
    assert.equal(syncLabel(new Date(2026, 0, 1, 14, 23), w.gateClassic), '');
    setNow(new Date(2026, 0, 1, 11, 11, 30));
    gt.update(0.05);
    assert.equal(gt.sync, '11:11');
    gt.handle(gift('s', 1));
    assert.ok(Math.abs(gt.strength - gt.giftPoints(1) * w.gateClassic.syncMul) < 1e-9);
  });
  test('classic: a pass bought while a gate is open boards it if seats are left; no-pick passes default to it', () => {
    const { gt, w, log } = mk({ firstDepart: 1 });
    gt.handle(chat('a', '6'));
    gt.handle(gift('a', 1));
    gt.strength = 0; // 3 seats
    run(gt, 1 + w.gateClassic.dialSeconds + 0.2);
    assert.equal(gt.phase, 'open');
    assert.equal(gt.departing.gate, 5);
    gt.handle(gift('late', 1)); // never picked a gate
    assert.ok(gt.departing.passengers.some((p) => p.id === 'late'), 'late pass boards');
    assert.ok(log.some((l) => l[0] === 'board'));
    gt.handle(gift('late2', 1));
    gt.handle(gift('late3', 1)); // seats full: goes to the next gate, not the back of the rotation
    assert.equal(gt.departing.passengers.length, w.gateClassic.capacity[0]);
    assert.equal(gt.line.length, 1);
    assert.notEqual(gt.line[0].gate, 5, 'a full open gate is not the default');
    run(gt, w.gateClassic.openSeconds + 0.2);
    assert.equal(gt.phase, 'close');
    gt.handle(gift('closing', 1));
    const cg = gt.line.find((p) => p.id === 'closing').gate;
    assert.equal(gt.traveled, w.gateClassic.capacity[0]);
    run(gt, w.gateClassic.closeSeconds + 0.2);
    assert.equal(gt.phase, 'boarding');
    assert.equal(gt.nextGate(), cg, 'during close, a no-pick pass goes to the next departure');
    // with nobody waiting, a pass bought during close goes to the following gate, not the one that just left
    const t2 = mk({ firstDepart: 0.5 });
    run(t2.gt, 0.5 + t2.w.gateClassic.dialSeconds + t2.w.gateClassic.standbyOpenSeconds + 0.3);
    assert.equal(t2.gt.phase, 'close');
    t2.gt.handle(gift('c2', 1));
    assert.equal(t2.gt.line[0].gate, (t2.gt.departing.gate + 1) % 13);
  });
  test('classic: line stays bounded and never drops a higher class for a lower one', () => {
    const { gt } = mk({ maxLine: 5 });
    gt.handle(gift('vip', 1000));
    for (let i = 0; i < 10; i++) gt.handle(gift('n' + i, 1));
    assert.equal(gt.line.length, 5);
    assert.ok(gt.line.some((p) => p.id === 'vip'));
  });
  test('classic: a pass that cannot fit gets no ticket, and its coins count on the next gift', () => {
    const { gt, log } = mk({ maxLine: 2 });
    gt.handle(gift('a', 100));
    gt.handle(gift('b', 100));
    log.length = 0;
    gt.handle(gift('late', 5));
    assert.ok(!gt.line.some((p) => p.id === 'late'));
    assert.ok(!log.some((l) => l[0] === 'ticket'), 'no false pass');
    assert.ok(log.some((l) => l[0] === 'full'));
    gt.handle(gift('late', 1000));
    const p = gt.line.find((x) => x.id === 'late');
    assert.ok(p, 'a higher class fits');
    assert.equal(p.coins, 1005, 'banked coins counted');
  });
  test('classic: serialize/restore keeps the line and choices; NaN-free status', () => {
    const { gt } = mk();
    gt.handle(chat('r', '3'));
    gt.handle(gift('r', 100));
    const { gt: g2 } = mk();
    g2.restore(JSON.parse(JSON.stringify(gt.serialize())));
    assert.equal(g2.line.length, 1);
    assert.equal(g2.line[0].cls, 2);
    assert.equal(g2.choices.get('r'), 2);
    const st = g2.status();
    assert.equal(st.mode, 'gate-classic');
    for (const k of ['t', 'strength', 'line', 'capacity', 'gate']) assert.ok(Number.isFinite(st[k]), k);
  });
  test('classic: a reload while the gate is open loses nobody', () => {
    const { gt, w } = mk({ firstDepart: 1 });
    gt.handle(chat('x', '3'));
    gt.handle(gift('x', 1000));
    run(gt, 1 + w.gateClassic.dialSeconds + 0.2);
    assert.equal(gt.phase, 'open');
    assert.equal(gt.line.length, 0);
    const { gt: g2 } = mk();
    g2.restore(JSON.parse(JSON.stringify(gt.serialize())));
    assert.equal(g2.traveled, 1);
    assert.equal(g2.arrivals[0].name, 'x');
    assert.equal(g2.pointer, 3, 'rotation moved past the gate that left');
  });
  test('classic: 10 simulated minutes with a busy room stay consistent', () => {
    const { gt, w } = mk();
    let seq = 0;
    for (let s = 0; s < 600 * 20; s++) {
      if (s % 7 === 0) gt.handle(chat('v' + (s % 50), String(1 + (s % 13))));
      if (s % 31 === 0) gt.handle(gift('v' + (s % 50), [1, 5, 30, 100, 1000][seq++ % 5]));
      if (s % 3 === 0) gt.handle({ type: 'like', user: u('v1'), count: 15 });
      gt.update(0.05);
      assert.ok(Number.isFinite(gt.strength) && gt.strength >= 0 && gt.strength <= 100);
      assert.ok(gt.line.length <= w.gateClassic.maxLine);
    }
    assert.ok(gt.traveled > 0, 'people arrived');
    assert.ok(new Set(gt.line.map((p) => p.id)).size === gt.line.length, 'one ticket per viewer');
  });

  test('classic: commands for the new portal are ignored', () => {
    const { gt } = mk();
    // seed a held seat and some strength, so each command could change something
    gt.handle(chat('kat', '5'));
    gt.handle(gift('kat', 1, 5)); // a gift boards the viewer
    gt.command({ type: 'classic:strength', value: 40 });
    assert.equal(gt.line.length, 1, 'seeded: one in line');
    assert.equal(gt.strength, 40, 'seeded: strength');
    const before = JSON.stringify(gt.status());
    assert.ok(before.includes('"strength":40'), 'status carries the seeded strength');
    gt.command({ type: 'gate:round' });
    gt.command({ type: 'gate:depart' });
    gt.command({ type: 'gate:dial', gate: 3 });
    gt.command({ type: 'gate:strength', value: 0 });
    gt.command({ type: 'gate:clear' });
    gt.command({ type: 'gate:time', text: 'X' });
    assert.equal(gt.line.length, 1);
    assert.equal(gt.strength, 40);
    assert.equal(JSON.stringify(gt.status()), before);
  });
  const { migrateWeights } = await import('../src/weightsStore.js');
  test('classic: the weights migration leaves gateClassic alone', () => {
    const classic = { tiers: [0, 20, 45, 70, 95], perShare: 2 };
    const obj = { gate: { tiers: [0], perTap: 1 }, gateClassic: clone(classic) };
    assert.equal(migrateWeights(obj), true);
    assert.deepEqual(obj.gateClassic, classic);
    assert.ok(!('tiers' in obj.gate));
    assert.equal(obj.gate.perTap, 1);
    const only = { gateClassic: clone(classic) };
    assert.equal(migrateWeights(only), false);
    assert.deepEqual(only.gateClassic, classic);
  });
  test('classic: the shared defaults carry gateClassic with all 13 gates and its own director group', () => {
    assert.equal(DEFAULT_WEIGHTS.gateClassic.gates.length, 13);
    assert.deepEqual(DEFAULT_WEIGHTS.gateClassic.tiers, [0, 20, 45, 70, 95]);
    const rows = SCHEMA.filter((r) => r.group === 'Ascension Classic');
    assert.ok(rows.length >= 8);
    for (const r of rows) {
      assert.ok(r.path.startsWith('gateClassic.'), r.path);
      assert.notEqual(getPath(DEFAULT_WEIGHTS, r.path), undefined, r.path);
    }
    assert.ok(!SCHEMA.some((r) => r.group === 'Gate' && r.path.startsWith('gateClassic')));
  });
  const fs = await import('node:fs');
  test('classic: no "ticket" in on-screen or director text', () => {
    const strings = (src) => [...src.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
    for (const f of ['public/js/gate-classic/view.js', 'public/js/gate-classic/main.js']) {
      const src = fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');
      for (const s of strings(src)) {
        if (s === 'ticket') continue; // sfx rate-limit key, never shown
        assert.ok(!/ticket/i.test(s), `${f}: ${s}`);
      }
    }
    const dir = fs.readFileSync(new URL('../public/director.html', import.meta.url), 'utf8');
    const visible = dir.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
    assert.ok(!/ticket/i.test(visible), 'director.html markup');
    for (const s of strings(dir.match(/<script[\s\S]*?<\/script>/g)?.join('\n') || '')) assert.ok(!/ticket/i.test(s), `director.html: ${s}`);
    assert.ok(!/ticket/i.test(fs.readFileSync(new URL('../public/gate-classic.html', import.meta.url), 'utf8')));
  });
}


// ------------------------------------------------------ weights file migration
console.log('\nweights store');
{
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { WeightsStore } = await import('../src/weightsStore.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weights-'));
  const load = (obj) => {
    const f = path.join(dir, Math.random().toString(36).slice(2) + '.json');
    fs.writeFileSync(f, JSON.stringify(obj));
    const s = new WeightsStore(f, { log: false });
    s.close();
    return { s, disk: JSON.parse(fs.readFileSync(f, 'utf8')) };
  };
  test('weights: an old gate block is migrated once (legacy keys and old perShare/perFollow dropped)', () => {
    const { s, disk } = load({ gate: { perShare: 2, perFollow: 3, tiers: [0, 20, 45, 70, 95], capacity: [3, 5, 8, 12, 40], strengthPerCoin: 1.2, perLike: 0.01, decayPerSec: 0.25, charter: true, perTap: 0.5, title: 'MY SHOW' }, bot: { chat: true } });
    assert.equal(s.data.gate.perShare, DEFAULT_WEIGHTS.gate.perShare);
    assert.equal(s.data.gate.perFollow, DEFAULT_WEIGHTS.gate.perFollow);
    assert.equal(s.data.gate.perTap, 0.5, 'other gate tuning survives');
    assert.equal(s.data.gate.title, 'MY SHOW');
    assert.equal(s.data.bot.chat, true);
    for (const k of ['tiers', 'capacity', 'strengthPerCoin', 'perLike', 'decayPerSec', 'charter']) {
      assert.ok(!(k in s.data.gate), k);
      assert.ok(!(k in disk.gate), k + ' on disk');
    }
    assert.equal(disk.gate.perShare, DEFAULT_WEIGHTS.gate.perShare, 'saved');
  });
  test('weights: a gate block without legacy keys is left alone', () => {
    const { s } = load({ gate: { perShare: 20, perFollow: 1 } });
    assert.equal(s.data.gate.perShare, 20);
    assert.equal(s.data.gate.perFollow, 1);
  });
  fs.rmSync(dir, { recursive: true, force: true });
}

// ------------------------------------------------------ tiktok bridge retry policy
console.log('tiktok bridge');
{
  const { TikTokBridge, classifyError } = await import('../src/tiktokBridge.js');
  const blockedErr = () => new Error('Error connecting to WebSocket with message: DEVICE_BLOCKED');
  const fake = (fail) => {
    const seen = [];
    const factory = (user, opts) => {
      seen.push(opts);
      return { on() {}, disconnect: async () => {}, connect: async () => { const e = fail(seen.length); if (e) throw e; return { roomId: '42', roomInfo: { status: 2 } }; } };
    };
    return { seen, factory };
  };
  const step = async (b) => {
    clearTimeout(b.timer);
    b.timer = null;
    await b.open();
  };
  test('bridge: errors are classified (offline, blocked, rate limit, other)', () => {
    assert.equal(classifyError(new Error("The requested user isn't online :(")), 'offline');
    assert.equal(classifyError(blockedErr()), 'blocked');
    assert.equal(classifyError(new Error('Too many connections started')), 'ratelimit');
    assert.equal(classifyError(new Error('socket hang up')), 'error');
  });
  await (async () => {
    const { seen, factory } = fake((n) => (n <= 5 ? blockedErr() : null));
    const b = new TikTokBridge({ factory });
    b.username = 'x';
    b.wanted = true;
    await b.open();
    assert.equal(b.state.status, 'blocked');
    assert.ok(b.state.retryInMs < 10000, 'first block: quick retry');
    assert.equal(seen[0].clientPresets, undefined, 'first try uses the default preset');
    await step(b);
    assert.ok(seen[1].clientPresets && seen[1].clientPresets.device, 'retry after a block uses a new browser preset');
    await step(b);
    await step(b);
    assert.ok(b.state.retryInMs >= 2.5 * 60000, 'after 3 quick retries it cools down for minutes');
    await step(b);
    assert.ok(b.state.retryInMs < 10000, 'then quick again with a fresh identity');
    await step(b);
    assert.equal(b.state.status, 'connected');
    assert.equal(b.blocked, 0);
    clearTimeout(b.timer);
    b.wanted = false;
    passed++;
    console.log('  ok  bridge: DEVICE_BLOCKED gets quick retries with new presets, then a cooldown, then recovers');
  })();
  await (async () => {
    // proxy set but the tunnel is down: next try goes direct; direct blocked: back to the proxy
    const { seen, factory } = fake((n) => (n === 1 ? new Error('connect ECONNREFUSED 127.0.0.1:1080') : n === 2 ? blockedErr() : null));
    const b = new TikTokBridge({ factory, proxy: 'socks5h://127.0.0.1:1080' });
    b.username = 'x';
    b.wanted = true;
    await b.open();
    assert.ok(seen[0].wsClientOptions && seen[0].wsClientOptions.agent, 'first try through the proxy');
    await step(b);
    assert.equal(seen[1].wsClientOptions, undefined, 'tunnel down: direct');
    await step(b);
    assert.ok(seen[2].wsClientOptions && seen[2].wsClientOptions.agent, 'direct blocked: proxy again');
    assert.equal(b.state.status, 'connected');
    clearTimeout(b.timer);
    b.wanted = false;
    passed++;
    console.log('  ok  bridge: TIKTOK_PROXY falls back to direct when the tunnel is down');
  })();
  await (async () => {
    const { factory } = fake(() => Object.assign(new Error('Rate Limited'), { name: 'SignatureRateLimitError', retryAfter: 90000 }));
    const b = new TikTokBridge({ factory });
    b.username = 'x';
    b.wanted = true;
    await b.open();
    assert.ok(b.state.retryInMs >= 90000 * 0.85 && b.state.retryInMs <= 90000 * 1.15, 'waits the sign server Retry-After');
    clearTimeout(b.timer);
    b.wanted = false;
    passed++;
    console.log('  ok  bridge: sign-server rate limit waits Retry-After');
  })();
  // an event-emitting fake whose connect() resolves when the test says so
  const liveFake = () => {
    const conns = [];
    const factory = (user, opts) => {
      const h = {};
      let done;
      const c = {
        user, opts, open: false, terminated: false,
        on(ev, fn) { (h[ev] = h[ev] || []).push(fn); },
        fire(ev, d) { (h[ev] || []).forEach((fn) => fn(d)); },
        wsClient: { terminate() { c.terminated = true; } },
        connect: () => new Promise((res, rej) => { done = { res, rej }; }),
        finish(err) { if (err) done.rej(err); else { c.open = true; done.res({ roomId: '42', roomInfo: { status: 2 } }); } },
        disconnect: async () => { c.open = false; },
      };
      conns.push(c);
      return c;
    };
    return { conns, factory };
  };
  const { setTimeout: sleep } = await import('node:timers/promises'); // the simulation above fakes globalThis.setTimeout
  const tick = () => sleep(5);
  const until = async (cond) => { for (let i = 0; i < 400 && !cond(); i++) await tick(); };
  await (async () => {
    const { conns, factory } = liveFake();
    const b = new TikTokBridge({ factory, proxy: 'socks5h://127.0.0.1:1080' });
    let raw = 0;
    b.on('raw', () => raw++);
    b.connect('alice');
    b.connect('bob');
    await until(() => conns.length > 0);
    await tick();
    assert.equal(conns.length, 1, 'only the newest connect() opens a connection');
    assert.equal(conns[0].user, 'bob');
    conns[0].finish();
    await tick();
    assert.equal(b.state.status, 'connected');
    const { WebcastEvent } = await import('tiktok-live-connector');
    conns[0].fire(WebcastEvent.GIFT, {});
    assert.equal(raw, 1, 'one gift, one event');
    // Disconnect while a new attempt is still in its handshake: it must stay dead
    await b.connect('carol');
    await until(() => conns.length > 1);
    const c = conns[conns.length - 1];
    await b.disconnect();
    c.finish();
    await tick();
    c.fire(WebcastEvent.GIFT, {});
    assert.equal(raw, 1, 'a connection that finishes after disconnect feeds nothing');
    assert.ok(c.terminated && !c.open, 'and is closed');
    assert.equal(b.state.status, 'idle');
    passed++;
    console.log('  ok  bridge: overlapping connect/disconnect leaves exactly one live connection');
  })();
  await (async () => {
    const { conns, factory } = liveFake();
    const b = new TikTokBridge({ factory, proxy: 'socks5h://127.0.0.1:1080' });
    await b.connect('x');
    await until(() => conns.length > 0);
    conns[0].finish(new Error('Connect Timeout Error'));
    await tick();
    assert.ok(conns[0].terminated, 'a failed handshake socket is terminated');
    clearTimeout(b.timer);
    b.timer = null;
    b.open();
    await until(() => conns.length > 1);
    assert.equal(conns[1].opts.wsClientOptions, undefined, 'tunnel error: one try direct');
    conns[1].finish(new Error('InvalidResponseError: room info'));
    await tick();
    clearTimeout(b.timer);
    b.timer = null;
    b.open();
    await until(() => conns.length > 2);
    assert.ok(conns[2].opts.wsClientOptions && conns[2].opts.wsClientOptions.agent, 'direct error: back to the tunnel');
    await b.disconnect();
    passed++;
    console.log('  ok  bridge: a tunnel hiccup does not strand the bridge on the direct route');
  })();
}

// ------------------------------------------------------ show switcher (server side)
console.log('show switcher');
{
  const { SHOWS, SHOW_IDS, showId, showUrl, pageShow, followShow, showLinks, switchConfirmText } = await import('../public/js/shared/shows.js');
  const { ShowStore, parseShowCommand, pickLiveStatus } = await import('../src/showStore.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const pathMod = await import('node:path');
  test('show: chat bot status follows the pick when fresh, else falls back', () => {
    const now = 100000;
    const A = { s: 'A', at: now - 1000 };
    const G = { s: 'G', at: now - 500 };
    const C = { s: 'C', at: now - 2000 };
    assert.equal(pickLiveStatus('time', { arena: A, gate: G, classic: C }, now), 'G');
    assert.equal(pickLiveStatus('classic', { arena: A, gate: G, classic: C }, now), 'C');
    const staleC = { s: 'C', at: now - 9000 };
    assert.equal(pickLiveStatus('classic', { arena: A, gate: G, classic: staleC }, now), 'G');
    assert.equal(pickLiveStatus('time', { arena: A, gate: { s: 'G', at: now - 9000 }, classic: staleC }, now), 'A');
    assert.equal(pickLiveStatus('arena', { arena: A, gate: G, classic: C }, now), 'A');
    assert.equal(pickLiveStatus('arena', { arena: { s: 'A', at: now - 9000 }, gate: G, classic: C }, now), 'G');
  });
  test('show: table has the three shows in order', () => {
    assert.deepEqual(SHOW_IDS, ['arena', 'time', 'classic']);
    assert.equal(SHOWS.classic.path, '/gate-classic');
    assert.equal(SHOWS.time.label, 'Ascension Time');
    assert.equal(pageShow('/gate'), 'time');
    assert.equal(pageShow('/gate-classic'), 'classic');
    assert.equal(pageShow('/'), 'arena');
    assert.equal(pageShow('/anything'), 'arena');
  });
  test('show: ids, aliases and bad words', () => {
    assert.equal(showId('Classic'), 'classic'); assert.equal(showId('old'), 'classic');
    assert.equal(showId('new'), 'time'); assert.equal(showId('a'), 'arena'); assert.equal(showId('lottery'), null);
    assert.equal(showId('ascension'), 'time'); assert.equal(showId('gate'), 'time');
    assert.equal(showId(undefined), null); assert.equal(showId(''), null);
  });
  test('show: url keeps the query and sets via once', () => {
    assert.equal(showUrl('time', 'obs&lite&res=1080&key=K'), '/gate?obs=&lite=&res=1080&key=K&via=show');
    assert.equal(showUrl('arena', 'obs&via=show'), '/?obs=&via=show');
    assert.equal(showUrl('classic', new URLSearchParams('obs&via=show&via=show')), '/gate-classic?obs=&via=show');
    assert.equal(showUrl('nope', ''), '/?via=show', 'unknown id falls back to arena');
    assert.equal(showUrl('time', ''), '/gate?via=show');
  });
  test('show: store defaults, persists, rejects unknown, survives a bad file', () => {
    const dir = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'show-'));
    const f = pathMod.join(dir, 'sub', 'show.json');
    assert.equal(new ShowStore(f).get(), 'arena');
    const st = new ShowStore(f);
    assert.equal(st.set('classic'), true);
    assert.equal(new ShowStore(f).get(), 'classic');
    assert.equal(st.set('nope'), false);
    assert.equal(st.get(), 'classic');
    assert.equal(new ShowStore(f).get(), 'classic');
    fs.writeFileSync(f, '{bad');
    assert.equal(new ShowStore(f).get(), 'arena');
    fs.writeFileSync(f, JSON.stringify({ show: 'lottery' }));
    assert.equal(new ShowStore(f).get(), 'arena', 'unknown id in the file reads as arena');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  test('show: !show parser', () => {
    assert.equal(parseShowCommand(['time']).show, 'time');
    assert.equal(parseShowCommand(['Old']).show, 'classic');
    assert.deepEqual(parseShowCommand(['arena']), { type: 'show:set', show: 'arena' });
    assert.equal(parseShowCommand([]), null);
    assert.equal(parseShowCommand(['xyz']), null);
  });
  test('show: a page opened via /show moves; a direct page never does', () => {
    const fake = () => { const h = {}; return { h, on(n, f) { h[n] = f; }, emit(n, d) { h[n] && h[n](d); } }; };
    const calls = [];
    const via = fake();
    followShow({ socket: via, params: new URLSearchParams('obs&via=show'), me: 'arena', go: (u) => calls.push(u) });
    via.emit('show', { show: 'arena' });
    via.emit('show', { show: 'bogus' });
    via.emit('show', null);
    assert.equal(calls.length, 0, 'own show, unknown show and junk do not move');
    via.emit('show', { show: 'time' });
    assert.deepEqual(calls, ['/show?obs=']);
    via.emit('show', { show: 'classic' });
    assert.equal(calls.length, 1, 'moves once per page lifetime');
    const direct = fake();
    const dcalls = [];
    followShow({ socket: direct, params: new URLSearchParams('obs'), me: 'time', go: (u) => dcalls.push(u) });
    direct.emit('show', { show: 'arena' });
    assert.equal(dcalls.length, 0, 'a directly opened page never jumps');
  });
  test('director: link list has Stream first, then every show, no key', () => {
    const l = showLinks('https://x.example');
    assert.deepEqual(l.map((r) => r.label), ['Stream', 'Arena', 'Ascension Time', 'Ascension Classic']);
    assert.deepEqual(l.map((r) => r.url), ['https://x.example/show?obs&lite', 'https://x.example/?obs&lite', 'https://x.example/gate?obs&lite', 'https://x.example/gate-classic?obs&lite']);
    assert.ok(!l.some((r) => /key=/.test(r.url)));
  });
  test('director: switch confirm only while live or starting', () => {
    assert.equal(switchConfirmText('live', 'classic'), 'Switch the stream to Ascension Classic now?');
    assert.equal(switchConfirmText('starting', 'arena'), 'Switch the stream to Arena now?');
    for (const st of ['off', 'stopping', '', undefined, null]) assert.equal(switchConfirmText(st, 'time'), null);
    assert.equal(switchConfirmText('live', 'nope'), null);
  });
  const { buildMessages } = await import('../src/chatbot.js');
  test('chat bot: a classic status gets evergreen lines only', () => {
    const w = clone(DEFAULT_WEIGHTS);
    const s = { mode: 'gate-classic', phase: 'boarding', gate: 3, dest: 'X', t: 30, line: 5, strength: 40, tier: 1, capacity: 10 };
    const msgs = buildMessages(s, w);
    assert.ok(msgs.length > 0);
    assert.equal(msgs.filter((m) => /gift|coin/i.test(m.text)).length, 1, 'one gift line');
    for (const m of msgs) {
      assert.ok(m.text.length <= 150, m.text);
      assert.ok(!/\b(bet|jackpot|raffle|lottery|ticket|payment|donate)\b/i.test(m.text), m.text);
      assert.ok(!/ARCADE ARENA|team|dimension|BOSS|HAPPY HOUR|Round \d|lit \(|Gates? \d/i.test(m.text), m.text);
      assert.ok(m.prio <= 1, 'no live-moment lines');
    }
  });
}

console.log(`\n${passed} checks passed`);
