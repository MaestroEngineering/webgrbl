// Pure parsers for GRBL 1.1 output. No I/O, easy to test.

/** Parse a status report like "<Idle|MPos:1.000,2.000,0.000|FS:0,0|WCO:0,0,0>". */
export function parseStatus(line) {
  const m = /^<([^|>]+)((?:\|[^|>]*)*)>$/.exec(line.trim());
  if (!m) return null;
  const [state, sub] = m[1].split(':');
  const out = {
    state,
    substate: sub !== undefined ? Number(sub) : null,
    mpos: null, wpos: null, wco: null,
    feed: null, spindle: null, buffer: null, pins: '', overrides: null,
  };
  for (const field of m[2].split('|').filter(Boolean)) {
    const i = field.indexOf(':');
    const key = field.slice(0, i);
    const val = field.slice(i + 1);
    const nums = () => val.split(',').map(Number);
    switch (key) {
      case 'MPos': out.mpos = nums(); break;
      case 'WPos': out.wpos = nums(); break;
      case 'WCO': out.wco = nums(); break;
      case 'FS': { const [f, s] = nums(); out.feed = f; out.spindle = s; break; }
      case 'F': out.feed = Number(val); break;
      case 'Bf': { const [blocks, bytes] = nums(); out.buffer = { blocks, bytes }; break; }
      case 'Pn': out.pins = val; break;
      case 'Ov': out.overrides = nums(); break;
    }
  }
  return out;
}

/** Parse "$$" output lines ("$30=1000") into { 30: 1000 }. Ignores other lines. */
export function parseSettings(lines) {
  const out = {};
  for (const l of lines) {
    const m = /^\$(\d+)=(.+)$/.exec(l.trim());
    if (m) out[Number(m[1])] = Number(m[2]);
  }
  return out;
}

/** Parse "$I" output ("[VER:...]", "[OPT:...]") into an object. */
export function parseInfo(lines) {
  const out = {};
  for (const l of lines) {
    const m = /^\[(\w+):(.*)\]$/.exec(l.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

// GRBL 1.1 error and alarm codes (the common ones).
export const ERRORS = {
  1: 'G-code letter not found',
  2: 'Bad number format',
  3: 'Invalid $ command',
  8: 'Command needs Idle state',
  9: 'Locked out (alarm or jog state)',
  20: 'Unsupported or invalid G-code command',
  22: 'Feed rate not set',
  33: 'Invalid target for motion command',
};
export const ALARMS = {
  1: 'Hard limit triggered',
  2: 'Soft limit: target exceeds travel',
  3: 'Reset while in motion, position may be lost',
  4: 'Probe fail',
  5: 'Probe fail',
  6: 'Homing failed: reset during cycle',
  7: 'Homing failed: safety door',
  8: 'Homing failed: pull-off did not clear switch',
  9: 'Homing failed: could not find limit switch',
};

export function describeError(line) {
  const m = /^error:(\d+)$/.exec(line);
  if (!m) return line;
  return `${line} (${ERRORS[m[1]] ?? 'see GRBL error codes'})`;
}
export function describeAlarm(line) {
  const m = /^ALARM:(\d+)$/.exec(line);
  if (!m) return line;
  return `${line} (${ALARMS[m[1]] ?? 'see GRBL alarm codes'})`;
}
