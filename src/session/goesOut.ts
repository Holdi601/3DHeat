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
import { isLiveData } from '../live/liveData';
import { useLive } from '../live/live';
import type { LapTrace } from '../race/lap';
import { useRaceStore } from '../state/raceStore';
import { useStore } from '../state/store';
import { loadedDataset } from '../ui/replay/FigureOverlay';
import { loadedData } from './dataRefs';
import { dataKey, dataName, publishedData, saidYesTo, takenData } from './dataShare';
import { useGoesOut, useHostOpen, type Out } from './goesOutState';
import { sayHave, useLacks } from './lacks';
import { lapsTag, publishedLaps } from './lapShare';
import { dataNeedId, shortHash } from './needIds';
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
  useHostOpen.setState({ data: '', laps: '' });
}

/** The host's answer; it can be changed (the session panel). */
export function answerOut(key: string, yes: boolean): void {
  useGoesOut.setState((s) => ({ answers: { ...s.answers, [key]: yes } }));
}

const inSession = () => !['off', 'closed'].includes(useSessionStore.getState().state);
const isHost = () => useSessionStore.getState().role === 'host';
/** The others who are here. */
const others = () => {
  const { members, me } = useSessionStore.getState();
  return members.filter((m) => m.connected && m.id !== me);
};

/** The host: whether `out` may go; not answered yet, it waits for the question while someone is here. `files`: what it is made of. */
export function mayGoOut(out: Out, files: readonly File[] = []): boolean {
  const all = (said: (f: File) => boolean) => files.length > 0 && files.every((f) => said(f) || said(memberOf(f)?.container ?? f));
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

/** Everyone else says they have it too (with nobody else here, nobody gets anything). */
function allHave(proof: (who: number) => string): boolean {
  const { by } = useLacks.getState();
  const here = others();
  return here.length > 0 && here.every((m) => by[m.id]?.includes(proof(m.id) || '-'));
}

/** This viewer's, with its presence. */
sayHave(() => {
  const { role, me } = useSessionStore.getState();
  return role === 'host' || me === null ? [] : [dataProof(me), lapsProof(me)];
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

/** Whether what a view takes out of the loaded data may go to the others. */
export function dataMayGo(): boolean {
  if (!inSession()) return true;
  const d = loadedDataset();
  const live = useLive.getState();
  if (d && isLiveData(d)) return !live.watching || live.fromHost || (isHost() && useGoesOut.getState().answers[`live|${live.watching}`] === true);
  const l = loadedData();
  // Made up here (the sample), of no recording.
  if (!l.picked.length) return true;
  if (!isHost()) return useHostOpen.getState().data === dataId(l) || takenData() === keyNow(l);
  return dataShared(l) || allHave(dataProof);
}

/** The same of the loaded laps. */
export function lapsMayGo(): boolean {
  if (!inSession()) return true;
  const { laps } = useRaceStore.getState();
  if (!laps.length) return true;
  if (!isHost()) return useHostOpen.getState().laps === lapsTag(laps);
  return lapsShared() || allHave(lapsProof);
}

/** The host's view as video (`videoGate.ts`): what is in it, for the question; '' with nothing loaded. */
export function shownKey(): string {
  const { laps } = useRaceStore.getState();
  const data = loadedDataset() ? dataId() || 'live' : '';
  return data || laps.length || useStore.getState().level ? `video|${data}|${laps.length ? lapsTag(laps) : ''}` : '';
}

/** The loaded data's name for the others: its file's, never a folder's; '' while nothing of it may go. */
export function dataNameOut(): string {
  if (!dataMayGo()) return '';
  const { picked } = loadedData();
  return picked.length ? dataName(picked) : (useStore.getState().dataset?.name ?? '');
}
