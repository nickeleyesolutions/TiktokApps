// The shows the host can put on the stream. Shared by the server, the pages and
// the director, so ids, labels and paths live in one place.
export const SHOWS = {
  arena: { label: 'Arena', path: '/' },
  time: { label: 'Ascension Time', path: '/gate' },
  classic: { label: 'Ascension Classic', path: '/gate-classic' },
};
export const SHOW_IDS = ['arena', 'time', 'classic'];

const ALIASES = { a: 'arena', ascension: 'time', new: 'time', gate: 'time', old: 'classic' };

// A chat word to a show id, or null.
export function showId(word) {
  const w = String(word == null ? '' : word).trim().toLowerCase();
  if (SHOW_IDS.includes(w)) return w;
  return Object.prototype.hasOwnProperty.call(ALIASES, w) ? ALIASES[w] : null;
}

// Path of a show plus the given query, with via=show set exactly once. An
// unknown id falls back to the arena so /show can never loop.
export function showUrl(id, query) {
  const show = SHOWS[id] || SHOWS.arena;
  const q = new URLSearchParams(query || '');
  q.set('via', 'show');
  return `${show.path}?${q.toString()}`;
}

// Which show a page path belongs to.
export function pageShow(pathname) {
  const p = String(pathname || '/').replace(/\/+$/, '').replace(/\.html$/, '') || '/';
  if (p === '/gate') return 'time';
  if (p === '/gate-classic') return 'classic';
  return 'arena';
}

// A stage page opened through /show follows the host's pick: when the server
// says another show is picked, go back through /show (which redirects to it).
// Pages opened directly (no via=show) never move. Moves once per page lifetime.
export function followShow({ socket, params, me, go = (u) => location.replace(u) }) {
  if (!socket || !params || params.get('via') !== 'show') return;
  let moving = false;
  socket.on('show', (msg) => {
    const show = msg && msg.show;
    if (moving || !SHOW_IDS.includes(show) || show === me) return;
    moving = true;
    const q = new URLSearchParams(params);
    q.delete('via');
    go('/show?' + q.toString());
  });
}

// The link rows of the director's Show card: the stream link first, then one
// direct link per show. Never carries the director key.
export function showLinks(origin) {
  return [
    { label: 'Stream', url: `${origin}/show?obs&lite` },
    ...SHOW_IDS.map((id) => ({ label: SHOWS[id].label, url: `${origin}${SHOWS[id].path}?obs&lite` })),
  ];
}

// The confirm text for switching shows, or null when no confirm is needed
// (only a stream that is live or starting is worth asking about).
export function switchConfirmText(broadcastStatus, id) {
  if (!SHOWS[id] || (broadcastStatus !== 'live' && broadcastStatus !== 'starting')) return null;
  return `Switch the stream to ${SHOWS[id].label} now?`;
}
