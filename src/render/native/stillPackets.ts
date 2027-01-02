/**
 * Which packets need not go. The page draws a frame each refresh, and with the scene still every one of them asked the
 * viewport to lay the same picture over the window again: a whole screen drawn and presented 120 times a second with
 * nothing loaded and nobody at the mouse. A packet that says word for word what the last one said, and draws no scene,
 * stays here - once the picture has stood for a moment (what settles over a few frames has settled), and not for long:
 * the answers to packets carry the viewport's counters and say when it is gone.
 */

import { FRAME_AT, PACKET_HEAD_WORDS, SECTION } from './framePacket';

/** The picture goes on being sent this long after the last change, ms. */
export const SETTLE_MS = 500;
/** And this often after that. */
export const BEAT_MS = 250;

/** A `show` section: its tag, its length, the picture's number. */
const SHOW_WORDS = 3;
/** What the frame's section says of the clock alone. */
const CLOCK = [FRAME_AT.spinTime, FRAME_AT.frameTime];

export class StillPackets {
  private last = new Uint32Array(1 << 12);
  /** Words kept of the last packet; -1: none to compare with. */
  private n = -1;
  private changed = 0;
  private went = 0;

  /** Whether this packet stays here. `words`: as `PacketWriter` wrote it; `quiet`: it draws no scene and nothing is on its way to the viewport. */
  stays(words: Uint32Array, quiet: boolean, now: number): boolean {
    if (!quiet) {
      this.n = -1;
      return false;
    }
    // The picture named with a packet is named by itself when none goes (`endFrame`).
    const from = PACKET_HEAD_WORDS + (words[PACKET_HEAD_WORDS] === SECTION.show ? SHOW_WORDS : 0);
    if (!this.same(words, from)) {
      this.changed = this.went = now;
      return false;
    }
    if (now - this.changed < SETTLE_MS || now - this.went >= BEAT_MS) {
      this.went = now;
      return false;
    }
    return true;
  }

  /** Whether the words from `from` on are the last packet's but for the clock; they are kept for the next. */
  private same(words: Uint32Array, from: number): boolean {
    const n = words.length - from;
    const frame = words[from] === SECTION.frame;
    let same = n === this.n;
    for (let i = 0; same && i < n; i++) if (words[from + i] !== this.last[i] && !(frame && CLOCK.includes(i - 2))) same = false;
    if (same) return true;
    if (this.last.length < n) this.last = new Uint32Array(n * 2);
    this.last.set(words.subarray(from));
    this.n = n;
    return false;
  }
}
