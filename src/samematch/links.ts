/** Recordings that are to be shown as one match, by their keys; `hand`: seconds set by the user, by key. */
export interface Link {
  keys: string[];
  hand?: Record<string, number>;
}

/** What a group of recordings is called, in whatever order they are named. */
export const linkId = (keys: readonly string[]): string => [...keys].sort().join('+');
