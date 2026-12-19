# Show switcher: pick the show from the director

Date: 2026-12-19. Status: approved by the host in conversation ("yes ... lets publish that").

## Why

The host runs three show formats on one server and does not want to run bash on the VM or retype
LIVE Studio addresses to change shows. Today:

- LIVE Studio picks the show by its Link source address (`/?obs&lite` arena, `/gate?obs&lite` Ascension Time).
- The director's Go live panel (VM stream) always opens the arena: `STAGE_URL` is fixed to `/?obs` in
  `src/broadcaster.js`, so a VM stream cannot show Ascension Time at all.
- The old Ascension portal (13 gates, pick a number and wait for its turn) was replaced on branch
  `claude/confident-pascal-8nd2c3`; its code survives only in git history (commit `d0f114f`, files
  `public/gate.html`, `public/js/gate/*.js`, its `gate` block in `defaults.js`, its director card and
  server handling). The weights migration in `src/weightsStore.js` now strips its old settings keys.

The host wants to keep both the old and the new portal, see every show's link in the director to copy
and paste, and choose which show the stream is showing.

## Goals

1. One stable stream address, `/show` (with the usual query, e.g. `/show?obs&lite`), that always displays
   the show the host picked. LIVE Studio's Link source is set to it once. The VM Go live stream uses it too.
2. A **Show** card at the top of the director with three buttons: **Arena**, **Ascension Time**,
   **Ascension Classic**. The current pick is highlighted. During a live VM stream (broadcaster status
   `live` or `starting`) a switch asks to confirm ("Switch the stream to Ascension Time now?").
3. The same card lists the links, each with a **Copy** button and the full absolute address shown as text:
   - Stream (follows the pick): `<origin>/show?obs&lite`
   - Arena: `<origin>/?obs&lite`
   - Ascension Time: `<origin>/gate?obs&lite`
   - Ascension Classic: `<origin>/gate-classic?obs&lite`
   Copy uses `navigator.clipboard.writeText`, with a select-the-text fallback when the clipboard API is
   unavailable (plain http or an old browser); a short "Copied" note confirms. No director key goes into
   these stage links (stage pages do not need it; see "Safety").
4. Switching takes effect on the stream within about 2 s. The page showing `/show` moves to the new show;
   the TikTok connection, chat bot and director stay up (they live in the server, not the page).
5. The pick survives a server restart (stored on disk, default `arena`).
6. **Ascension Classic** is the old portal restored as its own show at `/gate-classic`, behaving as it did at
   `d0f114f`, with its own settings and its own director card. It must not change the arena or the new
   Ascension Time.
7. Owner chat command `!show arena|time|classic` does the same as the buttons (owner-only, like the others).

## Non-goals

- No branch switching, git or restarts from the director (risky mid-stream, and a remote way to change code).
- No running old and new portals side by side on the same stream at once.
- No change to the arena's or the new Ascension Time's rules or visuals.
- A director button that runs `deploy/update.sh` is out of scope (idea for later).

## Anti-goals

- A tap on the director changes the live show by accident (hence the confirm while live).
- Switching breaks an open stream (black screen, a page stuck on the wrong show, lost audio permission).
- Classic and the new Ascension Time fight over the same settings, commands or status (shared `gate`
  names caused this risk; see Constraints).

## Constraints

- All existing hard rules in `CLAUDE.md` apply to Classic too (deterministic gifts, no cross-origin images,
  never drop gift value, safe zones, text >= 14 design px, banned words, original naming).
