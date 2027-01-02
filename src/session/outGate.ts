/**
 * The one place everything passes that goes from this viewer to the others in a session: the view's slices
 * (`gated`), the shared documents (`docOut`, `docIn`) and each message (`mayTravel`). What may go is on the list of
 * `outTables.ts`; what is not on it, or waits for a yes (`goesOut.ts`), stays here.
 *
 * What this viewer has stays whole here - its own notes, board and bookmarks, and its session file. The others get them
 * without the names held back, and their edits put back in leave the names where they were.
 */

import type { MessageInitShape } from '@bufbuild/protobuf';
import { dataKey } from '../notes/anchors';
import { lapsKey, madeOn, sayAlso } from '../state/madeOn';
import { subsetNow } from '../state/matchSubset';
import { useStore } from '../state/store';
import type { Dataset } from '../state/types';
import type { SharedDoc } from '../state/sharedDocs';
import { unitsOf } from '../ui/replay/units';
import { tilePickFiles } from '../render/heatTiles/tileHeat';
import { alsoShown } from './goesOutState';
import type { ClientMsgSchema } from './proto/heat3d/session/v1/session_pb';
import { dataMayGo, inSession, lapsMayGo, levelMayGo } from './goesOut';
import { placeMayGo } from './globeOwn';
import { asShared, backIn, NO, outBy, undecided, type Ctx, type Rule } from './outRules';
import { CHANNELS, DOCS, SLICES } from './outTables';
import { setDocGate } from './shared';
import type { ViewSlice } from './viewSync';

sayAlso(() => !!alsoShown() || !!tilePickFiles()?.length);

const names = new WeakMap<Dataset, Set<string>>();
function namesOf(d: Dataset): Set<string> {
  let s = names.get(d);
  if (!s) {
    s = new Set(['time', 'team', 'player', 'person', 'match', 'session', ...d.teamLabels, ...d.personLabels, ...d.sessionLabels]);
    for (const a of d.attrs) {
      s.add(a.name);
      for (const c of a.categories ?? []) s.add(c);
    }
    names.set(d, s);
  }
  return s;
}
/** The words filters and groups are said with, not anyone's name. */
const WORDS = new Set(['', 'by', 'kind', 'range', 'category', 'column', 'values', 'label', 'labels', 'key', 'series', 'groups']);
function has(s: string): boolean {
  if (WORDS.has(s) || (s !== '' && Number.isFinite(Number(s)))) return true;
  const d = useStore.getState().dataset;
  return !!d && (namesOf(d).has(s) || subsetNow()?.ids.includes(s) === true || unitsOf(d)?.byKey.has(s) === true);
}

/** What is open now. */
export function ctxNow(): Ctx {
  const { dataset, level } = useStore.getState();
  return { data: dataMayGo(), laps: lapsMayGo(), level: levelMayGo(), map: level?.name ?? '', place: placeMayGo(), key: dataset ? dataKey(dataset) : '', lapsKey: lapsKey(), has };
}
const SHUT: Ctx = { data: false, laps: false, level: false, map: '', place: false, key: '', lapsKey: '', has: () => false };
/** The same while the same goes out. */
const tag = (c: Ctx): string => `${+c.data}${+c.laps}${+c.level}${+c.place}|${madeOn()}`;

// ------------------------------------------------------------ the view

/** Which yes a rule waits for. */
function waitsFor(rule: Rule, on: Set<string> = new Set()): Set<string> {
  if (typeof rule === 'string') on.add(rule);
  else if ('by' in rule) on.add('level').add('data');
  else if ('of' in rule) waitsFor(rule.of, on);
  else if ('each' in rule) waitsFor(rule.each, on);
  else for (const r of Object.values(rule.fields)) waitsFor(r, on);
  return on;
}

