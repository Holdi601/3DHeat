/**
 * "This is me", said once and used everywhere: the player marked on a card in the viewer (state/meStore.ts, per game)
 * is also the one the Library tells the own result by, for matches whose file names no recorder. Where a library
 * runs here, its catalogue keeps the names (so every window of the app has the same ones); the viewer's own store is
 * what a browser without a library has. The names stay on this machine: the catalogue is the user's own, and no
 * session message carries them.
 */

import { useMe } from '../state/meStore';
import { lib } from './api';
import { reload, useLibrary } from './store';

type Names = Record<string, string>;

/**
 * What to do when the two meet: the catalogue's names come to the viewer for games it has none for; the viewer's
 * names go to the catalogue for games it has none for. Where both name someone, the viewer's (the one just clicked
 * in this window) stays and the catalogue follows.
 */
export function meet(local: Names, server: Names): { toLocal: Names; toServer: Names } {
  const toLocal: Names = {};
  const toServer: Names = {};
  for (const [g, n] of Object.entries(server)) if (g && n && !local[g]) toLocal[g] = n;
  for (const [g, n] of Object.entries(local)) if (g && n && server[g] !== n) toServer[g] = n;
  return { toLocal, toServer };
}

/** What changed between two states of the viewer's names, as the catalogue takes it ('' takes a game out). */
export function change(before: Names, after: Names): Names {
  const out: Names = {};
  for (const g of new Set([...Object.keys(before), ...Object.keys(after)])) if (g && before[g] !== after[g]) out[g] = after[g] ?? '';
  return out;
}

let started = false;
let met = false;
let quiet = false;

async function send(patch: Names): Promise<void> {
  if (!Object.keys(patch).length) return;
  try {
    await lib.setMe(patch);
    // The own results of the listing may have changed with it.
    if (useLibrary.getState().open) void reload();
  } catch {
    // No library here now: the viewer's own store has it; they meet again when one answers.
    met = false;
  }
}

async function meetNow(): Promise<void> {
  if (met) return;
  met = true;
  try {
    const { me } = await lib.me();
    const { toLocal, toServer } = meet(useMe.getState().byGame, me);
    quiet = true;
    for (const [g, n] of Object.entries(toLocal)) useMe.getState().setMine(g, n);
    quiet = false;
    await send(toServer);
  } catch {
    quiet = false;
    met = false;
  }
}

/** Keeps the two in step from now on. Safe to call more than once. */
export function startMeSync(): void {
  if (started) return;
  started = true;
  useLibrary.subscribe((s, p) => {
    if (s.available === true && p.available !== true) void meetNow();
  });
  if (useLibrary.getState().available === true) void meetNow();
  useMe.subscribe((s, p) => {
    if (quiet || s.byGame === p.byGame || useLibrary.getState().available !== true) return;
    void send(change(p.byGame, s.byGame));
  });
}
