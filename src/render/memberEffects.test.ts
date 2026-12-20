import { describe, expect, it } from 'vitest';
import { VertexBuffer } from '../race/geometry';
import type { Dataset } from '../state/types';
import { OUTCOMES } from '../vehicle/hits';
import { HitMarkLayer, indexByUnit, lookOf, type HitMarks, type MarkPose, type MarkView } from '../figures/hitmarks';
import { buildMemberTris } from './memberEffects';
import { memberPixelSize } from './memberFigures';
import type { MemberCamera } from './types';
import { PacketWriter, SECTION, writeMemberTris } from './native/framePacket';

/** One 400 mm hit on the roof of a unit standing at the origin, facing +x. */
function oneMark(): HitMarks {
  const m: HitMarks = {
    count: 1,
    time: Float64Array.of(1),
    person: Int32Array.of(0),
    session: Int32Array.of(-1),
    local: new Float32Array(3).fill(0.5),
    normal: Float32Array.of(0, 1, 0),
    dir: new Float32Array(3).fill(NaN),
    calibre: Float32Array.of(400),
    outcome: Uint8Array.of(OUTCOMES.indexOf('damage')),
    explosive: new Uint8Array(1),
    kill: new Uint8Array(1),
    body: new Uint8Array(1),
    look: Uint8Array.of(lookOf('damage', 1)),
    turret: new Float32Array(3).fill(NaN),
    yawHit: new Float32Array(1).fill(NaN),
    hit: Int32Array.of(100),
    row: new Int32Array(1).fill(-1),
    vehicle: new Int32Array(1),
    vehicles: [{ figure: '', marks: [], done: true, asked: true }],
    persons: new Int32Array(0),
    start: new Int32Array(1),
    marks: new Int32Array(0),
    largest: new Float32Array(0),
    scale: 1,
    scaleAsked: true,
  };
  indexByUnit(m);
  return m;
}

function markView(): MarkView {
  return {
    t: 10,
    seconds: Infinity,
    float: false,
    session: -1,
    eye: [0, 0, 0],
    pixelSize: () => 0,
    units: 1,
    markScale: 1,
    dataset: { attrs: [], count: 0 } as unknown as Dataset,
    poseOf: (p: number, _b: number, o: MarkPose) => {
      if (p !== 0) return false;
      o.x = o.y = o.z = 0;
      o.f[0] = 1;
      o.f[1] = o.f[2] = 0;
      o.u[1] = 1;
      o.u[0] = o.u[2] = 0;
      o.row = -1;
      o.scale = 1;
      return true;
    },
  };
}

/** A camera `dist` metres above the unit, looking straight down (world to camera, column-major). */
function camAbove(id: string, dist: number): MemberCamera {
  // Rotation: world x to camera x, world y to camera z, world z to camera -y (the camera's -z down world -y);
  // t = -R * eye with the eye at (0, dist, 0). A hit mark's surface turned from the eye is not drawn, so the eye
  // has to be above the roof it looks at (`memberEye` of this view is (0, dist, 0)).
  const view = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, -dist, 1];
  return { id, view, fov: 60, ortho: false, orthoHeight: 0, width: 1920, height: 1080 };
}

