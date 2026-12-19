# Ascension Time Crew Clash Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the `/gate` boarding-line loop with 90 s rounds where 3 lit gates' crews fight, the leader locks, the losers slam shut, and a cutscene plays.

**Architecture:** `gate/rules.js` (`GateTerminal`, DOM-free) owns phases, rotation, crews, charge, gifts, results, commands, snapshot and status. It owns a DOM-free fight simulation `gate/clash.js` (`Clash`) that resolves all attacks and KOs on fixed timers and reports them back. The page (`gate/main.js`, `gate/view.js`, new `gate/fighters.js`) only draws: `seekers.js` and `fx.js` are reused unchanged as visuals. Server, director and chat bot read the new `status()`.

**Tech Stack:** Node ESM, Express + Socket.IO (`server.js`), Canvas 2D in 720x1280 design units, tests in `scripts/check.mjs` (`node:assert/strict`, run with `npm run check`).

**Spec:** `docs/superpowers/specs/2026-12-19-ascension-crew-clash-design.md`. Code map of the current code (line refs): written during design; key facts are repeated in each task.

## Global Constraints

- Gift effects are deterministic: a gift of a given coin value always adds the same raw points, fires the same seekers and moves the badge the same amount. No `Math.random` in any rule or sim path (cosmetic visuals only).
- Gift raw points = `delta * chargePerCoin * coins^chargeExp * (syncMul during a sync minute)`. Never `(delta*coins)^exp`.
- Never drop gift value; ignore gift events with `!(delta > 0)`.
- Avatars only through `avatarImage()` (`/avatar?u=`) or `pixelAvatar()`; never a cross-origin image on a canvas.
- Readable text ≥ 14 design px. Safe zones: header y 0-96; chat x 0-470 from y 860; buttons x ≥ 632 from y 640; bottom bar y ≥ 1190. Nothing readable outside y 96-860 except the legend box x 476-632, y 872-1167.
- Game JS < 5 ms per frame; measure with `window.__gate.perf()`.
- Every tunable in `DEFAULT_WEIGHTS.gate`; live-tuned ones also in `SCHEMA` group `'Gate'`.
- Words never shown or posted: bet, jackpot, raffle, lottery, ticket, payment, donate. The chat bot has exactly one line mentioning gifts, descriptive, never "gift to win".
- Original naming only (no STARGATE / MAJESTIC 12, no nine-chevron ring).
- All new commands are `gate:`-prefixed. Do not add or reuse `!gate` as an owner command.
- Do not change the arena (`combat.js`, `hud.js`, arena `main.js`).
- Do not run `deploy/update.sh` on the VM; the host deploys after a stream.

## Review Focus

1. A viewer who spams exact picks of different lit gates: exactly one fighter on screen and one crew membership; charge earned stays with the gate that earned it. (Test in Task 1.)
2. A huge gift streak (e.g. 99 x a 10,000-coin gift in one packet): no stall, sim attacks bounded by `maxVolley`, total seeker damage preserved. (Test in Task 4.)
3. The deploy hot reload restores a **v1** snapshot (old `line`/`banked` shape) into the new code: no throw, badge coins kept, a fresh round starts. (Test in Task 3.)
4. An empty room for many rounds: wardens keep fighting, empty-crew cutscene, no NaN, fighter counts stay bounded. (Test in Task 5.)
5. Viewer names with blocked words, very long names or emoji reaching the cutscene helpers and the chat bot: `safeName` applied everywhere and bot lines ≤ 150 chars with the longest destination name. (Tests in Tasks 1 and 9.)

---

### Task 1: Round engine (rotation, phases, crews, free-action charge) + new weights

**Files:**
- Modify: `public/js/shared/defaults.js` (`DEFAULT_WEIGHTS.gate`, `SCHEMA` group `'Gate'`)
- Modify: `public/js/gate/rules.js` (rewrite `GateTerminal`; keep `CLASS_NAMES`, `CLASS_COLORS`, `classFor`, `syncLabel`, `clockParts`, `parseChoiceEx`, `parseChoice`, `safeName`; delete `TIER_*`, `tierFor`, and all line/charter/departure code)
- Create: `public/js/gate/clash.js` with a stub `Clash` (constructor, `setLit`, `add`, `remove`, `clear`, `update`, `volley`, `fighters = []`) so rules can call it; Task 4 fills it in
- Modify: `scripts/check.mjs` (replace the whole `// --- gate terminal rules` block, up to the `// --- tiktok bridge` block)

