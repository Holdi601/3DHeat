/**
 * Lap tools: a program of its own on this computer that takes a recorded lap and writes a lap file for it, such as the
 * best lap a simulation finds for the same car (docs/race-best-lap.md). The viewer knows only which games' laps it
 * takes; the app's server starts it (native/crates/extractors/src/lap_tool.rs). Without one there is nothing to offer.
 */

import { create } from 'zustand';
import { ask, findManager, type Route } from '../extractors/manager';
import { FRAME_MARK } from '../data/frames';
import { carLabel, disciplineOf, has, type LapTrace } from './lap';

export interface LapTool {
  id: string;
  name: string;
  games: string[];
  /** Takes whole laps of any game too, as the viewer has them (`drawnLaps`). */
  anyGame?: boolean;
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
  if (lap.coach) return undefined;
  const own = (lap.complete || disciplineOf(lap) === 'rally') && files.has(lap) ? tools.find((x) => x.games.includes(lap.game)) : undefined;
  return own ?? (lap.complete && has(lap, 'z') && has(lap, 'throttle') && has(lap, 'brake') ? tools.find((x) => x.anyGame) : undefined);
}

/** Whether the tool has nothing to go by but the loaded laps. */
export const fromLaps = (tool: LapTool, lap: LapTrace) => !tool.games.includes(lap.game) || !files.has(lap);

const HANDED = ['time', 'x', 'y', 'z', 'speed', 'throttle', 'brake', 'gear'];
/** So many laps show a tool what a driver can do; more only take longer. */
const MOST_LAPS = 8;

/** Metres driven, up to where the recording ends. */
function driven({ channels: { x, z } }: LapTrace): number {
  let sum = 0;
  for (let i = 1; i < x.length; i++) sum += Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]) || 0;
  return sum;
}

/** Some games do not name the course: laps of one begin at the same place and are about as long. */
function sameCourse(a: LapTrace, b: LapTrace): boolean {
  if (a.track !== b.track || !has(b, 'z')) return false;
  const apart = Math.hypot(a.channels.x[0] - b.channels.x[0], a.channels.z[0] - b.channels.z[0]);
  return apart < 60 && Math.abs(driven(a) / driven(b) - 1) < 0.05;
}

/**
 * A lap and the quickest others of the same car and course as one `heat3d-session`, the lap first and numbered 1: for a
 * tool that needs nothing of the game but how it was driven. Right way round, as the viewer has them. Not the laps of
 * somebody else by name: the answer says what this driver can do.
 */
export function drawnLaps(lap: LapTrace, all: readonly LapTrace[]): Blob {
  const other = (l: LapTrace) => !!l.car.driver && !!lap.car.driver && l.car.driver !== lap.car.driver;
  const like = all.filter((l) => l !== lap && !other(l) && !l.coach && l.complete && l.game === lap.game && sameCourse(lap, l) && carLabel(l.car) === carLabel(lap.car));
  const laps = [lap, ...like.sort((a, b) => a.seconds - b.seconds).slice(0, MOST_LAPS - 1)];
  const round = (v: number) => (Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null);
  const doc = {
    format: 'heat3d-session', version: 1, game: lap.game, track: lap.track, frame: FRAME_MARK, car: { name: lap.car.name },
    laps: laps.map((l, k) => ({
      lap: { number: k + 1, seconds: l.seconds, complete: true },
      channels: Object.fromEntries(HANDED.filter((c) => has(l, c)).map((c) => [c, Array.from(l.channels[c], round)])),
    })),
  };
  return new Blob([JSON.stringify(doc)], { type: 'application/json' });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Runs the tool on a lap, `all` the loaded ones; its result, or null when it was cancelled or failed (`job` says why). */
export async function runLapTool(tool: LapTool, lap: LapTrace, all: readonly LapTrace[] = [], pause = 700): Promise<string | null> {
  const { route } = useLapTools.getState();
  const own = fromLaps(tool, lap) ? undefined : files.get(lap);
  const file = own ?? (tool.anyGame ? drawnLaps(lap, all) : undefined);
  const number = own ? lap.number : 1;
  if (!route || !file) return null;
  const fail = (code: string, text: string) => {
    useLapTools.setState({ job: { tool: tool.id, state: 'failed', progress: 0, step: '', error: { code, text } } });
    return null;
  };
  useLapTools.setState({ job: { tool: tool.id, state: 'running', progress: 0, step: '' } });
  try {
    const at = `${route.base}/lap-tool`;
    const started = await fetch(`${at}/start/${encodeURIComponent(tool.id)}${number === undefined ? '' : `?lap=${number}`}`, { method: 'POST', headers: route.headers, body: file });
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
