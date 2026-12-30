/**
 * The reports kept on this machine and their sending (FB12-R3).
 *
 * Kept: in the app as files (`%LOCALAPPDATA%\3DHeat\crash-reports`, `native/crates/app-tauri/src/crash.rs`, where the
 * app also writes its own: panics, the page's renderer ending, a stuck page, an end without closing); in a browser in
 * its storage (the last `BROWSER_KEEP`). Each is `{ id, savedAt, seen, issue, attempts, report }`.
 *
 * Sent (never from a test run, `testRun.ts`): automatically while "Send crash and error reports" is on (Settings, on by default), to the report relay
 * (`RELAY_URL`, a Cloudflare Worker that turns them into issues of a private repository). Scrubbed again right
 * before (the names loaded now are known then too); a log too long for the report goes ahead as a report file. A
 * report the relay cannot take now (not set up, too many, offline) stays and is tried again later; one it refuses
 * (does not fit) is not tried again. The same problem is sent at most once a day from here (the relay counts the
 * rest as one issue anyway).
 */

import { create } from 'zustand';
import { fingerprintSource, fitReport, scrubReport, validate, type CrashReport } from './report';
import { testRun } from './testRun';
import { namesToRedact } from './trail';
import { RELAY_URL } from './relayUrl';

export { RELAY_URL };

export interface KeptReport {
  id: string;
  savedAt: number;
  seen: boolean;
  /** The issue it became; 0: not sent and not to be (refused, or sent already as the same problem). */
  issue: number | null;
  attempts: number;
  report: CrashReport;
}

const BROWSER_KEY = 'heat3d.crash.reports';
const BROWSER_KEEP = 20;
const SETTINGS_KEY = 'heat3d.crash.settings';
const SENT_KEY = 'heat3d.crash.sentFp';
const SAME_PROBLEM_MS = 24 * 3600 * 1000;
const MAX_ATTEMPTS = 30;

interface Tauri {
  invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
}
function tauri(): Tauri | null {
  return (globalThis as unknown as { __TAURI_INTERNALS__?: Tauri }).__TAURI_INTERNALS__ ?? null;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ settings

interface CrashSettings {
  /** Send reports automatically (Settings; on unless switched off). */
  send: boolean;
  /** The one line saying that reports are sent was seen. */
  told: boolean;
  /** The report window: open, and the report shown in it. */
  open: boolean;
  shown: string | null;
  setSend(on: boolean): void;
  setTold(): void;
}

function readSettings(): { send: boolean; told: boolean } {
  try {
    const v = JSON.parse(storage()?.getItem(SETTINGS_KEY) ?? 'null') as { send?: unknown; told?: unknown } | null;
    return { send: v?.send !== false, told: v?.told === true };
  } catch {
    return { send: true, told: false };
  }
}

function writeSettings(s: { send: boolean; told: boolean }): void {
  try {
    storage()?.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // Not kept: asked again next time.
  }
}

export const useCrashReports = create<CrashSettings>((set, get) => ({
  ...readSettings(),
  open: false,
  shown: null,
  setSend(on) {
    set({ send: on, told: true });
    writeSettings({ send: on, told: true });
    if (on) void sendPending();
  },
  setTold() {
    set({ told: true });
    writeSettings({ send: get().send, told: true });
  },
}));

// ------------------------------------------------------------------ keeping

function browserList(): KeptReport[] {
  try {
    const v = JSON.parse(storage()?.getItem(BROWSER_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as KeptReport[]).filter((r) => r && typeof r.id === 'string' && r.report) : [];
  } catch {
    return [];
  }
}

function browserWrite(list: KeptReport[]): void {
  const s = storage();
  if (!s) return;
  let keep = list.slice(0, BROWSER_KEEP);
  // Full storage: fewer, newest first.
  while (keep.length) {
    try {
      s.setItem(BROWSER_KEY, JSON.stringify(keep));
      return;
    } catch {
      keep = keep.slice(0, Math.floor(keep.length / 2));
    }
  }
}

/** Every report kept here, newest first. */
export async function listReports(): Promise<KeptReport[]> {
  const t = tauri();
  if (t) return ((await t.invoke('crash_list').catch(() => [])) as KeptReport[]) ?? [];
  return browserList();
}

/** Keeps a report; its id (null when it could not be kept). */
export async function keepReport(report: CrashReport): Promise<string | null> {
  const fitted = fitReport(report);
  const t = tauri();
  if (t) return ((await t.invoke('crash_save', { report: fitted }).catch(() => null)) as string | null) ?? null;
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${fitted.kind}`;
  browserWrite([{ id, savedAt: Date.now(), seen: false, issue: null, attempts: 0, report: fitted }, ...browserList()]);
  return id;
}

export async function updateReport(id: string, patch: { seen?: boolean; issue?: number; attempt?: boolean }): Promise<void> {
  const t = tauri();
  if (t) {
    await t.invoke('crash_update', { id, seen: patch.seen ?? null, issue: patch.issue ?? null, attempt: patch.attempt ?? null }).catch(() => {});
    return;
  }
  browserWrite(
    browserList().map((r) =>
      r.id !== id ? r : { ...r, ...(patch.seen !== undefined ? { seen: patch.seen } : {}), ...(patch.issue !== undefined ? { issue: patch.issue } : {}), attempts: r.attempts + (patch.attempt ? 1 : 0) },
    ),
  );
}

/** The app's folder of reports in the file explorer (the app only). */
export function openReportFolder(): void {
  void tauri()?.invoke('crash_folder').catch(() => {});
}

export function hasReportFolder(): boolean {
  return tauri() !== null;
}

// ------------------------------------------------------------------ sending

/** Logs too long for the report, by the report's id: sent ahead as a report file (this page's only). */
const fullLogs = new Map<string, string>();

export function attachFullLog(id: string, log: string): void {
  fullLogs.set(id, log);
  if (fullLogs.size > 50) fullLogs.delete(fullLogs.keys().next().value as string);
}

function sentRecently(): Record<string, number> {
  try {
    const v = JSON.parse(storage()?.getItem(SENT_KEY) ?? '{}') as Record<string, number>;
    const now = Date.now();
    return Object.fromEntries(Object.entries(v).filter(([, t]) => typeof t === 'number' && now - t < SAME_PROBLEM_MS));
  } catch {
    return {};
  }
}

function noteSent(source: string): void {
  try {
    storage()?.setItem(SENT_KEY, JSON.stringify({ ...sentRecently(), [source]: Date.now() }));
  } catch {
    // Not kept: the relay counts a repeat as the same issue anyway.
  }
}

/** What the relay said, and when to try again. */
/** `proof`: the relay's word that the report is this PC's (`src/reports/`). */
export type SendOutcome = { done: true; issue: number; proof?: string } | { done: false; retryMs: number | null };

/** Sends one report (and its full log first); never throws. `fetchImpl` for tests. */
export async function sendReport(report: CrashReport, fullLog: string | null, fetchImpl: typeof fetch = fetch, url = RELAY_URL, reporter: string | null = null): Promise<SendOutcome> {
  const names = namesToRedact();
  let clean = fitReport(scrubReport(report, names));
  try {
    if (fullLog && fullLog.length > 12_000 && !clean.reportFile) {
      const f = await fetchImpl(`${url}/report-file`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain; charset=utf-8', 'x-heat3d-report': '1' },
        body: scrubReport(fullLog, names).slice(-4_000_000),
      });
      if (f.ok) {
        const got = (await f.json().catch(() => null)) as { id?: string } | null;
        if (got?.id) clean = fitReport({ ...clean, reportFile: got.id });
      }
    }
    if (!validate(clean).ok) return { done: true, issue: 0 };
    const r = await fetchImpl(`${url}/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-heat3d-report': '1', ...(reporter ? { 'x-heat3d-reporter': reporter } : {}) },
      body: JSON.stringify(clean),
    });
    if (r.ok) {
      const got = (await r.json().catch(() => null)) as { issue?: number; proof?: string } | null;
      return { done: true, issue: typeof got?.issue === 'number' ? got.issue : 0, ...(reporter && typeof got?.proof === 'string' ? { proof: got.proof } : {}) };
    }
    if (r.status === 400 || r.status === 413 || r.status === 415) return { done: true, issue: 0 };
    const after = Number(r.headers.get('retry-after'));
    return { done: false, retryMs: Number.isFinite(after) && after > 0 ? after * 1000 : null };
  } catch {
    return { done: false, retryMs: null };
  }
}