**Interfaces:**
- Produces (rules.js):
  - `class GateTerminal { constructor(env: {weights(), now(): Date, on?: {[event]: fn}}) }`: the constructor starts round 1 immediately (`phase 'round'`, `t = roundSeconds`).
  - Fields: `phase: 'round'|'lock'|'cutscene'`, `t: number` (seconds left in phase), `round: number`, `pointer: number`, `lit: number[]` (0-based gate indexes), `nextLit: number[]|null`, `crews: Map<gi, Map<id, Member>>`, `viewers: Map<id, Viewer>`, `last: Result|null`, `ascended: number`, `timeMsg`, `sync`, `clash: Clash`.
  - `Viewer = {id, name, avatar, coins, cls, home: gi|null, crew: gi|null, banked: {free, gift}, taps, chats, kos, shares, lastChatAt, followed, seq}` (`taps/chats/kos/shares` are per round, reset in `startRound`).
  - `Member = {id, name, avatar, cls, seq}`.
  - `chargeOf(gi): number` = `free + G/(1 + G/giftSoftCap)` where the gate's pool is `this.pool.get(gi) = {free, gift}`.
  - `leader(): gi` (charge desc, then members desc, then gi asc); `trailing(): gi` (charge asc, then members asc, then gi asc).
  - `join(v: Viewer, gi, how: 'pick'|'tap'|'home'|'share'|'gift'): void`: moves membership, calls `clash.remove/add`, applies and clears `v.banked`, emits `join`.
  - `startRound(): void`, `lockRound(): void`, `helpers(gi, n = 3): {id, name, score}[]`.
  - Events emitted: `round(lit)`, `join(member, gi, how)`, `remember(viewer, gi)`, `homeLit(viewer, gi)`, `charge(gi, pts, src)`, `lead(gi)`, `ten()`, `lock(winnerGi, loserGis)`, `slam(gi)`, `cutscene(result)`, `sync(label)`, `timeMsg(text)`.
  - `Result = {round, gate: gi, dest, era, fighters, members: Member[] (≤ 24, join order), helpers: {name, score}[], empty: boolean}`.

- [ ] **Step 1: Replace the gate weights**

In `DEFAULT_WEIGHTS.gate`, remove `firstDepart, departEvery, dialSeconds, openSeconds, standbyOpenSeconds, closeSeconds, charter, charterSeconds, tiers, capacity, maxLine, seats, strengthPerCoin, strengthExp, perLike, decayPerSec`. Keep `enabled, title, timeZone, timeMessage, motto, mottoRef, portrait, portraitName, classes, syncTimes, syncMul, voice, gates`. Add, with these starting values:

```js
roundSeconds: 90, litCount: 3, lockSeconds: 3, cutsceneSeconds: 12, emptyCutsceneSeconds: 5,
perTap: 0.4, perChat: 3, chatCooldown: 3, perShare: 15, perFollow: 10, perKO: 4,
chargePerCoin: 6, chargeExp: 0.6, giftSoftCap: 120, chargeGoal: 300,
seekerSteps: [[1, 1], [10, 3], [100, 6], [1000, 12], [10000, 24]], // [min coins, seekers per gift]
seekerDamage: 6, maxVolley: 48,
minFighters: 3, maxFightersPerCrew: 12, fighterHp: 30, fighterDamage: 6,
attackSeconds: 1.6, attackTravel: 0.35, respawnSeconds: 3,
helperWeights: { taps: 1, chats: 3, kos: 5 }, leadVoiceGap: 8,
```

Replace the `'Gate'` SCHEMA entries for removed keys with ranges for `roundSeconds` (30-180), `cutsceneSeconds` (5-20), `perTap` (0-3), `perChat` (0-20), `perShare` (0-60), `perKO` (0-20), `chargePerCoin` (0-20), `giftSoftCap` (20-600), `chargeGoal` (50-1500), `maxFightersPerCrew` (3-20); keep `enabled`, `syncMul`, `voice`.

- [ ] **Step 2: Write the failing tests** (new gate block in `check.mjs`; keep the existing `mk`, `u`, `gift`, `chat`, `run` helpers, add `like = (id, n) => ({type: 'like', user: u(id), count: n})`, `share = (id) => ({type: 'share', user: u(id)})`)

```js
test('gate: lit trio rotates through all 13 gates', () => {
  const { gt, w } = mk();
  const seen = new Set();
  for (let r = 0; r < 5; r++) { gt.lit.forEach((i) => seen.add(i)); assert.equal(gt.lit.length, 3); run(gt, w.gate.roundSeconds + w.gate.lockSeconds + w.gate.emptyCutsceneSeconds + 1); }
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
  const [a, b, c] = [...gt.lit].sort((x, y) => x - y);
  gt.handle(chat('x', String(a + 1)));
  gt.handle(like('x', 5)); // a now leads
  gt.handle(like('t1', 1));
  assert.equal(gt.viewers.get('t1').crew, b, 'tie on charge and members: lower gate number');
  gt.handle(like('t1', 20));
  assert.equal(gt.viewers.get('t1').crew, b);
  assert.ok(Math.abs(gt.chargeOf(b) - 21 * w.gate.perTap) < 1e-9);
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
  gt.handle(like('p', 3)); gt.handle(like('q', 3)); // equal charge, equal members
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
  const next = (gt.pointer) % 13; // first gate of the next trio
  gt.handle(chat('h', String(next + 1)));
  run(gt, w.gate.roundSeconds + w.gate.lockSeconds + w.gate.emptyCutsceneSeconds + 0.5);
  assert.ok(gt.lit.includes(next));
  assert.equal(gt.viewers.get('h').crew, next);
  assert.ok(log.some(([k, v]) => k === 'homeLit' && v.id === 'h'));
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
```