- Classic gets its own namespaces so nothing collides with the new show:
  - settings: `DEFAULT_WEIGHTS.gateClassic` (the old `gate` block from `d0f114f` verbatim), `SCHEMA` group
    `'Ascension Classic'`; the weights migration must not touch `gateClassic`;
  - code: `public/gate-classic.html`, `public/js/gate-classic/` (copied from `d0f114f`, imports and the
    weights path changed, nothing else unless needed to run on today's shared modules);
  - socket: status with `mode: 'gate-classic'` kept apart from the new gate's `lastGate`;
  - commands: `classic:` prefix (the old `gate:dial`, `gate:depart`, ... become `classic:dial`, ...), so a
    command meant for one portal never reaches the other's rules.
  - owner chat: the old gate commands keep their new-show meaning; Classic is controlled from its director
    card (owner chat commands for Classic are out of scope).
- The chat bot talks about the new Ascension Time only while that page reports; while Classic or the arena
  is up it uses the arena/evergreen behaviour it uses today when no gate page reports. (Builder: confirm the
  arena lines make sense during Classic, otherwise fall back to evergreen-only.)
- `/show` must work in LIVE Studio's Link source and in the VM's headless Chrome kiosk, and keep the query
  string (`obs`, `lite`, `res`, `key`, ...).
- Perf and the stream: switching must not need a manual reload, and must not leave two stage pages open in
  one browser.

## Approaches considered

1. **One stable address + director picker (chosen).** `/show` serves (or redirects to) the picked show, and
   every stage page that was opened through `/show` follows a `show` socket event by navigating to the new
   show. Cheap, no restarts, works for LIVE Studio and the VM. The host picked this.
2. **Director switches git branches on the VM.** Keeps old code untouched, but restarts the server mid-show,
   drops the TikTok connection, and is a remote code switch. Rejected.
3. **Keep the old portal as a backup branch only.** Cheapest, but the host wants it as a live choice. Rejected
   by the host ("i need to see both options").

## Decided by the host

- Pick the show from the director, no bash. One address for the stream. See and copy every show's link.
- The old portal stays available as a choice (Ascension Classic), next to the new Ascension Time and the arena.

## My calls (the host can correct)

- Names: "Arena", "Ascension Time", "Ascension Classic"; path `/gate-classic`; chat command `!show`.
- Confirm prompt only while the VM stream is live or starting; no confirm otherwise.
- Default show after a fresh install: Arena.
- Classic is restored as the host streamed it (host: "just have 2 versions"): the same rules, look and
  settings as `d0f114f`, including the gift priority and charter. The one change: the word "ticket" is taken
  off the screen and out of any posted text (it is on CLAUDE.md's never-shown list). The hard-rule
  "Constraints" line above applies to Classic in that sense: no new risk is added, the old design is kept.
- Stored pick lives in `config/show.json` (gitignored like `config/weights.json`).
- Switching is done by navigating the `/show` page (no shell page or iframe). If LIVE Studio's Link source
  does not follow the navigation (unverified, [citation needed]), the host can still paste a direct link from
  the Show card; the host checks this once on a test stream.
- A switch starts the new show fresh: the show being left does not save or resume its state. The confirm
  while live is the protection.
- Classic starts from its own defaults (the old `gate` block), not from old tuning left in
  `config/weights.json`.
- The work lands on branch `claude/confident-pascal-8nd2c3` (what the VM will deploy). "Shows" means the
  three in-app shows; `arena-v1-stable` stays a separate backup branch.

## Left to the builder

- Whether `/show` redirects (HTTP 302 keeping the query) or serves the page directly; how a page knows it
  was opened through `/show` (e.g. a `via=show` query flag added by the redirect) so pages opened directly
  (`/gate?obs`) do not jump when the pick changes.
- How the stage handles its hot-reload snapshot across a switch (it must not restore a snapshot from a
  different show).
- Audio: the VM kiosk runs with `--autoplay-policy=no-user-gesture-required`; LIVE Studio's browser source
  behaviour on navigation is [citation needed], so the builder checks that sound still plays after a switch
  in headless Chrome and notes the LIVE Studio case as unverified.
- Tests in `scripts/check.mjs` for the server pieces (pick storage, `!show` parsing, owner-only, the
  redirect keeping the query) and a Playwright check that a `/show` page moves on a switch.
