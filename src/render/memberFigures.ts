/**
 * The figures as each session member watching as video sees them (FB12-S1, S2): the native
 * viewport draws a member's own view from the host's last frame (`member_view.rs`), and with the
 * host's figures in it every unit took its build and its on-screen floor (`figurePixels`) from
 * the HOST's camera - the unit the host looked at was the only detailed one, and units grew in
 * the member's picture as the host flew away. Here the CPU placing (`figures/replay.ts`) runs
 * once more for each member's camera, its builds held apart (`FigureReplay.forCamera`), and the
 * results go with the frame (`FrameParams.memberFigures`) for the viewport to draw in that
 * member's picture. The GPU tracks need none of this: the viewport sets the member's camera in
 * their uniform (`member_view.rs`).
 */

import type { FigureBatch } from '../figures/instances';
import type { FigureReplay, FigureReplayOptions } from '../figures/replay';
import type { Dataset } from '../state/types';
import type { MemberCamera, MemberFigures } from './types';
import { clampDistance } from '../figures/detail';

/** Where a member's camera is (world), from its view (world to camera, column-major): -Rᵀt. */
export function memberEye(view: ArrayLike<number>): [number, number, number] {
  const t = [view[12], view[13], view[14]];
  const at = (i: number) => -(view[i * 4] * t[0] + view[i * 4 + 1] * t[1] + view[i * 4 + 2] * t[2]);
  return [at(0), at(1), at(2)];
}

/** Data units a pixel covers at a point in a member's picture, as the engine's `pixelSize` for its own camera. */
export function memberPixelSize(cam: MemberCamera): (x: number, y: number, z: number) => number {
  const h = Math.max(1, cam.height);
  if (cam.ortho) {
    const ortho = Math.max(1e-9, cam.orthoHeight) / h;
    return () => ortho;
  }
  const focal = h / (2 * Math.tan((Math.max(1, Math.min(179, cam.fov)) * Math.PI) / 360));
  const eye = memberEye(cam.view);
  return (x, y, z) => Math.hypot(x - eye[0], y - eye[1], z - eye[2]) / focal;
}

/**
 * What this view's figures are built with besides the camera and the playhead: the "Figure detail distance" and the
 * figure settings. A change builds them again. Paused with the camera still, the engine only lays the last picture on
 * again (`compositeOnly`), and a new detail distance changed no figure until the camera moved (2026-12-13).
 */
export function figureBuildSig(
  team: { figures: boolean; figureScale: number; figurePixels: number; modelDetail: string; symbolPx?: number; farMode?: string },
  distance: number,
): string {
  return `${team.figures ? 1 : 0}:${team.figureScale}:${team.figurePixels}:${team.modelDetail}:${team.symbolPx ?? ''}:${team.farMode ?? ''}:${distance}`;
}

/** What tells one set of member cameras from another: a change means their figures are built again. */
export function memberCamerasSig(cams: readonly MemberCamera[] | undefined): string {
  if (!cams || !cams.length) return '';
  return cams.map((c) => `${c.id}:${c.view.join(',')}:${c.fov}:${c.ortho ? c.orthoHeight : 0}:${c.width}x${c.height}:${c.detail ?? 0}`).join('|');
}

function copyBatch(b: FigureBatch): FigureBatch {
  return { mesh: b.mesh, data: b.data.slice(0, b.count * 16), count: b.count, ...(b.skin ? { skin: b.skin } : {}), ...(b.verts !== undefined ? { first: b.first ?? 0, verts: b.verts } : {}) };
}

/**
 * This view's figure options for a member's camera: its own `pixelSize`, and its own "Figure detail distance"
 * (`cam.detail`, sent with its camera; none: this view's) - the thresholds this view's governors hold scaled by how
 * much further (or nearer) that member wants the detailed models than this view (`hostDistance`).
 */
export function memberOptions(o: FigureReplayOptions, cam: MemberCamera, hostDistance: number): FigureReplayOptions {
  const k = cam.detail && cam.detail > 0 && hostDistance > 0 ? hostDistance / clampDistance(cam.detail) : 1;
  return {
    ...o,
    pixelSize: memberPixelSize(cam),
    ...(o.fullPx !== undefined ? { fullPx: o.fullPx * k } : {}),
    ...(o.finePx !== undefined && Number.isFinite(o.finePx) ? { finePx: o.finePx * k } : {}),
  };
}

/**
 * The figures of `cubes` as each of `cams` sees them, by `fr` (whose own build for this view runs
 * after: what it leaves is this view's). `o`: the options of this view's build; each member's
 * takes its own `pixelSize` and detail distance (`memberOptions`).
 */
export function buildMemberFigures(
  fr: FigureReplay,
  cams: readonly MemberCamera[],
  d: Dataset,
  cubes: Float32Array,
  count: number,
  rows: Int32Array,
  o: FigureReplayOptions,
  hostDistance = 0,
): MemberFigures[] {
  const out: MemberFigures[] = [];
  const keep = new Set<string>();
  for (const cam of cams) {
    keep.add(cam.id);
    out.push(
      fr.forCamera(cam.id, () => {
        fr.build(d, cubes, count, rows, memberOptions(o, cam, hostDistance));
        return {
          id: cam.id,
          batches: fr.batches.list.filter((b) => b.count > 0).map(copyBatch),
          glyphs: fr.glyphs.count > 0 ? { data: fr.glyphs.data.slice(0, fr.glyphs.count * 16), count: fr.glyphs.count } : null,
          cubes: fr.restCount > 0 ? fr.rest.slice(0, fr.restCount * 8) : null,
          cubeCount: fr.restCount,
          drawnScale: new Map(fr.drawnScale),
        };
      }),
    );
  }
  fr.keepCameras(keep);
  return out;
}