- [ ] **Step 3: Run to verify they fail**

Run: `npm run check 2>&1 | tail -5`
Expected: FAIL (assertion or TypeError in the first gate test).

- [ ] **Step 4: Implement the round engine in `rules.js`**

- Rotation in `startRound()`: `lit = nextLit ?? [p, p+1, p+2].map(i => i % 13)`, then `pointer = (pointer + 3) % 13` (only when `nextLit` is null), `nextLit = null`. Reset `pool` for lit gates to `{free: 0, gift: 0}`, `crews` to empty Maps, every viewer's `crew = null` and per-round stats, `clash.setLit(lit)`, then auto-join (`how 'home'`, emit `homeLit`) every viewer whose `home` is lit, in `seq` order. Emit `round(lit)`.
- `update(dt)`: keep the once-per-second sync check. Phase `round`: `clash.update(dt)`, emit `ten()` once when `t` crosses 10, emit `lead(gi)` when `leader()` changes and its charge > 0, `lockRound()` at `t <= 0`. Phase `lock`: at 0 → `cutscene`, `t = last.empty ? emptyCutsceneSeconds : cutsceneSeconds`, emit `cutscene(last)`. Phase `cutscene`: at 0 → `startRound()`.
- `lockRound()`: winner = `leader()`, build `last` (`helpers` from `this.helpers(winner)`, names through `safeName`), `ascended += fighters`, `clash.clear()`, emit `lock(winner, losers)` then `slam(gi)` per loser, `phase = 'lock'`, `t = lockSeconds`.
- Input: chat → `parseChoiceEx`; exact pick sets `home`; joins if lit and phase is `round`, else emits `remember` when unlit. Other chat from a member in `round` charges `perChat` once per `chatCooldown` (compare against an internal clock `this.time`, not `env.now`). Like in `round`: join trailing if no crew (`'tap'`), then `free += perTap * count`, `taps += count`. Share in `round`: join trailing if no crew (`'share'`), `free += perShare`. Follow: first per viewer per session; in `round` with a crew, `free += perFollow`. Outside `round`, likes/shares/follows add to `v.banked.free` (Task 2 adds gifts).
- Exact picks never charge and never count as `chats`.
- `helpers(gi, n)`: members of crew `gi` by `taps*ht + chats*hc + kos*hk` desc, then `seq` asc.

- [ ] **Step 5: Run to verify they pass**

Run: `npm run check 2>&1 | grep -E 'gate:|checks passed|Error'`
Expected: all `gate:` lines `ok`, ends with `N checks passed`.

- [ ] **Step 6: Commit**

```bash
git add public/js/shared/defaults.js public/js/gate/rules.js public/js/gate/clash.js scripts/check.mjs
git commit -m "Gate: round engine with lit trios, crews and free-action charge"
```

---

### Task 2: Gifts (charge curve, soft cap, banking, badge, seekers)

**Files:**
- Modify: `public/js/gate/rules.js`
- Modify: `scripts/check.mjs` (gate block)

**Interfaces:**
- Consumes: Task 1 (`join`, `pool`, `trailing`, `chargeOf`, `viewers`).
- Produces: `giftPoints(coins): number` = `chargePerCoin * coins^chargeExp`; `seekersFor(coins): number` (last `seekerSteps` row with `min <= coins`, 0 if none); event `gift(viewer, gi|null, seekers, giftName, upgraded: boolean)`; calls `clash.volley(gi, viewerId, n, seekerDamage)` (n = `delta * seekersFor(coins)`) only in phase `round`.

- [ ] **Step 1: Write the failing tests**

```js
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
  const { gt } = mk();
  const a = gt.lit[0];
  gt.handle(chat('rich', String(a + 1)));
  gt.handle(gift('rich', 10000));
  gt.handle(chat('tapper', String(a + 1)));
  gt.handle(like('tapper', 1));
  assert.equal(gt.helpers(a)[0].id, 'tapper');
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
```

- [ ] **Step 2: Run to verify they fail**: Run: `npm run check 2>&1 | tail -5`. Expected: FAIL in the first new test.

- [ ] **Step 3: Implement `onGift(e)`**

Guard `!(e.delta > 0)`. `v.coins += delta * coins`, recompute `cls = classFor(v.coins, g)`. `pts = delta * giftPoints(coins) * (sync ? syncMul : 1)`. In `round`: join trailing (`'gift'`) if no crew, add `pts` to that gate's `pool.gift`, `clash.volley(...)`, emit `gift`. Otherwise add `pts` to `v.banked.gift`, emit `gift(v, null, n, ...)` (the page fires celebration seekers). `join()` already moves `banked.gift` into `pool.gift`.

