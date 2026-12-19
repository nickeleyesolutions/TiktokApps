// Owner chat commands for Ascension Time (/gate), parsed without the server so
// scripts/check.mjs can test them. cmd is the lower-case word after the prefix,
// rest the words after it. Returns the stage command, null for a gate command
// with bad input (ignored), or undefined when cmd is not a gate command.
// Values for !charge and !strength are charge points (gate.chargeGoal, 300 by
// default, is full energy), not percentages.
const N_GATES = 13;

// a value that is present, finite and >= 0, else null
function points(a) {
  if (a === undefined || a === '') return null;
  const v = Number(a);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

function gateNumber(a) {
  const n = Number(a);
  return a !== undefined && a !== '' && Number.isInteger(n) && n >= 1 && n <= N_GATES ? n : null;
}

export function gateOwnerCommand(cmd, rest = []) {
  switch (cmd) {
    case 'round':
      return { type: 'gate:round' };
    case 'end':
    case 'depart':
      return { type: 'gate:end' };
    case 'skip':
      return { type: 'gate:skip' };
    case 'light': {
      // up to 3 gate numbers 1-13, deduped; nothing valid = nothing happens
      const gates = [];
      for (const a of rest.join(' ').split(/[\s,]+/)) {
        const n = gateNumber(a);
        if (n != null && !gates.includes(n)) gates.push(n);
        if (gates.length === 3) break;
      }
      return gates.length ? { type: 'gate:light', gates } : null;
    }
    case 'charge': {
      const gate = gateNumber(rest[0]);
      const value = points(rest[1]);
      return gate != null && value != null ? { type: 'gate:charge', gate, value } : null;
    }
    case 'strength': {
      const value = points(rest[0]);
      return value != null ? { type: 'gate:strength', value } : null;
    }
    case 'dial':
      return { type: 'gate:dial', n: Number(rest[0]) || 1 };
    case 'time':
      return { type: 'gate:time', text: rest.join(' ').slice(0, 32) };
    default:
      return undefined;
  }
}
