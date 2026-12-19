# Show Switcher Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The host picks the stream's show (Arena, Ascension Time, Ascension Classic) from the director, copies any show's link from there, and the old portal comes back as Ascension Classic.

**Architecture:** One shared show table (`public/js/shared/shows.js`) used by server, pages and director. The server stores the pick (`src/showStore.js`, `config/show.json`), redirects `/show` to the picked page with `via=show`, and broadcasts a `show` socket event; a page opened via `/show` navigates to `/show` again when the pick is not itself. Ascension Classic is the `d0f114f` portal copied to its own page, folder, settings block, command prefix and status mode.

**Tech Stack:** Node ESM, Express, Socket.IO, canvas pages, `scripts/check.mjs` (node:assert), Playwright (preinstalled chromium).

**Spec:** `docs/superpowers/specs/2026-12-19-show-switcher-design.md`

## Global Constraints

- Show ids and labels: `arena` "Arena" `/`; `time` "Ascension Time" `/gate`; `classic` "Ascension Classic" `/gate-classic`. Default show `arena`. Stored in `config/show.json` (gitignored).
- Stream link `<origin>/show?obs&lite`; direct links `<origin>/?obs&lite`, `<origin>/gate?obs&lite`, `<origin>/gate-classic?obs&lite`. No director key in these links.
- Switch confirm text while the VM stream is `live` or `starting`: `Switch the stream to <label> now?`. No confirm otherwise.
- Owner chat `!show arena|time|classic` (owner-only, like the other owner commands).
- Classic is the `d0f114f` portal as the host streamed it: same rules, look and settings. Only change to behaviour: the word "ticket" never appears on screen, in posted text or on director buttons.
- Classic namespaces: settings `DEFAULT_WEIGHTS.gateClassic` (the `d0f114f` `gate` block verbatim), `SCHEMA` group `'Ascension Classic'` with paths `gateClassic.*`; code `public/gate-classic.html`, `public/js/gate-classic/`; commands `classic:` prefix; socket status `mode: 'gate-classic'`; snapshot key `classic:snapshot`. The weights migration in `src/weightsStore.js` never touches `gateClassic`.
- No branch switching, git or restarts from the director. No change to the arena's or new Ascension Time's rules or visuals (only the small `followShow` hook in their `main.js`).
- All `CLAUDE.md` hard rules hold. No em-dashes in code comments, docs or commit messages. Commit trailers: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and `Claude-Session: https://claude.ai/code/session_013NtXguRKvhiSMC5GSC6zwb`. Work on branch `claude/confident-pascal-8nd2c3`; do not run `deploy/update.sh`.

## Review Focus

1. The pick changes while a `/show` page is loading: the page lands on the old show. Expected: it moves on as soon as it connects (server sends `show` on connect). Test in Task 3.
2. A page opened directly (`/gate?obs`, no `via`) must never jump when the pick changes. Test in Task 3.
3. `config/show.json` missing, corrupt, or holding an unknown id: show is `arena`, nothing throws. Test in Task 2.
4. `/show?obs&lite&res=1080&key=K` keeps every query param, adds `via=show` once (a repeated visit never makes `via=show&via=show`). Test in Task 2.
5. A command for one portal never changes the other: new `GateTerminal` ignores `classic:*`, Classic ignores `gate:*`. Test in Task 1.

---

### Task 1: Ascension Classic page

**Files:**
- Create: `public/gate-classic.html` (from `git show d0f114f:arcade/public/gate.html`, plus the current favicon line from `public/gate.html`), `public/js/gate-classic/{rules,view,main,glyphs}.js` (from `d0f114f:arcade/public/js/gate/*.js`)
- Modify: `public/js/shared/defaults.js` (add `gateClassic` block and `'Ascension Classic'` SCHEMA rows), `scripts/check.mjs`
- Test: `scripts/check.mjs`

**Interfaces:**
- Produces: page `/gate-classic`; status payload `{ mode: 'gate-classic', ...same fields as d0f114f gate status }`; commands `classic:depart`, `classic:dial {gate}`, `classic:time {text}`, `classic:strength {value}`, `classic:clear` (the `d0f114f` `gate:*` set, renamed); `DEFAULT_WEIGHTS.gateClassic`.

