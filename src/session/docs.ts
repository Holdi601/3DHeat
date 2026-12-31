/**
 * The shared layers this viewer brings to a session, registered with
 * `shared.ts`: the tactics board (`planStore`), the marks (world notes and
 * drawings over any view, `marks.ts`) and the data notes and analysis
 * documents (`notes/store.ts`, collections `notes` and `docs`), the volumes and the replay's bookmarks. Another module adds its own
 * document the same way (`registerSharedDoc`), and it is synced and saved
 * with the session without anything here knowing it.
 */

import { BASE_LAYER, emptyPlan, type Plan } from '../tactics/plan';
import { redactPlan } from '../tactics/fog';
import { COLLECTIONS } from '../tactics/ops';
import { hasContent } from '../tactics/autosave';
import { gamePreset } from '../tactics/games';
import { usePlanStore } from '../state/planStore';
import { useStore } from '../state/store';
import { useNotes } from '../notes/store';
import { EMPTY_BOOK, readBook, type NotesBook } from '../notes/model';
import { registerSharedDoc } from './shared';
import { MARK_COLLS, emptyMarks, useMarks, type MarksState } from './marks';
import { tilePickFiles, useTileHeatShare } from '../render/heatTiles/tileHeat';
import { filesTag, mayGoOut, nothingOut } from './goesOut';
import { namesOn } from './noteNames';
import { useSessionStore } from './store';
import { useVolumeStore, volumeGlides } from '../volumes/store';
import { parseVolume, type Volume } from '../volumes/volume';
import { NO_PINS, parsePins, useGlobePins, type GlobePinsDoc } from '../globe/pins';
import { parseBookmarks, useBookmarkStore, type Bookmark } from '../ui/replay/bookmarks';

let registered = false;

const NO_TILES = {};
function tilesMayGo(): boolean {
  const files = tilePickFiles();
  const { state, role } = useSessionStore.getState();
  if (!files) {
    nothingOut('tiles');
    return true;
  }
  return state === 'off' || state === 'closed' || role !== 'host' || (files.length > 0 && mayGoOut({ kind: 'tiles', key: `tiles|${filesTag(files)}`, n: files.length }, files));
}

/** One object per list, so an unchanged list reads as unchanged (the sync compares by reference). */
function memoDoc<T>(key: string) {
  let last: { list: T[]; doc: Record<string, T[]> } | null = null;
  return (list: T[]) => {
    if (last?.list !== list) last = { list, doc: { [key]: list } };
    return last.doc;
  };
}
const volumesDoc = memoDoc<Volume>('volumes');
const bookmarksDoc = memoDoc<Bookmark>('bookmarks');

/** Every entity's id on a board. */
function idsOf(plan: Plan): Set<string> {
  const ids = new Set<string>();
  for (const c of COLLECTIONS) for (const e of ((plan as unknown as Record<string, { id: string }[]>)[c] ?? [])) ids.add(e.id);
  return ids;
}

