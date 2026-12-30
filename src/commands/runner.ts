/**
 * Runs commands one after the other and keeps what each changed, so every
 * step can be taken back on its own and all of them together.
 *
 * Before a step the parts of the view it touches are noted, after it they are
 * compared: what differs is the step's change, entry by entry (the filter of
 * one column is an entry). Taking back the last change of an entry puts the
 * old value there; taking back an earlier one hands its old value to the
 * change after it, so the view keeps what the later step did and "Undo all"
 * still ends exactly where the user was.
 *
 * A step that fails leaves nothing: what it changed until then is put back.
 */

import { checkArgs } from './schema';
import { command } from './registry';
import { CommandError, type Args, type DataInfo, type Done, type Host, type Json, type Made, type Shot } from './types';

export interface Step {
  id: number;
  name: string;
  args: Args;
  done: Done;
  /** The data it was made on. */
  data: DataInfo | null;
  /** Entries it changed: how they were. */
  before: Shot;
  made: Made[];
  undone: boolean;
  /** Something it made stayed when it was undone: the user had changed it. */
  kept?: boolean;
}

export type Outcome = { ok: true; step: Step } | { ok: false; error: CommandError };

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

const starts = (was: readonly string[], is: readonly string[]) => was === is || (was.length <= is.length && was.every((v, i) => v === is[i]));

/**
 * Whether `is` is the data `was` described, perhaps gone on: the same columns, with the same values and matches in
 * their places. The viewer swaps its data for more than another file - units set onto a level, rows of a live match -
 * and what was filtered or picked before still means the same then.
 */
export function goesWith(was: DataInfo | null, is: DataInfo | null): boolean {
  if (was === is) return true;
  if (!was || !is || !starts(was.matches, is.matches)) return false;
  return was.columns.every((c) => {
    const now = is.columns.find((x) => x.name === c.name);
    return now?.kind === c.kind && starts(c.values ?? [], now.values ?? []);
  });
}

/** Entries that mean the same whatever data is loaded. */
const ANY_DATA = new Set(['map']);

/** Whether the step changed something: a count did not. */
export const didChange = (s: Step): boolean => Object.keys(s.before).length > 0 || s.made.length > 0;

export class Runner {
  readonly steps: Step[] = [];
  private next = 1;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly host: Host;
  private readonly onChange: () => void;

  constructor(host: Host, onChange: () => void = () => {}) {
    this.host = host;
    this.onChange = onChange;
  }

  /** Runs one command. Never throws: a refusal comes back as one. */
  run(name: string, raw: unknown, signal?: AbortSignal): Promise<Outcome> {
    return this.turn(() => this.runNow(name, raw, signal));
  }

  /** Takes one step back. */
  undo(id: number): Promise<void> {
    return this.turn(async () => {
      const s = this.steps.find((x) => x.id === id);
      if (s && !s.undone) await this.undoNow(s);
    });
  }

  /** Takes every step back, last first. */
  undoAll(): Promise<void> {
    return this.turn(async () => {
      for (const s of [...this.steps].reverse()) if (!s.undone) await this.undoNow(s);
    });
  }

  /** One thing at a time, in the order asked. */
  private turn<T>(f: () => Promise<T>): Promise<T> {
    const p = this.queue.then(f);
    this.queue = p.catch(() => {});
    return p;
  }

  private async runNow(name: string, raw: unknown, signal?: AbortSignal): Promise<Outcome> {
    const spec = command(name);
    if (!spec) return { ok: false, error: new CommandError('unknown', { name: String(name).slice(0, 60) }, `there is no command "${name}"`) };
    if (signal?.aborted) return { ok: false, error: new CommandError('stopped', {}, 'stopped') };
    let args: Args;
    try {
      args = checkArgs(spec.params, raw);
    } catch (e) {
      return { ok: false, error: e as CommandError };
    }
    if (this.host.locked?.() && spec.touches.some((s) => s === 'filters' || s === 'map' || s === 'match'))
      return { ok: false, error: new CommandError('locked', {}, 'the host of the shared session decides that now') };
    const was = this.host.snapshot(spec.touches);
    const data = this.host.data();
    try {
      const done = await spec.run(args, this.host, signal);
      const is = this.host.snapshot(spec.touches);
      const before = spec.goesOn ? all(was, is) : changed(was, is);
      const step: Step = { id: this.next++, name, args, done, data, before, made: done.made ?? [], undone: false };
      this.steps.push(step);
      this.onChange();
      return { ok: true, step };
    } catch (e) {
      const half = changed(was, this.host.snapshot(spec.touches));
      if (Object.keys(half).length) await this.host.restore(half);
      if (e instanceof CommandError) return { ok: false, error: e };
      if ((e as Error)?.name === 'AbortError') return { ok: false, error: new CommandError('stopped', {}, 'stopped') };
      console.error(`command ${name}`, e);
      return { ok: false, error: new CommandError('failed', {}, 'it failed') };
    }
  }

  private async undoNow(s: Step): Promise<void> {
    const later = this.steps.slice(this.steps.indexOf(s) + 1).filter((x) => !x.undone);
    const now = this.host.data();
    const back: Shot = {};
    for (const [k, v] of Object.entries(s.before)) {
      // On other data now: a filter or match of the last file means something else in this one, or nothing.
      const next = later.find((x) => Object.hasOwn(x.before, k) && (ANY_DATA.has(k) || goesWith(s.data, x.data)));
      if (next) next.before[k] = v;
      else if (ANY_DATA.has(k) || goesWith(s.data, now)) back[k] = v;
    }
    for (const m of s.made) if (!this.host.unmake(m)) s.kept = true;
    if (Object.keys(back).length) await this.host.restore(back);
    s.undone = true;
    this.onChange();
  }
}

/** The entries of `was` that are different in `is`; one that is new counts as undefined before. */
export function changed(was: Shot, is: Shot): Shot {
  const out: Shot = {};
  for (const k of new Set([...Object.keys(was), ...Object.keys(is)])) if (!same(was[k], is[k])) out[k] = was[k];
  return out;
}

/** Every entry as it was, those that are new as undefined. */
function all(was: Shot, is: Shot): Shot {
  const out: Shot = { ...was };
  for (const k of Object.keys(is)) if (!Object.hasOwn(was, k)) out[k] = undefined;
  return out;
}

/** A step or refusal as a model reads it. */
export function forModel(o: Outcome): Json {
  if (!o.ok) return { ok: false, why: o.error.message };
  return o.step.done.result === undefined ? { ok: true } : { ok: true, result: o.step.done.result };
}
