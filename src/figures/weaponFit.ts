/**
 * What a weapon's and an attachment's file in a model pack say of how they fit together (`weaponParts.ts` puts them
 * together): the weapon's sockets and class, the attachment's socket, what it hides, its shifts and its lights. Read by
 * `modelpack.ts` from the file's `unit` node; imports nothing, so the servers' config can take it.
 */

/** What a weapon's file says of its sockets (`ModelFigure.weapon`). */
export interface WeaponFit {
  /** Its class in the game, as attachments' `mods` name it. */
  cls: string;
  /** Socket (lower case) -> what puts an attachment on it: a 3x4 matrix by rows, the item's frame, metres. */
  sockets: Record<string, number[]>;
}

/** A light or laser an attachment gives: the point of it where it comes out (it shines the way the barrel points), half its cone in degrees, its colour. */
export interface PartLight {
  kind: 'light' | 'laser' | 'ir';
  at: number[];
  cone: number;
  colour: [number, number, number];
}

/** What an attachment's file says of itself (`ModelFigure.attachment`). */
export interface AttachmentFit {
  slot: string;
  socket: string;
  /** The weapon's part it hides (`ModelPart.tag`), '' none. */
  hides: string;
  /** Weapon class (lower case) -> its shift there: forward, up, right, metres. */
  mods: Record<string, [number, number, number]>;
  lights: PartLight[];
}

const numbers = (x: unknown, n: number): number[] | null => (Array.isArray(x) && x.length === n && x.every((v) => typeof v === 'number' && Number.isFinite(v)) ? (x as number[]) : null);
const word = (x: unknown): string => (typeof x === 'string' ? x : '');

/** A weapon file's own word of its sockets; undefined where it says none. */
export function weaponFit(meta: Record<string, unknown>): WeaponFit | undefined {
  const s = meta.sockets;
  if (!s || typeof s !== 'object' || typeof meta.cls !== 'string') return undefined;
  const sockets: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(s)) {
    const m = numbers(v, 12);
    if (m) sockets[k.toLowerCase()] = m;
  }
  return Object.keys(sockets).length ? { cls: meta.cls.toLowerCase(), sockets } : undefined;
}

/** An attachment file's own word of itself; undefined for any other unit. */
export function attachmentFit(meta: Record<string, unknown>): AttachmentFit | undefined {
  const a = meta.attachment as Record<string, unknown> | undefined;
  if (!a || typeof a !== 'object') return undefined;
  const mods: AttachmentFit['mods'] = {};
  for (const [k, v] of Object.entries((a.mods as Record<string, unknown>) ?? {})) {
    const m = numbers(v, 3);
    if (m) mods[k.toLowerCase()] = [m[0], m[1], m[2]];
  }
  const lights: PartLight[] = [];
  for (const l of Array.isArray(a.lights) ? (a.lights as Record<string, unknown>[]) : []) {
    const at = numbers(l?.at, 3);
    const c = numbers(l?.colour, 3);
    if (at && c && (l.kind === 'light' || l.kind === 'laser' || l.kind === 'ir')) lights.push({ kind: l.kind, at, cone: typeof l.cone === 'number' ? l.cone : 0, colour: [c[0], c[1], c[2]] });
  }
  return { slot: word(a.slot), socket: word(a.socket).toLowerCase(), hides: word(a.hides).toLowerCase(), mods, lights };
}

/** Two 3x4 matrices by rows, `a` after `b`. */
export function chain(a: readonly number[], b: readonly number[]): number[] {
  const out: number[] = [];
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 4; c++) out.push(a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c] + (c === 3 ? a[r * 4 + 3] : 0));
  return out;
}

/** What puts attachment `a` on weapon `w`; null where the weapon has no such socket (the game has no place for it either). */
export function placeOf(w: WeaponFit, a: AttachmentFit): number[] | null {
  const s = w.sockets[a.socket];
  if (!s) return null;
  const m = a.mods[w.cls];
  return m ? chain(s, [1, 0, 0, m[0], 0, 1, 0, m[1], 0, 0, 1, m[2]]) : s;
}
