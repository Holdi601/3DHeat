/**
 * `window.__heat3dSoak`: what the soak run (`tools/soak-app.mjs`) drives and reads, in the app, the dev server and
 * a page opened with `?soak`. It only calls what the UI calls (levels of the levels folder, the mode, the
 * timeline, the test hook for a lost GPU device) and reads the page's health since the last read: frames, the
 * longest gaps between them, long tasks, errors and unhandled rejections.
 */
import { useStore } from '../state/store';
import type { ViewMode } from '../state/types';
import type { Scope } from '../state/replayStore';

interface Health {
  frames: number;
  /** The first 20,000 gaps (for the quantiles); the longest and the long ones over all of them. */
  gaps: number[];
  maxGap: number;
  longGaps: number;
  longTasks: number;
  longestTask: number;
  errors: string[];
}

const fresh = (): Health => ({ frames: 0, gaps: [], maxGap: 0, longGaps: 0, longTasks: 0, longestTask: 0, errors: [] });

export function installSoakHook(): void {
  const g = globalThis as unknown as { __heat3dSoak?: unknown; __3dheat_engine?: SoakEngine };
  if (g.__heat3dSoak) return;
  let h = fresh();
  let last = performance.now();
  const beat = (now: number) => {
    h.frames++;
    const gap = now - last;
    if (h.gaps.length < 20_000) h.gaps.push(gap);
    if (gap > h.maxGap) h.maxGap = gap;
    if (gap >= 1000) h.longGaps++;
    last = now;
    requestAnimationFrame(beat);
  };
  requestAnimationFrame(beat);
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        h.longTasks++;
        h.longestTask = Math.max(h.longestTask, e.duration);
      }
    }).observe({ type: 'longtask', buffered: false });
  } catch {
    /* no long-task timing in this engine */
  }
  const note = (m: string) => h.errors.length < 20 && h.errors.push(m.slice(0, 300));
  addEventListener('error', (e) => note(`error: ${e.message}`));
  addEventListener('unhandledrejection', (e) => note(`rejection: ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`));

  const engine = () => g.__3dheat_engine;
  g.__heat3dSoak = {
    /** The page's health since the last call (and starts counting again). */
    health() {
      const x = h;
      h = fresh();
      const gaps = x.gaps.sort((a, b) => a - b);
      const q = (p: number) => (gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] : 0);
      const s = useStore.getState();
      const e = engine();
      const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
      return {
        frames: x.frames,
        p50: q(0.5),
        p99: q(0.99),
        maxGap: x.maxGap,
        longGaps: x.longGaps,
        longTasks: x.longTasks,
        longestTask: x.longestTask,
        errors: x.errors,
        engineFrames: e?.frameWork.n ?? 0,
        backend: e?.live.backend ?? null,
        rows: s.dataset?.count ?? 0,
        level: s.level ? (s.level.name ?? s.level.kind) : null,
        mode: s.mode,
        load: { active: s.load.active, error: s.load.error, label: s.load.label },
        heapMB: mem ? Math.round(mem.usedJSHeapSize / 2 ** 20) : null,
      };
    },
    /** What is loaded and whether a load runs (counts nothing). */
    state() {
      const s = useStore.getState();
      return { rows: s.dataset?.count ?? 0, loading: s.load.active, error: s.load.error, level: s.level ? (s.level.name ?? s.level.kind) : null };
    },
    async levels(): Promise<string[]> {
      const { catalogItems } = await import('../ui/panels/autoLevel');
      return (await catalogItems()).filter((i) => i.kind === 'level').map((i) => i.path);
    },
    async openLevel(path: string): Promise<boolean> {
      const al = await import('../ui/panels/autoLevel');
      const item = (await al.catalogItems()).find((i) => i.path === path);
      if (!item) return false;
      await al.loadCatalogLevel(item, true);
      return true;
    },
    setMode(m: ViewMode) {
      useStore.getState().setMode(m);
    },
    /** The playhead at `f` (0..1) of the data's time. */
    seek(f: number) {
      const s = useStore.getState();
      const r = s.dataset?.timeRange;
      if (r) s.seek(r[0] + (r[1] - r[0]) * f);
    },
    play(on: boolean) {
      useStore.getState().setPlaying(on);
    },
    /** Who the replay's aim and shells are drawn for (`render/salvoLines.ts`): frame times with all of them. */
    async salvos(scope: Scope): Promise<void> {
      const { useReplayStore } = await import('../state/replayStore');
      useReplayStore.getState().setAids({ salvos: scope });
    },
    /** The whole data in view, as the view's own "frame all". */
    frameAll() {
      engine()?.frameDataset(false);
    },
    loseDevice(kind: 'device' | 'panic' = 'device'): boolean {
      return engine()?.simulateDeviceLoss(kind) ?? false;
    },
  };
}

interface SoakEngine {
  frameWork: { n: number };
  live: { backend: string };
  simulateDeviceLoss(kind?: 'device' | 'panic'): boolean;
  frameDataset(keepOrientation?: boolean): void;
}
