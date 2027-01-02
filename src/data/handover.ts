/**
 * What is on its way from the page to the view and was refused.
 *
 * The page hands its rows, units, models and level to the native viewport in messages. One can be refused: the page has
 * no memory left to write it (`pageRoom.ts`), or the app did not take it. Such a message was only written to the
 * console and counted as sent, so 43 battles showed not one unit and nothing said why (2026-12-21). Now what was not
 * taken stays not taken: it is tried again (`untilTaken`), a refused allocation in smaller parts where it has parts,
 * and from the second refusal on it stands here with its numbers for the line over the view (`HandoverNote`), until it
 * is there or no longer wanted.
 */

import { create } from 'zustand';
import { noteRefusal } from './pageRoom';

/** What a waiting message belongs to, as the person knows it. */
export type HandoverKind = 'units' | 'heat' | 'models' | 'level';

export interface Waiting {
  kind: HandoverKind;
  /** Units it brings (kind `units`), else 0. */
  count: number;
  /** Bytes it has, and how many of them the view has taken. */
  bytes: number;
  sent: number;
  /** How often it was tried. */
  tries: number;
}

interface HandoverState {
  waiting: Record<string, Waiting>;
}

export const useHandover = create<HandoverState>(() => ({ waiting: {} }));

/** Tries that fail before the person is told: one refused is often there a second later. */
export const TELL_AFTER = 2;
/** The longest wait between two tries, ms. */
export const LONGEST_WAIT_MS = 8000;

/** Milliseconds to wait after the `tries`-th refusal. */
export function waitAfter(tries: number): number {
  return Math.min(LONGEST_WAIT_MS, 1000 * 2 ** Math.max(0, tries - 1));
}

/** `key` was refused for the `w.tries`-th time: room is made where memory was the reason, and it stands in the note. */
export function notTaken(key: string, w: Waiting, e: unknown): void {
  noteRefusal(String((e as Error)?.message ?? e));
  console.warn(`native viewport: ${key} not taken (try ${w.tries}, ${w.sent} of ${w.bytes} bytes there)`, e);
  if (w.tries >= TELL_AFTER) useHandover.setState((s) => ({ waiting: { ...s.waiting, [key]: w } }));
}

/** `key` is in the view, or no longer wanted. */
export function handedOver(key: string): void {
  if (!(key in useHandover.getState().waiting)) return;
  useHandover.setState((s) => {
    const waiting = { ...s.waiting };
    delete waiting[key];
    return { waiting };
  });
}

let nextKey = 0;
/** A key of its own for one message. */
export function handoverKey(name: string): string {
  return `${name} ${++nextKey}`;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * `send` until it goes through: its answer, or undefined once `wanted` says no. It gets the number of tries so far, to
 * go in smaller parts. Never rejects.
 */
export async function untilTaken<T>(
  what: { key: string; kind: HandoverKind; bytes: number; count?: number },
  send: (tries: number) => Promise<T> | T,
  wanted: () => boolean = () => true,
  pause: (tries: number) => number = waitAfter,
): Promise<T | undefined> {
  for (let tries = 0; ; ) {
    try {
      const got = await send(tries);
      handedOver(what.key);
      return got;
    } catch (e) {
      // Refused when nobody waits for it any more (a viewport let go): nothing to tell, nothing to keep.
      if (!wanted()) {
        handedOver(what.key);
        return undefined;
      }
      tries++;
      notTaken(what.key, { kind: what.kind, count: what.count ?? 0, bytes: what.bytes, sent: 0, tries }, e);
      if (wanted()) await wait(pause(tries));
      if (!wanted()) {
        handedOver(what.key);
        return undefined;
      }
    }
  }
}

/** The waiting messages summed up a kind, the kinds a person misses most first. */
export function waitingByKind(waiting: Record<string, Waiting>): Waiting[] {
  const by = new Map<HandoverKind, Waiting>();
  for (const w of Object.values(waiting)) {
    const s = by.get(w.kind);
    if (!s) by.set(w.kind, { ...w });
    else {
      s.count += w.count;
      s.bytes += w.bytes;
      s.sent += w.sent;
      s.tries = Math.max(s.tries, w.tries);
    }
  }
  return (['units', 'heat', 'level', 'models'] as const).flatMap((k) => by.get(k) ?? []);
}
