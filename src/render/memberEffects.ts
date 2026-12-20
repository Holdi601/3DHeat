/**
 * The fires and hit marks as each session member watching as video sees them (2026-12-20): the
 * native viewport draws a member's view from the host's last frame (`member_view.rs`), and with
 * the host's scene triangles in it every decal took its least on-screen size, its lift off the
 * hull and its facing from the HOST's camera - on the member's screen the marks grew the further
 * the host flew away. Here the effects that go by the camera are built once more for each
 * member's camera, onto the host's other triangles (`base` vertices of them: the weapons and the
 * effects the events leave), and go with the frame (`FrameParams.memberTris`) for the viewport to
 * draw in that member's picture in place of the host's.
 */

import { VertexBuffer } from '../race/geometry';
import { memberEye, memberPixelSize } from './memberFigures';
import type { MemberCamera, MemberTris } from './types';

/** Builds into `out` what goes by the camera, seen from `eye` with `pixelSize` (data units a pixel covers at a point). */
export type CameraEffects = (eye: [number, number, number], pixelSize: (x: number, y: number, z: number) => number, out: VertexBuffer) => void;

/**
 * Each of `cams`' scene triangles: the host's first `base` vertices of `host`, then `draw` for that member's camera.
 * `bufs`: the members' buffers, kept from frame to frame (those of members gone let go).
 */
export function buildMemberTris(
  cams: readonly MemberCamera[],
  host: { data: Float32Array; count: number } | null,
  base: number,
  draw: CameraEffects,
  bufs: Map<string, VertexBuffer>,
): MemberTris[] {
  const out: MemberTris[] = [];
  const keep = new Set<string>();
  const n = host ? Math.max(0, Math.min(base, host.count)) : 0;
  for (const cam of cams) {
    keep.add(cam.id);
    let b = bufs.get(cam.id);
    if (!b) bufs.set(cam.id, (b = new VertexBuffer()));
    b.reset();
    if (n > 0) b.appendRaw(host!.data, n);
    draw(memberEye(cam.view), memberPixelSize(cam), b);
    out.push({ id: cam.id, data: b.data, count: b.count });
  }
  for (const id of [...bufs.keys()]) if (!keep.has(id)) bufs.delete(id);
  return out;
}
