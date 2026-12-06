/**
 * Panels put on screen one a frame. A tab that opens with a dozen panels
 * built, laid out and their text shaped all in one frame held that frame for
 * a fifth of a second (the Match tab: units, events, scoreboard, ...); put in
 * one a frame, top to bottom, the sidebar fills in over a few frames while
 * the view goes on moving.
 *
 * Every group on screen shares one turn a frame, in the order they asked.
 * Without the viewer's frame loop (tests, tools: `sliceBudget` unset) all
 * children are there at once.
 */

import { Children, useEffect, useState, type ReactNode } from "react";
import { slicing } from "../data/slices";

/** Groups waiting for their next turn, in the order they asked. */
const waiting: (() => void)[] = [];
let asked = false;

/** One turn a frame: the next group in line puts one more child on screen. */
function turn(): void {
  asked = false;
  const next = waiting.shift();
  next?.();
  if (waiting.length) ask();
}

function ask(): void {
  if (asked) return;
  asked = true;
  requestAnimationFrame(turn);
}

/**
 * Its children on screen one a frame, from the first (`first` of them at once): for a sidebar's panels, which
 * keep their order and are each a child of their own (a child that is null or false costs no turn).
 */
export function Staged({
  children,
  first = 1,
}: {
  children: ReactNode;
  first?: number;
}) {
  const list = Children.toArray(children);
  const [shown, setShown] = useState(() => (slicing() ? first : Infinity));
  const more = shown < list.length;
  useEffect(() => {
    if (!more) return;
    let live = true;
    const go = () => {
      if (live) setShown((n) => n + 1);
    };
    waiting.push(go);
    ask();
    return () => {
      live = false;
      const i = waiting.indexOf(go);
      if (i >= 0) waiting.splice(i, 1);
    };
  }, [more, shown]);
  return <>{shown >= list.length ? list : list.slice(0, shown)}</>;
}

/**
 * How many of a list's `total` rows to put on screen: `first` at once, `step` more each turn (the same one turn a
 * frame as `Staged`'s panels). A long list (the units, a scoreboard) built and its text shaped in one frame held
 * that frame for 15-20 ms; this way it fills in over a few frames. Every row at once without the frame loop.
 */
export function useStagedCount(total: number, first = 16, step = 32): number {
  const [shown, setShown] = useState(() => (slicing() ? first : Infinity));
  const more = shown < total;
  useEffect(() => {
    if (!more) return;
    let live = true;
    const go = () => {
      if (live) setShown((n) => n + step);
    };
    waiting.push(go);
    ask();
    return () => {
      live = false;
      const i = waiting.indexOf(go);
      if (i >= 0) waiting.splice(i, 1);
    };
  }, [more, shown, step]);
  return Math.min(shown, total);
}