export function registerBuiltInDocs(): void {
  if (registered) return;
  registered = true;
  registerSharedDoc({
    key: 'tactics',
    colls: COLLECTIONS,
    // Typed names and labels merge as notes do: two people renaming different
    // figures, or typing in the same label, keep each other's letters. The
    // board's own title is not in a collection and stays the last one typed.
    text: { notes: ['text'], layers: ['name'], figures: ['label'], areas: ['label'], tasks: ['label'], codes: ['name'] },
    // Under fog of war the whole plan is the document (the server sends each member their side's part of it).
    get: () => usePlanStore.getState().full ?? usePlanStore.getState().plan,
    set: (state) => {
      const s = usePlanStore.getState();
      // The level it is drawn on comes without its name: this board's own, else the one on screen here.
      const sent = state as Plan;
      const level = sent.level || s.plan.level || (useStore.getState().level?.name ?? '');
      const whole = level === sent.level ? sent : { ...sent, level };
      const fog = !!whole.fog?.on;
      const plan = fog ? redactPlan(whole, s.view) : whole;
      usePlanStore.setState({
        plan,
        full: fog ? whole : null,
        step: Math.min(s.step, Math.max(0, (plan.steps?.length ?? 1) - 1)),
        activeLayer: plan.layers?.some((l) => l.id === s.activeLayer) ? s.activeLayer : BASE_LAYER,
        selection: s.selection.length ? s.selection.filter((r) => idsOf(plan).has(r.split('#')[0])) : s.selection,
      });
    },
    empty: () => {
      const p = gamePreset('cs2');
      return emptyPlan(p.id, p.teams);
    },
    hasContent: (state) => hasContent(state as Plan),
    // Figures being dragged: the place they are let go at is the edit (the others watch the drag in `boardLive.ts`).
    holding: () => usePlanStore.getState().dragBase !== null,
  });
  registerSharedDoc({
    key: 'marks',
    colls: MARK_COLLS,
    get: () => useMarks.getState().doc,
    set: (state) => useMarks.setState({ doc: state as MarksState }),
    empty: emptyMarks,
    hasContent: (state) => MARK_COLLS.some((c) => ((state as unknown as Record<string, unknown[]>)[c]?.length ?? 0) > 0),
  });
  registerSharedDoc({
    key: 'globepins',
    colls: ['pins'],
    get: () => useGlobePins.getState().doc,
    set: (state) => useGlobePins.setState({ doc: parsePins(state) }),
    empty: () => NO_PINS,
    hasContent: (state) => ((state as GlobePinsDoc).pins?.length ?? 0) > 0,
  });
  // The notes book: its edits go through `commit` (a new book each), so the
  // sync reads them as differences like any other document; a state from the
  // session replaces the book and bumps `rev`, which redraws pins and marks.
  // Its own op log (`onLocalBatch` / `applyRemote`) stays the notes' local
  // history; the session file also keeps it (`sessionFile.ts`, `notesState`).
  registerSharedDoc({
    key: 'notes',
    colls: ['notes', 'docs'],
    // Several people typing in one note or analysis keep each other's words.
    text: { notes: ['title', 'text'], docs: ['title', 'body'] },
    // (They come without the names of the data they are on, `outTables.ts`: this viewer's, by its key.)
    get: () => useNotes.getState().book,
    set: (state) => useNotes.setState((s) => ({ book: namesOn(readBook(state as NotesBook), s.book), rev: s.rev + 1 })),
    empty: () => EMPTY_BOOK,
    hasContent: (state) => ((state as NotesBook).notes?.length ?? 0) + ((state as NotesBook).docs?.length ?? 0) > 0,
  });
  // The volumes drawn on the data (their chart signs are their own document, `signs`).
  registerSharedDoc({
    key: 'volumes',
    colls: ['volumes'],
    get: () => volumesDoc(useVolumeStore.getState().volumes),
    set: (state) => {
      const list = (state as { volumes?: unknown }).volumes;
      const volumes = Array.isArray(list) ? list.map((v, i) => parseVolume(v, i)).filter((v): v is Volume => !!v) : [];
      const s = useVolumeStore.getState();
      for (const v of volumes) {
        const was = s.volumes.find((x) => x.id === v.id);
        if (was) volumeGlides.note(v.id, was.shape, v.shape);
      }
      useVolumeStore.setState({ volumes, selected: s.selected && volumes.some((v) => v.id === s.selected) ? s.selected : null });
    },
    empty: () => ({ volumes: [] }),
    hasContent: (state) => ((state as { volumes?: unknown[] }).volumes?.length ?? 0) > 0,
  });
  // The replay's bookmarks: moments with their camera, of the recording loaded.
  registerSharedDoc({
    key: 'bookmarks',
    colls: ['bookmarks'],
    get: () => bookmarksDoc(useBookmarkStore.getState().list),
    set: (state) => {
      const list = (state as { bookmarks?: unknown }).bookmarks;
      useBookmarkStore.setState({ list: parseBookmarks(JSON.stringify(Array.isArray(list) ? list : [])) });
    },
    empty: () => ({ bookmarks: [] }),
    hasContent: (state) => ((state as { bookmarks?: unknown[] }).bookmarks?.length ?? 0) > 0,
  });
  // The host's heat from tiles (Stage 6): the pyramid's key and where it lies, so
  // members draw the same heat, read through the session's gateway by key only.
  registerSharedDoc({
    key: 'heattiles',
    colls: [],
    // Once the host said the others may see it (`goesOut.ts`).
    get: () => (tilesMayGo() ? useTileHeatShare.getState().doc : NO_TILES),
    set: (state) => useTileHeatShare.setState({ doc: { ...(state as object) } }),
    empty: () => ({}),
    hasContent: (state) => !!(state as { key?: string }).key,
  });
}
