// Live weights: config/weights.json merged over the shared defaults.
// - patch() comes from the director sliders and chat commands
// - edits to the JSON file on disk (by you or by Claude Code) are picked up
//   automatically and pushed to the stage without a reload
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { DEFAULT_WEIGHTS } from '../public/js/shared/defaults.js';
import { deepMerge, setPath, clone } from '../public/js/shared/objpath.js';

// Gate keys of the old boarding version of /gate. perShare and perFollow keep
// their names but are now charge points (they were portal %), so a file from
// before has old values for them.
const LEGACY_GATE_KEYS = ['tiers', 'capacity', 'strengthPerCoin', 'strengthExp', 'perLike', 'decayPerSec', 'charter', 'charterSeconds', 'seats', 'maxLine', 'firstDepart', 'departEvery', 'dialSeconds', 'openSeconds', 'standbyOpenSeconds', 'closeSeconds'];

// One-time migration of a loaded weights object: a gate block with any legacy
// key loses those keys and its perShare/perFollow, so the new defaults apply.
// A block without legacy keys (new tuning) is left alone. Returns true if changed.
export function migrateWeights(obj) {
  const g = obj && typeof obj === 'object' ? obj.gate : null;
  if (!g || typeof g !== 'object') return false;
  if (!LEGACY_GATE_KEYS.some((k) => Object.prototype.hasOwnProperty.call(g, k))) return false;
  for (const k of [...LEGACY_GATE_KEYS, 'perShare', 'perFollow']) delete g[k];
  return true;
}

export class WeightsStore extends EventEmitter {
  constructor(file, { log = true } = {}) {
    super();
    this.file = file;
    this.lastWritten = '';
    const raw = this.read();
    if (migrateWeights(raw) && log) console.log('[weights] old /gate keys dropped; gate.perShare and gate.perFollow back to defaults');
    this.data = deepMerge(clone(DEFAULT_WEIGHTS), raw);
    this.save(); // also writes the migrated file
    fs.watchFile(this.file, { interval: 500 }, () => this.onDiskChange());
  }

  close() {
    fs.unwatchFile(this.file);
    clearTimeout(this.saveTimer);
  }

  read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn('[weights] could not parse', this.file, '-', e.message);
      return {};
    }
  }

  patch(p, value) {
    if (!setPath(this.data, p, value)) return;
    this.scheduleSave();
    this.emit('change', this.data, 'patch');
  }

  reset() {
    this.data = clone(DEFAULT_WEIGHTS);
    this.scheduleSave();
    this.emit('change', this.data, 'reset');
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save(), 300);
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const txt = JSON.stringify(this.data, null, 2) + '\n';
    this.lastWritten = txt;
    fs.writeFileSync(this.file, txt);
  }

  onDiskChange() {
    let txt;
    try {
      txt = fs.readFileSync(this.file, 'utf8');
    } catch {
      return;
    }
    if (txt === this.lastWritten) return;
    try {
      const obj = JSON.parse(txt);
      this.data = deepMerge(clone(DEFAULT_WEIGHTS), obj);
      this.lastWritten = txt;
      console.log('[weights] reloaded from disk');
      this.emit('change', this.data, 'file');
    } catch (e) {
      console.warn('[weights] ignoring invalid JSON edit:', e.message);
    }
  }
}