/** "My reports", where the relay can tell whose a report is (`src/reports/`): its header goes only to one that can. */
async function ownReports(): Promise<{ secret: string; note: (kind: string, issue: number, proof: string) => Promise<void> } | null> {
  try {
    const [client, vault, store] = await Promise.all([import('../reports/client'), import('../reports/vault'), import('../reports/store')]);
    return (await client.hello())?.threads ? { secret: await vault.reporter(), note: store.noteAutomatic } : null;
  } catch {
    return null;
  }
}

let sending: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const RETRY_MS = 10 * 60 * 1000;

/** Sends what is kept and not sent yet, while sending is on; tried again later when the relay cannot take them now. */
export function sendPending(): Promise<void> {
  if (sending) return sending;
  sending = (async () => {
    // Our own tests, probes and CI: kept here, never sent (`testRun.ts`).
    if (!useCrashReports.getState().send || testRun()) return;
    let wait: number | null = null;
    const list = (await listReports()).filter((r) => r.issue === null && r.attempts < MAX_ATTEMPTS).reverse();
    const recent = sentRecently();
    const mine = list.length ? await ownReports() : null;
    for (const kept of list) {
      if (!useCrashReports.getState().send) break;
      const source = fingerprintSource(kept.report);
      if (recent[source]) {
        await updateReport(kept.id, { issue: 0 });
        continue;
      }
      const out = await sendReport(kept.report, fullLogs.get(kept.id) ?? null, undefined, undefined, mine?.secret ?? null);
      if (out.done) {
        noteSent(source);
        recent[source] = Date.now();
        fullLogs.delete(kept.id);
        await updateReport(kept.id, { issue: out.issue });
        if (out.proof) await mine?.note(kept.report.kind, out.issue, out.proof).catch(() => {});
      } else {
        await updateReport(kept.id, { attempt: true });
        wait = Math.max(out.retryMs ?? RETRY_MS, 60_000);
        break;
      }
    }
    if (wait !== null) {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => void sendPending(), wait);
    }
  })().finally(() => {
    sending = null;
  });
  return sending;
}

/**
 * In the app, what the app writes itself (a native error, a panic caught in a helper thread) is sent within
 * `APP_SEND_EVERY_MS`, not only at the next start or the page's next report. Returns the stop.
 */
export const APP_SEND_EVERY_MS = 5 * 60 * 1000;
export function startAppSending(every = APP_SEND_EVERY_MS): () => void {
  if (!tauri()) return () => {};
  const timer = setInterval(() => void sendPending(), every);
  return () => clearInterval(timer);
}
