/**
 * Whether two names are of one match. The rows, the match's document and its files do not always give it the same one:
 * a name may go on behind the match's ("m1", "m1 #3", "m1-round2") or be the id at its end. "m1" is not "m10".
 */

/** Whether `long` is `name`, or that name with more behind it. */
export function beginsWithName(long: string, name: string): boolean {
  if (!name || !long.startsWith(name)) return false;
  const cut = name.slice(-1) + long.slice(name.length, name.length + 1);
  return !/^(\p{N}{2}|\p{L}{2})$/u.test(cut);
}

/** Whether `long` has `short` in it as a whole word. */
export function hasName(long: string, short: string): boolean {
  const i = long.indexOf(short);
  return short.length > 0 && i >= 0 && !/[\p{L}\p{N}]/u.test(`${long[i - 1] ?? ''}${long[i + short.length] ?? ''}`);
}

/** The first of `list` that `same` calls the match itself, else the first that `like` calls it. */
export function bestNamed<T>(list: readonly T[], same: (x: T) => boolean, like: (x: T) => boolean): T | undefined {
  return list.find(same) ?? list.find(like);
}
