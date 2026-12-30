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

/** A held figure's person and item names; null for any other name. */
export function splitHeld(name: string): { person: string; item: string } | null {
  const at = name.lastIndexOf(HELD_SEP);
  return at > 0 ? { person: name.slice(0, at), item: name.slice(at + 1) } : null;
}
