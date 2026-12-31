/**
 * Which recordings of the pick are shown as one match, and which could be (docs/same-match.md): what was found, what
 * the user said, and that remembered for the same files the next time. The recordings themselves are never changed.
 */

import { create } from 'zustand';
import { containerOf, expandContainers, isContainer, memberOf } from '../data/container';
import type { PickedFile } from '../data/filePick';
import { findIn, joinIn } from '../samematch/client';
import type { Found, FoundGroup, UnitInfo } from '../samematch/find';
import { linkId, type Link } from '../samematch/links';
import type { MergeReport } from '../samematch/merge';

/** Recordings shown as one now. */
export interface Shown {
  id: string;
  link: Link;
  /** The merged match's file as the pick has it. */
  file: string;
  report: MergeReport;
}

export type Trouble = { link: Link; why: 'frame' | 'time' | 'people' | 'size' | 'read' };

interface SameMatchState {
  /** The pick as the user gave it. */
  source: PickedFile[];
  units: UnitInfo[];
  /** Nothing speaks against all of them being one match. */
  open: boolean;
  /** Found, neither shown as one nor refused. */
  offers: FoundGroup[];
  shown: Shown[];
  /** Asked for, and not possible. */
  trouble: Trouble[];
  /** Kept apart by the user: they can still change their mind. */
  apart: FoundGroup[];
  /** The files are the session host's: the host says what is one match. */
  fromHost: boolean;
}

const NONE: SameMatchState = { source: [], units: [], open: false, offers: [], shown: [], trouble: [], apart: [], fromHost: false };
export const useSameMatch = create<SameMatchState>(() => NONE);

// ------------------------------------------------------------ what the user said, remembered

const KEY = 'heat3d.sameMatch';
/** So many answers are kept, the newest. */
const KEPT = 500;

interface Said {
  id: string;
  /** Seconds by key, where the user set them; null: kept apart. */
  link: Link | null;
}

function said(): Said[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is Said => !!x && typeof (x as Said).id === 'string' && ((x as Said).link === null || Array.isArray((x as Said).link?.keys))) : [];
  } catch {
    return [];
  }
}

function remember(id: string, link: Link | null): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...said().filter((s) => s.id !== id), { id, link }].slice(-KEPT)));
  } catch {
    // No storage: asked again the next time.
  }
}

// ------------------------------------------------------------ the pick

/** A merged match's file, to what it was made of: the files picked, and their tables. */
const madeOf = new WeakMap<File, { tables: File[]; picked: PickedFile[]; link: Link; fromHost: boolean }>();

/** The tables a loaded table was made of: itself, or the recordings' own where it is several as one. */
export function originalsOf(table: File): File[] {
  return madeOf.get(memberOf(table)?.container ?? table)?.tables ?? [table];
}

let gen = 0;
let expected = false;

/**
 * The next pick was opened as one match (a Library entry of several recordings): what the game's own number makes one
 * match is shown so without a question, unless the user kept these very recordings apart.
 */
export function expectSameMatch(): void {
  expected = true;
}

/**
 * The pick as it is loaded: recordings said to be one match replaced by that match. `links`: the session host's word
 * instead of what this computer remembers. Null where a newer pick came in the meantime.
 */
