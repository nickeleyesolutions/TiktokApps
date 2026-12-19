# Ascension Time: crew clash rounds (design)

Status: approved by the host on 2026-12-19 ("Crews fight"). Items marked **[builder call]** were left open; items marked **[my call]** were decided while writing this up and can be changed by the host.

## Intent

The `/gate` show (ASCENSION TIME) is too slow and too quiet. Today a viewer picks one of 13 gates and waits while the board works through every gate one by one, often several departures, before anything happens to them. The host wants:

- a **bigger, more energetic portal**;
- a loop that **draws more people in** and gives them something to do right away;
- the **gates competing**: several activate, the strongest locks in, the others close;
- a **cutscene** after the winning gate opens;
- **viewers fighting each other** while the gates charge, a mix of the old arena battle and the new gate.

Success: a viewer who arrives mid-show understands within a few seconds that they can type a number or tap to join a side; something visible happens to them within seconds; a full cycle ends in a payoff (the cutscene) roughly every 105 seconds.

## The loop

One cycle is about 105 s: **round (90 s) → lock (3 s) → cutscene (12 s)**, then the next round starts.

1. **Round start.** Three of the 13 gates light up. Rotation: `lit = [p, p+1, p+2] mod 13`, then `p += 3`. Because 13 is not a multiple of 3, the trios shift each lap and every gate keeps coming around. The trio's seals flash on the ring and a voice line names them.
2. **Joining (free).**
   - Typing a lit gate's number, `gate N`, or its destination word joins that gate's crew. Only an **exact** pick (as `parseChoiceEx` already defines it) joins or switches, so "omg heaven" in passing does not move anyone.
   - A viewer's **first like in a round**, if they are in no crew, joins the **trailing crew**.
   - A share or gift from someone in no crew also joins the trailing crew.
   - Typing an **unlit** gate's number is remembered **[my call]**: when that gate lights in a later round, the viewer auto-joins its crew and gets a "YOUR GATE IS LIT" callout. This gives people a reason to stay.
   - Switching crews mid-round is allowed with an exact pick. Charge already earned stays with the gate that earned it.
