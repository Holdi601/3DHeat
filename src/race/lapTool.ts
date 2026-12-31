/**
 * Lap tools: a program of its own on this computer that takes a recorded lap and writes a lap file for it, such as the
 * best lap a simulation finds for the same car (docs/race-best-lap.md). The viewer knows only which games' laps it
 * takes; the app's server starts it (native/crates/extractors/src/lap_tool.rs). Without one there is nothing to offer.
 */

import { create } from 'zustand';
import { ask, findManager, type Route } from '../extractors/manager';
import { disciplineOf, type LapTrace } from './lap';

export interface LapTool {
  id: string;
  name: string;
  games: string[];
}

export interface LapToolJob {
  tool: string;
  state: 'running' | 'done' | 'failed' | 'cancelled';
  /** 0..1. */
  progress: number;
  step: string;
  error?: { code: string; text: string };
}

interface LapTools {
  tools: LapTool[];
  route: Route | null;
  job: LapToolJob | null;
}

export const useLapTools = create<LapTools>(() => ({ tools: [], route: null, job: null }));

function read(v: unknown): Pick<LapTools, 'tools' | 'job'> | null {
  const s = v as { tools?: unknown; job?: LapToolJob | null } | null;
  return s && Array.isArray(s.tools) ? { tools: s.tools as LapTool[], job: s.job ?? null } : null;
}

let looked: Promise<void> | null = null;

/** Looks once for the tools of this computer; none in a plain browser. */
export function lookForLapTools(): Promise<void> {
  return (looked ??= (async () => {
    const m = await findManager().catch(() => null);
    const s = m && read(await ask(m.route, 'GET', '/lap-tool').catch(() => null));
    if (m && s) useLapTools.setState({ route: m.route, tools: s.tools, job: s.job?.state === 'running' ? s.job : null });
  })());
}

/** The files laps were read from, to hand one on whole: a lap in memory holds only what the viewer draws. */
const files = new WeakMap<LapTrace, Blob>();
export const keepFile = (lap: LapTrace, file: Blob) => void files.set(lap, file);
export const fileOf = (lap: LapTrace) => files.get(lap);

/** The tool that takes this lap: whole, recorded, with its file at hand. A rally run has no line to come back to and is never marked whole: the tool sees whether it got to the finish. */
export function toolFor(lap: LapTrace, tools: readonly LapTool[]): LapTool | undefined {
  return (lap.complete || disciplineOf(lap) === 'rally') && !lap.coach && files.has(lap) ? tools.find((x) => x.games.includes(lap.game)) : undefined;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs the tool on a lap; its result, or null when it was cancelled or failed (`job` says why). */
export async function runLapTool(tool: LapTool, lap: LapTrace, pause = 700): Promise<string | null> {
  const { route } = useLapTools.getState();
  const file = files.get(lap);
  if (!route || !file) return null;
  const fail = (code: string, text: string) => {
    useLapTools.setState({ job: { tool: tool.id, state: 'failed', progress: 0, step: '', error: { code, text } } });
    return null;
  };
  useLapTools.setState({ job: { tool: tool.id, state: 'running', progress: 0, step: '' } });
  try {
    const at = `${route.base}/lap-tool`;
    const started = await fetch(`${at}/start/${encodeURIComponent(tool.id)}${lap.number === undefined ? '' : `?lap=${lap.number}`}`, { method: 'POST', headers: route.headers, body: file });
    if (!started.ok) return fail('notStarted', ((await started.json().catch(() => null)) as { error?: string } | null)?.error ?? `${started.status}`);
    for (let lost = 0; ; ) {
      await wait(pause);
      const s = read(await ask(route, 'GET', '/lap-tool').catch(() => null));
      if (!s?.job) {
        // A busy computer answers late; one that is gone does not answer at all.
        if (++lost > 20) return fail('broke', '');
        continue;
      }
      lost = 0;
      if (s.job.state === 'running') {
        useLapTools.setState({ job: s.job });
        continue;
      }
      if (s.job.state !== 'done') {
        useLapTools.setState({ job: s.job });
        return null;
      }
      const r = await fetch(`${at}/result`, { headers: route.headers, cache: 'no-store' });
      if (!r.ok) return fail('broke', '');
      const text = await r.text();
      useLapTools.setState({ job: s.job });
      return text;
    }
  } catch (e) {
    return fail('broke', e instanceof Error ? e.message : String(e));
  }
}

export async function cancelLapTool(): Promise<void> {
  const { route } = useLapTools.getState();
  if (route) await ask(route, 'POST', '/lap-tool/cancel').catch(() => null);
}