export async function withSameMatches(given: PickedFile[], links: Link[] | null, onProgress: (f: number) => void = () => {}): Promise<PickedFile[] | null> {
  const mine = ++gen;
  // A merged match handed on (from one view of the files to another) is its recordings again.
  const made = given.map((p) => madeOf.get(p.file));
  const picked = made.some(Boolean) ? given.flatMap((p, i) => made[i]?.picked ?? [p]) : given;
  if (links === null && made.some((m) => m?.fromHost)) links = made.flatMap((m) => (m ? [m.link] : []));
  useSameMatch.setState({ ...NONE, source: picked, fromHost: links !== null });
  const files = picked.map((p) => p.file);
  if (expected && links === null && picked.length > 1) {
    const known = new Set(said().map((s) => s.id));
    const found = await findIn(files).catch(() => null);
    if (mine !== gen) return null;
    for (const g of found?.groups ?? []) if (g.verdict === 'same' && !g.hindrance && !known.has(linkId(g.keys))) remember(linkId(g.keys), { keys: g.keys });
  }
  expected = false;
  const all = links ?? said().flatMap((s) => (s.link ? [s.link] : []));
  if (picked.length < 2 || !all.length) return picked;
  let r;
  try {
    r = await joinIn(files, all, onProgress);
  } catch {
    return mine === gen ? picked : null;
  }
  if (mine !== gen) return null;
  useSameMatch.setState({ units: r.units, shown: r.joined.map((j) => ({ id: linkId(j.link.keys), link: j.link, file: j.file.name, report: j.report })), trouble: r.failed });
  if (!r.joined.length) return picked;
  const gone = new Set<number>();
  const at = new Map<number, PickedFile>();
  for (const j of r.joined) {
    const first = picked[j.mains[0]];
    const stem = first.file.name.replace(/\.(3dheat|parquet|pq)$/i, '');
    for (const i of j.files) {
      // What lies beside the first recording's table (its objectives) stays: the merged match has its name.
      const beside = !j.mains.includes(i) && picked[i].file.name.startsWith(`${stem}.`) && !/\.match\.json$/i.test(picked[i].file.name);
      if (!beside) gone.add(i);
    }
    const dir = first.relativePath.includes('/') ? first.relativePath.slice(0, first.relativePath.lastIndexOf('/') + 1) : '';
    at.set(j.mains[0], { file: j.file, relativePath: `${dir}${j.file.name}` });
    const { files: tables } = await expandContainers(j.mains.map((i) => picked[i]));
    madeOf.set(j.file, { tables: tables.map((t) => t.file), picked: j.files.map((i) => picked[i]), link: j.link, fromHost: links !== null });
  }
  return mine === gen ? picked.flatMap((p, i) => at.get(i) ?? (gone.has(i) ? [] : [p])) : null;
}

/** Looks in the background for recordings of one match in the pick, to offer them. */
export async function lookForSameMatches(): Promise<void> {
  const { source, fromHost } = useSameMatch.getState();
  const mine = gen;
  if (fromHost || source.length < 2 || source.filter((p) => isContainer(p.file.name) || /\.(parquet|pq)$/i.test(p.file.name)).length < 2) return;
  const found: Found = await findIn(source.map((p) => p.file)).catch(() => ({ units: [], groups: [], open: false }));
  if (mine !== gen) return;
  const { shown } = useSameMatch.getState();
  const as = new Set(shown.map((s) => s.id));
  const no = new Set(said().flatMap((s) => (s.link ? [] : [s.id])));
  const fresh = found.groups.filter((g) => !as.has(linkId(g.keys)));
  useSameMatch.setState({ units: found.units, open: found.open, offers: fresh.filter((g) => !no.has(linkId(g.keys))), apart: fresh.filter((g) => no.has(linkId(g.keys))) });
}

/** These are one match. The pick is then to be taken again (`source`). */
export function showAsOne(keys: string[], hand?: Record<string, number>): void {
  const id = linkId(keys);
  // A smaller group of the same recordings gives way.
  for (const s of useSameMatch.getState().shown) if (s.id !== id && s.link.keys.some((k) => keys.includes(k))) remember(s.id, null);
  remember(id, { keys, ...(hand ? { hand } : {}) });
}

/** These are not, or are not to be shown so. */
export function keepApart(keys: string[]): void {
  const id = linkId(keys);
  remember(id, null);
  useSameMatch.setState((s) => {
    const g = s.offers.find((x) => linkId(x.keys) === id);
    return { offers: s.offers.filter((x) => x !== g), apart: g ? [...s.apart, g] : s.apart, trouble: s.trouble.filter((x) => linkId(x.link.keys) !== id) };
  });
}

/** The links of what is shown now, for the session and its members; `of`: of these loaded tables only. */
export const shownLinks = (of?: readonly File[]): Link[] =>
  of ? [...new Set(of.flatMap((t) => madeOf.get(memberOf(t)?.container ?? t)?.link ?? []))] : useSameMatch.getState().shown.map((s) => s.link);

/** The recordings a loaded match stands for; null for one that is one recording. */
export function reportOf(table: File): MergeReport | null {
  const r = containerOf(table)?.manifest.extensions?.['3dheat/same-match'];
  return (r as MergeReport | undefined) ?? null;
}