3. **Fighting.** Each crew's fighters (avatar units, one per viewer, up to `maxFightersPerCrew` on screen; the rest are reserve and rotate in on respawn) stand at their crew's station around the portal and attack fighters of the other two crews on an ATB-style timer. A knocked-out fighter respawns at its station after `respawnSeconds`. Pass classes stay as **badges** on the fighter (PILGRIM .. ARK COMMANDER from session coins).
4. **Charging.** Each lit gate has a charge value. Sources, all into the actor's crew gate:

   | Source | Charge | Notes |
   |---|---|---|
   | Tap (like) | `perTap * count` | likes arrive merged per packet with a count |
   | Chat | `perChat` | crew members only, at most once per `chatCooldown` s per viewer |
   | Share | `perShare` | |
   | Follow | `perFollow` | first follow per viewer per session |
   | KO | `perKO` | credited to the killer's crew |
   | Gift | see below | |

   **Gift charge [my call].** Raw gift points are `delta * chargePerCoin * coins^chargeExp * (syncMul in a sync minute)`. Note the `delta *` outside the power: today `rules.js:190-192` computes `(delta*coins)^0.6`, so the same streak charges differently depending on how the normalizer splits it into packets, which breaks hard rule 1. The arena already does it right (`combat.js:1246`). A gate's **gift charge per round** then passes through the soft curve `G / (1 + G / giftSoftCap)` (the same shape as the arena's `soft()` for stacks). This keeps a single large gift exciting but means taps, chat, shares and KOs from an active crew can still win a round. That is the requirement from the TikTok LIVE Monetization Guidelines, which list as gift baiting a LIVE that "solely present[s] two or more opposing viewpoints and ask[s] viewers to send Gifts" (https://www.tiktok.com/live/creators/en-US/rules_and_guidance/live_monetization_guidelines). Applying that sentence to this mechanic is our inference, not TikTok's wording.

   **Gift effects that never vary:** a gift of a given coin value always fires the same number of seekers (`seekerSteps` table by coin value) with the same damage, always adds the same raw points, and always moves the badge by the same coin amount.
5. **Lock (3 s).** At 0 the leading gate locks. Leader = highest charge, then more fighters, then lower gate number. No randomness anywhere in the decision. The other two gates **slam shut**: their horizons collapse, a shockwave ring rolls out, their fighters burst into motes that get pulled into the winner. Projectiles in flight are cleared.
6. **Cutscene (12 s, skippable by the host).**
   - 0-2 s: the winning portal grows until it fills most of the screen; HUD dims except the title area.
   - 2-7 s: the winning crew's avatars stream into the horizon (up to 24 drawn, then "+N").
   - 7-10 s: warp tunnel (radial streaks, glyph band spinning up) and the **title card**: `GATE 7 · MARS DOME ONE · 2142 AD`, `CREW OF 14 ASCENDS`.
   - 10-12 s: **top 3 helpers of the round**, ranked by `taps*a + chats*b + kos*c` **[my call on the weights]**. Coins are not part of the ranking.
   - Then the next trio lights.

## Rules settled after the builder review [my calls]

1. **Filler fighters (wardens).** Each lit gate keeps at least `minFighters` (default 3) on screen. Empty seats are filled by neutral warden fighters in the gate's colour with no names; a joining viewer replaces a warden. KOs on wardens earn `perKO` like any other KO, so a small room still has a fight and a reason to tap. Wardens never count as crew members: the "more fighters" tie-break, the crew counts in `status()` and the cutscene count only real viewers. A winning gate with no real members plays a short 5 s cutscene ("THE GATE OPENS, NO CREW ABOARD") and skips the helpers card.
2. **Gift seekers always have a target.** Because wardens refill, there is normally a living enemy fighter. If none is alive at the moment of firing (everyone respawning), the seeker damage is held and applied to the next enemy fighter that spawns. Gift *value* (charge and badge) is booked at gift time, so seekers never carry the only value of a gift (hard rule 3).
3. **Carry-over between rounds.** Crews empty at the end of every round (the winners ascend, the losers are scattered). Every viewer has a **home gate**, the last gate they picked exactly (lit or not). When a new trio lights, everyone whose home gate is in it is auto-joined and gets a "YOUR GATE IS LIT" callout; everyone else is a free agent until they type a lit number or tap. "First like in a round" means the first like while not in a crew in that round.
4. **Actions during lock and cutscene.** No gate takes charge during those 15 s. A viewer's charge from gifts, taps and shares in that window is **banked on the viewer** and added to the crew they join in the next round (gift points still go through that gate's soft cap). Gifts still raise the badge immediately and fire their seekers as a celebration volley into the winning portal (cosmetic; their value is the banked charge and the badge). Taps during the cutscene also speed up the warp effect (cosmetic).
5. **Charge is open-ended, no decay.** No 100 cap and no drain during a round (`decayPerSec` is removed). Bars and portal intensity are drawn relative to `chargeGoal` (a weight, "full energy"); once a gate passes it, the bars rescale to the leader. `gate:charge {gate, value}` and `!charge 7 80` set absolute points; `gate:strength {value}` and `!strength` set all lit gates. `status().lit[].charge` reports `round(100 * charge / max(chargeGoal, leaderCharge))`.
6. **Seeker KOs count as gift charge.** A KO from a gift seeker adds `perKO` to that gate's gift pool `G`, inside the soft cap, so a big gift cannot get around `giftSoftCap` by wiping crews. Each attack and KO carries its source (`attack` or `seeker`).
7. **Trailing crew** = lowest charge, then fewest real members, then lower gate number.

## Screen layout (720 x 1280 design units)

```
y 0-96     TikTok header (keep clear)
y 100-126  ticker (motto alone, as today)
y 132-250  clock panel: title, NOW, big time; right side: ROUND 12 · 0:41, time message
y 256-370  3-row scoreboard: [7] MARS DOME ONE · 2142 AD  crew 14  ███████▌  (leader marked)
y ~390-830 portal: centre (360, ~610), ring R ~190 (today 132), outer charge arcs ~R+30
           three crew stations around it, inside the safe zones
y 872-1167 HOW TO JOIN legend, x 476-632 (the only legal box below y 860, unchanged)
```

