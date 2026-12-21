/**
 * Whether the scene on screen is of a game whose world was drawn in mirror
 * image before (`data/frames.ts`), and what was kept on such data then, put
 * right as the data is loaded again: marks and notes find their data by a
 * fingerprint of its places, which is another one now.
 */

import { levelGame, mirroredGame, type MirroredGame } from '../data/frames';
import { turnedMarksOf, turnedNotes } from '../data/keptPlaces';
import { dataKey, dataKeyMirrored } from '../notes/anchors';
import { useNotes } from '../notes/store';
import { useMarks } from '../session/marks';
import { mirrorKey } from './axisMirror';
import { currentCatalogSelection } from './catalogSelection';
import { useRaceStore } from './raceStore';
import { useStore } from './store';

/** The mirrored game the level shown is of; null for any other, and without one. */
function shownLevelGame(): MirroredGame | null {
  const { level } = useStore.getState();
  if (!level) return null;
  return level.kind === 'model' ? (level.game ?? levelGame(level.name, level.partNames)) : levelGame(level.name);
}

/** The game of what is on screen: the laps' in the race tab, else the data's, else the laps' again; null where none says one. */
function shownDataGame(): string | null {
  const { dataset } = useStore.getState();
  const race = useRaceStore.getState();
  const lap = race.laps[0]?.game;
  if (lap && (race.tab === 'race' || !dataset)) return lap;
  return dataset ? (dataset.axes?.game ?? '') : null;
}

/** The game of the data shown, or of the level where there is no data, if it is one of those games; else null. */
export function sceneGame(): MirroredGame | null {
  const game = shownDataGame();
  return game === null ? shownLevelGame() : mirroredGame(game);
}

/** Whether a place kept without the mark has to be turned to lie in this scene where it was meant. */
export const sceneTurned = (): boolean => sceneGame() !== null;

/** The marks and notes made on the data now loaded while it was drawn in mirror image, turned and tied to it as it is now. */
export function adoptKept(): void {
  const d = useStore.getState().dataset;
  if (!d || !mirroredGame(d.axes?.game)) return;
  const marks = useMarks.getState().doc;
  const book = useNotes.getState().book;
  if (!marks.pins.some((p) => p.match) && !marks.strokes.some((s) => s.match) && !book.notes.length && !book.docs.length) return;
  const [was, now] = [dataKeyMirrored(d), dataKey(d)];
  const m = turnedMarksOf(marks, was, now);
  if (m !== marks) useMarks.setState({ doc: m });
  const b = turnedNotes(book, was, now);
  if (b !== book) useNotes.getState().commit(b);
}

/** The game on screen, as the inverted axes are kept by (`axisMirror.ts`): the data's or the laps', else the level's. */
export function sceneMirrorKey(): string {
  const { level } = useStore.getState();
  return mirrorKey(shownDataGame() ?? (level ? (currentCatalogSelection().level?.game ?? shownLevelGame()) : null));
}

let started = false;

/** Watches the data, the marks and the notes for what is to be adopted, and the game on screen for its inverted axes; called once by the app. */
export function startSceneFrame(): void {
  if (started) return;
  started = true;
  useStore.subscribe((s, p) => {
    if (s.dataset !== p.dataset) adoptKept();
    if (s.dataset !== p.dataset || s.level !== p.level) useStore.getState().setMirrorGame(sceneMirrorKey());
  });
  useRaceStore.subscribe((s, p) => {
    if (s.laps !== p.laps || s.tab !== p.tab) useStore.getState().setMirrorGame(sceneMirrorKey());
  });
  useStore.getState().setMirrorGame(sceneMirrorKey());
  useMarks.subscribe((s, p) => {
    if (s.doc !== p.doc) adoptKept();
  });
  useNotes.subscribe((s, p) => {
    if (s.loaded !== p.loaded) adoptKept();
  });
  adoptKept();
}
