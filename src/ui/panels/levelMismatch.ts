/** Whether the level on screen is another map than the data's (`autoLevel.tsx`'s note). */

export const stem = (name: string) => name.replace(/\.(glb|gltf)$/i, '').split(/[\\/]/).pop() ?? name;

/**
 * Whether the level on screen is another map than the data's (`wanted`): the person picked it, and it stays; the
 * chip says so (`kept`: they said keep the data on this map).
 */
export function levelMismatch(wantedMap: string | null, levelName: string | null, kept: string | null): boolean {
  if (!wantedMap || !levelName || levelName === kept) return false;
  const a = stem(levelName).toLowerCase();
  const b = wantedMap.toLowerCase();
  return !(a === b || a.includes(b) || b.includes(a));
}
