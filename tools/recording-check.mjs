/**
 * Is a converted Tacview recording complete? The check of the converter kit
 * (`tools/extractor-kit/check/heat3d_check.py`, docs/converters.md#the-verdict), for the table
 * `acmi-to-parquet.mjs` holds as columns: the same questions, limits, words and format.
 */

export const CHECK_KEY = 'heat3d_check';
const VERSION = 1;
const KIT = '1.0';
const REQUIRED = new Set(['people', 'positions', 'moving']);
/** The kit's rules for `dcs`: metres on the tangent plane, m/s. */
const REACH = 3_000_000;
const SPEED = 2500;
const STEP = 20;

const share1 = (v) => `${(v * 100).toFixed(1)}%`;
const count = (n) => n.toLocaleString('en-US');

/**
 * @param col a column by name (typed array or array of strings), undefined when the table has none
 * @param n how many rows are filled
 * @param completeness the reader's counts by line kind (`AcmiStream.completeness`)
 */
export function checkRecording(col, n, completeness, game = 'dcs') {
  const checks = [];
  const add = (id, ok, text, value, expected) => checks.push({ id, ok, text, ...(value === undefined ? {} : { value }), ...(expected === undefined ? {} : { expected }) });
  const [time, x, y, z, who, event, shooter, target] = ['Time', 'X', 'Y', 'Altitude', 'Object', 'Event', 'Shooter', 'Target'].map(col);

  // One pass, each unit's samples in the order read.
  const units = new Map();
  let positions = 0;
  let inside = 0;
  let steps = 0;
  let fast = 0;
  let first = Infinity;
  let last = -Infinity;
  let kills = 0;
  let both = 0;
  for (let i = 0; i < n; i++) {
    const e = event[i] ?? '';
    if (e === 'kill') {
      kills++;
      if (shooter?.[i]?.trim() && target?.[i]?.trim()) both++;
    }
    if (e !== '' && e !== 'spawn' && e !== 'position') continue;
    positions++;
    let u = units.get(who[i]);
    if (!u) units.set(who[i], (u = { path: 0, t: NaN, x: 0, y: 0, z: 0 }));
    const t = time[i];
    if (Number.isFinite(t)) {
      if (t < first) first = t;
      if (t > last) last = t;
    }
    if (!Number.isFinite(t) || !(Math.abs(x[i]) <= REACH) || !(Math.abs(y[i]) <= REACH) || (x[i] === 0 && y[i] === 0)) continue;
    inside++;
    const h = Number.isFinite(z?.[i]) ? z[i] : 0;
    if (Number.isFinite(u.t)) {
      const d = Math.hypot(x[i] - u.x, y[i] - u.y, h - u.z);
      const dt = t - u.t;
      u.path += d;
      if (dt > 0.01) {
        steps++;
        if (d > SPEED * Math.max(dt, 0.05) + STEP) fast++;
      }
    }
    u.t = t;
    u.x = x[i];
    u.y = y[i];
    u.z = h;
  }

  const named = [...units.keys()].filter(Boolean).length;
  if (named) add('people', true, `${named} units are there. The recording names no roster.`, named);
  else add('people', false, 'None of the units are in the table.', 0);

  const kinds = Object.values(completeness ?? {});
  const lost = kinds.reduce((a, k) => a + k.lost, 0);
  const seen = kinds.reduce((a, k) => a + k.seen, 0);
  const raw = kinds.reduce((a, k) => a + k.raw, 0);
  if (!kinds.length) add('undecoded', null, 'The converter did not count what it could not read.');
  else if (lost > 0) add('undecoded', false, `${count(lost)} pieces of the replay were neither read nor kept.`, lost, 0);
  else {
    const s = seen ? Math.round((raw / seen) * 1000) / 1000 : 0;
    add('undecoded', true, `Nothing was lost; ${Math.round(s * 100)}% is kept whole but not read yet.`, s);
  }

  if (!positions) {
    add('positions', false, 'The table has no positions.', 0);
    add('moving', false, 'Nobody moves: there are no positions.', 0);
  } else {
    const s = inside / positions;
    add('positions', s >= 0.99, s === 1 ? `${count(positions)} positions, all inside the map.` : `${share1(1 - s)} of ${count(positions)} positions are outside the map or empty.`, Math.round(s * 1e4) / 1e4, 1);
    let moving = 0;
    for (const u of units.values()) if (u.path >= STEP) moving++;
    add('moving', moving > 0, moving ? `${moving} of ${units.size} units move.` : `None of the ${units.size} units move.`, moving, units.size);
    if (steps) {
      const f = fast / steps;
      add('speed', f < 0.005, f < 0.005 ? 'Speeds are plausible.' : `${share1(f)} of the movements are faster than anything in the game: positions jump.`, Math.round(f * 1e5) / 1e5, 0);
    } else add('speed', null, 'Too few positions in a row to tell speeds.');
    const span = last > first ? last - first : 0;
    if (span < 5) add('duration', false, `The table covers only ${span.toFixed(0)} s.`, Math.round(span * 10) / 10);
    else add('duration', true, `${(span / 60).toFixed(1)} min covered.`, Math.round(span * 10) / 10);
    if (!kills) add('kills', null, 'Nobody was shot down, or the recording does not say.', 0);
    else add('kills', both > 0, `${both} of ${kills} kills name both killer and victim.`, both, kills);
  }

  const reasons = checks.filter((c) => c.ok === false || (c.ok === null && REQUIRED.has(c.id))).map((c) => c.text);
  return { v: VERSION, verdict: reasons.length ? 'incomplete' : 'good', reasons, unknown: checks.filter((c) => c.ok === null).map((c) => c.id), checks, game, kit: KIT };
}

/** The line a finished file gets on stdout; ASCII, so it survives any console code page. */
export function reportLine(file, verdict) {
  const json = JSON.stringify({ file, ...verdict }).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `HEAT3D_CHECK ${json}`;
}
