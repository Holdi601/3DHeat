/**
 * When the GPU places the units (`Engine.placesOnGpu`): how many it takes, and the switch that puts
 * any dataset on one path or the other. Apart from the engine so that the figure overlay's build
 * (`match/overlayBuild.ts`) can tell which path its rows are for without loading the engine.
 */

/** From this many tracked things the GPU places the units (where it can). */
export const GPU_TRACKS_FROM = 3000;
/**
 * The same for a figure overlay (many matches played over each other): from this many figures. On the CPU path
 * the page's work grows with the figures (trails, motion, instances: 6.6 ms a frame at 1,000, 12.1 ms at 2,000 in
 * the app, capacity benchmark 2026-12-13); placed by the GPU it is about 1 ms whatever their number, labels and all
 * (`AllTracks`).
 */
export const GPU_TRACKS_FROM_OVERLAY = 1000;

let gpuTracksUrl: boolean | null | undefined;
/**
 * ?gputracks puts any dataset on the GPU path, ?gputracks=0 none: for comparing the two. In the app (no URL of
 * its own) the probes set `globalThis.__heat3dGpuTracks` (true / false) instead.
 */
export function gpuTracksForced(): boolean | null {
  const g = (globalThis as { __heat3dGpuTracks?: boolean }).__heat3dGpuTracks;
  if (typeof g === 'boolean') return g;
  if (gpuTracksUrl !== undefined) return gpuTracksUrl;
  if (typeof location === 'undefined') return null;
  const v = new URLSearchParams(location.search).get('gputracks');
  return (gpuTracksUrl = v === null ? null : v !== '0');
}
