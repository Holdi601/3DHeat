/**
 * What a recording says in words, as subtitles: Tacview's Message and
 * Comment events (an ACMI `Event=Message|id|text`), and chat from any game -
 * an event called Chat, Say or Radio, or a column of chat or messages - each
 * with who said it and when, in time order. Worked out once per dataset.
 */

import { sliced, type SliceJob } from '../../data/slices';
import { rowsOf } from '../../state/lineage';
import type { Dataset } from '../../state/types';
import { eventRowsSteps, trackName } from './replayData';
import { rowReader } from '../../data/packed';

export interface Subtitle {
  time: number;
  /** Who said it: the track's name; '' for the recording's own. */
  who: string;
  text: string;
  session: number;
}

/** Event kinds that are words to show. */
const SPOKEN = /^(message|comment|comments|chat|say|radio|text|team ?chat|all ?chat)$/i;
/** Columns that hold chat. */
const CHAT_COLUMN = /^(chat|chat ?message|message|messages|comment|comments|say|text)$/i;

const cache = new WeakMap<Dataset, Subtitle[]>();
const jobs = new WeakMap<Dataset, SliceJob<Subtitle[]>>();
/** Rows a step of `subtitleSteps` goes through, about. */
const STEP = 1 << 16;

export function subtitlesOf(d: Dataset): Subtitle[] {
  const hit = cache.get(rowsOf(d));
  if (hit) return hit;
  const g = subtitleSteps(d);
  for (;;) {
    const r = g.next();
    if (r.done) {
      cache.set(rowsOf(d), r.value);
      return r.value;
    }
  }
}

/**
 * `subtitlesOf` for the frame: worked out a slice a frame (`data/slices.ts`), null until done. Whole as the Match
 * tab opened on 17 matches it was a 22 ms task of its own on top of the tab's first frame.
 */
export function subtitlesSoon(d: Dataset): Subtitle[] | null {
  return sliced(cache, jobs, rowsOf(d), () => subtitleSteps(d)) ?? null;
}

function* subtitleSteps(d: Dataset): SliceJob<Subtitle[]> {
  const out: Subtitle[] = [];
  const time = d.time;
  const who = (row: number) => {
    if (!d.personId) return '';
    const label = d.personLabels[d.personId[row]] ?? '';
    return label === '(recording)' ? '' : trackName(d, d.personId[row], row);
  };
  if (time) {
    const ev = yield* eventRowsSteps(d);
    if (ev)
      for (let i = 0; i < ev.labels.length; i++) {
        if ((i & 4095) === 4095) yield;
        const label = ev.labels.at(i);
        // The kind and its text, as `eventRows` splits "Kind: text"; a label it left whole split at its colon.
        const colon = ev.texts.at(i) ? -1 : label.indexOf(':');
        const kind = (colon < 0 ? label : label.slice(0, colon)).trim();
        const text = ev.texts.at(i) || (colon < 0 ? '' : label.slice(colon + 1).trim());
        if (!SPOKEN.test(kind) || !text) continue;
        const row = ev.rows[i];
        out.push({ time: time[row], who: who(row), text, session: d.sessionId ? d.sessionId[row] : -1 });
      }
    // The rows whose event is one of words, for a column that is only sometimes chat.
    const spoken = new Set<number>();
    if (ev) {
      const speaks = ev.labels.words.map((w) => SPOKEN.test(w.trim()));
      if (speaks.includes(true)) for (let i = 0; i < ev.labels.length; i++) if (speaks[ev.labels.ids[i]]) spoken.add(ev.rows[i]);
    }
    for (const a of d.attrs) {
      if (a.kind !== 'category' || !a.categories || !CHAT_COLUMN.test(a.name.trim())) continue;
      const ids = rowReader(a);
      const empty = a.categories.map((c) => !c || !c.trim());
      // `text` beside events says what each event is about (an ability, an item: `item_chipped_vest`): words only
      // on a row whose event is a message.
      const ofEvents = !!ev && /^text$/i.test(a.name.trim());
      // A chat column that is mostly full is not chat: a per-row text a game writes every frame.
      let n = 0;
      for (let r = 0; r < d.count; r++) {
        if (!empty[ids(r)] && (!ofEvents || spoken.has(r))) n++;
        if ((r & (STEP - 1)) === STEP - 1) yield;
      }
      if (n === 0 || (!ofEvents && n > d.count / 4)) continue;
      let last = '';
      for (let r = 0; r < d.count; r++) {
        if ((r & (STEP - 1)) === STEP - 1) yield;
        if (empty[ids(r)] || (ofEvents && !spoken.has(r))) continue;
        const text = a.categories[ids(r)].trim();
        const key = `${time[r]}|${text}`;
        // The same line logged by every row of one moment once.
        if (key === last) continue;
        last = key;
        out.push({ time: time[r], who: who(r), text, session: d.sessionId ? d.sessionId[r] : -1 });
      }
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

/**
 * The subtitles to show at `now`: said within the last `hold` seconds, of
 * the session played (-1 every one), the newest `max` of them, oldest first.
 */
export function subtitlesAt(list: Subtitle[], now: number, session: number, hold = 6, max = 4): Subtitle[] {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].time <= now) lo = mid + 1;
    else hi = mid;
  }
  const out: Subtitle[] = [];
  for (let i = lo - 1; i >= 0 && out.length < max; i--) {
    const s = list[i];
    if (now - s.time > hold) break;
    if (session >= 0 && s.session >= 0 && s.session !== session) continue;
    out.push(s);
  }
  return out.reverse();
}
