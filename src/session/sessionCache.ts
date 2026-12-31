/**
 * The host's recordings on a member's computer: kept by content hash in a browser cache of this one session (a
 * dropped line or a reload does not fetch them again), and deleted when this browser leaves it; what a closed tab or a
 * crash left goes at the next start. Another tab still in the session keeps it. A cache of an earlier version
 * (`heat3d-data-v1`) is read, and otherwise left as it is.
 */

const PREFIX = 'heat3d-session-data|';

let current = '';
let letGo: (() => void) | null = null;
let held: Promise<unknown> = Promise.resolve();

const nameOf = (origin: string) => PREFIX + origin;
const locks = (): LockManager | null => (typeof navigator !== 'undefined' && 'locks' in navigator ? navigator.locks : null);

/** In the session at `origin` from now on. */
export function enterSession(origin: string): void {
  const name = nameOf(origin);
  if (name === current || typeof caches === 'undefined') return;
  void leftSession();
  current = name;
  held = locks()?.request(name, { mode: 'shared' }, () => new Promise<void>((r) => (letGo = r))).catch(() => undefined) ?? Promise.resolve();
}

/** Out of it: its copies go, unless another tab is still in it. */
export async function leftSession(): Promise<void> {
  if (!current) return;
  const name = current;
  current = '';
  letGo?.();
  letGo = null;
  await held;
  await drop(name);
}

/** What earlier sessions left here goes; not the one at `rejoining`, which this tab is about to take up again. */
export async function clearLeft(rejoining?: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  const keep = rejoining === undefined ? '' : nameOf(rejoining);
  for (const name of await caches.keys().catch(() => [])) if (name.startsWith(PREFIX) && name !== current && name !== keep) await drop(name);
}

async function drop(name: string): Promise<void> {
  if (typeof caches === 'undefined') return;
  const l = locks();
  const go = () => caches.delete(name).catch(() => false);
  if (!l) return void (await go());
  await l.request(name, { ifAvailable: true }, async (mine) => void (mine && name !== current && (await go()))).catch(() => undefined);
}

/** The session's cache; null outside one, or without caches (a private window). */
export async function sessionCache(): Promise<Cache | null> {
  if (!current || typeof caches === 'undefined') return null;
  return caches.open(current).catch(() => null);
}
