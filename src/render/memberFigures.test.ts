import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FigureReplay, type FigureReplayOptions } from '../figures/replay';
import { CUBE_STRIDE } from '../data/tracks';
import type { Dataset } from '../state/types';
import type { MemberCamera } from './types';
import { buildMemberFigures, figureBuildSig, memberCamerasSig, memberEye, memberOptions, memberPixelSize } from './memberFigures';
import { snapshotMembers } from './native/nativeRenderer';
import { PacketWriter, SECTION, writeMemberFigures } from './native/framePacket';

// FB12-S1/S2: members watching as video saw every unit's build and least size as the HOST's camera had them.

const at = (x: number, y: number, z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x, -y, -z, 1];
const cam = (id: string, eye: [number, number, number]): MemberCamera => ({ id, view: at(...eye), fov: 60, ortho: false, orthoHeight: 0, width: 1280, height: 720 });

const dataset = (): Dataset =>
  ({
    attrs: [
      { name: 'Name', kind: 'category', data: new Uint32Array([0, 1]), min: 0, max: 1, categories: ['F-16C', 'T-90A'] },
      { name: 'Type', kind: 'category', data: new Uint32Array([0, 1]), min: 0, max: 1, categories: ['Air+FixedWing', 'Ground+Tank'] },
    ],
    yaw: new Float32Array(2),
    personId: new Uint32Array([0, 1]),
  }) as unknown as Dataset;
const cubes = new Float32Array(2 * CUBE_STRIDE);
cubes.set([0, 0, 0, 0.2, 0.5, 0.9, 0, 0], 0);
cubes.set([30, 0, 0, 0.9, 0.3, 0.2, 0, 0], CUBE_STRIDE);
const rows = new Int32Array([0, 1]);

const scales = (batches: { data: Float32Array; count: number }[]) => batches.flatMap((b) => Array.from({ length: b.count }, (_, i) => b.data[i * 16 + 3]));
const meshes = (batches: { mesh: { id: number }; count: number }[]) => batches.filter((b) => b.count > 0).map((b) => b.mesh.id).sort();

describe("a video member's figures", () => {
  it('finds the camera from its view', () => {
    expect(memberEye(at(3, 2, 40))).toEqual([3, 2, 40]);
    const ps = memberPixelSize(cam('1', [0, 0, 720]));
    // 720 px tall at 60°: the focal length is 360 / tan 30°.
    expect(ps(0, 0, 0)).toBeCloseTo(720 / (360 / Math.tan(Math.PI / 6)), 6);
    expect(memberPixelSize({ ...cam('1', [0, 0, 0]), ortho: true, orthoHeight: 144 })(5, 5, 5)).toBeCloseTo(0.2, 9);
  });

  it("sizes and details each unit by the member's camera, not the host's", () => {
    const fr = new FigureReplay();
    const d = dataset();
    // The host far off (units grown to their least on-screen size, their coarse builds); the member close by.
    const hostPs = memberPixelSize(cam('host', [0, 0, 20000]));
    const o: FigureReplayOptions = { scale: 1, unknown: 'box', minPixels: 36, pixelSize: hostPs, fullPx: 40 };
    const members = buildMemberFigures(fr, [cam('7', [0, 2, 25])], d, cubes, 2, rows, o);
    fr.build(d, cubes, 2, rows, o);
    const host = fr.batches.list;
    expect(members).toHaveLength(1);
    expect(members[0].id).toBe('7');
    // Up close: true size. Far off: grown well past it to stay 36 px long.
    for (const s of scales(members[0].batches)) expect(s).toBe(1);
    for (const s of scales(host)) expect(s).toBeGreaterThan(5);
    // Their builds: the full ones for the member, coarser ones for the host.
    expect(meshes(members[0].batches)).not.toEqual(meshes(host));
  });

  it("keeps each camera's held builds apart, and the host's outputs last", () => {
    const fr = new FigureReplay();
    const d = dataset();
    const near: FigureReplayOptions = { scale: 1, unknown: 'box', minPixels: 36, pixelSize: memberPixelSize(cam('h', [0, 2, 25])), fullPx: 40 };
    fr.build(d, cubes, 2, rows, near);
    const hostNear = meshes(fr.batches.list);
    // A member far off between the host's frames: the host's units stay in their full builds.
    buildMemberFigures(fr, [cam('9', [0, 0, 20000])], d, cubes, 2, rows, near);
    fr.build(d, cubes, 2, rows, near);
    expect(meshes(fr.batches.list)).toEqual(hostNear);
    // The same member close by: full builds at once (not held coarse from its far frame by the host's holds).
    const again = buildMemberFigures(fr, [cam('9', [0, 2, 25])], d, cubes, 2, rows, near);
    expect(meshes(again[0].batches)).toEqual(hostNear);
  });

  it('reads the cameras from the viewport, each checked', () => {
    const ok = { id: '18446744073709551615', view: at(1, 2, 3), fov: 50, ortho: false, oh: 0, w: 640, h: 360 };
    expect(snapshotMembers({ members: [ok] })).toEqual([{ id: ok.id, view: ok.view, fov: 50, ortho: false, orthoHeight: 0, width: 640, height: 360 }]);
    expect(snapshotMembers({ members: [{ ...ok, id: 5 }, { ...ok, view: [1] }, { ...ok, w: 0 }, null, 'x'] })).toEqual([]);
    expect(snapshotMembers({})).toEqual([]);
    expect(memberCamerasSig([])).toBe('');
    expect(memberCamerasSig([cam('1', [0, 0, 1])])).not.toBe(memberCamerasSig([cam('1', [0, 0, 2])]));
  });

  it('packs them as the viewport reads them (`packet.rs` SECTION_MEMBER_FIGURES)', () => {
    const fr = new FigureReplay();
    const d = dataset();
    const o: FigureReplayOptions = { scale: 1, unknown: 'box', minPixels: 36, pixelSize: memberPixelSize(cam('h', [0, 2, 25])) };
    const [m] = buildMemberFigures(fr, [cam(String(2 ** 32 + 7), [0, 2, 25])], d, cubes, 2, rows, o);
    const w = new PacketWriter();
    w.begin(1);
    writeMemberFigures(w, [m], null, () => true);
    const v = w.view();
    const words = new Uint32Array(v.buffer, v.byteOffset, v.byteLength / 4);
    // The header, then the one section.
    expect(words[3]).toBe(1);
    expect(words[4]).toBe(SECTION.memberFigures);
    expect(words[5]).toBe(words.length - 6);
    const body = words.subarray(6);
    expect(Array.from(body.subarray(0, 4))).toEqual([1, 7, 1, m.batches.length]);
    expect(body[4]).toBe(m.batches[0].mesh.id);
    expect(body[5]).toBe(m.batches[0].count);
  });
});

