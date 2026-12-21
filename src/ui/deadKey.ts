/**
 * The key left of 1 is a dead key on many keyboards (^ on a German one): pressed for a shortcut, the system keeps it
 * and puts it on the next letter typed, though the page never took it. So the first letter typed in a text box after
 * it is cleaned: "a" stays "a" and not "â".
 */

/** The accents dead keys leave, as combining marks, and as characters of their own. */
const MARKS = /[\u0300-\u036f]/g;
const ALONE = /^[\^`\u00b4\u00a8~\u00b0]/;

/** What was meant by the text of an input that a pending dead key changed. */
export function withoutDeadKey(typed: string): string {
  const base = typed.normalize('NFD').replace(MARKS, '');
  return base.length > 1 ? base.replace(ALONE, '') : base;
}

let pending = false;

/** Call with a key the page took for itself: whether the system still holds it. */
export function noteDeadKey(ev: Pick<KeyboardEvent, 'key'>): void {
  pending = ev.key === 'Dead';
}

/**
 * A key after it. In the view the system has let go of it with that one (a shortcut with Ctrl types nothing: it still
 * may hold it); in a text box a dead key is the writer's own, and any other is about to be put in (`cleanedInput`).
 */
export function deadKeySpent(ev: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey'>, typing: boolean): void {
  if (typing ? ev.key === 'Dead' : !ev.ctrlKey && !ev.metaKey && !/^(Shift|Control|Alt|Meta|AltGraph|CapsLock)$/.test(ev.key)) pending = false;
}

/** For `beforeinput`: the text to put in instead, or null to leave the input alone. */
export function cleanedInput(ev: Pick<InputEvent, 'inputType' | 'data'>): string | null {
  if (!pending || !ev.data) return null;
  pending = false;
  const want = withoutDeadKey(ev.data);
  return want === ev.data ? null : want;
}
