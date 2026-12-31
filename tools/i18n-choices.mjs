// Whether a translation keeps every choice of its English message: each `{x, select, a {...} b {...} other {...}}`
// must still be there with all its words to choose by (plurals take the language's own). i18n.test.ts asks the same
// of the catalogs; the translation tools ask it before they write.
import { messageParts } from '../src/i18n/message.ts';

/** The select arguments of a message (branches inside branches too), each with its words. */
function choices(text) {
  const out = new Map();
  const walk = (parts) => {
    for (const p of parts) {
      if (typeof p === 'string' || !p.branches) continue;
      if (p.kind === 'select') out.set(p.name, new Set(p.branches.keys()));
      else out.set(`${p.name} (plural)`, new Set());
      for (const b of p.branches.values()) walk(b);
    }
  };
  walk(messageParts(text));
  return out;
}

/** What a translation lost ("ord lost two"), or null. */
export function lostChoice(source, text) {
  const mine = choices(text);
  for (const [name, words] of choices(source)) {
    const theirs = mine.get(name);
    if (!theirs) return `lost the choice ${name}`;
    for (const w of words) if (w !== 'other' && !theirs.has(w)) return `${name} lost "${w}"`;
  }
  return null;
}

/** Whether a word on a button came back as a whole sentence ("Guard" as "Protects a unit or a place, ..."). */
export function sentenceForWord(source, text) {
  // Messages with choices or plurals grow with the language's forms, so only plain ones count.
  return !source.includes('{') && text.length > 4 * source.length + 20;
}
