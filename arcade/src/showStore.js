// The stream's show pick, kept in config/show.json ({ "show": "arena" }).
// A missing, corrupt or unknown value reads as the arena and never throws.
import fs from 'node:fs';
import path from 'node:path';
import { SHOWS, showId } from '../public/js/shared/shows.js';

export class ShowStore {
  constructor(file) {
    this.file = file;
    this.show = 'arena';
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8')).show;
      if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(SHOWS, v)) this.show = v;
    } catch {
      /* missing or bad file: arena */
    }
  }

  get() {
    return this.show;
  }

  // false, and no change, for an unknown id
  set(id) {
    if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(SHOWS, id)) return false;
    this.show = id;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ show: id }, null, 2));
    } catch (e) {
      console.warn('[show] could not save', e.message);
    }
    return true;
  }
}

// Owner chat "!show <word>": the words after the command to a stage command, or
// null for no word or an unknown one. The owner check is done by the caller.
// Which status the chat bot talks about: the one for the current pick when it
// reported within maxAge ms, else whichever of gate/classic reported most
// recently within maxAge, else the arena. Each arg is {s, at} (s may be null).
export function pickLiveStatus(pick, { arena, gate, classic }, now, maxAge = 5000) {
  const fresh = (x) => x && x.s && now - x.at < maxAge;
  const byPick = pick === 'time' ? gate : pick === 'classic' ? classic : arena;
  if (fresh(byPick)) return byPick.s;
  const gateOn = fresh(gate);
  const classicOn = fresh(classic);
  if (gateOn && classicOn) return classic.at > gate.at ? classic.s : gate.s;
  return classicOn ? classic.s : gateOn ? gate.s : arena.s;
}

export function parseShowCommand(rest = []) {
  const show = showId(rest[0]);
  return show ? { type: 'show:set', show } : null;
}