- [ ] **Step 4: Run to verify they pass**: Run: `npm run check 2>&1 | grep -E 'gate:|checks passed|Error'`. Expected: all ok.

- [ ] **Step 5: Commit**: `git commit -am "Gate: deterministic gift charge with soft cap, banking and badges"`

---

### Task 3: Commands, status() and snapshot v2

**Files:**
- Modify: `public/js/gate/rules.js`
- Modify: `scripts/check.mjs` (gate block)

**Interfaces:**
- Produces:
  - `command(c)` types: `gate:round` (start next round now, from any phase, no result), `gate:end` and alias `gate:depart` (lock now, only in `round`), `gate:skip` (from `lock`/`cutscene` start next round), `gate:light {gates: number[]}` (1-based; sets `nextLit`: dedupe, keep 1..13, pad from rotation skipping current `lit` and chosen ones), `gate:dial {n}` (= `gate:light {gates:[n]}`), `gate:charge {gate, value}` (1-based lit gate: `pool = {free: value, gift: 0}`), `gate:strength {value}` (all lit gates), `gate:clear` (remove all members, wardens refill), `gate:time {text}` (unchanged).
  - `status()`: `{mode: 'gate', phase, round, t: Math.ceil(t), lit: [{gate, dest, era, charge, fighters, kos}], leader, trailing, sync, timeMsg, last: {round, gate, dest, era, fighters, helpers: string[]} | null, ascended}`; `gate`, `leader`, `trailing` are 1-based; `charge = Math.round(100 * chargeOf(gi) / Math.max(chargeGoal, leaderCharge))`. Uses counters, never sorts a full roster.
  - `serialize()`: `{v: 2, round, phase, t, pointer, lit, nextLit, pool: [[gi, free, gift]], viewers: Viewer-rows (last 500 by seq), crews: [[gi, [ids in seq order]]], last, ascended, timeMsg}`.
  - `restore(s)`: v2 mid-`round` restores everything and re-adds members to `clash` in seq order; v2 in `lock`/`cutscene` keeps `last` and calls `startRound()`; anything without `v === 2` (v1) keeps coins from `s.line[].coins` and `s.banked` entries as viewer coins (badges), then `startRound()`.

- [ ] **Step 1: Write the failing tests**

```js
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
test('gate: status values are finite and shaped for the server', () => {
  const { gt } = mk();
  gt.handle(chat('s', String(gt.lit[2] + 1)));
  const s = gt.status();
  assert.equal(s.mode, 'gate');
  for (const k of ['round', 't', 'leader', 'trailing', 'ascended']) assert.ok(Number.isFinite(s[k]), k);
  assert.equal(s.lit.length, 3);
  for (const l of s.lit) for (const k of ['gate', 'charge', 'fighters', 'kos']) assert.ok(Number.isFinite(l[k]), k);
});
test('gate: snapshot mid-round and mid-cutscene loses nobody', () => {
  const A = mk(), B = mk(), C = mk();
  A.gt.handle(chat('m', String(A.gt.lit[1] + 1))); A.gt.handle(like('m', 7)); A.gt.handle(gift('m', 100));
  B.gt.restore(JSON.parse(JSON.stringify(A.gt.serialize())));
  assert.equal(B.gt.viewers.get('m').crew, A.gt.lit[1]);
  assert.equal(B.gt.chargeOf(A.gt.lit[1]), A.gt.chargeOf(A.gt.lit[1]));
  assert.equal(B.gt.t, A.gt.t);
  run(A.gt, A.w.gate.roundSeconds + A.w.gate.lockSeconds + 0.2); // in cutscene
  C.gt.restore(JSON.parse(JSON.stringify(A.gt.serialize())));
  assert.equal(C.gt.phase, 'round');
  assert.equal(C.gt.last.members[0].id, 'm');
  assert.equal(C.gt.viewers.get('m').coins, 100);
});
test('gate: a v1 snapshot restores safely and keeps badge coins', () => {
  const { gt } = mk();
  gt.restore({ pointer: 4, line: [{ id: 'old', name: 'Old', avatar: '', gate: 2, coins: 1000, cls: 3, seq: 1 }], choices: [['old', 2]], banked: [['b', 10]], strength: 50, charter: null });
  assert.equal(gt.phase, 'round');
  assert.equal(gt.viewers.get('old').coins, 1000);
  assert.equal(gt.viewers.get('b').coins, 10);
  assert.equal(gt.lit.length, 3);
});
```

