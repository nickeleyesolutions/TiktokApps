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