- [ ] **Step 1: Port the old tests.** Copy the `gate terminal` block of `d0f114f:arcade/scripts/check.mjs` (lines 361-627) into `scripts/check.mjs` as a `gate classic` block: import from `../public/js/gate-classic/rules.js`, merge overrides into `{ gateClassic: over }`, rename test titles from `gate:` to `classic:`, and rename command types to `classic:*`. Add:

```js
test('classic: commands for the new portal are ignored, and the new portal ignores classic ones', () => {
  const { gt } = mk();
  const before = JSON.stringify(gt.status());
  gt.command({ type: 'gate:round' }); gt.command({ type: 'gate:strength', value: 0 });
  assert.equal(JSON.stringify(gt.status()), before);
  // and in the new-portal block: newGt.command({ type: 'classic:depart' }) leaves newGt.status() unchanged
});
test('classic: the weights migration leaves gateClassic alone', () => {
  // migrateWeights({ gate: { tiers: [0] }, gateClassic: { tiers: [0, 20, 45, 70, 95], perShare: 2 } })
  // -> gateClassic deep-equals its input; gate loses tiers
});
test('classic: no "ticket" in on-screen or director text', () => {
  // read public/js/gate-classic/view.js, main.js and public/director.html; every string literal shown on screen
  // (uppercase banners, labels, voice lines) and every button label: none matches /ticket/i
});
```

- [ ] **Step 2: Run** `npm run check`. Expected: the new `classic:` tests fail (module not found).
- [ ] **Step 3: Copy the files** and change only: imports (same relative depth, so `../util.js` etc. stay), every `w.gate`/`weights.gate`/`this.w.gate` to `gateClassic`, command prefix `gate:` to `classic:` in `rules.js` `command()` and `main.js` `onCommand`, `SNAP` to `'classic:snapshot'`, socket query `mode: 'gate-classic'`, the status payload `mode: 'gate-classic'`, the page title and script path in `gate-classic.html`. If a shared module changed since `d0f114f` and breaks Classic, adapt Classic, not the shared module. Remove "ticket" from shown strings only (internal identifiers like `emit('ticket')` may stay).
- [ ] **Step 4: Add `gateClassic`** to `DEFAULT_WEIGHTS` (the `d0f114f` `gate` block verbatim) and the `d0f114f` `'Gate'` SCHEMA rows as group `'Ascension Classic'` with `gateClassic.*` paths.
- [ ] **Step 5: Run** `npm run check`. Expected: all pass, including every ported `classic:` test. Then load `/gate-classic?demo` in Playwright for 60 s: 0 console errors; screenshot at deviceScaleFactor 2 to the scratchpad and look at it.
- [ ] **Step 6: Commit** `Ascension Classic: the old portal as its own show`.

### Task 2: Server: show pick, /show, owner command, broadcast, status

**Files:**
- Create: `public/js/shared/shows.js`, `src/showStore.js`
- Modify: `server.js`, `src/broadcaster.js`, `src/chatbot.js` (only if needed for Classic, see Step 3), `.gitignore`, `scripts/check.mjs`

**Interfaces:**
- Consumes: Task 1 status `mode: 'gate-classic'`.
- Produces:
  - `public/js/shared/shows.js`: `export const SHOWS` (`{ arena: { label: 'Arena', path: '/' }, time: { label: 'Ascension Time', path: '/gate' }, classic: { label: 'Ascension Classic', path: '/gate-classic' } }`), `export const SHOW_IDS` (`['arena', 'time', 'classic']`), `export function showId(word: string): string | null` (accepts the ids and the aliases `a`, `ascension`, `new`, `gate`, `old`; case-insensitive; anything else null), `export function showUrl(id: string, query: URLSearchParams | string): string` (path + query with `via=show` set exactly once), `export function pageShow(pathname: string): string` (`/gate` -> `time`, `/gate-classic` -> `classic`, else `arena`).
  - `src/showStore.js`: `export class ShowStore { constructor(file: string); get(): string; set(id: string): boolean }` (false and no change for an unknown id; writes `{ "show": id }`; a missing or bad file reads as `arena`).
  - Socket: server emits `show` `{ show }` to every stage and director on connect and after every change; director/stage controls event `show:set` `{ show }` (inside `attachControls`, so the director key applies).
  - `GET /show` -> 302 to `showUrl(store.get(), req.query string)`.
  - `/api/health`: `show: id`, `classic: { phase, fps, res, seenSecondsAgo } | null`.