- **Portal [builder call within these limits]:** R about 190, centre about (360, 610). Everything readable stays inside y 96-860, and nothing readable at x ≥ 632 below y 640. The background cache in `view.js:122-188` bakes the floor at `GY+R+26` and is keyed only by S, so it must be rebuilt for the new geometry.
- **Energy:** ring spin, ripple speed and glyph glow scale with the leader's charge and with time left; the last 10 s get a countdown pulse and rising music intensity. Each lit gate's seal on the ring glows in its crew colour, and three charge arcs in crew colours sit outside the ring.
- **Crew stations [my call]:** left (about x 150, y 640), right (about x 570, y 560), bottom (about x 360, y 820). Fighters jostle around their station and lunge toward their own target. The right station stays above y 640 because of the button column.
- **Names:** only for the top 3 fighters per crew and for fresh joiners (2 s), never below 14 px.
- **Removed:** departure board paging, strength line, boarding lounge, walkers between seats, boarding-pass cards. The walker arc code is reused for the cutscene stream.
- **Legend rows:** `TYPE 3 · 7 · 11 = JOIN A CREW` (live lit numbers), `TAP = JOIN THE CREW THAT'S BEHIND + CHARGE`, `SHARE = BIG CHARGE`, `GIFT = SEEKERS + CHARGE + BADGE`, class ladder as today.
- **Existing sub-14 px text** at `view.js:548, 593, 970, 994` gets fixed in the rewrite.

## Architecture

Approaches considered:

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | New `gate/clash.js` crew-fight module that reuses `seekers.js`, `fx.js`, `sprites.js`, `textcache.js` unchanged | New code (a few hundred lines), but the arena is untouched | **Chosen** |
| B | Generalize the arena's `Battle` to N teams | `Battle` assumes two teams in about 40 places (`t.enemy`, A/B loops, mirrored slots, cores, execution gate) and drags in rifts, commanders, randonaut, cinematics; high risk of breaking the arena | Rejected |
| C | Gates race only, no fighting | Simpler and calmer | Rejected by the host |

Module split:

