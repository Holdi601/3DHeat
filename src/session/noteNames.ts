/**
 * Notes and analyses come from a session without the names of the data they were made on, which may be a folder's
 * (`outTables.ts`): which data that is is told by its key, and this viewer has its own names for it.
 */

import type { Anchor } from '../notes/anchors';
import type { NotesBook } from '../notes/model';
import type { Plan } from '../tactics/plan';

/** The book with the name of each anchor's data as `name` gives it; the same objects where nothing changes. */
function named(book: NotesBook, name: (key: string, now: string) => string): NotesBook {
  let any = false;
  const at = <T extends object>(x: T): T => {
    const a = (x as { anchor?: Anchor }).anchor;
    if (a?.kind === 'plan') {
      const n = name(`plan|${a.game}|${a.title}`, a.level);
      const plan = a.plan as Plan | null;
      if (n === a.level && (!plan?.level || plan.level === n)) return x;
      any = true;
      return { ...x, anchor: { ...a, level: n, plan: plan && { ...plan, level: n } } };
    }
    const d = a && 'data' in a ? a.data : undefined;
    if (!d) return x;
    const n = name(d.key, d.name);
    if (n === d.name) return x;
    any = true;
    return { ...x, anchor: { ...a, data: { ...d, name: n } } };
  };
  const notes = book.notes.map(at);
  const docs = book.docs.map((d) => {
    const blocks = Object.fromEntries(Object.entries(d.blocks).map(([id, b]) => [id, at(b)]));
    return Object.keys(blocks).some((id) => blocks[id] !== d.blocks[id]) ? { ...d, blocks } : d;
  });
  return any ? { ...book, notes, docs } : book;
}

/** A book from the session, with the names this viewer has for the same data. */
export function namesOn(book: NotesBook, mine: NotesBook): NotesBook {
  const names = new Map<string, string>();
  named(mine, (key, now) => {
    if (now) names.set(key, now);
    return now;
  });
  return names.size ? named(book, (key, now) => now || (names.get(key) ?? '')) : book;
}
