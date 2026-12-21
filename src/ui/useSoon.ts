/**
 * Hooks for values a panel shows that take more than a frame to work out:
 * worked out a slice a frame between the viewer's frames (`data/slices.ts`
 * `inFrames`), undefined until then, and the panel drawn again once they are.
 * Worked out in the panel's render, opening the Match tab held one frame for
 * half a second (the recording's marks, the deaths, the units in play).
 */

import { useEffect, useMemo, useReducer, type DependencyList } from "react";
import { inFrames, slicing, soon, type SliceJob } from "../data/slices";

/** Draws the panel again once `job` is done, while it is still the one asked for. */
function useRedrawWhen(job: Promise<unknown> | null): void {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!job) return;
    let live = true;
    void job.then(() => {
      if (live) redraw();
    });
    return () => {
      live = false;
    };
  }, [job]);
}

/**
 * `steps(key)`'s value, shared by every panel asking for it (`soon`): at once when it is worked out, else
 * undefined while it is worked out between frames. Undefined for no key.
 */
export function useSoon<K extends object, T>(
  steps: (k: K) => SliceJob<T>,
  key: K | null | undefined,
): T | undefined {
  const r = key ? soon(steps, key) : null;
  const job = r instanceof Promise ? r : null;
  useRedrawWhen(job);
  return r && !(r instanceof Promise) ? r.value : undefined;
}

/**
 * The value of the job `make` starts, made again when `deps` change: at once when its first step ends it (worked
 * out already), else undefined while it runs between frames. For work only one panel asks for.
 */
export function useSoonWith<T>(
  make: () => SliceJob<T> | null,
  deps: DependencyList,
): T | undefined {
  const state = useMemo(() => {
    const g = make();
    if (!g)
      return {
        done: false,
        value: undefined as T | undefined,
        job: null as Promise<T> | null,
      };
    // Without the frame loop (tests, tools) whole, now.
    if (!slicing()) {
      for (;;) {
        const r = g.next();
        if (r.done)
          return { done: true, value: r.value as T | undefined, job: null };
      }
    }
    const first = g.next();
    if (first.done)
      return { done: true, value: first.value as T | undefined, job: null };
    const s = {
      done: false,
      value: undefined as T | undefined,
      job: null as Promise<T> | null,
    };
    s.job = inFrames(g, true).then((v) => {
      s.done = true;
      s.value = v;
      return v;
    });
    return s;
    // The caller's deps say when the job is another.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useRedrawWhen(state.done ? null : state.job);
  return state.done ? state.value : undefined;
}
