// npm run check
// 1) unit tests for the event normalizer (gift streak math)
// 2) a fast-forward headless battle driven by the mock crowd, asserting the
//    game rules hold (no NaN, execution gate never skipped, rounds finish)
// Runs in plain Node: the battle logic has no DOM dependency outside drawing.
import assert from 'node:assert/strict';
import { createNormalizer } from '../public/js/shared/normalizer.js';
import { DEFAULT_WEIGHTS } from '../public/js/shared/defaults.js';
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
  const { GateTerminal, classFor, tierFor, syncLabel } = await import('../public/js/gate/rules.js');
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
  test('gate: class follows coin thresholds and gifts upgrade one ticket', () => {
    const { gt, w, log } = mk();
    assert.equal(classFor(1, w.gate), 0);
    assert.equal(classFor(99, w.gate), 1);
    assert.equal(classFor(100, w.gate), 2);
    assert.equal(classFor(29999, w.gate), 4);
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
  test('gate: changing gate in chat moves an existing ticket', () => {
    const { gt } = mk();
    gt.handle(gift('z', 1));
    gt.handle(chat('z', '9'));
    assert.equal(gt.line[0].gate, 8);
  });
  test('gate: archangel boards first, departure takes only that gate, capacity by tier', () => {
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
    run(gt, 1 + w.gate.dialSeconds + 0.2);
    assert.equal(gt.phase, 'open');
    assert.equal(gt.departing.gate, 3);
    assert.deepEqual(gt.departing.passengers.map((p) => p.id), ['angel']);
    run(gt, w.gate.openSeconds + w.gate.closeSeconds + 0.2);
    assert.equal(gt.phase, 'boarding');
    assert.equal(gt.arrivals[0].name, 'angel');
    // next: gate 2 (pointer moved past 4, wraps to the first gate with passengers)
    assert.equal(gt.nextGate(), 1);
    gt.command({ type: 'gate:depart' });
    gt.strength = 0;
    run(gt, w.gate.dialSeconds + 0.2);
    assert.equal(gt.departing.passengers.length, w.gate.capacity[0], 'seats limited by strength tier');
    assert.equal(gt.line.length, 6 - w.gate.capacity[0], 'the rest keep their place');
  });
  test('gate: ark commander charters the gate at full strength, unlimited seats', () => {
    const { gt, w, log } = mk({ capacity: [3, 3, 3, 3, 3] });
    for (let i = 0; i < 20; i++) {
      gt.handle(chat('q' + i, '11'));
      gt.handle(gift('q' + i, 1));
    }
    gt.handle(chat('whale', '11'));
    gt.handle(gift('whale', 29999));
    assert.equal(gt.charter, 10);
    assert.equal(Math.round(gt.strength), 100);
    assert.ok(gt.t <= w.gate.charterSeconds);
    assert.ok(log.some((l) => l[0] === 'charter'));
    run(gt, w.gate.charterSeconds + w.gate.dialSeconds + 0.3);
    assert.equal(gt.departing.passengers.length, 21, 'charter takes everyone at that gate, past the 3-seat cap');
    assert.equal(gt.departing.passengers[0].id, 'whale');
    assert.equal(gt.status().charter, 11);
  });
  test('gate: a second ark commander queues, then charters after the first leaves', () => {
    const { gt, w, log } = mk();
    gt.handle(chat('w1', '3'));
    gt.handle(gift('w1', 29999));
    gt.handle(chat('w2', '8'));
    gt.handle(gift('w2', 29999));
    assert.equal(gt.charter, 2);
    assert.ok(log.some((l) => l[0] === 'charter' && l[1].id === 'w2' && l[2] === true), 'queued charter announced as queued');
    run(gt, w.gate.charterSeconds + w.gate.dialSeconds + w.gate.openSeconds + 0.3);
    assert.equal(gt.phase, 'close');
    assert.equal(gt.charter, 7, 'queued charter takes over');
    run(gt, w.gate.closeSeconds + 0.2);
    assert.ok(gt.t <= w.gate.charterSeconds + 0.01, 'and departs soon');
  });
  test('gate: a charter bought while its gate is open (and full) survives the close', () => {
    const { gt, w } = mk({ firstDepart: 1, capacity: [1, 1, 1, 1, 1] });
    gt.handle(chat('a', '3'));
    gt.handle(gift('a', 1));
    run(gt, 1 + w.gate.dialSeconds + 0.2);
    assert.equal(gt.phase, 'open');
    gt.handle(chat('whale', '3'));
    gt.handle(gift('whale', 29999));
    assert.ok(!gt.departing.passengers.some((p) => p.id === 'whale'), 'no seat left');
    assert.equal(gt.charter, 2);
    run(gt, w.gate.openSeconds + w.gate.closeSeconds + 0.3);
    assert.equal(gt.phase, 'boarding');
    assert.equal(gt.charter, 2, 'charter kept');
    assert.ok(gt.t <= w.gate.charterSeconds + 0.01);
    run(gt, w.gate.charterSeconds + w.gate.dialSeconds + 0.2);
    assert.equal(gt.departing.gate, 2);
    assert.ok(gt.departing.passengers.some((p) => p.id === 'whale'));
  });
  test('gate: host !dial is a priority dial, not reported as an ark charter', () => {
    const { gt } = mk();
    gt.command({ type: 'gate:dial', n: 5 });
    assert.equal(gt.nextGate(), 4);
    assert.equal(gt.status().charter, null);
    assert.equal(gt.status().priority, 5);
  });
  test('gate: loose keyword chat keeps a held seat; exact picks move it and the charter follows', () => {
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
  test('gate: strength is sublinear, capped, drains, and likes add a little', () => {
    const { gt, w } = mk();
    gt.handle(gift('a', 1));
    const one = gt.strength;
    gt.strength = 0;
    gt.handle(gift('b', 100));
    assert.ok(gt.strength < one * 100 && gt.strength > one, 'sublinear');
    gt.handle(gift('c', 100000));
    assert.equal(gt.strength, 100, 'capped');
    run(gt, 10);
    assert.ok(Math.abs(gt.strength - (100 - 10 * w.gate.decayPerSec)) < 0.01, 'drains');
    gt.strength = 0;
    gt.handle({ type: 'like', user: u('l'), count: 100 });
    assert.ok(Math.abs(gt.strength - 100 * w.gate.perLike) < 1e-9);
    assert.equal(tierFor(96, w.gate), 4);
  });
  test('gate: sync minutes on a 12-hour clock double gift charge', () => {
    const { gt, w, setNow } = mk();
    assert.equal(syncLabel(new Date(2026, 0, 1, 23, 11), w.gate), '11:11');
    assert.equal(syncLabel(new Date(2026, 0, 1, 14, 22), w.gate), '2:22');
    assert.equal(syncLabel(new Date(2026, 0, 1, 14, 23), w.gate), '');
    setNow(new Date(2026, 0, 1, 11, 11, 30));
    gt.update(0.05);
    assert.equal(gt.sync, '11:11');
    gt.handle(gift('s', 1));
    assert.ok(Math.abs(gt.strength - gt.giftPoints(1) * w.gate.syncMul) < 1e-9);
  });
  test('gate: a pass bought while a gate is open boards it if seats are left; no-pick passes default to it', () => {
    const { gt, w, log } = mk({ firstDepart: 1 });
    gt.handle(chat('a', '6'));
    gt.handle(gift('a', 1));
    gt.strength = 0; // 3 seats
    run(gt, 1 + w.gate.dialSeconds + 0.2);
    assert.equal(gt.phase, 'open');
    assert.equal(gt.departing.gate, 5);
    gt.handle(gift('late', 1)); // never picked a gate
    assert.ok(gt.departing.passengers.some((p) => p.id === 'late'), 'late pass boards');
    assert.ok(log.some((l) => l[0] === 'board'));
    gt.handle(gift('late2', 1));
    gt.handle(gift('late3', 1)); // seats full: goes to the next gate, not the back of the rotation
    assert.equal(gt.departing.passengers.length, w.gate.capacity[0]);
    assert.equal(gt.line.length, 1);
    assert.notEqual(gt.line[0].gate, 5, 'a full open gate is not the default');
    run(gt, w.gate.openSeconds + 0.2);
    assert.equal(gt.phase, 'close');
    gt.handle(gift('closing', 1));
    const cg = gt.line.find((p) => p.id === 'closing').gate;
    assert.equal(gt.traveled, w.gate.capacity[0]);
    run(gt, w.gate.closeSeconds + 0.2);
    assert.equal(gt.phase, 'boarding');
    assert.equal(gt.nextGate(), cg, 'during close, a no-pick pass goes to the next departure');
    // with nobody waiting, a pass bought during close goes to the following gate, not the one that just left
    const t2 = mk({ firstDepart: 0.5 });
    run(t2.gt, 0.5 + t2.w.gate.dialSeconds + t2.w.gate.standbyOpenSeconds + 0.3);
    assert.equal(t2.gt.phase, 'close');
    t2.gt.handle(gift('c2', 1));
    assert.equal(t2.gt.line[0].gate, (t2.gt.departing.gate + 1) % 13);
  });
  test('gate: line stays bounded and never drops a higher class for a lower one', () => {
    const { gt } = mk({ maxLine: 5 });
    gt.handle(gift('vip', 1000));
    for (let i = 0; i < 10; i++) gt.handle(gift('n' + i, 1));
    assert.equal(gt.line.length, 5);
    assert.ok(gt.line.some((p) => p.id === 'vip'));
  });
  test('gate: a pass that cannot fit gets no ticket, and its coins count on the next gift', () => {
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
  test('gate: serialize/restore keeps the line and choices; NaN-free status', () => {
    const { gt } = mk();
    gt.handle(chat('r', '3'));
    gt.handle(gift('r', 100));
    const { gt: g2 } = mk();
    g2.restore(JSON.parse(JSON.stringify(gt.serialize())));
    assert.equal(g2.line.length, 1);
    assert.equal(g2.line[0].cls, 2);
    assert.equal(g2.choices.get('r'), 2);
    const st = g2.status();
    assert.equal(st.mode, 'gate');
    for (const k of ['t', 'strength', 'line', 'capacity', 'gate']) assert.ok(Number.isFinite(st[k]), k);
  });
  test('gate: a reload while the gate is open loses nobody', () => {
    const { gt, w } = mk({ firstDepart: 1 });
    gt.handle(chat('x', '3'));
    gt.handle(gift('x', 1000));
    run(gt, 1 + w.gate.dialSeconds + 0.2);
    assert.equal(gt.phase, 'open');
    assert.equal(gt.line.length, 0);
    const { gt: g2 } = mk();
    g2.restore(JSON.parse(JSON.stringify(gt.serialize())));
    assert.equal(g2.traveled, 1);
    assert.equal(g2.arrivals[0].name, 'x');
    assert.equal(g2.pointer, 3, 'rotation moved past the gate that left');
  });
  test('gate: 10 simulated minutes with a busy room stay consistent', () => {
    const { gt, w } = mk();
    let seq = 0;
    for (let s = 0; s < 600 * 20; s++) {
      if (s % 7 === 0) gt.handle(chat('v' + (s % 50), String(1 + (s % 13))));
      if (s % 31 === 0) gt.handle(gift('v' + (s % 50), [1, 5, 30, 100, 1000][seq++ % 5]));
      if (s % 3 === 0) gt.handle({ type: 'like', user: u('v1'), count: 15 });
      gt.update(0.05);
      assert.ok(Number.isFinite(gt.strength) && gt.strength >= 0 && gt.strength <= 100);
      assert.ok(gt.line.length <= w.gate.maxLine);
    }
    assert.ok(gt.traveled > 0, 'people arrived');
    assert.ok(new Set(gt.line.map((p) => p.id)).size === gt.line.length, 'one ticket per viewer');
  });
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

console.log(`\n${passed} checks passed`);