- [ ] **Step 1: Failing tests** in `scripts/check.mjs`:

```js
test('show: ids, aliases and bad words', () => {
  assert.equal(showId('Classic'), 'classic'); assert.equal(showId('old'), 'classic');
  assert.equal(showId('new'), 'time'); assert.equal(showId('a'), 'arena'); assert.equal(showId('lottery'), null);
});
test('show: url keeps the query and sets via once', () => {
  assert.equal(showUrl('time', 'obs&lite&res=1080&key=K'), '/gate?obs=&lite=&res=1080&key=K&via=show');
  assert.equal(showUrl('arena', 'obs&via=show'), '/?obs=&via=show');
});
test('show: store defaults, persists, rejects unknown, survives a bad file', () => {
  // temp dir: new ShowStore(f).get() === 'arena'; set('classic') === true; new ShowStore(f).get() === 'classic';
  // set('nope') === false and get() still 'classic'; write '{bad' to f -> new ShowStore(f).get() === 'arena'
});
test('show: !show is owner-only and switches', () => {
  // via the exported owner-command parser (extract one from server.js into src/showStore.js as
  // parseShowCommand(rest: string[]) -> { type: 'show:set', show } | null): parseShowCommand(['time']).show === 'time',
  // parseShowCommand([]) === null, parseShowCommand(['xyz']) === null; owner gate stays in handleOwnerCommand
});
```

(If `showUrl` should keep valueless params as `obs` rather than `obs=`, keep the assertion in whatever form `URLSearchParams` produces and say so in the report; both forms are read the same by the pages.)

- [ ] **Step 2: Run** `npm run check`, expect the new tests to fail.
- [ ] **Step 3: Implement.** `/show` route before `express.static`. `!show` in `handleOwnerCommand`. Classic status: keep `lastClassic`/`lastClassicAt` apart from `lastGate` and `lastStatus`; forward to directors as event `classic`. `liveStatus()` returns whichever page reported most recently within 5 s; when that is Classic, the chat bot posts only its evergreen lines (no arena or gate lines). `src/broadcaster.js` `STAGE_URL` becomes `http://localhost:${port}/show?obs`. Add `config/show.json` to `.gitignore`.
- [ ] **Step 4: Run** `npm run check`; then start the server on a free port and `curl -sI 'http://localhost:PORT/show?obs&lite&key=K'`: expect `302` with `Location` keeping `obs`, `lite`, `key` and one `via=show`. Stop the server by pid.
- [ ] **Step 5: Commit** `Show pick: /show, !show, broadcast follows the pick`.

### Task 3: Pages follow the pick

**Files:**
- Modify: `public/js/shared/shows.js` (add `followShow`), `public/js/main.js`, `public/js/gate/main.js`, `public/js/gate-classic/main.js`

**Interfaces:**
- Consumes: Task 2 `show` event, `pageShow`.
- Produces: `export function followShow({ socket, params, me, go = (u) => location.replace(u) })`: does nothing unless `params.get('via') === 'show'`; on every `show` `{ show }` where `show !== me` and `show` is a known id, calls `go('/show?' + query without via)` once (no repeat while navigating).

- [ ] **Step 1: Failing test** in `scripts/check.mjs` with a fake socket (`on(name, fn)` stores handlers):

```js
test('show: a page opened via /show moves; a direct page never does', () => {
  // via page me='arena', params 'obs&via=show': emit show {show:'time'} -> go called once with '/show?obs=' ;
  // emit again -> still once; emit {show:'arena'} -> not called; emit {show:'bogus'} -> not called
  // direct page params 'obs': emit {show:'time'} -> go never called
});
```

