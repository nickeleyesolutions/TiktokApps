# Arcade Arena: notes for Claude Code

A neo-arcade, Final Fantasy ATB-style battle game for TikTok LIVE. Left team vs
right team. Viewers join by typing in chat, gifts launch homing seekers and
trigger big moments, and a whale-tier gift lands the final blow.

## Run

```bash
npm install
npm start                      # http://localhost:3000 (stage) and /director
npm run check                  # unit tests + 20 min headless battle simulation
npm run build:demo             # dist/arena-demo.html, single file, offline demo
npm run live-test -- NAME 60   # connect to a live room, print event counts, save a recording
npm run find-live              # which accounts in scripts/live-candidates.txt are live now
node server.js --user NAME     # connect to a live room on start
node server.js --record        # write every event to recordings/*.jsonl
node server.js --replay recordings/FILE.jsonl --speed 2 --loop
```

Env: `PORT`, `TIKTOK_USERNAME`, `SIGN_API_KEY` (Euler Stream key, optional), `TIKTOK_PROXY` (socks5h:// or http:// proxy for TikTok traffic, see DEVICE_BLOCKED notes),
`DIRECTOR_KEY` (locks /director and stage controls behind `?key=`),
`AVATAR_HOSTS` (extra TikTok image CDN hosts for the avatar proxy).

## Architecture

```
TikTok (tiktok-live-connector) --+
mock crowd / test bench ---------+--> normalizer --> server bus --> stage (OBS)
replay file ---------------------+                       ^             |
director (phone) --- cmd / weights / mock ----------------+    status <-+
```

- `server.js`: Express + Socket.IO hub, owner chat commands, record/replay, hall of fame.
- `src/tiktokBridge.js`: connection manager, exponential backoff + jitter reconnect.
- `src/weightsStore.js`: `config/weights.json` merged over defaults. Edits on disk hot-apply. On load, a gate block with keys from the old boarding /gate (`tiers`, `capacity`, ...) loses them and its `perShare`/`perFollow` (same names, now charge points), once.
- `src/avatarProxy.js`: same-origin avatar proxy + cache (see "Hard rules").
- `src/recorder.js`: JSONL record and replay of normalized events.
- `src/chatbot.js`: auto chat messages. Always builds a suggestion for the director (copy and paste); optionally posts it from a second account via the connector's `sendMessage` (env `SIGN_API_KEY`, `CHATBOT_SESSIONID`, `CHATBOT_TT_TARGET_IDC`, plus the `bot.chat` weight). Never more than one post per 45 s, no repeats within 10 min.
- `public/js/shared/`: code that runs in both Node and the browser.
  - `defaults.js`: every tunable number (`DEFAULT_WEIGHTS`), director slider `SCHEMA`, `THEMES`.
  - `normalizer.js`: raw TikTok payloads to small game events (gift streak math lives here).
  - `mock.js`: payload builders in the connector's real shape + chaos crowd.
- `public/js/` (stage):
  - `main.js`: boot, render loop, resolution, socket vs offline demo mode, hot reload.
  - `backdrop.js`: LAYER 1. Procedural synthwave or a file from `public/assets/`.
  - `hyper.js`: LAYER 1.5, the dimension layer. `HyperCube` (N-D cube: tesseract, penteract) and `HyperField` (low-res WebGL2 shader: aurora, hyperspace, kaleidoscope, fractal lattice). Fades in by dimension level.
  - `combat.js`: LAYER 2 and all game rules (`Battle`). Draws cores, units, boss, cinematics.
  - `seekers.js`: pooled homing seekers and bolts. Knows nothing about rules.
  - `fx.js`: pooled particles, rings, lightning, slashes, damage numbers.
  - `post.js`: WebGL2 pass over layers 1+2: bloom, scanlines, aberration, vignette, curvature, pixelate, glitch, grading.
  - `hud.js`: LAYER 3 on its own canvas so text stays sharp.
  - `audio.js`: procedural Web Audio SFX, chiptune `Music` loop (intensity follows the battle), Web Speech announcer.
  - `crowd.js`: room-wide hooks: crowd votes (polls), room goals (like / follow / share ladders), hype meter.
  - `randonaut.js`: random anomalies (attractor, void, themed anomaly) steered by chat intention words.
  - `textcache.js`: cached text sprites for HUD labels, names and damage numbers.
  - `panel.js`: control UI shared by `/director` and the in-stage drawer (`~` key or gear).

Normalized events (the only shapes `Battle.handle` sees):
`chat {user,text}`, `gift {user,gift:{id,name,coins,streakable},delta,total,end}`,
`like {user,count}`, `share {user}`, `follow {user}`, `viewers {count}`.
`user = {id, uid, name, avatar, isMod, isSub, isFollower, isAnchor}`.

## Resolution policy (decided)

All game code uses fixed **720 x 1280 design units** (`W`, `H` in `util.js`).
The canvases are scaled by `S = renderWidth / 720`. `render.resolution` is a
toggle: `auto` (match the OBS source), 720, 1080, 1440 (supersample), 2160.
Stream output resolution is an OBS setting, separate from this.

So 720p vs 1080p never touches game code. Rules that keep it that way:
- Never hardcode pixel sizes in output pixels. Multiply by `S` only at draw setup.
- Post-processing sizes (scanline pitch, pixelate) are in design units, scaled by `S` in `main.js`.
- Sprites are cached per `S`; the cache key includes `S`.

Recommended starting setup: OBS canvas and output 1080x1920, 30 fps, about
6000 kbps; stage at `resolution: 1440` for supersampled edges if the GPU has
headroom. Weak upload: output 720x1280 at 30 fps, about 3200 kbps. Sources for
these numbers are under "Research notes".

## Game rules (current)

- **Join**: chat `a`/`b` (configurable). Units fill 12 slots per side, extra viewers queue as reserve. Any later chat = small "rally" (ATB boost).
- **ATB**: each unit fills a gauge (`atb.baseSeconds`), lunges, fires a bolt. `combat.coreFocus` splits bolts between the enemy core and enemy units.
- **Stacks** (team-wide, x99, decay over time, soft-capped via `soft()` in `combat.js`): haste (ATB speed), bravery (damage), barrage (core turret seekers).
- **Gift tiers** by coin value (`gifts.tier2/3/4`, name overrides in `gifts.overrides`):
  1. Seekers volley + bravery + barrage
  2. Surge: gifter's unit becomes elite (turret ring) + haste + bigger volley
  3. Storm: lightning on every enemy unit + core hit
  4. Grand Summon: 6 s pixel-leviathan cinematic + beam
  Damage = `count * powerScale * coins^exponent` (sublinear).
- **Combos**: streak totals crossing `gifts.comboThresholds` fire a shockwave that wipes NPCs.
- **Likes**: fill team mana; every `mana.likesPerCast` casts a meteor shower. Enemy likes also build your stagger.
- **Shares**: 10 s shield on the sharer's unit + barrage. **Follows**: haste.
- **Stagger**: fills from damage taken. Full = `stagger.damageMul` damage taken for `stagger.durationSeconds`.
- **Limit**: fills from damage taken + combos. Full = next tier >= `limit.triggerTier` gift plays a Limit Break.
- **Execution gate**: normal damage cannot take a core below `execution.gatePct`. Gate window: chip damage only, a gift of tier >= gate tier from the attackers executes (round ends, executioner enters the Hall of Fame). Defenders answering with the same tier get Phoenix Revive. Timer out = Second Wind heal, finisher tier drops by one (down to `minTier`); after `maxSecondWinds` the gate collapses by itself so rounds always end.
- **NPC spawner** ("devil side"): keeps at least `npc.minA` / `npc.minB` units per side.
- **Commanders**: the top 3 session gifters per team sit above their core as crowned turrets (`commanders.*`). Losing the #1 seat triggers a "NEW COMMANDER" callout, which is the whale-vs-whale hook.
- **Underdog bonus**: a team behind by `underdog.gapPct` HP points gets `underdog.mul` gift power (badge in the stack row).
- **Bounties**: every `bounty.everySeconds` each side's top damage dealer is marked; whoever KOs them pays their team limit + bravery.
- **First gift bonus**: a viewer's first gift of the session gets `firstGift.mul`.
- **Subscribers** (`isSub`): unit HP x `subs.hpMul`, ATB x `subs.atbMul`, inner white ring.
- **Summon variants**: tier-4 gifts below `gifts.orbitalCoins` play the Leviathan, at or above it the Orbital Strike.
- **Dimensions (evolution)**: shared energy from coins, likes, shares, joins and rift wins climbs D1 ARCADE, D2 AURORA (+25% seekers per volley), D3 TESSERACT (+10% gift power, tesseract cages around the cores), D4 KALEIDOSCOPE (+15% turn speed, orbit rings on units), D5 FIFTH DIMENSION (+25% gift power, 5D penteract). Energy drains (`ascension.decayPerSec` x level), so the room must keep feeding it; a level drops below 85% of its threshold. Each level-up plays a screen fold (post `uWarp`) and a callout. HUD: the center hex shows the level, its ring shows progress.
- **Rifts (countdown buffs)**: every `rifts.everySeconds` (never during a gate or cinematic) a rift warns for `warnSeconds`, then both teams race for `durationSeconds`. Types rotate in order: LIKE STORM (likes, HYPERDRIVE turns x1.6), GIFT RUSH (gift count, PRISM SHIELD base -30% damage + unit shields), UNITY CALL (chat messages, SWARM +15 barrage +15 haste), COIN SURGE (coins, PHASE SHIFT gifts x1.5). First team to the goal wins the buff for `buffSeconds`; nobody reaching it = rift collapses. Goals scale to the room's recent per-second rates (`goalScale`, with per-type floors and caps), so small and big rooms both get winnable races.
- **Onboarding (from the first live-room test: nobody types A/B in a room that does not know the game)**: a like enlists the viewer on the underdog side and fires heart missiles (`likes.*`); any chat message enlists (`chat.autoJoinAny`); typing A/B still picks a side; people entering get a "HI NAME, TAP LIKE TO ATTACK" line; the always-on HOW TO PLAY legend (bottom right) flashes the row of whatever someone just did.
- **Randonaut events**: at random gaps (exponential, `randonaut.meanSeconds`, floor `minSeconds`), a random point gets a "quantum lock" scan, then becomes an ATTRACTOR (teams race with likes to claim it; the reward is drawn at random), a VOID (swallows projectiles), or an ANOMALY themed by the chat's most-typed intention word in the last 45 s (fire, ice, storm, light, void; 3+ votes, else random). Randomness uses Web Crypto (`cryptoRandom`), with `env.entropy()` as a hook for an external source. Randomness only touches free actions; gifts are never part of a random draw.
- **Rotating guide card** (`guide.oracle`): always on screen, flips to a new "GIVE x / UNLOCK y" card every `guide.cardSeconds` and moves between three safe slots every two cards. Live state (gate open, limit ready, rift running, underdog) jumps the queue every other card. Turning `guide.oracle` off restores the old transient guide.
- **Music**: procedural chiptune; D3+ adds a pad, each dimension adds tempo, kick drums drive a beat pulse used by bloom and the hyperfield; speeds up and adds layers during stagger / happy hour / boss (level 1) and the execution gate (level 2), ducks under cinematics, stops on the victory screen.
- **Unit classes** (`classes.*`): every viewer gets KNIGHT, MAGE, RANGER, CLERIC or ROGUE from a hash of their id (same class every visit), and can switch by typing the class word (aliases: tank, wizard, archer, healer, assassin...) with a `switchCooldown`. Knight: more HP + armor. Mage: 3 arcane seekers per turn. Ranger: faster turns, fast bolts, hunts the lowest-HP enemy. Cleric: heals the weakest ally each turn, weaker bolt. Rogue: every `every`-th hit is a BACKSTAB x`crit` (a counter, not a roll). Classes touch free actions only; gift effects are unchanged. Badge on the unit, class name under the name tag.
- **Crowd votes** (`polls.*`): every `everySeconds` (not during rifts, gates, cinematics, boss) the room gets 3 options from a rotating list (BOSS, RAIN, PARTY, RIFT, WARP, RALLY) and types one word. One vote per viewer (changeable), majority wins, ties go to the first option shown, fewer than `minVotes` voters = nothing happens. Rifts wait while a vote is open. Director button "Crowd vote now", owner command `!vote`.
- **Room goals** (`goals.*`): shared ladders for likes, follows (first follow per viewer) and shares. Each step rewards both teams: likes = HYPERDRIVE, follows = happy hour, shares = shields on every unit, plus dimension energy. Progress bars sit under the LIKE / SHARE / FOLLOW rows of the HOW TO PLAY panel.
- **Host bot** (`bot.*`): the ARENA BOT bubble above the legend rotates short calls to action (goals, classes, votes soon, final blow) and greets new arrivals; the top ticker mixes the same tips into the Hall of Fame.
- **Announcer voice** (`audio.voice`, `voicePitch`, `voiceRate`): picks an installed female voice by name (Aria, Jenny, Zira, Google UK English Female, Samantha...) and raises pitch if none is installed. Which voices exist depends on the OS and browser.
- **Boss invasion**, **happy hour**: director buttons or owner chat commands.

## Gate Terminal (/gate, second show format)

A separate stage page on the same server: `public/gate.html`, `public/js/gate/`. The show is called ASCENSION TIME (`gate.title`).
The arena at `/` is untouched; LIVE Studio switches between them by URL.
Branch `arena-v1-stable` is the arena before this was added (`deploy/update.sh arena-v1-stable` reverts the VM; coming back needs `git checkout` first, see `deploy/GOOGLE_CLOUD.md`).
Design: `docs/superpowers/specs/2026-12-19-ascension-crew-clash-design.md`.

- **Round cycle** (`gate.roundSeconds` 90, `lockSeconds` 3, `cutsceneSeconds` 12, `emptyCutsceneSeconds` 5): phases `round` -> `lock` -> `cutscene` -> next round. At 0 the leading gate (highest charge, then more crew members, then the lower number) locks and the other lit gates slam shut; the cutscene shows the winning crew warping to its destination and era with its top 3 helpers (`helperWeights`: taps x1, chat lines x3, attack KOs x5; coins never count, so seeker KOs do not either). A winner with no crew members gets the short empty cutscene (THE GATE OPENS, NO CREW ABOARD). Crews empty at every round start. The winning crew stays on screen through the lock (drawn from the lock event's fighter snapshot, drifting toward the portal) and goes into the portal as motes when the cutscene starts; taps and shares in lock and cutscene flash their legend row and speed up the portal spin and warp (cosmetic).
- **Lit gates**: `litCount` (3) gates per round, rotating through all 13 by a pointer (1-3, 4-6, ...). The host can choose the next trio (`gate:light`); the rotation then moves past it, so the next automatic trio shares no gate with it.
- **Joining**: an exact pick of a lit gate (`7`, `gate 7`, `#7`, or a message that is only a destination word such as `mars` or `gate moon`) joins that crew. An exact pick of an unlit gate is remembered as the viewer's home gate (the last exact pick wins); when it lights in a later round they are auto-joined, if they did anything (chat, tap, share, follow, gift) in the round that just ended or the one before it (`lastRound`), and the voice says "NAME, your gate is lit". Absent viewers are not auto-joined, so they never hold the on-screen slots. One crew per viewer: a new exact pick moves them, and the charge they already earned stays with the gate that earned it. A tap, share or gift from someone in no crew joins the trailing crew (lowest charge, then fewer members, then the lower number). Other chat joins nothing; picks never charge.
- **Charge** (per lit gate per round, a free pool and a gift pool): taps `perTap` each, chat lines from crew members `perChat` (at most one per `chatCooldown` s per viewer), shares `perShare`, the first follow per viewer per session `perFollow`, KOs `perKO` (seeker KOs go to the gift pool). Gifts add `delta * chargePerCoin * coins^chargeExp` (x `syncMul` during a sync minute, `gate.syncTimes`) to the gift pool. A gate's charge is `free + G / (1 + G / giftSoftCap)`, so gifts are soft-capped per gate per round and free actions can always catch up. `chargeGoal` is "full energy" for the bars and the portal. Actions during lock and cutscene, and a follow from someone in no crew, are banked on the viewer and land in the crew they join next.
- **Fight** (`gate/clash.js`, `Clash`, no DOM, deterministic): each lit gate has a station; up to `maxFightersPerCrew` members fight on screen and the rest wait in reserve. Fighters fill a gauge (`attackSeconds`), fire at the nearest living enemy, and the hit lands after `attackTravel`; a KO'd fighter respawns after `respawnSeconds` (a reserve member rotates in). **Wardens** fill each lit gate up to `minFighters`, so an empty room still has a fight; a warden's KO charges nothing. A gift fires seekers for the giver's crew (`seekerSteps` by coin value, `seekerDamage` each) at the lowest-HP enemies; one volley is at most `maxVolley` attacks and keeps the total damage, and damage with no target alive is held, never dropped.
- **Badges** (`gate.classes`: PILGRIM, VOYAGER, FIRST CLASS, ARCHANGEL, ARK COMMANDER by session coins): cosmetic only (the badge colour on the fighter sprite, the ladder in the HOW TO PLAY legend). They change nothing in the round.
- `gate/rules.js` (`GateTerminal`, no DOM, tested in `check.mjs`): phases, rotation, crews, charge, gifts, results, commands, `status()` and the hot-reload snapshot (v2: the 500 most recently active viewers, every viewer with badge coins or banked charge, and every crew member; a v1 snapshot from the old boarding version keeps badge coins and starts a fresh round). Deterministic like the arena: no draws, no odds.
- `gate/view.js`: world layer (sky, sigil, floor, ring with glyph band, event horizon, guardian hologram from `gate.portrait`, charge arcs, station mouths, lock, slam and cutscene beats, motes) and HUD layer (ticker, clock + round timer, scoreboard, HOW TO PLAY legend, banners, last-10 s countdown, cutscene card). At portal scale 1 the sky, light pillar and ring band come from one cached canvas and the horizon disc without the hologram from another (rebuilt when the energy, quantized to 1/32, or the leader colour changes); with the CPU bloom the world raster cost shows up in `perf().world`, because the bloom reads the world canvas back. Measured in headless Chromium (`--disable-gpu --disable-webgl`, `/gate?demo&res=1080`, Dec 2026): about 10.6 ms in a round, about 23 ms during the cutscene zoom, 12.0 ms over a full cycle (the old boarding page: 11.8 ms); about 1 ms with `?nobloom`. `gate/fighters.js` draws the crews (cached sprites, name tags for the top 3 per crew and fresh joiners). `gate/glyphs.js`: procedural "Enochian-inspired" glyphs (not historical letter shapes) plus the 21 letter names.
- `gate/main.js`: socket (`role=stage`, `mode=gate`), demo mode (`/gate?demo`), CPU bloom (`?nobloom` turns it off), ambient drone + soundtrack, sound and voice lines (round open, takes the lead, ten seconds, locks in, ascending to, sync minute, your gate is lit), hot reload (`gate:snapshot`; a restored round goes on without a new announcement), `?preview` (no status reports), `window.__gate.perf()` (update, fight, world, hud, total ms).
- The server keeps the gate status apart from the arena status (`lastGate`, director event `gate`, `/api/health` field `gate`: fps, res, cpuMs, quality, phase, round, t, lit, leader, fighters, seenSecondsAgo); the chat bot talks about the gate while a gate page reported within 5 s (`buildGateMessages` in `src/chatbot.js`: the result of the round that just ended, from the lock until 30 s into the next round; the lit gates with the time left, while more than 20 s are left; evergreen lines). Helper names with a banned word (or "bet" as its own word) are left out of the result line. The chat bot's no-repeat check uses each message's key, so the countdown in the round line does not make it a new message.
- Commands (director and stage): `gate:round` (start a round now), `gate:end` (alias `gate:depart`: lock the round now), `gate:skip` (skip lock and cutscene), `gate:light {gates}` (up to 3 gates for the next round, padded from the rotation), `gate:dial {n}` (gate n lights next round), `gate:charge {gate, value}` (set a lit gate's charge), `gate:strength {value}` (set every lit gate's charge; both values are charge points, not percent: `chargeGoal` 300 is full energy, and status/director show charge as a percentage of `chargeGoal`, or of the leader's charge when higher, so `!charge 7 80` shows 27), `gate:clear` (empty all crews; wardens refill), `gate:time {text}`. Owner chat: `!round`, `!end` (or `!depart`), `!skip`, `!light 3 7 11`, `!charge 7 80`, `!dial 7`, `!time TEXT`, `!strength 80` (parsed in `src/gateCommands.js`; a missing, non-number or negative value is ignored). Never `!gate`: that one is the arena's.
- Wording rules (from the TikTok research notes below): crews, charge, badges and gates are described as on-screen effects; nothing promises a real-world return; the KJV verse sits in the ticker, never next to a gift line; free actions come first in every explanation (type a number, tap, chat, share), gifts last; the chat bot has exactly one line that mentions gifts, and it describes what a gift does (seekers, badge); never ask a crew to gift to win (no "gift to win", no "your gate needs gifts"); sync minutes are announced on screen, not in chat; joining a crew is free (chat or a tap), gifts are never required to join; never show or post bet, jackpot, raffle, lottery, ticket, payment or donate.
- Naming: original names only (gate, portal, ark, crew, warden). Do not use STARGATE or MAJESTIC 12 on screen, do not copy the show's nine-chevron ring or vortex. The guardian photo is cropped below its STARGATE ATLANTIS sign; the ring prop behind the person in that photo is still visible inside our gate.

## Show switcher (/show)

Three shows share one server and one director: `arena` (`/`), `time` (Ascension Time, `/gate`), `classic` (Ascension Classic, `/gate-classic`). The table is `public/js/shared/shows.js` (`SHOWS`, `SHOW_IDS`, `showUrl`, `followShow`, `showLinks`, `switchConfirmText`). The host's pick is stored in `config/show.json` (gitignored; missing, corrupt or unknown means `arena`) by `src/showStore.js`.
- `/show` redirects to the picked page, keeping every query parameter and adding `via=show` once. LIVE Studio's Link source points at `/show?obs&lite` and the VM broadcaster at `/show?obs`, and the pick decides what they show. Whether LIVE Studio follows the page's navigation is unverified: check once on a test stream, and if it does not follow, paste the show's direct link into the Link source instead.
- The server sends a `show` socket event to stages and directors on connect and after each change. A page opened through `/show` (`via=show`) calls `followShow` and goes back through `/show` when the pick is not itself; a page opened directly never moves.
- Switch from the director's Show card (socket `show:set`; asks `Switch the stream to <label> now?` only while the VM stream (Go live panel) is `live` or `starting`; from LIVE Studio there is no confirm) or from owner chat `!show arena|time|classic`. No bash, git or restart is involved.
- The Show card also lists copyable links: Stream (`/show?obs&lite`) and one direct link per show. They never contain the director key.

## Ascension Classic (/gate-classic)

The old Ascension Time portal (the `d0f114f` version: clock, 13 rotating gates, boarding line, portal strength and tiers) kept as its own show, as the host streamed it. It keeps that design as the host chose, including gift priority on the boarding line and the charter gate. The one change: the word "ticket" never appears on screen, in posted text or on director buttons (a test in `scripts/check.mjs` enforces it).
- Code: `public/gate-classic.html`, `public/js/gate-classic/`. Settings: `DEFAULT_WEIGHTS.gateClassic` (the old `gate` block verbatim) and `SCHEMA` group `Ascension Classic` (`gateClassic.*`). The weights migration never touches `gateClassic`.
- Commands use the `classic:` prefix (`classic:depart`, `classic:dial`, `classic:time`, `classic:strength`, `classic:clear`; sent by the director, there are no owner chat words for them yet); `GateTerminal` ignores them and Classic ignores `gate:*`. Status mode is `gate-classic` (director event `classic`), hot-reload key `classic:snapshot`.
- The director's Ascension Classic card has the old buttons (Rose gift, Galaxy, Lion, Depart now, Clear line), time message, show name, upload and hologram menu. The soundtrack menu (`audio.soundtrack`, shared by every show) stays on the Ascension Time card only.

Owner chat commands (owners list, moderators, or the host; `handleOwnerCommand` in `server.js`):
arena `!hh` (or `!happyhour`), `!boss`, `!stagger a|b`, `!limit a|b`, `!gate a|b`,
`!meteor a|b`, `!heal a|b`, `!reset`, `!rift like|gift|chat|coin`,
`!anomaly attractor|void|anomaly`, `!ascend N`, `!vote`; gate `!round`, `!end`
(or `!depart`), `!skip`, `!light 3 7 11`, `!charge 7 80`, `!dial 7`, `!time TEXT`,
`!strength 80`; show `!show arena|time|classic`; both `!theme ID`, `!set path value`, `!say text`.

## Hard rules

1. **Gift effects stay deterministic.** A gift of a given size always does the same thing. Randomness is cosmetic only (angles, particles). No wheels, mystery boxes or odds, and no words like bet, jackpot, raffle or lottery on screen. Reason: TikTok's gambling rules (see research notes).
2. **Never draw a cross-origin image** into the world canvas. Load avatars through `/avatar?u=` only. A tainted canvas makes `texImage2D` throw and kills post-processing.
3. **Never drop gift value.** If the seeker pool is full, apply the damage directly (see `volley`). Streak-end events (`delta === 0`) must not trigger effects.
4. **Every new tunable goes in `DEFAULT_WEIGHTS`** and, if a person would tune it live, in `SCHEMA`.
5. **Keep the HUD readable on a phone**: key text >= 14 design px, nothing important below y = 860 (TikTok chat covers the lower left on phones; zones in `hud.js` are eyeballed, check on a real phone).
6. **Compression-friendly visuals**: avoid 1 px scanlines, grain, dither and full-screen noise. Encoders discard fine detail first at streaming bitrates (general video-encoding behavior, not a TikTok-specific source).
7. **No off-platform links, QR codes or payment handles** on the canvas.
8. Perf budget: game JS < 5 ms/frame at the extreme crowd setting (700 seekers, 3,500 particles). The director shows live per-stage CPU ms (update, backdrop, battle, post, HUD); `window.__arena.perf()` returns the same. Measured in headless Chromium at 1080: 6.4 ms before the second-pass optimizations, 4.2 ms after.
9. Keep draw calls batched: particles and seeker heads go into one Path2D per color (and alpha step); repeated text goes through `TEXT` (textcache.js). Text that changes every frame (HP numbers, stack counts) passes `live: true` so it does not churn the cache.
10. The stage receives events in ~30 Hz packets (`evts`); likes from the same viewer are merged per packet. Handle both `evt` and `evts`.
11. Auto quality (`render.autoQuality`) steps down particles, smoke, then render resolution when the frame rate drops, and steps back up when it recovers. Turn it off when benchmarking in headless browsers (software rendering reads as slow).

## Recipes

**Add a gift effect**: add a branch in `Battle.onGift` (or a name override tier),
reuse `volley`, `storm`, `queueCine`, `banner(text, sub, color, {side, prio})`.
Add any new numbers to `DEFAULT_WEIGHTS`/`SCHEMA`. Add a test-bench button in
`panel.js` if it needs a new mock. Run `npm run check`.

**Live edit during a stream**: edit code, then press "Hot reload stage" in the
director (or set `dev.autoHotReload`). The stage snapshots HP, roster, stacks
and gauges to localStorage and restores them after the reload. Weight edits in
`config/weights.json` apply instantly with no reload.

**Add a rift type**: append to `RIFTS` in `combat.js` (`kind`, `title`, `unit`, `reward`, `rewardName`, `rewardText`, `min`, `max`), feed it with `riftProgress(team, kind, amount)` from the relevant event handler, and apply the reward in `riftEnd`. Keep the race deterministic (a goal, never odds).

**Add a dimension layer**: shader layers live in `hyper.js` `FS`, gated by `uDim`. Keep busy layers above the horizon (`sky` mask) and under the soft cap; check D5 readability with units on screen.

**Top vs bottom layout later**: change `slotPos`, `CORE_POS` and the volley
launch angle in `combat.js`; seekers and FX are position-agnostic.

## Live findings (real rooms, Nov 2026)

- Tested on @lofigirl (about 400 to 530 viewers): chat, like, follow, share, member and viewer-count events all normalize; real avatars come from `p16/p19-common-sign.tiktokcdn(-us|-eu).com` and `sf16-passport-sg.ibytedtos.com` and load through the proxy.
- The connector's live check can say LIVE for a room that is not started (seen on @tiktok and @tiktoklive_us: room info `room not started`). The bridge now requires room status 2 and otherwise waits and retries.
- TikTok's web LIVE discovery page shows nothing to a logged-out data-center visitor, so finding a room to test against means checking candidates (`npm run find-live`).
- Headless Chrome on a GPU-less machine: software WebGL stalls on every frame upload ("GPU stall due to ReadPixels"), about 20 fps. With WebGL off, about 50 to 60 fps. `deploy/broadcast.sh` defaults to that CPU mode, and `main.js` falls back to a CPU bloom plus scanlines.
- Chrome under Xvfb may throttle a window it thinks is hidden (0 fps). Keep the anti-throttle flags in `broadcast.sh`.

## Deploying

`deploy/GOOGLE_CLOUD.md` is the runbook (accounts, VM, install, rehearsal, per-show routine). TikTok issues a new stream key per LIVE session (third-party guides), so with `BROADCAST=1` the director has a Go live panel: Server URL + key go to `src/broadcaster.js`, which runs `broadcast.sh` with them in its environment, keeps them in memory only, redacts them from ffmpeg output, and retries if the RTMP connection drops. `deploy/gcp-setup.sh` sets up a fresh Ubuntu 24.04 VM; `arena-server.service` runs the game server, `arena-broadcast.service` runs `broadcast.sh` (Xvfb, Chrome kiosk, PulseAudio null sink, ffmpeg to RTMP). Secrets live in `/etc/arena/*.env` on the VM only. `deploy/director-link.sh` prints the director link from there (`--new` rotates the key).

## Testing without going live

1. `npm run check` (rules + perf, no browser).
2. Test bench and chaos crowd in `/director` or the stage drawer.
3. Piggyback: enter any currently-live username in `/director`. Read-only.
4. `--record` a busy room once, then `--replay` it offline as often as needed.

## Research notes (sources, and what is unverified)

- TikTok LIVE stream specs: Restream, citing TikTok's guidelines, lists 1080p recommended (720p minimum) and 60 fps recommended for gaming: https://support.restream.io/en/articles/6721574-stream-to-tiktok . Streamlabs lists 1080p60 = 8000 kbps, 1080p30 = 6000, 720p60 = 4000, 720p30 = 3200, max 10 Mbps: https://support.streamlabs.com/hc/en-us/articles/24730653249947-How-to-Go-Live-on-TikTok-from-a-Desktop . Both are third-party pages; no official TikTok spec page was found.
- Resolution as a ranking factor: not documented. TikTok's recommendation-system explainer describes engagement-based prediction and ranking and does not mention resolution: https://www.tiktok.com/transparency/recommendation-system/ . Claims elsewhere that resolution affects LIVE ranking: [citation needed].
- Gambling: TikTok's Community Guidelines cover gambling under Regulated Commercial Activities: https://www.tiktok.com/community-guidelines/en/regulated-commercial-activities . The full current text was not reviewed here; check it before adding any new mechanic that involves chance.
- Connector behavior (streaks, `repeatEnd`, `giftType 1`, "not a production-ready API", Euler Stream signing): `node_modules/tiktok-live-connector/README.md` v2.5.0, repo https://github.com/zerodytrash/TikTok-Live-Connector . Note: its README examples use `uniqueId`/`comment`, but proto v3 payloads use `displayId`/`content`; the normalizer accepts both.
- Reference repos that exist on GitHub but were not reviewed: `k0d1r/tiktok-live-interactive-game`, `vamnguyen/tiktok-live-games`.
- Higher-dimension visuals (technique references only; no code copied, all math in `hyper.js` is our own):
  - Tesseract projection: https://github.com/tsherif/tesseract-explorer (MIT), https://github.com/ecuber/tesseract (describes the 4D to 3D to 2D double projection), Tesserxel 4D library docs: https://wxyhly-en.github.io/archives/tsxdev-four
  - N-dimensional cubes: https://github.com/EjayNg-AI/n-dim-hypercube (MIT)
  - Kaleidoscopic IFS folding (Knighty, 2010): https://blog.hvidtfeldts.net/index.php/2010/06/folding-space-ii-kaleidoscopic-fractals/ and the original thread https://www.fractalforums.com/sierpinski-gasket/kaleidoscopic-(escape-time-ifs)/
  - Thin-film iridescence (our shader uses a cheap cosine palette as a stand-in): https://www.alanzucconi.com/2017/10/27/carpaint-shader-thin-film-interference/ and https://belcour.github.io/blog/research/2017/05/01/brdf-thin-film.html
  - TikTok goal/ranking widgets for UI ideas: https://github.com/alexlobaza/TikTokStreamingToolkit (GPL-3.0: read for ideas only, do not copy code into this repo)
- Persistent on-screen gift guides: the user chose an always-on rotating card. Whether TikTok treats a static gift menu as clutter is unverified [citation needed]; the card is compact, moves and changes, which keeps it from being a fixed price list either way.
- Mock gift coin values in `shared/mock.js` (Rose 1, Galaxy 1000, Lion 29999, ...): [citation needed]. Real streams use each event's `diamondCount`.
- Unverified claims from earlier planning (treat as hypotheses): static gift menus get penalized as clutter; TikTok OCR-scans streams for QR codes; shares are the strongest LIVE ranking signal; unattended streams get flagged unless audio varies; OBS browser sources capture Web Speech audio. [citation needed] for each.

- Gate Terminal research (checked Dec 2026; a check of the sources, not legal advice):
  - TikTok LIVE Monetization Guidelines (no last-updated date on the page): "Content or behavior that misleads users, manipulates engagement or rewards, or exploits platform mechanisms for unfair gain is ineligible for LIVE monetization", and the "Fake engagement and Gift baiting" list includes misleading promises for Gifts, pressure through emotion or obligation, "mechanically and repeatedly" soliciting Gifts, and LIVEs that "solely present two or more opposing viewpoints and ask viewers to send Gifts": https://www.tiktok.com/live/creators/en-US/rules_and_guidance/live_monetization_guidelines . Applying these to pass tiers and gate choice is our inference.
  - Community Guidelines: "False incentives for gifting or following" is For You feed ineligible (https://www.tiktok.com/community-guidelines/en/integrity-authenticity); gambling-like activity is not allowed in LIVE and "may not involve money ... mystery boxes" (https://www.tiktok.com/community-guidelines/en/accounts-features , https://www.tiktok.com/community-guidelines/en/regulated-commercial-activities); creators are responsible for third-party on-screen tools (accounts-features page).
  - Virtual Items Policy (updated Jan 22, 2026): gifting expresses appreciation and transfers nothing of value: https://www.tiktok.com/legal/page/us/virtual-items/en . Avoiding "ticket", "payment" and "donate" wording is our recommendation, not policy text.
  - Luke 6:38 KJV wording matches eBible (https://ebible.org/eng-kjv/LUK06.htm) and BibleGateway; the KJV is public domain outside the UK (https://ebible.org/eng-kjv/copyright.htm). "To the measure you give it will be given unto you" is a paraphrase and is not used on screen.
  - Enochian letter names: English Wikipedia's table (https://en.wikipedia.org/wiki/Enochian), with spellings cross-checked against Wikimedia Commons Category:Enochian letters. Not checked against Dee's manuscript table [citation needed]: the reproduction Wikipedia cites (The Magickal Review) now serves unrelated content. Enochian has no Unicode code points (no proposal found; Unicode SMP roadmap does not list it).
  - Real Enochian glyph outlines exist as CC BY-SA 4.0 SVGs on Wikimedia Commons (author Лорд Алекс, 2018; license checked on 4 of 22 file pages). Using them would need an attribution line and share-alike for the data, so the ring uses procedural glyphs instead. The public-domain manuscript image (Sloane MS 3188 f.104) is the alternative: https://commons.wikimedia.org/wiki/File:Enochian_letters_(1583_manuscript).png
  - STARGATE, STARGATE SG-1 and STARGATE ATLANTIS are live U.S. registrations owned by Metro-Goldwyn-Mayer Studios (USPTO TSDR, e.g. https://tsdr.uspto.gov/statusview/sn75296937 and https://tsdr.uspto.gov/statusview/sn77699311). MAJESTIC 12 is a live registration (Exis, LLC, Class 9 game software): https://tsdr.uspto.gov/statusview/sn85341945 . Whether any design mark covers the ring prop, and copyright in the prop itself, were not researched [citation needed].

- TikTok DEVICE_BLOCKED (checked Dec 19, 2026; source reading plus experiments from this sandbox):
  - TikTok's WebSocket server rejects the upgrade and names the reason in the `handshake-msg` header; tiktok-live-connector 2.5.0 only copies it into the error (`node_modules/tiktok-live-connector/dist/lib-DWhiWLli.js`, `setupWebsocket`). 2.6.0 (npm latest, 2026-12-10) handles it the same way.
  - The WebSocket ttwid comes from the Euler sign server (`x-set-tt-cookie`) together with the signed URL; swapping in a locally fetched ttwid gave `illegal secret key`, so the cookie cannot be replaced. Each new `TikTokLiveConnection` already gets a fresh one.
  - Default presets are fixed (`Devices[6]`, en-DE) unless `clientPresets` or `RANDOMIZE_TIKTOK_DEVICE=true`; the bridge switches presets after a block.
  - Euler's anonymous tier answered 5/min, 30/h, 100/day on its rate-limit endpoint during the experiment; hence the long cooldowns.
  - From this sandbox (cloud egress) 10 of 11 fresh connects worked; on the GCP VM 22 in a row were blocked, then it connected. Blaming the VM IP is an inference. Other connectors (PirateTok live-go/py/ex, live-java) rotate ttwid + user agent and retry after 2 s (https://pkg.go.dev/github.com/PirateTok/live-go/connection); isaackogan/TikTokLive raises `WebcastBlockedError` and does not retry. None documents datacenter IPs as the cause.
  - `TIKTOK_PROXY` (socks5h:// or http://) routes both the HTTP and WebSocket traffic (connector README, "Proxied Connection"); the documented setup is an SSH reverse SOCKS tunnel from the home PC.

## Ideas backlog

- Use TikTok's own `roomUser` top-gifter ranks to seed commanders when joining mid-stream.
- `emote` and `questionNew` events as abilities.
- More summon variants keyed by gift name.
- Top vs bottom layout, theme-specific cinematics, more summons per gift name.
- Per-viewer cooldown display, MVP of the session card between rounds.