describe('member views draw the fires and hit marks from their own camera', () => {
  const marks = oneMark();
  /** The host's own frame: its marks from its own camera, into its triangles after `prefix` weapon vertices. */
  function hostFrame(cam: MemberCamera, prefix: number) {
    const out = new VertexBuffer();
    for (let i = 0; i < prefix; i++) out.vertex(i, i, i, 1, 0, 0, 1);
    const layer = new HitMarkLayer();
    const v = markView();
    v.eye = [0, -cam.view[14], 0];
    v.pixelSize = memberPixelSize(cam);
    layer.build(marks, v, out);
    return { tris: { data: out.data, count: out.count }, radius: layer.drawn.radius[0] };
  }
  function members(host: { data: Float32Array; count: number }, base: number, cams: MemberCamera[]) {
    const layer = new HitMarkLayer();
    const v = markView();
    return buildMemberTris(
      cams,
      host,
      base,
      (eye, pixelSize, out) => {
        v.eye = eye;
        v.pixelSize = pixelSize;
        layer.build(marks, v, out);
      },
      new Map(),
    );
  }

  it("keeps a member's marks the same size wherever the host's camera goes, and the reverse", () => {
    // The user's report (2026-12-20): on the friend's screen the hit marks grew the further away the host's camera was.
    const near = hostFrame(camAbove('host', 20), 3);
    const far = hostFrame(camAbove('host', 600), 3);
    // The host's own marks do go by its camera: far off a mark is kept a few pixels big.
    expect(far.radius).toBeGreaterThan(near.radius * 1.5);
    const member = camAbove('7', 30);
    const a = members(near.tris, 3, [member]);
    const b = members(far.tris, 3, [member]);
    expect(a).toHaveLength(1);
    expect(a[0].id).toBe('7');
    // The host's weapons (before `base`) come along unchanged; the marks after them are the member's own.
    expect(Array.from(a[0].data.subarray(0, 21))).toEqual(Array.from(near.tris.data.subarray(0, 21)));
    expect(a[0].count).toBeGreaterThan(3);
    expect(Array.from(b[0].data.subarray(0, b[0].count * 7))).toEqual(Array.from(a[0].data.subarray(0, a[0].count * 7)));
    // As the member's own frame would draw them.
    const own = hostFrame(member, 3);
    expect(Array.from(a[0].data.subarray(0, a[0].count * 7))).toEqual(Array.from(own.tris.data.subarray(0, own.tris.count * 7)));
    // The member flying away changes its own picture, never the host's.
    const hostBefore = Array.from(near.tris.data.subarray(0, near.tris.count * 7));
    const away = members(near.tris, 3, [camAbove('7', 600)]);
    expect(Array.from(away[0].data.subarray(0, away[0].count * 7))).not.toEqual(Array.from(a[0].data.subarray(0, a[0].count * 7)));
    expect(Array.from(near.tris.data.subarray(0, near.tris.count * 7))).toEqual(hostBefore);
  });

  it('keeps each member apart and lets go of members gone', () => {
    const host = hostFrame(camAbove('host', 50), 0);
    const bufs = new Map<string, VertexBuffer>();
    const layer = new HitMarkLayer();
    const v = markView();
    const draw = (eye: [number, number, number], pixelSize: (x: number, y: number, z: number) => number, out: VertexBuffer) => {
      v.eye = eye;
      v.pixelSize = pixelSize;
      layer.build(marks, v, out);
    };
    const two = buildMemberTris([camAbove('1', 20), camAbove('2', 600)], host.tris, 0, draw, bufs);
    expect(two.map((m) => m.id)).toEqual(['1', '2']);
    expect(two[0].data).not.toBe(two[1].data);
    expect(Array.from(two[0].data.subarray(0, two[0].count * 7))).not.toEqual(Array.from(two[1].data.subarray(0, two[1].count * 7)));
    buildMemberTris([camAbove('2', 20)], host.tris, 0, draw, bufs);
    expect([...bufs.keys()]).toEqual(['2']);
  });
});

describe("a video member's scene triangles in the packet", () => {
  it('writes each member with its id and its list as the geometry section writes one', () => {
    const data = new Float32Array(7 * 2).map((_, i) => i + 0.25);
    const w = new PacketWriter();
    w.begin(1);
    writeMemberTris(w, [
      { id: String(2 ** 32 + 7), data, count: 1 },
      { id: '3', data, count: 0 },
    ]);
    const v = w.view();
    const words = new Uint32Array(v.buffer, v.byteOffset, v.byteLength / 4);
    expect(words[4]).toBe(SECTION.memberTris);
    expect(words[5]).toBe(words.length - 6);
    const body = words.subarray(6);
    // Two members; the first (id low, high), one vertex, a plain list (0) of seven floats; the second, none.
    expect(Array.from(body.subarray(0, 5))).toEqual([2, 7, 1, 1, 0]);
    expect(Array.from(new Float32Array(body.buffer, body.byteOffset + 5 * 4, 7))).toEqual(Array.from(data.subarray(0, 7)));
    expect(Array.from(body.subarray(12))).toEqual([3, 0, 0]);
  });
});