- [ ] **Step 2: Run** `npm run check`, expect fail.
- [ ] **Step 3: Implement** `followShow` and call it right after each page creates its socket (arena `main.js` near line 187, gate `main.js` near line 328, Classic `main.js` at its socket creation), with `me` `'arena'`, `'time'`, `'classic'`. Do not save or restore a snapshot on a switch (each page keeps its own snapshot key, so no cross-show restore).
- [ ] **Step 4: Run** `npm run check`. Then Playwright with the server running: open `/show?obs&lite` (pick `arena`), emit `show:set` `{show:'time'}` from a second socket client, expect the page URL to reach `/gate?...via=show` within 3 s, then `classic`, then `arena`; 0 console errors. Open `/gate?obs` directly in a second page and confirm it stays put. Also change the pick while a `/show` page is loading (set it, then immediately set again) and confirm the page ends on the last pick (Review Focus 1). Check sound still starts after a switch in headless Chrome launched with `--autoplay-policy=no-user-gesture-required` (Web Audio context `state === 'running'`), and note LIVE Studio as unverified.
- [ ] **Step 5: Commit** `Stage pages follow the show pick`.

### Task 4: Director cards, docs, verification

**Files:**
- Modify: `public/director.html`, `public/js/director.js`, `CLAUDE.md`, `deploy/GOOGLE_CLOUD.md`

**Interfaces:**
- Consumes: `SHOWS`, `SHOW_IDS` (import `shows.js` in `director.js`), socket events `show`, `classic`, `broadcast`, control `show:set`, Classic commands from Task 1.

- [ ] **Step 1: Show card** at the top of the director (above Go live): three buttons from `SHOW_IDS`/`SHOWS` labels, the current pick highlighted from the `show` event; on click, if the last `broadcast` status is `live` or `starting`, `confirm('Switch the stream to ' + label + ' now?')` first; emit `show:set`. Below, four link rows (Stream, Arena, Ascension Time, Ascension Classic) each showing the full `location.origin + path + '?obs&lite'` as text (set via `textContent`) and a **Copy** button: `navigator.clipboard.writeText`, else select the text in a readonly input and `document.execCommand('copy')`; show "Copied" for 2 s. A note: "Set LIVE Studio's Link source to the Stream link once. The buttons above change what it shows."
- [ ] **Step 2: Ascension Classic card**: the `d0f114f` Ascension Time card (director.html lines 67-96, director.js lines 63-111 and 189-197 of that commit) restored under the heading "Ascension Classic (/gate-classic)", with ids prefixed `c` instead of `g` (e.g. `cPick`), commands `classic:*`, weight paths `gateClassic.*`, meta from the `classic` event, the button "Rose ticket" relabelled "Rose gift", the preview link `/gate-classic?preview`, the Link-source note replaced by "Pick it with the Show card above." Shared pieces (asset upload, soundtrack select) may reuse the existing helpers. Update the Ascension Time card's Link-source note the same way.
- [ ] **Step 3: Docs.** `CLAUDE.md`: a "Show switcher" paragraph (ids, `/show`, `via=show`, `config/show.json`, `!show`, broadcaster uses `/show`) and an "Ascension Classic" paragraph (what it is, namespaces, that it keeps the old design including gift priority and charter by the host's choice). `deploy/GOOGLE_CLOUD.md`: Link source set once to `/show?obs&lite`; switching shows from the director; no bash needed to switch.
- [ ] **Step 4: Verify.** `npm run check` passes. Playwright on `/director` with the server running: the Show card switches a `/show` stage page between all three shows; Copy puts the link on the clipboard (grant `clipboard-read`/`clipboard-write` permissions) or shows the fallback; the confirm appears only when the broadcast status is faked as `live`. Screenshots of the director Show card and the Classic stage at deviceScaleFactor 2 in the scratchpad; look at them. Stop every server by pid.
- [ ] **Step 5: Commit** `Director: Show card with links, Ascension Classic card; docs`, then `git push -u origin claude/confident-pascal-8nd2c3`.