// User test 2026-12-12: the detail distance is each member's own, on video too (sent with its camera).
describe("a video member's detail distance", () => {
  it("builds each member's figures with its own distance against the host's", () => {
    const o: FigureReplayOptions = { scale: 1, unknown: 'box', fullPx: 30, finePx: 60 };
    // The host at 2, its governor holding 30 px; a member at 4 wants them twice as far: 15 px.
    const far = memberOptions(o, { ...cam('7', [0, 0, 10]), detail: 4 }, 2);
    expect([far.fullPx, far.finePx]).toEqual([15, 30]);
    // A member at 1: half as far.
    expect(memberOptions(o, { ...cam('7', [0, 0, 10]), detail: 1 }, 2).fullPx).toBe(60);
    // An older page (no distance): the host's thresholds; the finest switched off stays off.
    expect(memberOptions(o, cam('7', [0, 0, 10]), 2).fullPx).toBe(30);
    expect(memberOptions({ ...o, finePx: Infinity }, { ...cam('7', [0, 0, 10]), detail: 4 }, 2).finePx).toBe(Infinity);
  });

  it('decides the build by the member distance: the same unit full for one member, coarse for another', () => {
    const fr = new FigureReplay();
    const d = dataset();
    // Both members at the same place, far enough that the units are 15-25 px long.
    const eye: [number, number, number] = [0, 0, 400];
    const o: FigureReplayOptions = { scale: 1, unknown: 'box', minPixels: 0, pixelSize: memberPixelSize(cam('host', [0, 0, 20000])), fullPx: 40, finePx: 80 };
    const [near, far] = buildMemberFigures(fr, [{ ...cam('1', eye), detail: 0.5 }, { ...cam('2', eye), detail: 4 }], d, cubes, 2, rows, o, 1);
    expect(meshes(near.batches)).not.toEqual(meshes(far.batches));
    // A new distance is a new camera set: built again.
    expect(memberCamerasSig([{ ...cam('1', eye), detail: 1 }])).not.toBe(memberCamerasSig([{ ...cam('1', eye), detail: 2 }]));
  });

  it('reads it from the viewport, and ignores nonsense', () => {
    const base = { id: '9', view: at(0, 0, 0), fov: 60, ortho: false, oh: 0, w: 640, h: 360 };
    expect(snapshotMembers({ members: [{ ...base, detail: 3 }] })[0].detail).toBe(3);
    expect(snapshotMembers({ members: [{ ...base, detail: 0 }] })[0].detail).toBeUndefined();
    expect(snapshotMembers({ members: [{ ...base, detail: 'x' }] })[0].detail).toBeUndefined();
  });
});

describe('a new figure detail distance while paused', () => {
  const team = { figures: true, figureScale: 1, figurePixels: 36, modelDetail: 'high', symbolPx: 28, farMode: 'figure' };
  it('changes what the figures were built with', () => {
    expect(figureBuildSig(team, 2)).toBe(figureBuildSig({ ...team }, 2));
    expect(figureBuildSig(team, 4)).not.toBe(figureBuildSig(team, 0.5));
    expect(figureBuildSig({ ...team, figurePixels: 0 }, 2)).not.toBe(figureBuildSig(team, 2));
    expect(figureBuildSig({ ...team, modelDetail: 'auto' }, 2)).not.toBe(figureBuildSig(team, 2));
  });
  it('builds the figures again in the engine (not only the last picture laid on again)', () => {
    // Paused with the camera still the frame was composite-only: 0.5x and 4x drew the same builds (smoke-session-camera).
    const engine = readFileSync(join(__dirname, 'engine.ts'), 'utf8');
    expect(engine).toMatch(/figureBuildSig\(s\.team, useDetailDistance\.getState\(\)\.distance\)/);
    expect(engine).toMatch(/figureSig !== this\.figureSig\) compositeOnly = false/);
  });
});