- **`gate/rules.js` (`GateTerminal`, DOM-free):** phases `round | lock | cutscene`, rotation, crew membership, per-gate charge, viewer stats (coins, class, taps, chats, kos, shares), remembered picks, leader/trailing, helper ranking, commands, `serialize/restore`, `status()`. Emits events to `main.js`.
- **`gate/clash.js` (`Clash`, DOM-free simulation + separate draw functions):** fighters per crew (`{id, name, avatar, cls, hp, atb, x, y, alive, respawnT, kos}`), targeting across the two other crews, ATB attacks, KO resolution, respawn, reserve rotation, gift seeker volleys. **Damage and KOs are resolved by the sim on fixed timers**: an attack resolves after a fixed travel time from when it fires, regardless of where the visual projectile is. `seekers.js` is used for visuals only (its launch speed is random, `seekers.js:36`), and a full projectile pool changes nothing about outcomes (hard rules 1 and 3). Targeting: nearest living enemy fighter by position, ties broken by lower gate index then join order; no `Math.random` in any rule path. Reports KOs to rules through an env callback (`onKo(gateIdx, killerId, victimId)`).
- **`gate/view.js` (`GateView`):** bigger portal, three charge arcs, lit seals, slam animation, cutscene, scoreboard, legend. Fighters draw through a cached sprite per fighter (port of `Battle.drawUnit`'s sprite-key pattern, `combat.js:1759-1767`) via `unitSprite`/`avatarImage`/`pixelAvatar` (`sprites.js`), not `GateView.avatar()` which re-clips every frame.
- **`gate/main.js`:** creates `FX` and `Projectiles` (the gate page has neither today), draw order: portal back layers, fighters, projectiles, FX, portal front layers if needed, CPU bloom, HUD, `fx.drawTexts` on the HUD canvas. New perf mark `fight`. Quality ladder also lowers `fx.max` and turns off seeker smoke. New event handlers and voice lines (below).
- **No arena unit classes [my call]:** fighters do not get KNIGHT/MAGE/RANGER/CLERIC/ROGUE. The only class on the gate page is the coin badge (`classFor(coins, g)` in `gate/rules.js`), and it is **cosmetic**: badge colour and name, plus the elite sprite ring at ARCHANGEL and up. It never changes HP or damage. Nothing moves out of `combat.js`; `clash.js` defines its own `UNIT_R`-style constants, so the arena is not touched.

## Server, director, chat bot

- **`status()`** keeps `mode: 'gate'` (the server routes on it). New shape: `{mode, phase, round, t, lit:[{gate (1-based), dest, era, charge (0-100 for display), fighters, kos}], leader, trailing, sync, timeMsg, last:{round, gate, dest, era, fighters, helpers:[names]} | null, ascended (running total of fighters who went through)}`. `last` stays until the next result so the 45 s chat-bot gap can still mention it. Roster aggregates are kept incrementally, not sorted per call.
- **Commands** (all `gate:`-prefixed so `main.js` forwards them unchanged):
  - `gate:round` start the next round now
  - `gate:end` lock the leader now (`gate:depart` stays as an alias so the old button and `!depart` work)
  - `gate:skip` skip the cutscene
  - `gate:light {gates:[a,b,c]}` set the next trio; `gate:dial {n}` keeps working as "put gate n in the next trio"
  - `gate:charge {gate, value}`; `gate:strength {value}` keeps working as "set all lit gates"
  - `gate:clear` clear all crews; `gate:time` unchanged
- **Owner chat:** add `!round`, `!end`, `!skip`, `!light 3 7 11`, `!charge 7 80`; keep `!depart`, `!dial`, `!time`, `!strength`. Do **not** use `!gate` (it already forces the arena's execution gate, `server.js:222-224`).
- **Director card:** new intro text, meta line (`round 12 · round 0:41 · lit 3/7/11 · charge 42/61/18 · fighters 12/8/5 · leader 7 · last: gate 3 → GIZA, helpers a, b, c · fps/res/cpu · seen Ns ago`), buttons: viewer joins a lit gate (uses the lit list from the last status), 500 taps, share, Rose / Galaxy / Lion relabelled as "badge + seekers" (no "ticket", no "charter"), start round, end round, skip cutscene, clear crews, and a "light gates" input. Portrait, soundtrack, upload, show name and time message stay.
- **`/api/health`:** gate block reports `phase, round, t, lit, leader, fighters` plus the existing fps/res/cpuMs/seenSecondsAgo and quality.
- **Chat bot (`buildGateMessages`) rewrite:**
  - prio 3 (fresh result): "Round 12: Gate 7 (MARS DOME ONE) wins and warps to 2142 AD. Top helpers: a, b, c."
  - prio 2 (round running): "Gates 3, 7 and 11 are lit (40s left). Type 3, 7 or 11 to join a crew. A tap joins the crew that is behind."
  - prio 1: welcome; how charge works (taps, chat, shares, KOs); **exactly one** descriptive gift line ("gifts launch seekers for your crew and raise your badge", never "gift to win"); clock line.
  - All lines ≤ 150 characters; no bet/jackpot/raffle/lottery/ticket/payment/donate wording.
- **Hot reload / deploy:** snapshot gets `v: 2`. Mid-round it restores `round, t, lit, charge, crews (capped), viewer stats (last 500), remembered picks`. A snapshot taken during lock or cutscene commits the result and starts the next trio. A v1 snapshot (has `line`, no `v`) is dropped except banked badge coins **[my call]**. This matters because the version bump at deploy triggers a hot reload that serializes with the old code.

## Voice and sound

- Voice lines: "Gates 3, 7 and 11 are open. Pick your crew." · lead changes (rate-limited, at most every 8 s) "Gate 7 takes the lead" · "Ten seconds" · "Gate 7 locks in" · "Ascending to Mars Dome One, 2142 AD". Drop all pass/ticket/charter/"safe travels" lines.
- SFX: seal tones become the lit-trio chime; slam impacts for the two losers; the open noise sweep becomes the warp. Drone and soundtrack intensity follow time left and the leader's margin; music ducks under the cutscene voice. The current `setTimeout` voice follow-up (`main.js:111`) becomes a rules-timed event so it cannot fire after a hot reload.

## Tunables (all in `DEFAULT_WEIGHTS.gate`, live ones also in `SCHEMA` Gate group)

Add: `minFighters 3`, `chargeGoal`, `roundSeconds 90`, `litCount 3`, `lockSeconds 3`, `cutsceneSeconds 12`, `perTap`, `perChat`, `chatCooldown`, `perShare`, `perFollow`, `perKO`, `chargePerCoin`, `chargeExp`, `giftSoftCap`, `seekerSteps` (coin thresholds → seeker count), `seekerDamage`, `maxFightersPerCrew 12`, `fighterHp`, `fighterDamage`, `attackSeconds`, `respawnSeconds`, `helperWeights {taps, chats, kos}`. Starting values are a **[builder call]**, tuned so that in the headless sim a crew of 8 active tappers and chatters beats a crew whose only input is one 1,000-coin gift.

Remove from defaults and SCHEMA: `firstDepart, departEvery, dialSeconds, openSeconds, standbyOpenSeconds, closeSeconds, charter, charterSeconds, tiers, capacity, maxLine, seats`, and rename `strengthPerCoin/strengthExp` to `chargePerCoin/chargeExp`. Keep `title, timeZone, timeMessage, motto, mottoRef, portrait, portraitName, classes, syncTimes, syncMul, voice, gates`. Remove `decayPerSec` too.

## Tests (`npm run check`)

The current gate tests (`check.mjs:361-627`) mostly cover the line/charter/departure model and are replaced. Keep: parse, `classFor`, sync label, the NaN-free soak (rewritten for rounds). Add:

- the lit trio rotates through all 13 gates; `gate:light` / `gate:dial` do not repeat a gate in back-to-back trios;
- exact picks join or switch, loose words do not; unlit picks are remembered and auto-join when the gate lights;
- a first like joins the trailing crew with the stated tie-break; later likes only charge;
- wardens keep each lit gate at `minFighters`, are replaced by joiners, and are not counted as members;
- home gates auto-join when their gate lights; crews empty at round end;
- gifts, taps and shares during lock/cutscene are banked on the viewer and land in their next crew;
- seeker KOs go into the gift pool, so a single huge gift still loses to the free-action tuning target;
- the same gift sequence, split into different packets, gives the same charge and the same seekers;
- gift charge soft cap: an active free-action crew can beat a single large gift (the tuning target above);
- KOs credit the killer's crew; the fight is deterministic (same inputs → same KOs → same winner);
- leader tie-break at 0 (charge, fighters, gate number);
- helper ranking ignores coins;
- serialize/restore mid-round and mid-cutscene loses nobody; a v1 snapshot restores safely;
- `status()` values are finite and the new commands work;
- **chat-bot wording test** (none exists today): every line ≤ 150 chars, at most one line matches `/gift|coin/i`, no banned words;
- a clash perf sim: projectiles ≤ `maxActive`, particles ≤ `fx.max`, and per-frame update cost reported like the arena's.

## Constraints (from CLAUDE.md hard rules)

Deterministic gift effects and no chance in any outcome; never drop gift value; skip `delta === 0`; avatars only through `/avatar?u=`; key text ≥ 14 px; safe zones; no off-platform links; game JS < 5 ms per frame (measure with `window.__gate.perf()`, new `fight` key); every tunable in `DEFAULT_WEIGHTS`. Original naming only (no STARGATE / MAJESTIC 12, no nine-chevron ring).

## Goals, non-goals, anti-goals

- **Goals:** 90 s rounds with a visible payoff; joining with one word or one tap; a crowded, loud, bigger portal; the cutscene.
- **Non-goals:** changing the arena at `/`; new uploaded art per world (the title card is procedural; per-gate art can come later); real-world promises of any kind.
- **Anti-goals (a failure even if it works):** gifts alone decide rounds; coins shown as a ranking in the cutscene or chat; chat bot asking a crew to gift to win; the page stalling during the cutscene long enough (5 s) that the server stops treating the gate as live; restarting the server during a stream to deploy this.

## Deployment note

Deploy only between streams (`update.sh` restarts the server and drops the TikTok connection). The `arena-v1-stable` branch is unaffected.

## Left to the builder

Exact visual style of the fighters' attacks, the warp tunnel and slam animation; starting values for the tunables (subject to the tuning target); the shared module name for class data; how the portal splits into back and front layers; voice line wording beyond the samples above.
