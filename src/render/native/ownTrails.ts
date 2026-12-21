/**
 * The kept trails (`keptTrails.ts`) where the page draws them itself: the section the desktop app's viewport
 * would get goes to `TrailLines` instead, so both draw the same lines from the same points.
 */

import { PacketWriter, SECTION } from './framePacket';
import { KeptTrails } from './keptTrails';
import { TrailLines } from './trailLines';

export class OwnTrails {
  readonly kept = new KeptTrails();
  readonly lines: TrailLines;
  private readonly writer = new PacketWriter();

  /** `most`: vertices a frame at most. */
  constructor(most: number) {
    this.lines = new TrailLines(most);
  }

  /** The units given to `kept` since its `begin`, as `lines`. */
  draw(): void {
    const w = this.writer;
    w.begin(1);
    w.open(SECTION.trails);
    this.kept.write(w);
    w.close();
    this.kept.sent();
    const b = w.view();
    // The packet's four words and the section's two lie before the body.
    const n = b.byteLength / 4 - 6;
    this.lines.apply(new Uint32Array(b.buffer, b.byteOffset + 24, n), new Float32Array(b.buffer, b.byteOffset + 24, n));
  }

  /** The data is unloaded. */
  release(): void {
    this.kept.release();
    this.lines.release();
  }
}
