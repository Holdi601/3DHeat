/**
 * What a crash report says happened before (FB12-R3): the last UI actions, as feature ids
 * (`usage/features.ts`: fixed ids, never text typed or shown), and the last log lines (console
 * warnings and errors). Both are rings in memory; nothing is written until a report is made, and
 * a report scrubs them (`report.ts`).
 *
 * The names the viewer has loaded (files, levels, matches, teams, players) are gathered here too:
 * a report replaces each of them wherever it appears (`scrub`'s `redact`).
 */

const ACTIONS = 60;
const LOG_LINES = 2000;

const actions: string[] = [];
const log: string[] = [];
const names = new Set<string>();
const sources: Array<() => Iterable<string>> = [];

function clock(): string {
  const d = new Date();
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
}

/** An action: what (`click`, `key`, `workspace`, `mode`, `load`) and its id. */
export function noteAction(what: string, id: string): void {
  const line = `${clock()} ${what} ${id}`.slice(0, 120);
  if (actions[actions.length - 1] === line) return;
  actions.push(line);
  if (actions.length > ACTIONS) actions.shift();
}

/** A log line (console warning or error, or the app's own). */
export function noteLog(level: string, text: string): void {
  log.push(`${clock()} ${level} ${text.slice(0, 600)}`);
  if (log.length > LOG_LINES) log.splice(0, log.length - LOG_LINES);
}

/** Names a report must never carry (file names, a level's, labels of the data). */
export function noteNames(list: Iterable<string>): void {
  for (const n of list) {
    if (typeof n !== 'string') continue;
    names.add(n);
    // A path's parts name things too (a folder of a game's map).
    for (const part of n.split(/[\\/]/)) if (part && part !== n) names.add(part);
    if (names.size > 20_000) return;
  }
}

/** Names read when a report is made (the stores' labels, which change with the data). */
export function addNameSource(fn: () => Iterable<string>): void {
  sources.push(fn);
}

export function recentActions(): string[] {
  return actions.slice();
}

export function recentLog(): string[] {
  return log.slice();
}

export function namesToRedact(): string[] {
  const all = new Set(names);
  for (const s of sources) {
    try {
      for (const n of s()) {
        all.add(n);
        if (all.size > 40_000) break;
      }
    } catch {
      // A store not ready: its names are not known yet.
    }
  }
  return [...all];
}

/** For tests. */
export function resetTrail(): void {
  actions.length = 0;
  log.length = 0;
  names.clear();
  sources.length = 0;
}
