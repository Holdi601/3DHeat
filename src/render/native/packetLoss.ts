/**
 * Frames that never reached the native viewport, and what must go again.
 *
 * A request can reach the app without its body, and a channel that closes can take frames with it. Most of a
 * packet comes again with the next frame, but some goes over once only: the marks of a match, the trails' new
 * points, the labels' pictures, the raw samples' boxes, the rows laid into the surface and volume heat. Lost, they were missing until
 * the page was loaded again. The app says so (`AGAIN`), or does not answer; the page then sends everything the
 * viewport is to hold with its next packet, as with its first.
 */

import type { WorldHeatDraw } from '../worldHeat';

/** The app's answer to a frame that came without its packet (`packet.rs` `AGAIN`). */
export const AGAIN = '{"again":true}';

/** What a packet did to the viewport's heat grid that no later packet repeats. */
export interface WorldCarry {
  plan: WorldHeatDraw['plan'];
  reset: boolean;
  publish: boolean;
  /** The grid let go. */
  release: boolean;
}

/** Blocks each packet under way told the viewport to let go: lost, they are told again, or the card would keep them. */
export class GoneFlight {
  private readonly sent = new Map<number, number[]>();

  add(seq: number, ids: readonly number[]): void {
    if (ids.length) this.sent.set(seq, [...ids]);
  }

  /** Packet `seq` is answered: the ids to tell again if it was `lost`. */
  answered(seq: number, lost: boolean): number[] {
    const ids = lost ? this.sent.get(seq) : undefined;
    this.sent.delete(seq);
    return ids ?? [];
  }
}

/** Whether an answer says the frame's packet was not there: asked for again, an error, or none. */
export function frameLost(answer: unknown): boolean {
  return typeof answer !== 'string' || !answer || answer === AGAIN;
}

/** The heat grid's part of each packet under way, until it is answered. */
export class WorldFlight {
  /** In the order sent; kept until every packet before it is answered too. */
  private readonly sent = new Map<number, WorldCarry & { there: boolean }>();

  add(seq: number, c: WorldCarry): void {
    this.sent.set(seq, { ...c, there: false });
  }

  /** Packet `seq` reached the viewport. */
  arrived(seq: number): void {
    const c = this.sent.get(seq);
    if (c) c.there = true;
    this.trim();
  }

  private trim(): void {
    for (const [s, c] of this.sent) {
      if (!c.there) return;
      this.sent.delete(s);
    }
  }

  /** No grid any more (another data set, the viewport made again). */
  clear(): void {
    this.sent.clear();
  }

  /**
   * Packet `seq` was lost: what the next one has to carry for it, or null. Rows it laid go again. A new start it
   * asked for too, and that clears what the packets after it laid, so theirs go again with it. Where a later packet
   * started the grid anew itself, nothing of it is missed.
   */
  lost(seq: number): WorldCarry | null {
    const c = this.sent.get(seq);
    if (!c) return null;
    const later = [...this.sent].filter(([s]) => s > seq);
    this.sent.delete(seq);
    this.trim();
    if (later.some(([, l]) => l.reset || l.release) || !(c.plan.length || c.reset || c.publish || c.release)) return null;
    if (!c.reset) return { plan: c.plan, reset: false, publish: c.publish, release: c.release };
    return {
      plan: c.plan.concat(...later.map(([, l]) => l.plan)),
      reset: true,
      publish: c.publish || later.some(([, l]) => l.publish),
      release: c.release,
    };
  }
}