- [ ] **Step 2: Run to verify they fail**: `npm run check 2>&1 | tail -5`. Expected: FAIL.
- [ ] **Step 3: Implement** `command`, `status`, `serialize`, `restore` per the Interfaces block.
- [ ] **Step 4: Run to verify they pass**: `npm run check 2>&1 | grep -E 'gate:|checks passed|Error'`. Expected: all ok.
- [ ] **Step 5: Commit**: `git commit -am "Gate: round commands, status and v2 snapshot with v1 fallback"`

---

### Task 4: Fight simulation (`Clash`)

**Files:**
- Modify: `public/js/gate/clash.js` (replace the stub)
- Modify: `scripts/check.mjs` (gate block)

**Interfaces:**
- Produces:
  - `export const STATIONS = [{x: 150, y: 640}, {x: 570, y: 560}, {x: 360, y: 820}]` (indexed by position in `lit`).
  - `class Clash { constructor(env: {weights(), onKo(gi, killerId|null, victimId|null, source: 'attack'|'seeker'), onAttack(a)}) }`
  - `fighters: Fighter[]`, `Fighter = {key: number, gi, station: 0|1|2, slot, id: string|null, warden: boolean, name, avatar, cls, hp, max, atb, x, y, alive, respawnT}`; `reserve: Map<gi, Member[]>`.
  - `setLit(gis)`, `add(gi, member)`, `remove(id)`, `clear()`, `update(dt)`, `volley(gi, viewerId, n, dmg)`, `count(gi): {members, alive}`.
  - `Attack a = {key, gi, fromKey, toKey, source, dmg, fx, fy, tx, ty, lands}` (`lands` = sim time when damage applies).
- Rules (no `Math.random`):
  - `setLit` creates `minFighters` wardens per gate (`warden: true`, `id: null`).
  - `add`: replaces the lowest-slot warden of that gate; else appends if `< maxFightersPerCrew`; else pushes to `reserve`.
  - `remove(id)`: the fighter becomes a warden if alive count would fall below `minFighters`, else is removed; first reserve member takes the slot.
  - Position: `x = st.x + cos(slot*2.4) * (22 + 9*floor(slot/4))`, `y` likewise with sin, plus a ±3 px bob from `sin(time*2 + slot)`. Clamp so `x < 632` when `y >= 640`.
  - ATB: initial `atb = (slot * 0.137) % 1`; fills by `dt / attackSeconds`; at 1 pick the nearest living fighter of another lit gate (ties: lower `gi`, then lower `slot`), schedule an attack landing after `attackTravel`, emit `onAttack`.
  - Landing: if the target is dead, retarget to the nearest living enemy of the target's gate, else any enemy, else hold. `hp -= dmg`; at ≤ 0: `alive = false`, `respawnT = respawnSeconds`, `onKo(attackerGi, attacker.id, victim.id, source)`. On respawn the victim (if a member and the gate has reserve) moves to the reserve tail and the reserve head takes the slot.
  - `volley(gi, viewerId, n, dmg)`: if `n > maxVolley`, use `maxVolley` attacks of `dmg * n / maxVolley`. Targets in order of enemy fighters sorted by `(hp asc, gi asc, slot asc)`, round robin; attack `i` lands at `time + attackTravel + i * 0.04`. With no living enemy, add the damage to `held[enemyGi]` for the lowest enemy `gi`; `held` damage is applied to the next fighter of that gate that becomes alive.

- [ ] **Step 1: Write the failing tests**

```js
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
```

- [ ] **Step 2: Run to verify they fail**: `npm run check 2>&1 | tail -5`. Expected: FAIL (stub).
- [ ] **Step 3: Implement `Clash`** per the Interfaces block. `onAttack` is emitted when an attack is scheduled (so the page can launch the visual at fire time).
- [ ] **Step 4: Run to verify they pass**: `npm run check 2>&1 | grep -E 'clash:|checks passed|Error'`. Expected: all ok.
- [ ] **Step 5: Commit**: `git commit -am "Gate: deterministic crew fight simulation"`

---

### Task 5: Wire the fight into the rules (KO charge, gift volleys, soak, perf sim)

**Files:**
- Modify: `public/js/gate/rules.js`
- Modify: `scripts/check.mjs` (gate block)

