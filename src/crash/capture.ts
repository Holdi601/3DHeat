/**
 * The page's eyes for crash, error and freeze reports (FB12-R3): every error and problem, each as a report of its
 * kind (`report.ts`), kept on this machine and sent while sending is on (`reports.ts`).
 *
 * - JavaScript errors and unhandled rejections (out-of-memory and failed allocations as `memory`);
 * - failures the user was shown: a toast that says something went wrong, a load or a match that did not read (`load`);
 * - the renderer handing over (a GPU device lost, the native viewport stalled or lost) and WebGPU's uncaptured
 *   errors (a shader or pipeline that failed) as `gpu`;
 * - the session dropping, ending with an error, or the server refusing a message (`session`);
 * - and around them, the trail (`trail.ts`): the last UI actions and console lines.
 *
 * The app reports what the page cannot (`crash.rs`): panics, the page's process ending, the page not answering.
 * Within a page load the same problem is reported once, and at most `PER_LOAD` reports are made.
 */

import { noteRefusal } from '../data/pageRoom';
import { openReports, startReports } from '../reports/store';
import { describeError, fingerprintSource, scrubReport, type CrashReport, type ReportKind, type Severity } from './report';
import { addNameSource, noteAction, noteLog, namesToRedact, noteNames, recentActions, recentLog } from './trail';
import { attachFullLog, keepReport, sendPending, startAppSending } from './reports';
import { startFreezeWatch } from './freezeWatch';
import { useStore } from '../state/store';
import { useMatchStore } from '../state/matchStore';
import { INFO_NOTICES, useSessionStore } from '../session/store';
import { useRaceStore } from '../state/raceStore';
import { featureOf } from '../usage/features';
import { loadedData } from '../session/dataRefs';
import { watchBadToasts } from '../ui/shell/kit';

declare const __HEAT3D_VERSION__: string | undefined;

const PER_LOAD = 25;
const started = typeof performance !== 'undefined' ? performance.now() : 0;
const madeThisLoad = new Set<string>();
let made = 0;

/** The version reports name: the package's and the build's commit. */
export function appVersion(): string {
  try {
    return typeof __HEAT3D_VERSION__ === 'string' && __HEAT3D_VERSION__ ? __HEAT3D_VERSION__ : '0.0.0-dev';
  } catch {
    return '0.0.0-dev';
  }
}

const inApp = () => typeof globalThis !== 'undefined' && '__TAURI_INTERNALS__' in globalThis;

/** The system, as far as the page can tell (filled once, asynchronously). */
const system: { os?: string; browser?: string } = {};
async function readSystem(): Promise<void> {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string; brands?: Array<{ brand: string; version: string }>; getHighEntropyValues?(k: string[]): Promise<Record<string, string>> } };
  const ua = nav.userAgentData;
  try {
    if (ua?.getHighEntropyValues) {
      const v = await ua.getHighEntropyValues(['platformVersion', 'architecture', 'fullVersionList']);
      const major = Number((v.platformVersion ?? '').split('.')[0]);
      const os = ua.platform === 'Windows' && major > 0 ? (major >= 13 ? 'Windows 11' : 'Windows 10') : (ua.platform ?? '');
      system.os = `${os} ${v.platformVersion ?? ''} ${v.architecture ?? ''}`.trim();
    }
    const brand = ua?.brands?.find((b) => !/not.?a.?brand/i.test(b.brand) && b.brand !== 'Chromium') ?? ua?.brands?.find((b) => b.brand === 'Chromium');
    system.browser = brand ? `${brand.brand} ${brand.version}` : navigator.userAgent.replace(/\(.*?\)/g, '').trim().slice(0, 200);
  } catch {
    system.browser = navigator.userAgent.slice(0, 200);
  }
  if (!system.os) system.os = /Windows/.test(navigator.userAgent) ? 'Windows' : /Mac/.test(navigator.userAgent) ? 'macOS' : /Linux/.test(navigator.userAgent) ? 'Linux' : '';
}

/** The engine's GPU and renderer, when the page has one. */
let engineInfo: () => { gpu?: string; renderer?: string } = () => ({});
export function setCrashEngine(info: () => { gpu?: string; renderer?: string }): void {
  engineInfo = info;
}

function memoryMB(): number | undefined {
  const m = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory;
  return m?.usedJSHeapSize ? Math.round(m.usedJSHeapSize / 1048576) : undefined;
}

