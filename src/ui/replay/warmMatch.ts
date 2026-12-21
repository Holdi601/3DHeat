/**
 * The Match tab's lists worked out after a load, a slice a frame between the
 * viewer's frames (`data/slices.ts` `inFrames`), so the tab opens on them
 * ready: the matches, the rows of each session, the recording's events, its
 * deaths and the marks made of them; and the index of the figure catalogue's
 * names (the unit models line, the tactical shapes) from startup on.
 * Opened before they are, its panels wait for the same jobs (`ui/useSoon.ts`).
 */

import type { Dataset } from "../../state/types";
import { rowsOf } from "../../state/lineage";
import { isOverlay } from "../../match/overlay";
import { inFrames, soon } from "../../data/slices";
import { matchIndexSteps } from "../../figures/match";
import { figurePackReady } from "../../figures/catalog";
import { autoBookmarksSteps } from "./bookmarks";
import { eventKindsSteps, eventRowsSteps } from "./replayData";
import { dataKey } from "../../notes/anchors";
import { sessionIndexSteps } from "../../data/sessionIndex";
import { matchesSteps } from "../../match/matches";

interface Host {
  getState: () => { dataset: Dataset | null };
  subscribe: (fn: () => void) => () => void;
}

/** Follows the store: once, at startup. */
export function installMatchWarm(store: Host): () => void {
  let last: Dataset | null = null;
  const check = () => {
    const d = store.getState().dataset;
    // Unloaded: its rows are not kept here.
    if (!d) last = null;
    if (!d || isOverlay(d) || !d.time || !d.personId) return;
    const rows = rowsOf(d);
    if (rows === last) return;
    last = rows;
    // The matches (the objectives' first frame waits for them) and the rows of each session (a match played alone).
    void soon(matchesSteps, d);
    void soon(sessionIndexSteps, rows);
    // The events, the deaths and the ghost rows on the way (`autoBookmarksSteps`), then the events' kinds and the
    // notes' key of the data (the events list's), a step each.
    const marks = soon(autoBookmarksSteps, rows);
    void Promise.resolve(marks).then(() =>
      inFrames(
        (function* () {
          // In steps: whole, the events and their kinds held a frame 73 ms after 165 CS2 matches (FB12-D1).
          const ev = yield* eventRowsSteps(rows);
          if (ev) yield* eventKindsSteps(ev);
          yield;
          dataKey(rows);
        })(),
      ),
    );
    // Built once; a step that finds it built ends at once.
    void inFrames(matchIndexSteps());
  };
  // The figure catalogue's index, once the packs' names are in it: between frames at startup, not when the data
  // comes (the tactical shapes asked for it then and built it whole, a 21 ms step in the first frames).
  void figurePackReady.catch(() => 0).then(() => inFrames(matchIndexSteps()));
  check();
  return store.subscribe(check);
}
