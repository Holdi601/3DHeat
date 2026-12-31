/**
 * What comes out of the recordings loaded here, and whether it may go to the others in the session. The files go when
 * the host shares them (`dataShare.ts`, `lapShare.ts`); what a view, the room or a live channel takes out of them -
 * names, places, hits, a heat map, a live match - goes only
 *
 * - once the host said Yes to those very recordings (or, for what is made of others, to that: the question of
 *   `RoomPrompts.tsx`), or
 * - while everyone else in the session has the same recordings loaded (each says so in a way only the files give).
 *
 * What a person makes or sets - the view, cursors, notes, drawings, plans - is not held back.
 */

import { memberOf } from '../data/container';
import { tilePickFiles, useTileHeatShare } from '../render/heatTiles/tileHeat';
import { currentCatalogSelection } from '../state/catalogSelection';
import { originOf, type DataOrigin } from '../state/dataOrigin';
import type { LapTrace } from '../race/lap';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import { loadedDataset } from '../ui/replay/FigureOverlay';
import { loadedData } from './dataRefs';
import { dataKey, dataName, publishedData, saidYesTo, takenData } from './dataShare';
import { alsoShown, hostMap, useGoesOut, useHostOpen, type Out } from './goesOutState';
import { sayHave, useLacks } from './lacks';
import { lapsTag, publishedLaps } from './lapShare';
import { dataNeedId, levelNameOf, shortHash } from './needIds';
import { onShareOver, shareTurn } from './shareTurn';
import { useSessionStore } from './store';

export { useGoesOut, useHostOpen, type Out };

/** Recordings the host said "Don't share" of. */
let no = new WeakSet<File>();
export function saidNo(): void {
  const { files, picked } = loadedData();
  for (const f of [...files, ...picked.map((p) => p.file)]) no.add(f);
}

export function forgetGoesOut(): void {
  no = new WeakSet();
  useGoesOut.setState({ answers: {}, waiting: {} });
  useHostOpen.setState({ data: '', laps: '', level: '', map: false });
}
onShareOver(forgetGoesOut);

/** The host's answer; it can be changed (the session panel). */
export function answerOut(key: string, yes: boolean): void {
  useGoesOut.setState((s) => ({ answers: { ...s.answers, [key]: yes } }));
}

/** Takes an answer back: asked again. */
export function askAgain(key: string): void {
  useGoesOut.setState(({ answers: { [key]: _, ...answers } }) => ({ answers }));
}

// Where a file opened on the World map is (`globeLive.ts`): the yes ends with the connection, whoever is there after it.
useSessionStore.subscribe((s, p) => {
  if (p.state !== 'joined' || s.state === 'joined') return;
  const { answers } = useGoesOut.getState();
  const left = Object.entries(answers).filter(([key, yes]) => !(yes && key.startsWith('place|')));
  if (left.length < Object.keys(answers).length) useGoesOut.setState({ answers: Object.fromEntries(left) });
});

export const inSession = (): boolean => !['off', 'closed'].includes(useSessionStore.getState().state);
const isHost = () => useSessionStore.getState().role === 'host';
/** The others who are here. */
const others = () => {
  const { members, me } = useSessionStore.getState();
  return members.filter((m) => m.connected && m.id !== me);
};

const saidOfAll = (files: readonly File[], said: (f: File) => boolean): boolean => files.length > 0 && files.every((f) => said(f) || said(memberOf(f)?.container ?? f));

/** The host (for `place`, any member): whether `out` may go; not answered yet, it waits for the question while someone is here. `files`: what it is made of. */
export function mayGoOut(out: Out, files: readonly File[] = []): boolean {
  const all = (said: (f: File) => boolean) => saidOfAll(files, said);
  if (all(saidYesTo)) {
    nothingOut(out.kind);
    return true;
  }
  const { answers, waiting } = useGoesOut.getState();
  // "Don't share" was said of these very recordings: not asked again about what is made of them.
  if (answers[out.key] === undefined && all((f) => no.has(f))) answerOut(out.key, false);
  const said = useGoesOut.getState().answers[out.key];
  if (waiting[out.key]?.n !== out.n && others().length) {
    // One of a kind at a time: the hits of other files take the place of the last.
    const rest = Object.fromEntries(Object.entries(waiting).filter(([, o]) => o.kind !== out.kind));
    useGoesOut.setState({ waiting: { ...rest, [out.key]: out } });
  }
  return said === true;
}