**Interfaces:**
- Consumes: `Clash` (Task 4).
- Produces: `GateTerminal` creates `this.clash = new Clash({weights: env.weights, onKo: (gi, killerId, victimId, src) => this.onKo(gi, killerId, victimId, src), onAttack: (a) => this.emit('attack', a)})`. `onKo`: a KO with `killerId === null` (a warden's kill) adds no charge; otherwise `src === 'seeker'` adds `perKO` to `pool.gift`, else to `pool.free`; credits `kos` to the killer viewer; emits `ko(gi, killerId, victimId, src)`. Members are added to and removed from the clash in `join`, `startRound`, `gate:clear`, `restore`.

- [ ] **Step 1: Write the failing tests**

```js
test('gate: attack KOs charge the free pool, seeker KOs the gift pool', () => {
  const { gt, w } = mk();
  const a = gt.lit[0];
  gt.handle(chat('k', String(a + 1)));
  gt.onKo(a, 'k', null, 'attack');
  assert.equal(gt.pool.get(a).free, w.gate.perKO);
  gt.onKo(a, 'k', null, 'seeker');
  assert.equal(gt.pool.get(a).gift, w.gate.perKO);
  assert.equal(gt.viewers.get('k').kos, 2);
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
```

- [ ] **Step 2: Run to verify they fail**: `npm run check 2>&1 | tail -5`. Expected: FAIL.
- [ ] **Step 3: Implement the wiring** per the Interfaces block.
- [ ] **Step 4: Run to verify they pass**: `npm run check 2>&1 | grep -E 'gate|clash|checks passed|Error'`. Expected: all ok, avg printed.
- [ ] **Step 5: Commit**: `git commit -am "Gate: KOs charge their gate; fight wired into rounds"`

---

### Task 6: Bigger portal, station mouths, fighters and projectiles on the page

**Files:**
- Modify: `public/js/gate/view.js` (world layer)
- Create: `public/js/gate/fighters.js`
- Modify: `public/js/gate/main.js` (pools, draw order, perf mark)

**Interfaces:**
- Consumes: `gt.clash.fighters`, `STATIONS`, `gt.lit`, `gt.phase`, `gt.t`, `gt.chargeOf`, `gt.leader()`, events `attack`, `ko`, `lock`, `slam`, `cutscene`.
- Produces:
  - `view.js` exports `GX = 360`, `GY = 610`, `R = 190`, `HR = 168`. Background cache key includes `R` and `GY`.
  - `GateView` methods: `drawWorld(ctx, gt, w, time, dt, S)` (portal), `slam(gi)`, `lock(gi)`, `cutscene(result)`; each lit gate gets a **station mouth**: a small ring (radius 34) in the gate's colour at its `STATIONS` point; `slam(gi)` collapses that mouth with an `fx.ring` shockwave and bursts its fighters into motes pulled to the centre.
  - `fighters.js`: `export function drawFighters(ctx, clash, gates, S, time)`; per-fighter cached sprite via `unitSprite({r: 20, S, img: avatarImage(avatar), pix: pixelAvatar(id||key, c1, c2, warden), ring: gateColor, elite: cls >= 3, npc: warden})`, rebuilt only when the key (`S|loaded|cls|gi`) changes. Name tags (TEXT, ≥ 14 px) only for the top 3 per crew by `kos` and for fighters that joined < 2 s ago.
  - `main.js`: `const fx = new FX(); const proj = new Projectiles();` adapter `{targetInfo(key) -> shared INFO {x, y, r: 16, alive}, retarget: () => null, onProjectileHit(o) -> fx.burst only}`; on `attack`: `source === 'seeker'` → `proj.seeker(...)` else `proj.bolt(...)` toward the target fighter; on `gift` with `gi === null`: celebration seekers toward `(GX, GY)`. Draw order: `view.drawWorld` → `drawFighters` → `proj.draw` → `fx.drawWorld` → bloom → HUD → `fx.drawTexts(hctx, ...)`. Perf marks `update`, `fight` (clash draw + proj + fx), `world`, `hud`. `setQuality`: level ≥ 1 sets `fx.max = 1800` and disables seeker smoke.
- Energy: ring spin, ripple speed and glyph glow scale with `chargeOf(leader) / chargeGoal` (clamped 0..1.5) and rise in the last 10 s; the central horizon tints toward the leader's gate colour. Three charge arcs (outer radius `R + 30`) sit around the ring in the lit gates' colours, length proportional to each gate's `status().lit[].charge`.
- Cutscene world beats (from `cutscene(result)`, timed by `gt.t`): 0-2 s portal scale 1 → 1.9; 2-7 s up to 24 member avatars arc from their station into the centre (reuse the old walker arc), then "+N"; 7-10 s radial warp streaks and glyph band spin-up; 10-12 s settle. Empty result: 5 s, scale up and settle only.

- [ ] **Step 1: Implement** the view/fighters/main changes above. Remove `drawStrength`, `drawLounge`, `drawWalkers` (keep the arc math for the cutscene), and the `ticket/boardLate/open/seal` methods.
- [ ] **Step 2: Headless check**: start `PORT=3131 node server.js` in the background, then run a Playwright script (`chromium.launch()`, viewport 720x1280, `deviceScaleFactor: 1`) on `http://localhost:3131/gate?demo&nobloom`: wait 8 s, screenshot to the scratchpad, then evaluate `window.__gate.perf()`; then `window.__gate.gt.command({type:'gate:end'})`, screenshots at +1 s, +6 s and +10 s.
  Expected: no console errors; fighters visible at three stations; `perf().total` average < 5 ms; screenshots show slam and cutscene beats; nothing readable in the safe zones (check with `?safe`).
- [ ] **Step 3: Commit**: `git add public/js/gate/view.js public/js/gate/fighters.js public/js/gate/main.js && git commit -m "Gate: bigger portal, station mouths, fighters and seekers"`

---

### Task 7: HUD (clock, scoreboard, legend, countdown, cutscene card)

**Files:**
- Modify: `public/js/gate/view.js` (HUD layer)

**Interfaces:**
- Consumes: `gt.status()` fields (Task 3), `gt.helpers`, `gt.last`, `gt.phase`, `gt.t`.
- Produces (layout, design units):
  - Clock panel y 132-250: left half unchanged; right half `ROUND 12` and `m:ss` of the phase (`LOCKING` / `ASCENDING` in lock and cutscene); time message at y 238. All text ≥ 14 px (fixes `view.js:548`).
  - Scoreboard y 256-370 replaces the departure board: 3 rows at y 286, 318, 350: gate tag `[7]`, `NAME · ERA` (squeezed to fit), crew count, charge bar (width ∝ `lit[].charge`), a leader marker. Fixes `view.js:593`.
  - Legend (box unchanged, x 476-632, y 872-1167) rows: `TYPE 3 · 7 · 11 = JOIN A CREW` (live numbers), `TAP = JOIN THE CREW THAT'S BEHIND`, `SHARE = BIG CHARGE`, `GIFT = SEEKERS + BADGE`, class ladder as today; rows flash on the matching event.
  - Last 10 s of a round: large countdown numerals centred over the portal (y ~610), ≥ 48 px.
  - Cutscene card (x 60-620): 7-10 s title `GATE 7 · MARS DOME ONE` / `2142 AD` / `CREW OF 14 ASCENDS` at y 300-560; 10-12 s `TOP HELPERS` with up to 3 names at y 620-720. Empty result: `THE GATE OPENS, NO CREW ABOARD`. HUD outside the card dims to 35% during 0-12 s.
  - Ticker disclaimer line: replace pass/ticket wording with "On-screen game. Crews, badges and gates are visual effects."
  - Remove the boarding-pass card (`drawCard`) and its 12 px labels.

- [ ] **Step 1: Implement** the HUD per the layout.
- [ ] **Step 2: Headless check**: same Playwright flow as Task 6 with `?demo&safe`; screenshot mid-round, at 8 s left, in the cutscene title beat and helpers beat. Expected: no text inside the shaded safe zones, all labels legible, no console errors, `perf().hud` average < 1.5 ms.
- [ ] **Step 3: Commit**: `git commit -am "Gate: round HUD, scoreboard, countdown and cutscene card"`

---

### Task 8: Page events, voice, sound, music and demo crowd

**Files:**
- Modify: `public/js/gate/main.js`

**Interfaces:**
- Consumes: rules events (Tasks 1-5), `Sfx`, `Voice`, `say()` gated by `gate.voice`.
- Produces: `on` handler map for `round, join, remember, homeLit, charge, lead, ten, gift, attack, ko, lock, slam, cutscene, sync, timeMsg`. Remove handlers for `choose, ticket, charter, full, tier, dial, seal, open, board, close` and the `setTimeout` voice follow-up.
- Voice lines (exact copy):
  - `round`: "Gates {a}, {b} and {c} are open. Pick your crew."
  - `lead` (at most once per `leadVoiceGap` s): "Gate {n} takes the lead."
  - `ten`: "Ten seconds."
  - `lock`: "Gate {n} locks in."
  - `cutscene` (non-empty): "Ascending to {dest}, {era}." Empty: "The gate opens with no crew aboard."
  - `homeLit`: "{name}, your gate is lit."
- SFX: `round` → three rising tones (one per lit gate); `slam` → low impact (`Sfx.tone(90, 40, 0.5, 'sawtooth', ...)` plus noise burst); `cutscene` → the old open noise sweep as the warp; `ko` → short click throttled with `Sfx.gate('ko', 80)`.
- Music: drone and soundtrack intensity = `0.4 + 0.6 * (1 - t / roundSeconds)` in `round`, plus a step in the last 10 s; duck under voice in `cutscene`. Replace every read of `gt.strength` / `'open'` / `'dial'`.
- Demo crowd (`?demo`): every 1.8 s a mock chat of a lit gate number (`gt.lit`), plus mock likes every 0.7 s and a mock gift every 9 s.
- `window.__gate` keeps `{gt, view, weights, mock, fps, perf, CLASS_COLORS}` and adds `fx`, `proj`.

- [ ] **Step 1: Implement** the handler map and audio changes.
- [ ] **Step 2: Headless check**: Playwright on `/gate?demo`: run 110 s (one full cycle), collect console errors and the sequence of `window.__gate.gt.phase` sampled each second. Expected: phases go `round → lock → cutscene → round`, no errors, round number increments.
- [ ] **Step 3: Commit**: `git commit -am "Gate: round voice lines, sound, music and demo crowd"`

---

### Task 9: Server, director, health and chat bot

**Files:**
- Modify: `server.js` (`/api/health` gate block near line 100; owner commands near lines 256-267 and the comment near 183)
- Modify: `src/chatbot.js` (`buildGateMessages`)
- Modify: `public/director.html` (Ascension Time card, lines ~67-99), `public/js/director.js` (gate meta ~64-66, handlers ~68-84)
- Modify: `scripts/check.mjs` (add a chat-bot block after the gate block)

**Interfaces:**
- Consumes: `status()` shape from Task 3.
- Produces:
  - Health gate block: `{fps, res, cpuMs, quality, phase, round, t, lit: [gate numbers], leader, fighters (sum of lit[].fighters), seenSecondsAgo}`.
  - Owner commands: `!round` → `gate:round`; `!end` and `!depart` → `gate:end`; `!skip` → `gate:skip`; `!light 3 7 11` → `gate:light {gates}` (up to 3 numbers 1-13, deduped); `!charge 7 80` → `gate:charge {gate, value}`; `!dial`, `!time`, `!strength` unchanged.
  - `buildGateMessages(s, w)` returns `[{text, prio}]`: prio 3 when `s.last && s.last.round === s.round - 1` or `s.phase === 'cutscene'`: "Round {r}: Gate {n} ({DEST}) wins and warps to {ERA}. Top helpers: {a, b, c}." (drop the helpers clause when empty); prio 2 in `round`: "Gates {a}, {b} and {c} are lit ({t}s left). Type {a}, {b} or {c} to join a crew. A tap joins the crew that is behind."; prio 1: welcome "Welcome to {title}! Type a lit gate number to join a crew and fight for it.", charge "Taps, chat, shares and knockouts charge your crew's gate.", the single gift line "Gifts launch seekers for your crew and raise your on-screen badge.", and the clock line. Every text is cut to 150 characters on a word boundary.
  - Director card: intro "90 s rounds: 3 gates light up, viewers join crews by typing the number or tapping, crews fight, the leader ascends."; meta `round N · phase m:ss · lit 3/7/11 · charge 42/61/18 · fighters 12/8/5 · leader 7 · last: gate 3 → DEST (a, b, c) · fps/res/cpu · seen Ns ago`; buttons `Viewer joins a lit gate` (mock chat with `g.lit[0].gate` from the last status), `500 taps`, `Share`, `Rose (badge + seekers)`, `Galaxy (badge + seekers)`, `Lion (badge + seekers)`, `Start round now` (`gate:round`), `End round now` (`gate:end`), `Skip cutscene` (`gate:skip`), `Clear crews` (`gate:clear`, confirm "Remove everyone from all crews?"); input row `Light gates` → `gate:light`. Owner-command note lists the new commands. Remove "ticket" and "charter" wording.

- [ ] **Step 1: Write the failing chat-bot tests**

```js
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
      assert.ok(msgs.filter((m) => /gift|coin/i.test(m.text)).length <= 1);
    }
  });
}
```

- [ ] **Step 2: Run to verify it fails**: `npm run check 2>&1 | tail -5`. Expected: FAIL (old lines read `s.line`/`s.capacity`, or "ticket"/length).
- [ ] **Step 3: Implement** the chat bot, server and director changes per the Interfaces block. Export `buildGateMessages` if it is not exported yet.
- [ ] **Step 4: Run to verify it passes**: `npm run check 2>&1 | grep -E 'chat bot|checks passed|Error'`. Expected: ok.
- [ ] **Step 5: Manual check**: start `PORT=3131 node server.js`, open `/director` and `/gate?demo` in Playwright, click `End round now`, `Skip cutscene`, `Light gates` with `3 7 11`; expected: the gate page reacts and the meta line updates; `curl -s localhost:3131/api/health` shows the new gate block.
- [ ] **Step 6: Commit**: `git commit -am "Gate rounds: server commands, health, director card and chat bot lines"`

---

### Task 10: Docs and whole-branch verification

**Files:**
- Modify: `CLAUDE.md` (Gate Terminal section: round cycle, crews, wardens, charge sources and soft cap, commands and owner chat list, wording rules extended to crews: free actions first, one gift line, never ask a crew to gift to win)
- Modify: `deploy/GOOGLE_CLOUD.md` (Ascension Time notes: new director buttons and owner commands, `/api/health` gate fields)

- [ ] **Step 1: Update both docs.**
- [ ] **Step 2: Full verification**: `npm run check` (expected: `N checks passed`, exit 0); Playwright on `/gate?demo` at viewport 1080x1920 (`?res=1080`) for 120 s: record `window.__gate.perf()` every 10 s (expected: `total` < 5 ms average), console errors (expected: none), and save screenshots at `deviceScaleFactor: 2` of mid-round, last 10 s, slam and the cutscene title for the host.
- [ ] **Step 3: Commit and push**: `git commit -am "Docs: Ascension Time crew clash rounds"` then `git push origin claude/confident-pascal-8nd2c3`.
