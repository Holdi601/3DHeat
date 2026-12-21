/**
 * When the page's memory is refused.
 *
 * A page's arrays end at about 15.75 GB whatever the machine has (`memory.ts` `MAX_TAB_ARRAY_BYTES`), a browser's
 * or a small machine's earlier. An allocation past it throws where it is made - a model, a level's grid, a picture -
 * and every further one after it, each first collecting the whole heap: the view went on in slow motion with nothing
 * said (user report 2026-12-20). So the first refusal lets go of what can be loaded again (`onMemoryRefused`: unit
 * models, columns nothing shows) and says so in plain words.
 */

const relievers = new Set<() => void>();
/** Not more often than this, ms: what was let go takes a moment to be collected. */
export const RELIEVE_EVERY_MS = 10_000;
/** The person is told once in this time, ms. */
export const SAY_EVERY_MS = 300_000;
let relievedAt = -Infinity;
let saidAt = -Infinity;
let say: () => void = () => {};

/** `free` lets go of something that can be loaded again; called when an allocation was refused. Returns the undo. */
export function onMemoryRefused(free: () => void): () => void {
  relievers.add(free);
  return () => relievers.delete(free);
}

/** How the person is told (the app's toast). */
export function setMemorySaid(f: () => void): void {
  say = f;
}

/** Whether an error's text is an allocation refused. */
export function isMemoryRefusal(text: string): boolean {
  return /out of memory|allocation failed|cannot allocate|insufficient memory/i.test(text);
}

/** An error or warning seen anywhere on the page: when it is an allocation refused, room is made. True when it was. */
export function noteRefusal(text: string, now: number = performance.now()): boolean {
  if (!isMemoryRefusal(text)) return false;
  if (now - relievedAt < RELIEVE_EVERY_MS) return true;
  relievedAt = now;
  for (const free of relievers) {
    try {
      free();
    } catch {
      // The others still make room.
    }
  }
  if (now - saidAt >= SAY_EVERY_MS) {
    saidAt = now;
    say();
  }
  return true;
}
