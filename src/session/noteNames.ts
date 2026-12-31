/**
 * Notes and analyses in a session go without the names of the data they were made on, which may be a folder's: which
 * data that is is told by its key. This viewer keeps the names it has.
 */

import type { Anchor } from '../notes/anchors';
import type { NotesBook } from '../notes/model';

/** The book with the name of each anchor's data as `name` gives it; the same objects where nothing changes. */
function named(book: NotesBook, name: (key: string, now: string) => string): NotesBook {
  let any = false;
  const at = <T extends object>(x: T): T => {
    const a = (x as { anchor?: Anchor }).anchor;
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

let last: { of: NotesBook; as: NotesBook } | null = null;

/** The book as the others get it; the same object for the same book. */
export function namesOff(book: NotesBook): NotesBook {
  if (last?.of !== book) last = { of: book, as: named(book, () => '') };
  return last.as;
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
