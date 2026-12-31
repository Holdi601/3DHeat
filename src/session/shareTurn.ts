/**
 * Which session what goes out belongs to: a number raised as one ends or another begins. What was begun in one - an
 * upload, a Yes, a live match taken from its host - counts for nothing in the next.
 */

let turn = 1;
export const shareTurn = (): number => turn;
const ends: (() => void)[] = [];
/** `forget` is called as a session ends: what was answered or shared in it is so no more. */
export function onShareOver(forget: () => void): void {
  ends.push(forget);
}
export function nextShareTurn(): void {
  turn++;
  for (const f of ends) f();
}

/** Something begun in a session that is over. */
export class ShareOver extends Error {
  constructor() {
    super('over');
  }
}
export function sameTurn(t: number): void {
  if (t !== turn) throw new ShareOver();
}