/** Nothing of this kind shows any more: nothing to ask about it. */
export function nothingOut(kind: Out['kind']): void {
  const { waiting } = useGoesOut.getState();
  if (Object.values(waiting).some((o) => o.kind === kind)) useGoesOut.setState({ waiting: Object.fromEntries(Object.entries(waiting).filter(([, o]) => o.kind !== kind)) });
}

/** What of it the host has not answered yet, and what it said no to. */
export const outWaiting = (s: ReturnType<typeof useGoesOut.getState>): Out | null => Object.values(s.waiting).find((o) => s.answers[o.key] === undefined) ?? null;
export const outHeld = (s: ReturnType<typeof useGoesOut.getState>): Out[] => Object.values(s.waiting).filter((o) => s.answers[o.key] === false);

/** A list of files as a key. */
export const filesTag = (files: readonly File[]): string => shortHash(files.map((f) => `${f.name}|${f.size}`).sort().join('\n'));

// ------------------------------------------------------------ having the same

/** Said by member `who` with these recordings loaded: made of their contents' fingerprints, which never travel. */
export function dataProof(who: number): string {
  const { refs, files } = loadedData();
  if (!refs.length || refs.length !== files.length) return '';
  return once(refs, who, () => (refs.some((r) => !r.fingerprint) ? '' : `hd-${shortHash(`${who}|${refs.map((r) => r.fingerprint).sort().join(',')}`)}`));
}

const proofs = new WeakMap<object, Map<number, string>>();
/** What `make` gives for `who` of `of`, worked out once (asked ten times a second). */
function once(of: object, who: number, make: () => string): string {
  const had = proofs.get(of) ?? new Map<number, string>();
  proofs.set(of, had);
  let p = had.get(who);
  if (p === undefined) had.set(who, (p = make()));
  return p;
}

export function lapsProof(who: number): string {
  const { laps } = useRaceStore.getState();
  if (!laps.length) return '';
  const at = (l: LapTrace) => ['x', 'z', 'speed'].map((n) => Array.from({ length: 24 }, (_, k) => l.channels[n]?.[Math.floor(((k + 0.5) * l.count) / 24)] ?? 0).join()).join();
  return once(laps, who, () => `hl-${shortHash(`${who}|${laps.map((l) => `${l.count}|${at(l)}`).sort().join(';')}`)}`);
}

/** A member's map without its file's ending, as it may be called in the host's room. */
const bare = (name: string) => name.replace(/\.(glb|gltf)$/i, '');
/** The map on screen, by its name: only who has it can say that. */
const mapProof = (who: number, name: string) => (name ? `hm-${shortHash(`${who}|map|${name.toLowerCase()}`)}` : '');
function levelProof(who: number): string {
  const { level } = useStore.getState();
  const id = useHostOpen.getState().level;
  return level && id ? mapProof(who, levelNameOf(id, { name: bare(level.name) }) ?? '') : '';
}

/** Whether the name of the map on screen (and of what stands on it) may go: the host shares it, or everyone has it. */
export function levelMayGo(): boolean {
  if (!inSession()) return true;
  const { level } = useStore.getState();
  if (!level) return false;
  if (!isHost()) return useHostOpen.getState().map && !!levelProof(0);
  return hostMap.of === level && (hostMap.shared || allHave((who) => mapProof(who, hostMap.name)));
}

/** Everyone else says they have it too (with nobody else here, nobody gets anything). */
function allHave(proof: (who: number) => string): boolean {
  const { by } = useLacks.getState();
  const here = others();
  return here.length > 0 && here.every((m) => by[m.id]?.includes(proof(m.id) || '-'));
}

/** This viewer's, with its presence. */
sayHave(() => {
  const { role, me } = useSessionStore.getState();
  return role === 'host' || me === null ? [] : [dataProof(me), lapsProof(me), levelProof(me)];
});

// ------------------------------------------------------------ the loaded data, the laps

const ids = new WeakMap<object, string>();
const keys = new WeakMap<object, string>();
function keyNow(l = loadedData()): string {
  let k = keys.get(l);
  if (k === undefined) keys.set(l, (k = dataKey(l.picked, l.links)));
  return k;
}

/** The loaded data's need id, worked out once per load. */
export function dataId(l = loadedData()): string {
  let id = ids.get(l);
  if (id === undefined) ids.set(l, (id = l.picked.length ? dataNeedId(l.picked, l.links) : ''));
  return id;
}

