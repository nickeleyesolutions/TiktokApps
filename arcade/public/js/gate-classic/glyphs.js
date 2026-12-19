// Glyph band for the gate ring. These are ENOCHIAN-INSPIRED procedural
// glyphs, not a reproduction of the historical 21-letter Enochian alphabet:
// each one is built from a seeded mix of hooks, bars, crosses and tails in the
// same angular, stroke-and-hook spirit. No historical glyph shapes are copied,
// so nothing here needs a license credit (see CLAUDE.md research notes for the
// openly licensed real-glyph option).
//
// Glyphs are rasterized once per render scale and color into small canvases,
// so the rotating band is a cheap drawImage per glyph.
import { hash32, mulberry32 } from '../util.js';

// The 21 letter names in the order of their Latin equivalents: A B C D E F G H I L M N O P Q R S T U/V X Z
// (Y is Gon with a point; Dee's table has no J, K or W). Source: English Wikipedia "Enochian"
// letter table, names cross-checked against the file names in Wikimedia Commons Category:Enochian letters.
// Not checked against Dee's manuscript table itself [citation needed].
export const LETTER_NAMES = ['UN', 'PA', 'VEH', 'GAL', 'GRAPH', 'OR', 'GED', 'NA', 'GON', 'UR', 'TAL', 'DRUX', 'MED', 'MALS', 'GER', 'DON', 'FAM', 'GISG', 'VAN', 'PAL', 'CEPH'];
export const GLYPH_COUNT = 21;

// Stroke list for glyph i: arrays of [x, y] points in a 0..1 box.
export function glyphStrokes(i) {
  const r = mulberry32(hash32('glyph-' + i));
  const strokes = [];
  const n = 2 + Math.floor(r() * 3);
  const P = () => [0.15 + r() * 0.7, 0.1 + r() * 0.8];
  // a spine: every glyph has one main vertical or diagonal stroke
  const sx = 0.3 + r() * 0.4;
  strokes.push([[sx, 0.08], [sx + (r() - 0.5) * 0.3, 0.92]]);
  for (let k = 0; k < n; k++) {
    const kind = r();
    if (kind < 0.3) {
      // hook: a bar that bends down at one end
      const y = 0.15 + r() * 0.6;
      const x0 = 0.1 + r() * 0.3;
      const x1 = 0.6 + r() * 0.3;
      strokes.push([[x0, y], [x1, y], [x1 - 0.08, y + 0.18 + r() * 0.12]]);
    } else if (kind < 0.55) {
      // cross bar
      const y = 0.2 + r() * 0.6;
      strokes.push([[0.12 + r() * 0.15, y], [0.72 + r() * 0.16, y + (r() - 0.5) * 0.15]]);
    } else if (kind < 0.75) {
      // tail: a curl at the bottom
      const a = P();
      strokes.push([a, [a[0] + 0.18, a[1] + 0.12], [a[0] + 0.05, a[1] + 0.26]]);
    } else if (kind < 0.9) {
      // open triangle / chevron
      const cx = 0.3 + r() * 0.4;
      const y = 0.2 + r() * 0.5;
      strokes.push([[cx - 0.2, y + 0.2], [cx, y], [cx + 0.2, y + 0.2]]);
    } else {
      // dot (a very short stroke)
      const a = P();
      strokes.push([a, [a[0] + 0.02, a[1] + 0.02]]);
    }
  }
  return strokes;
}

const cache = new Map();
// Canvas of glyph i at `size` design px for scale S, in `color`, with a soft glow.
export function glyphCanvas(i, size, S, color) {
  const key = i + '|' + size + '|' + S + '|' + color;
  let cv = cache.get(key);
  if (cv) return cv;
  const pad = size * 0.3;
  const px = Math.max(4, Math.ceil((size + pad * 2) * S));
  cv = document.createElement('canvas');
  cv.width = cv.height = px;
  const g = cv.getContext('2d');
  g.scale(S, S);
  g.translate(pad, pad);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const path = () => {
    g.beginPath();
    for (const st of glyphStrokes(i)) {
      g.moveTo(st[0][0] * size, st[0][1] * size);
      for (let k = 1; k < st.length; k++) g.lineTo(st[k][0] * size, st[k][1] * size);
    }
  };
  g.strokeStyle = color;
  g.globalAlpha = 0.35;
  g.lineWidth = size * 0.22;
  path();
  g.stroke();
  g.globalAlpha = 1;
  g.lineWidth = size * 0.09;
  g.strokeStyle = '#ffffff';
  path();
  g.stroke();
  cache.set(key, cv);
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  return cv;
}

export function clearGlyphCache() {
  cache.clear();
}
