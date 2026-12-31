/**
 * What may go to the others in a session, said field by field (`outTables.ts`), and how what may not is left out or
 * stood in for. Everything is closed unless a rule says otherwise: a field without a rule goes to nobody, and is
 * counted (`undecided`) so that a test finds it.
 */

/** What is open now, for one look at a value. */
export interface Ctx {
  /** The data on screen: the host said yes to it, or everyone has it. */
  data: boolean;
  laps: boolean;
  /** The map on screen likewise, and its name here. */
  level: boolean;
  map: string;
  /** The keys of the data and the laps on screen (`state/madeOn.ts`). */
  key: string;
  lapsKey: string;
  /** Whether a text is a name of the data on screen (a player, a team, a match, a column or a value of one). */
  has: (s: string) => boolean;
}

/** The names of an object's fields, each with its rule: one more field in the type does not compile without one. */
export type Fields<T> = { [K in keyof Required<T>]: Rule };

export type Rule =
  /** The camera, places and times, drawings, 3DHeat's own choices and ids: as it is. */
  | 'free'
  /** Typed by someone here: as typed. */
  | 'typed'
  /** Taken out of the data (the laps) on screen: with the yes to those. */
  | 'data'
  | 'laps'
  /** Names from data nobody can say which: with the yes, and only where the data on screen has every one of them. */
  | 'names'
  /** The name of a map: only of the one on screen, with the yes to it. */
  | 'level'
  /** This viewer's own: a file's name, a folder's. */
  | 'never'
  | { fields: Record<string, Rule> }
  /** Every element (of a list, or of an object by ids); `drop`: one that may not go is left out, else none goes. */
  | { each: Rule; drop?: boolean }
  /** `of`, and in its place `held` where it may not go. */
  | { of: Rule; held: unknown }
  | { by: (v: unknown, c: Ctx, at: string) => unknown };

/** May not go. */
export const NO: unique symbol = Symbol('held');

/** Fields met that no rule says anything about. */
export const undecided = new Set<string>();

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      strings(x, out);
    }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `v` as it may go by `rule`: the same object where all of it may, `NO` where none may. */
export function outBy(rule: Rule, v: unknown, c: Ctx, at = ''): unknown {
  if (v === undefined) return undefined;
  if (typeof rule === 'string') {
    if (rule === 'free' || rule === 'typed') return v;
    if (rule === 'data') return c.data ? v : NO;
    if (rule === 'laps') return c.laps ? v : NO;
    if (v === null || v === '') return v;
    if (rule === 'level') return c.level && v === c.map ? v : NO;
    if (rule === 'names') return typeof v === 'number' || typeof v === 'boolean' || (c.data && strings(v).every(c.has)) ? v : !strings(v).length ? v : NO;
    return NO;
  }
  if ('by' in rule) return rule.by(v, c, at);
  if ('of' in rule) {
    const x = outBy(rule.of, v, c, at);
    return x === NO ? rule.held : x;
  }
  if (v === null) return v;
  if ('each' in rule) {
    if (Array.isArray(v)) {
      const xs = v.map((x) => outBy(rule.each, x, c, `${at}[]`));
      if (!rule.drop && xs.includes(NO)) return NO;
      const left = xs.filter((x) => x !== NO);
      return left.length === v.length && left.every((x, i) => x === v[i]) ? v : left;
    }
    if (!isObj(v)) return NO;
    let same = true;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      const y = outBy(rule.each, x, c, `${at}[]`);
      if (y === NO && !rule.drop) return NO;
      if (y !== x) same = false;
      if (y !== NO) out[k] = y;
    }
    return same ? v : out;
  }
  if (!isObj(v)) return NO;
  let same = true;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const r = Object.hasOwn(rule.fields, k) ? rule.fields[k] : null;
    if (!r) undecided.add(`${at}.${k}`);
    const y = r ? outBy(r, x, c, `${at}.${k}`) : NO;
    if (y !== x) same = false;
    if (y !== NO) out[k] = y;
  }
  return same ? v : out;
}

// ------------------------------------------------------------ the way back

export function alike(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => alike(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a).filter((k) => a[k] !== undefined);
  return keys.length === Object.keys(b).filter((k) => b[k] !== undefined).length && keys.every((k) => alike(a[k], b[k]));
}

const idOf = (x: unknown): unknown => (isObj(x) && typeof x.id === 'string' ? x.id : undefined);
/** Another kind of thing in the same place: nothing of the one belongs to the other. */
const otherKind = (a: Record<string, unknown>, b: Record<string, unknown>) => a.kind !== b.kind || a.type !== b.type || a.format !== b.format;

/**
 * `now` with what it has of `held` - this viewer's `own` as the others got it - put back as this viewer's own: what
 * someone changed is changed, what they only never had is still here.
 */
export function backIn(now: unknown, held: unknown, own: unknown): unknown {
  if (held === own || own === undefined) return now;
  if (alike(now, held)) return own;
  if (Array.isArray(now) && Array.isArray(own) && Array.isArray(held)) {
    if (!own.length || !own.every((x) => idOf(x) !== undefined)) return now;
    const mine = new Map(own.map((x) => [idOf(x), x]));
    const gone = new Map(held.map((x) => [idOf(x), x]));
    const out = now.map((x) => (mine.has(idOf(x)) ? backIn(x, gone.get(idOf(x)), mine.get(idOf(x))) : x));
    // Those the others never got, where they were.
    const has = new Set(now.map(idOf));
    own.forEach((x, i) => {
      if (!gone.has(idOf(x)) && !has.has(idOf(x))) out.splice(Math.min(i, out.length), 0, x);
    });
    return out;
  }
  if (!isObj(now) || !isObj(own) || !isObj(held) || otherKind(now, own)) return now;
  const out: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(own), ...Object.keys(now)])) {
    if (Object.hasOwn(now, k)) out[k] = backIn(now[k], held[k], own[k]);
    else if (held[k] === undefined && own[k] !== undefined) out[k] = own[k];
  }
  return out;
}

/** `held`, with everything of `own` that the others have at that very place already (`shared`) as it is: nothing said once is taken away from them. */
export function asShared(held: unknown, own: unknown, shared: unknown): unknown {
  if (held === own || shared === undefined) return held;
  if (alike(own, shared)) return own;
  if (Array.isArray(own) && Array.isArray(shared)) {
    if (!own.every((x) => idOf(x) !== undefined)) return held;
    const theirs = new Map(shared.map((x) => [idOf(x), x]));
    const left = new Map((Array.isArray(held) ? held : []).map((x) => [idOf(x), x]));
    const out = own.flatMap((x) => {
      const h = asShared(left.has(idOf(x)) ? left.get(idOf(x)) : NO, x, theirs.get(idOf(x)));
      return h === NO ? [] : [h];
    });
    return alike(out, held) ? held : out;
  }
  if (!isObj(own) || !isObj(shared) || otherKind(own, shared) || !(isObj(held) || held === NO)) return held;
  // (An element left out whole and changed since: still left out.)
  if (held === NO) return NO;
  let out: Record<string, unknown> | null = null;
  for (const k of Object.keys(own)) {
    const h = held[k];
    const x = h === own[k] ? h : asShared(h === undefined ? NO : h, own[k], shared[k]);
    if (x === h || x === NO) continue;
    out ??= { ...held };
    out[k] = x;
  }
  return out ?? held;
}
