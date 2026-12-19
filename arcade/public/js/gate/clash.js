// Crew fight simulation for /gate (DOM-free). Placeholder: the rules call
// these methods already; the fight itself (fighters, wardens, attacks, KOs,
// respawn, gift volleys) arrives in a later task.
export class Clash {
  // env: { weights(): DEFAULT_WEIGHTS-shaped (reads .gate), onKo(gi, killerId, victimId, src), onAttack(a) }
  constructor(env) {
    this.env = env;
    this.fighters = [];
    this.reserve = new Map();
  }

  setLit(_gis) {}

  add(_gi, _member) {}

  remove(_id) {}

  clear() {}

  update(_dt) {}

  volley(_gi, _viewerId, _n, _dmg) {}

  count(_gi) {
    return { members: 0, alive: 0 };
  }
}