/** The slices as the others get them. */
export function gated(slices: ViewSlice[]): ViewSlice[] {
  return slices.map((s) => {
    const rule = Object.hasOwn(SLICES, s.key) ? SLICES[s.key] : null;
    if (rule === 'own') return s;
    if (!rule) {
      undecided.add(s.key);
      return { ...s, open: () => !inSession(), rest: false };
    }
    if (rule === 'free') return s;
    if (rule === 'data') return { ...s, open: dataMayGo };
    if (rule === 'laps') return { ...s, open: lapsMayGo };
    const on = waitsFor(rule);
    const open = () => (!(on.has('data') || on.has('names')) || dataMayGo()) && (!on.has('laps') || lapsMayGo()) && (!on.has('level') || levelMayGo());
    return {
      ...s,
      ...(on.has('data') || on.has('names') || on.has('laps') || on.has('level') ? { open, rest: true } : {}),
      // Left out, the others keep theirs.
      capture: () => {
        const v = s.capture();
        if (!inSession()) return v;
        const out = outBy(rule, v, ctxNow(), s.key);
        return out === NO ? null : out;
      },
    };
  });
}

// ------------------------------------------------------------ the shared documents

interface Kept {
  of: object;
  tag: string;
  shared: object | undefined;
  out: object;
}
const kept = new WeakMap<SharedDoc, Kept>();

/** `own` as the others get it. `shared`: the document as they have it, which nothing is taken out of again. */
export function docOut(d: SharedDoc, own: object, shared?: object): object {
  if (!inSession()) return own;
  const c = ctxNow();
  const t = tag(c);
  const last = kept.get(d);
  if (last && last.of === own && last.tag === t && (last.shared === shared || last.out === shared)) return last.out;
  const rule = Object.hasOwn(DOCS, d.key) ? DOCS[d.key] : null;
  if (!rule) {
    undecided.add(d.key);
    return d.empty();
  }
  const held = outBy(rule, own, c, d.key);
  const out = (held === NO ? d.empty() : asShared(held, own, shared)) as object;
  kept.set(d, { of: own, tag: t, shared, out });
  return out;
}

/**
 * A state from the others with this viewer's `own` put back where they never got it. `had`: what they had just before:
 * what is missing in `now` and was there is taken out, what was never there is only held back here.
 */
export function docIn(d: SharedDoc, now: object, own: object, had?: object): object {
  const rule = Object.hasOwn(DOCS, d.key) ? DOCS[d.key] : null;
  if (!rule || !inSession()) return now;
  const was = had ?? now;
  const back = backIn(was, docOut(d, own, had), own);
  // Got while less was open than now, or never arrived.
  const shut = outBy(rule, own, SHUT, d.key);
  const mine = shut === NO ? back : backIn(back, shut, own);
  return (had ? backIn(now, had, mine) : mine) as object;
}

setDocGate({ out: docOut, in: docIn });

// ------------------------------------------------------------ the messages

/** Everything the connection sends, by its kind (`client.ts`), and whose word it is on. */
export const MESSAGES: Record<NonNullable<NonNullable<MessageInitShape<typeof ClientMsgSchema>['body']>['case']>, string> = {
  hello: 'who joins',
  presence: 'the camera, the cursor, the workspace, and what of the host\'s this viewer lacks or has',
  batch: 'the shared documents (`docOut`)',
  look: 'the camera and words typed',
  follow: 'who leads',
  admin: 'members',
  ping: 'the time',
  invite: 'words typed',
  settings: 'the session\'s own',
  dataset: 'the matches shared, with the yes to them (`dataShare.ts`)',
  view: 'the slices (`gated`) and the messages of `CHANNELS`',
  seat: 'the side played',
};

const VIEW_KINDS = { change: 1, state: 1, ask: 1, want: 1, clock: 1, release: 1 };

/** Whether a message beside the documents is one of those decided on. */
export function channelKnown(kind: string, json: string): boolean {
  if (!Object.hasOwn(VIEW_KINDS, kind)) return false;
  if (kind !== 'clock' && kind !== 'want') return true;
  const k = /^\{"k":"(\w*)"/.exec(json)?.[1];
  if (k === undefined || Object.hasOwn(CHANNELS, k)) return true;
  undecided.add(`message ${k}`);
  return false;
}