/** What a report written by hand says of the PC and 3DHeat (`reports/store.ts`): the same as every report. */
export function reportFacts(): Omit<CrashReport, 'kind' | 'exception'> {
  return {
    schema: 1,
    appVersion: appVersion(),
    platform: inApp() ? 'app' : 'browser',
    ...system,
    ...engineInfo(),
    language: (navigator.language || '').slice(0, 20),
    created: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    uptimeS: Math.round((performance.now() - started) / 1000),
    memoryMB: memoryMB(),
    session: sessionRole(),
  };
}

/** Whether an error is the browser running out of memory (an allocation refused). */
export function isMemoryError(e: CrashReport['exception']): boolean {
  return /out of memory|allocation failed|array buffer allocation|invalid array length|invalid typed array length|cannot allocate|insufficient memory/i.test(`${e.type} ${e.message ?? ''}`);
}

/** Noise that says nothing about 3DHeat (the browser's own warnings, extensions' scripts). */
export function isNoise(e: CrashReport['exception']): boolean {
  return /ResizeObserver loop|^Script error\.?$|chrome-extension:|moz-extension:/i.test(`${e.message ?? ''} ${(e.frames ?? []).join(' ')}`);
}

/**
 * Makes a report of what happened, keeps it and sends it (when sending is on). Returns its id, or null when it was
 * not made (the same problem already reported in this page load, too many, noise).
 */
export async function reportProblem(kind: ReportKind, severity: Severity, context: string, error: unknown): Promise<string | null> {
  const exception = describeError(error);
  if (isNoise(exception)) return null;
  const k: ReportKind = kind === 'error' && isMemoryError(exception) ? 'memory' : kind;
  const report: CrashReport = {
    ...reportFacts(),
    kind: k,
    severity,
    context,
    exception,
    actions: recentActions(),
  };
  const source = fingerprintSource(report);
  if (madeThisLoad.has(source) || made >= PER_LOAD) return null;
  madeThisLoad.add(source);
  made++;
  const lines = recentLog();
  const log = lines.join('\n');
  report.log = log.length > 12_000 ? log.slice(-12_000) : log;
  const id = await keepReport(report);
  if (id && log.length > 12_000) attachFullLog(id, log);
  if (id) void sendPending();
  return id;
}

function sessionRole(): string | undefined {
  const s = useSessionStore.getState();
  if (s.state === 'off') return undefined;
  return s.role === 'host' ? 'host' : 'member';
}

/** For tests: forget what this page load reported. */
export function resetCapture(): void {
  madeThisLoad.clear();
  made = 0;
}

/** A session's drop as a problem: a connection lost, or one this viewer closed itself because what it held was not the host's. */
export function dropProblem(drop: { own: boolean; why: string } | null): [string, { name: string; message: string }] {
  return drop?.own
    ? ['what is shared was not the same as the host has; read afresh', { name: 'SessionResync', message: drop.why }]
    : ['the session connection dropped (reconnecting)', { name: 'SessionDropped', message: drop?.why ?? 'no reason known' }];
}

