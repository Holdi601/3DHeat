/**
 * The figure name of a person holding an item (`holdItem.ts`): the person's figure and the item's model, both of a
 * model pack (`figurepack.ts` indexes the packs' weapons and gadgets as `item@model:<game>:<unit>`). Apart from the rest
 * so that the rig (`personRig.ts`) can find the person's joints by it without loading the packs.
 */

/** What joins the two names: the item's model name begins with it. */
export const HELD_SEP = '+item@model:';

/** The name of `person` holding `item` (an `item@model:...` name). */
export function heldName(person: string, item: string): string {
  return `${person}+${item}`;
}

/** What joins a weapon's model name and what is fitted to it (`weaponParts.ts`), and those among themselves. */
const FITTED = '#';
const NEXT = ',';

/** The name of a weapon (`item@model:<game>:<unit>`) with attachments of its pack on it, by their unit ids; none: the weapon's own. */
export function itemWithParts(item: string, parts: readonly string[]): string {
  return parts.length ? item + FITTED + parts.map((p) => p.toLowerCase()).join(NEXT) : item;
}

/** The models a weapon's name asks for: the bare weapon's, then its attachments'. */
export function itemPieces(item: string): string[] {
  const at = item.indexOf(FITTED);
  if (at < 0) return [item];
  const bare = item.slice(0, at);
  const pack = bare.slice(0, bare.lastIndexOf(':') + 1);
  return [bare, ...item.slice(at + 1).split(NEXT).map((p) => pack + p)];
}

/** A held figure's person and item names; null for any other name. */
export function splitHeld(name: string): { person: string; item: string } | null {
  const at = name.lastIndexOf(HELD_SEP);
  return at > 0 ? { person: name.slice(0, at), item: name.slice(at + 1) } : null;
}