/** The host said Yes to the loaded data as it is, and it is there for the others: also for who joins next (the room, notes). */
export function dataShared(l = loadedData()): boolean {
  const pub = publishedData();
  return !!pub && pub.manifest === useSessionStore.getState().info?.dataset?.hash && pub.key === keyNow(l);
}
export function lapsShared(): boolean {
  return publishedLaps()?.tag === lapsTag(useRaceStore.getState().laps);
}

/** The files the dataset on screen was loaded from, when it is those the data panel has now. */
function filesShown(o: DataOrigin | null = originOf(loadedDataset())): boolean {
  return o?.kind === 'files' && o.of === loadedData();
}

/** Whether the heat map from tiles of `files` may go; a member's is the one the host gave it. */
function tilesOpen(files: readonly File[]): boolean {
  if (!isHost()) return !!useTileHeatShare.getState().doc.key;
  return files.length > 0 && (useGoesOut.getState().answers[`tiles|${filesTag(files)}`] === true || saidOfAll(files, saidYesTo));
}

/**
 * Whether what a view takes out of the dataset on screen may go to the others: by where that very dataset comes from
 * (`state/dataOrigin.ts`), never by what else is loaded or was before. Nobody said where from: it may not.
 */
export function dataMayGo(): boolean {
  if (!inSession()) return true;
  const d = loadedDataset();
  // A heat map from tiles needs no dataset: its groups and filters go as it does.
  if (!d) return tilesOpen(tilePickFiles() ?? []);
  const o = originOf(d);
  switch (o?.kind) {
    case 'made':
      return true;
    case 'live':
      return o.fromHost ? o.turn === shareTurn() : isHost() && useGoesOut.getState().answers[`live|${o.sid}`] === true;
    case 'laps':
      return o.tag === lapsTag(useRaceStore.getState().laps) && lapsMayGo();
    case 'tiles':
      return tilesOpen(o.files);
    case 'files': {
      if (!filesShown(o)) return false;
      const l = loadedData();
      if (!l.picked.length) return false;
      if (!isHost()) return useHostOpen.getState().data === dataId(l) || takenData() === keyNow(l);
      return dataShared(l) || allHave(dataProof);
    }
    default:
      return false;
  }
}

/** The host said Yes to the files the dataset on screen was loaded from, or it is of no recording: its names go to the room, for who comes next too. */
export function dataForAll(): boolean {
  const o = originOf(loadedDataset());
  return o?.kind === 'made' || (filesShown(o) && dataShared());
}
/** The recordings the data panel loaded are on screen and may go: said in the room by their id. */
export const dataOpen = (): boolean => filesShown() && dataMayGo();

/** The same of the loaded laps. */
export function lapsMayGo(): boolean {
  if (!inSession()) return true;
  const { laps } = useRaceStore.getState();
  if (!laps.length) return false;
  if (!isHost()) return useHostOpen.getState().laps === lapsTag(laps);
  return lapsShared() || allHave(lapsProof);
}

const numbers = new WeakMap<object, number>();
let numbered = 0;
/** This very object, as a number. */
function thisOne(o: object): number {
  let n = numbers.get(o);
  if (n === undefined) numbers.set(o, (n = ++numbered));
  return n;
}

/** The host's view as video (`videoGate.ts`): what is in it, for the question; '' with nothing loaded. */
export function shownKey(): string {
  const { laps } = useRaceStore.getState();
  const d = loadedDataset();
  const o = originOf(d);
  const data = !d ? '' : o?.kind === 'live' ? `live:${shortHash(o.sid)}` : o?.kind === 'files' && filesShown(o) && dataId() ? `${dataId()}:${thisOne(loadedData())}` : `n${thisOne(o ?? d)}`;
  const { level } = useStore.getState();
  const tiles = tilePickFiles();
  // A map of the levels folder by its place there; one picked by hand is this very one.
  const map = level ? `${level.name}/${currentCatalogSelection().level?.id ?? `n${thisOne(level)}`}` : '';
  const parts = [data, laps.length ? lapsTag(laps) : '', map, tiles?.length ? filesTag(tiles) : '', alsoShown()];
  return parts.some(Boolean) ? `video|${parts.join('|')}` : '';
}

/** The name of the data on screen for the others: its file's, never a folder's; '' while nothing of it may go. */
export function dataNameOut(): string {
  if (!dataMayGo()) return '';
  if (filesShown()) return dataName(loadedData().picked);
  const kind = originOf(loadedDataset())?.kind;
  return kind === 'live' || kind === 'made' || !inSession() ? (loadedDataset()?.name ?? '') : '';
}