/** A failure's words without the names of the user's files (a file that did not load is not among the loaded names): only their kind stays. */
export function withoutFiles(text: string): string {
  return text.replace(/[^\s"'<>:()/\\]+\.(json|geojson|csv|tsv|parquet|3dheat|zip|gz|zst|dem|vdem|rofl|rep|rec|replay|wrpl|acmi|trk|wowsreplay|wotreplay|bf\w+|glb|gltf|ocap|miz|xml|txt|log|bin|db|sqlite)\b/gi, '<file>.$1');
}

let installed = false;

/** Installs every handler once (App); sends what earlier runs left. */
export function installCrashCapture(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  void readSystem();

  window.addEventListener('error', (e) => {
    const err = e.error ?? { name: 'Error', message: e.message, stack: e.filename ? `at ${e.filename}:${e.lineno}:${e.colno}` : '' };
    noteLog('error', String(e.message ?? ''));
    noteRefusal(String(e.message ?? ''));
    void reportProblem('error', 'error', 'an uncaught error', err);
  });
  window.addEventListener('unhandledrejection', (e) => {
    noteLog('error', `unhandled rejection: ${String((e.reason as Error)?.message ?? e.reason)}`);
    noteRefusal(String((e.reason as Error)?.message ?? e.reason));
    void reportProblem('error', 'error', 'an unhandled rejection', e.reason);
  });

  // The console's warnings and errors into the log (as they are; a report scrubs them).
  for (const level of ['error', 'warn'] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      try {
        const line = args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : safeJson(a))).join(' ');
        noteLog(level, line);
        noteRefusal(line);
      } catch {
        // A value that does not print: left out.
      }
      original(...args);
    };
  }

  // The trail: what was clicked (feature ids only), the workspace and mode.
  window.addEventListener(
    'pointerdown',
    (e) => {
      const id = featureOf(e.target as Element | null);
      if (id) noteAction('click', id);
    },
    { capture: true, passive: true },
  );
  useRaceStore.subscribe((s, p) => {
    if (s.tab !== p.tab) noteAction('workspace', String(s.tab));
  });
  useStore.subscribe((s, p) => {
    if (s.mode !== p.mode) noteAction('mode', String(s.mode));
    if (s.dataset !== p.dataset) noteAction('data', s.dataset ? `${s.dataset.count} rows` : 'none');
    // A load the user was told failed.
    if (s.load.error && s.load.error !== p.load.error) void reportProblem('load', 'warning', 'a load failed (the Source panel said so)', { name: 'LoadError', message: withoutFiles(s.load.error) });
  });
  useMatchStore.subscribe((s, p) => {
    if (s.error && s.error !== p.error) void reportProblem('load', 'warning', 'match documents did not read', { name: 'MatchError', message: withoutFiles(s.error) });
  });
  useSessionStore.subscribe((s, p) => {
    if (s.state !== p.state) noteAction('session', s.state);
    // A drop on purpose (what is shared is read afresh) is none.
    if (s.state === 'reconnecting' && p.state === 'joined' && !(s.drop?.own && !s.drop.why)) void reportProblem('session', 'warning', ...dropProblem(s.drop));
    if (s.state === 'closed' && s.error && s.error !== p.error && /^(protocol|refused|replaced)$/.test(s.error)) void reportProblem('session', 'error', 'the session closed with an error', { name: 'SessionClosed', message: s.error });
    if (s.notice && s.notice !== p.notice && !INFO_NOTICES.has(s.notice)) void reportProblem('session', 'warning', 'the session server refused a message', { name: 'SessionRefused', message: s.noticeFor ? `${s.notice}: ${s.noticeFor}` : s.notice });
  });

  // Names a report must never carry: the data's own labels and the files loaded.
  addNameSource(function* () {
    const s = useStore.getState();
    const ds = s.dataset;
    if (s.level?.name) yield s.level.name;
    for (const f of loadedData().files) yield f.name;
    for (const p of loadedData().picked) yield p.relativePath;
    if (!ds) return;
    yield ds.name;
    yield* ds.teamLabels;
    yield* ds.personLabels;
    yield* ds.sessionLabels;
    for (const a of ds.attrs) if (a.categories && a.categories.length <= 2000) yield* a.categories;
  });

  watchBadToasts(reportShown, (text) => openReports('new', { topic: 'bug', hint: scrubReport(text, namesToRedact()) }));
  startReports();
  // The Watcher's and the docs' link: 3DHeat with the form open.
  if (new URLSearchParams(window.location?.search ?? '').has('report')) openReports('new');
  // WebGPU's uncaptured errors (a shader or pipeline that failed), from its renderer.
  window.addEventListener('heat3d:gpu-error', (e) => {
    const d = (e as CustomEvent<{ type?: string; message?: string }>).detail ?? {};
    void reportProblem('gpu', 'error', 'a WebGPU error (shader, pipeline or validation)', { name: d.type || 'GPUError', message: d.message ?? '' });
  });

  // What earlier runs kept and did not send yet (a crash, a page that ended): a moment after the start.
  window.setTimeout(() => void sendPending(), 15_000);
  // The app's own reports (native errors, panics) as they come, not only at the next start.
  startAppSending();
  // A browser page that stops answering (the app watches its page itself, `crash.rs`).
  startFreezeWatch(reportProblem);
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v)?.slice(0, 300) ?? String(v);
  } catch {
    return String(v);
  }
}

/** A failure the user was shown (a toast): reported as a load problem (`ui/shell/kit.tsx`). */
export function reportShown(text: string): void {
  void reportProblem('load', 'warning', 'the user was told something failed', { name: 'ShownError', message: withoutFiles(text) });
}

/** Files and folders the user picked: their names never go into a report. */
export function noteLoadedNames(names: Iterable<string>): void {
  noteNames(names);
}
