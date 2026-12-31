/**
 * Everything of the picture that is still on its way, in one register (the load line at the edge of the 3D view,
 * ui/load/LoadLine.tsx). A loader reports a part when it starts, its count or bytes as they grow, and finish, fail or
 * missing at the end; the line shows the parts that take longer than a moment, and says plainly what failed or is
 * not on this PC. Numbers are only what is known: no total, no percentage ("working").
 *
 * Cheap to call from anywhere, also many times a second: a report only stores the part and marks the register
 * changed; the line reads it a few times a second, never per frame.
 */

/** What a part is, for its words and its order in the list. */
export const PART_KINDS = [
  'rows',
  'level',
  'surfaces',
  'textures',
  'objects',
  'upload',
  'figures',
  'weapons',
  'animations',
  'effects',
  'sounds',
  'heat',
  'hits',
  'influences',
  'aim',
  'globe',
  'video',
  'session',
] as const;
export type PartKind = (typeof PART_KINDS)[number];

/**
 * working: on its way; waiting: held back (memory, the view moving), `why` says by what; done: complete; failed: stopped
 * with an error; missing: not on this PC (or not served).
 */
export type PartState = 'working' | 'waiting' | 'done' | 'failed' | 'missing';

export interface LoadPart {
  id: string;
  kind: PartKind;
  state: PartState;
  /** How much is here, of `total`, counted in `unit`; unknown when absent. */
  done?: number;
  total?: number;
  /** count: things; bytes: of a file; share: `done` of 1 where only the share is known (bytes read of a file's size). */
  unit?: 'count' | 'bytes' | 'share';
  /** Only finer detail of what is already there (LODs, sharper textures, detail models): the quieter line. */
  fine?: boolean;
  /** A name to say with the kind (a level's, a file's), or none. */
  name?: string;
  /** The failure's words, or how many are missing ("8 weapons have no model on this PC"), already in the language. */
  why?: string;
  /** What it looks like until then, already in the language ("people stand as simple figures"). */
  look?: string;
  /** performance.now() of the first report. */
  since: number;
  /** performance.now() of the end (done, failed or missing), 0 while working. */
  ended: number;
}

export type PartReport = Omit<Partial<LoadPart>, 'id' | 'since' | 'ended'> & { kind: PartKind };

const parts = new Map<string, LoadPart>();
let version = 0;
const listeners = new Set<() => void>();
let notifyQueued = false;

function changed() {
  version++;
  if (notifyQueued) return;
  notifyQueued = true;
  // Once per task at most, however many reports came in it.
  queueMicrotask(() => {
    notifyQueued = false;
    for (const l of listeners) l();
  });
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** A part started or moved on. A part that had ended starts again. */
export function report(id: string, p: PartReport): void {
  const old = parts.get(id);
  const state = p.state ?? 'working';
  const busy = (x: PartState) => x === 'working' || x === 'waiting';
  const restart = !old || (!busy(old.state) && busy(state));
  const next: LoadPart = {
    ...(restart ? {} : old),
    ...p,
    id,
    state,
    since: restart ? now() : old!.since,
    ended: busy(state) ? 0 : old?.ended || now(),
  };
  // A total does not shrink within a run: the line would jump back (a loader that learns less says so with a new run).
  if (!restart && old!.total !== undefined && next.total !== undefined && next.total < old!.total && next.unit === old!.unit) next.total = old!.total;
  // Counted in another unit now (the bytes of a file, then its rows on their way to the card): the old count is not this one.
  if (!restart && p.unit !== undefined && old!.unit !== p.unit) {
    if (p.done === undefined) delete next.done;
    if (p.total === undefined) delete next.total;
  }
  if (restart) {
    // Counts of the run before are not this run's.
    if (p.done === undefined) delete next.done;
    if (p.total === undefined) delete next.total;
    if (p.why === undefined) delete next.why;
  }
  if (old && !restart && sameAs(old, next)) return;
  parts.set(id, next);
  changed();
}

const sameAs = (a: LoadPart, b: LoadPart) =>
  a.state === b.state && a.done === b.done && a.total === b.total && a.name === b.name && a.why === b.why && a.look === b.look && a.kind === b.kind && a.unit === b.unit && a.fine === b.fine;

/** The part is complete. */
export function finish(id: string): void {
  const p = parts.get(id);
  if (!p || p.state === 'done') return;
  parts.set(id, { ...p, state: 'done', ended: now(), ...(p.total !== undefined ? { done: p.total } : {}) });
  changed();
}

/** The part stopped with an error (`why` in the language). */
export function fail(id: string, kind: PartKind, why: string): void {
  report(id, { kind, state: 'failed', why });
}

/** Some of the part is not on this PC (`why` says what and how many, in the language). */
export function missing(id: string, kind: PartKind, why: string): void {
  report(id, { kind, state: 'missing', why });
}

/** The part is no longer of the picture (its data unloaded): neither loading nor failed. */
export function drop(id: string): void {
  if (parts.delete(id)) changed();
}

/** Every part, in the order of their kinds, then of their start. */
export function loadParts(): LoadPart[] {
  return [...parts.values()].sort((a, b) => PART_KINDS.indexOf(a.kind) - PART_KINDS.indexOf(b.kind) || a.since - b.since);
}

export const loadVersion = (): number => version;

export function onLoadChange(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** For tests: an empty register. */
export function resetLoads(): void {
  parts.clear();
  changed();
}
