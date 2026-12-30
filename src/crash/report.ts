/**
 * Crash, error and freeze reports (FB12-R3): their fixed schema, the scrubbing that keeps
 * anything personal or confidential out, and the fingerprint that tells one problem from
 * another. Pure (no DOM, no store), so the tests check exactly what leaves the machine.
 *
 * A report is technical only: the version, the system (OS, browser, GPU), the error and its
 * stack, the last UI actions (feature ids, never text typed) and log lines. Never data rows,
 * level or map names, file paths, user names, addresses, session links or tokens: paths, URLs'
 * origins and queries, addresses, e-mails and tokens are replaced by rule, and the names the
 * viewer has loaded (files, levels, matches, teams, players) by the list `redact` gets.
 *
 * The report relay (a Cloudflare Worker in the private repository of the reports) checks the
 * same schema and scrubs again before a report becomes an issue there.
 */

export const REPORT_SCHEMA = 1;
export const MAX_REPORT_BYTES = 64 * 1024;
/**
 * crash: the app or its page ended; error: a JavaScript or Rust error; freeze: a page or viewport
 * that stopped; gpu: a device lost, a shader or pipeline that failed; session: a disconnect, a
 * desync, a message refused; memory: out of memory, an allocation refused; load: a failure the
 * user was shown (a file that does not read, a conversion that failed).
 */
export const REPORT_KINDS = ['crash', 'error', 'freeze', 'gpu', 'session', 'memory', 'load'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export const SEVERITIES = ['fatal', 'error', 'warning'] as const;
export type Severity = (typeof SEVERITIES)[number];
/** A report file's id (the relay makes it): `r-<yyyymmdd>-<12 hex>`. */
export const REPORT_FILE_ID = /^r-\d{8}-[0-9a-f]{12}$/;

export interface CrashReport {
  schema: 1;
  kind: ReportKind;
  severity?: Severity;
  appVersion: string;
  /** `app` (the Windows/Linux app) or `browser`. */
  platform?: string;
  os?: string;
  browser?: string;
  gpu?: string;
  /** The renderer that drew: native, webgpu, webgl2. */
  renderer?: string;
  language?: string;
  created?: string;
  /** What happened, in a line: "an unhandled rejection", "the page's renderer process ended (out of memory)". */
  context?: string;
  uptimeS?: number;
  memoryMB?: number;
  /** In a session: host or member (never its address). */
  session?: string;
  exception: { type: string; message?: string; frames?: string[]; text?: string };
  /** The last UI actions, oldest first ("12:03:04 click panel:settings"). */
  actions?: string[];
  log?: string;
  /** The whole log, too long for the issue, sent ahead as a report file (`/report-file`): its id. */
  reportFile?: string;
}

// ------------------------------------------------------------------ schema (the relay's, `src/logic.js`)

type Rule =
  | { type: 'string'; max: number; required: boolean }
  | { type: 'int'; min: number; max: number }
  | { type: 'array'; of: Rule; maxItems: number }
  | { type: 'object'; fields: Record<string, Rule>; required: boolean };
const STR = (max: number, required = false): Rule => ({ type: 'string', max, required });
const INT = (min: number, max: number): Rule => ({ type: 'int', min, max });
const ARR = (of: Rule, maxItems: number): Rule => ({ type: 'array', of, maxItems });
const OBJ = (fields: Record<string, Rule>, required = false): Rule => ({ type: 'object', fields, required });

export const SCHEMA = OBJ(
  {
    schema: INT(1, 1),
    kind: STR(20, true),
    severity: STR(20),
    appVersion: STR(40, true),
    platform: STR(20),
    os: STR(200),
    browser: STR(200),
    gpu: STR(200),
    renderer: STR(40),
    language: STR(20),
    created: STR(40),
    context: STR(300),
    uptimeS: INT(0, 100_000_000),
    memoryMB: INT(0, 10_000_000),
    session: STR(20),
    exception: OBJ({ type: STR(200, true), message: STR(2000), frames: ARR(STR(400), 40), text: STR(16000) }, true),
    actions: ARR(STR(120), 60),
    log: STR(12000),
    reportFile: STR(40),
  },
  true,
);

function check(value: unknown, rule: Rule, path: string, errors: string[]): void {
  if (value === undefined || value === null) {
    if ('required' in rule && rule.required) errors.push(path + ' is missing');
    return;
  }
  switch (rule.type) {
    case 'string':
      if (typeof value !== 'string') errors.push(path + ' is not a string');
      else if (value.length > rule.max) errors.push(path + ' is longer than ' + rule.max);
      else if (rule.required && value.trim().length === 0) errors.push(path + ' is empty');
      return;
    case 'int':
      if (!Number.isInteger(value) || (value as number) < rule.min || (value as number) > rule.max) errors.push(path + ' is not a whole number from ' + rule.min + ' to ' + rule.max);
      return;
    case 'array':
      if (!Array.isArray(value)) errors.push(path + ' is not a list');
      else if (value.length > rule.maxItems) errors.push(path + ' has more than ' + rule.maxItems + ' items');
      else value.forEach((item, i) => check(item, rule.of, path + '[' + i + ']', errors));
      return;
    case 'object': {
      if (typeof value !== 'object' || Array.isArray(value)) {
        errors.push(path + ' is not an object');
        return;
      }
      const v = value as Record<string, unknown>;
      for (const key of Object.keys(v)) if (!Object.prototype.hasOwnProperty.call(rule.fields, key)) errors.push(path + '.' + key + ' is not allowed');
      for (const [key, sub] of Object.entries(rule.fields)) check(v[key], sub, path + '.' + key, errors);
    }
  }
}

/** Whether a report fits the schema, and why not. */
export function validate(report: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  check(report, SCHEMA, 'report', errors);
  const r = report as CrashReport;
  if (!errors.length && !(REPORT_KINDS as readonly string[]).includes(r.kind)) errors.push('report.kind is not one of ' + REPORT_KINDS.join(', '));
  if (!errors.length && r.severity !== undefined && !(SEVERITIES as readonly string[]).includes(r.severity)) errors.push('report.severity is not one of ' + SEVERITIES.join(', '));
  if (!errors.length && r.reportFile !== undefined && !REPORT_FILE_ID.test(r.reportFile)) errors.push('report.reportFile is not a report file id');
  return { ok: errors.length === 0, errors: errors.slice(0, 10) };
}

// ------------------------------------------------------------------ scrubbing

/** By rule (the relay has the same, `src/logic.js`). Order matters: whole URLs before paths. */
const SCRUBBERS: Array<[RegExp, string]> = [
  // A URL keeps its path (a stack frame's script and line), never its host, port, query or fragment.
  [/\b(?:https?|wss?|ftp):\/\/[^\s/"'<>)]+([^\s?#"'<>)]*)(?:[?#][^\s"'<>)]*)?/gi, '<origin>$1'],
  [/\bblob:<origin>[^\s"'<>)]*/gi, 'blob:<origin>'],
  [/\bfile:\/\/\/?[^\s"'<>)]+/gi, '<path>'],
  // Windows paths (also JSON-escaped), UNC paths, home folders and mounts elsewhere.
  // Folders may hold spaces; a last name with spaces needs its extension. A colon ends a path (no name has one).
  [/(?<![A-Za-z0-9])[A-Za-z]:(?:\\\\|\\|\/)(?:[^\s"'<>|*?;:\\/]+(?: +[^\s"'<>|*?;:\\/]+)*(?:\\\\|\\|\/))*[^\s"'<>|*?;:\\/]*(?:(?: +[^\s"'<>|*?;:\\/]+)*\.[A-Za-z0-9]{1,8}\b)?/g, '<path>'],
  [/\\\\(?:\\\\)?[A-Za-z0-9._$-]+(?:\\\\|\\)(?:[^\s"'<>|*?;:\\/]+(?: +[^\s"'<>|*?;:\\/]+)*(?:\\\\|\\))*[^\s"'<>|*?;:\\/]*(?:(?: +[^\s"'<>|*?;:\\/]+)*\.[A-Za-z0-9]{1,8}\b)?/g, '<path>'],
  [/(?<![\w.<])\/(?:home|Users|mnt|media|run\/media|var\/home|tmp)\/(?:[^\s"'<>):;/]+(?: +[^\s"'<>):;/]+)*\/)*[^\s"'<>):;/]*(?:(?: +[^\s"'<>):;/]+)*\.[A-Za-z0-9]{1,8}\b)?/g, '<path>'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '<email>'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,}|AKIA[A-Z0-9]{16})\b/g, '<redacted>'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '<redacted>'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 <redacted>'],
  // As JSON writes it (also escaped), and as `access_token=...`.
  [/(\\*")([\w-]*(?:password|passwd|pwd|secret|token|key|auth))(\\*"\s*:\s*\\*")[^"\\]*/gi, '$1$2$3<redacted>'],
  [/\b((?:[\w-]+[_-])?(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|auth|key)|fp)(\s*[:=]\s*)("?)[^\s"';,&]+/gi, '$1$2$3<redacted>'],
  // Long hex or base64 runs: keys, tokens, fingerprints of files.
  [/\b[0-9a-f]{32,}\b/gi, '<hex>'],
  // Addresses: IPv4 (with a port), IPv6.
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, '<ip>'],
  [/\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b|\[[0-9a-f:]{3,}\](?::\d{1,5})?/gi, '<ip>'],
];

/**
 * A text with everything personal taken out: by rule, then every name of `redact` (what the
 * viewer has loaded: files, levels, matches, teams, players), whole, whatever its case.
 */
export function scrub(text: string, redact: readonly string[] = []): string {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  for (const [re, to] of SCRUBBERS) out = out.replace(re, to);
  for (const name of redactable(redact)) out = replaceAllCase(out, name, '<name>');
  return out;
}

/** The rules alone, for a long text (`reports/redact.ts` takes the names out of it). */
export function scrubRules(text: string): string {
  for (const [re, to] of SCRUBBERS) text = text.replace(re, to);
  return text;
}

/** Names worth replacing: at least 3 characters, not a number, longest first (a name inside another). */
export function redactable(names: readonly string[], most = 5000): string[] {
  const seen = new Set<string>();
  for (const n of names) {
    const v = typeof n === 'string' ? n.trim() : '';
    if (v.length < 3 || v.length > 300 || /^[\d\s.,:-]+$/.test(v)) continue;
    seen.add(v);
    // A file's name without its extension names it too.
    const stem = v.replace(/\.[A-Za-z0-9]{1,8}(\.gz)?$/, '');
    if (stem.length >= 3 && stem !== v) seen.add(stem);
  }
  return [...seen].sort((a, b) => b.length - a.length).slice(0, most);
}

/** A short name counts as a word of its own only: a player called "ram" made "f<name>e" of every "frame". */
const SHORT_NAME = 5;

/** Whether `text` between `at` and `end` stands by itself: no letter goes on at either side (camelCase counts as a new word). */
function ownWord(text: string, at: number, end: number): boolean {
  const joined = (a: string, b: string) => /\p{L}/u.test(a) && /\p{L}/u.test(b) && !(/\p{Ll}/u.test(a) && /\p{Lu}/u.test(b));
  return !(at > 0 && joined(text[at - 1], text[at])) && !(end < text.length && joined(text[end - 1], text[end]));
}

function replaceAllCase(text: string, name: string, to: string): string {
  const low = text.toLowerCase();
  const n = name.toLowerCase();
  let at = low.indexOf(n);
  if (at < 0) return text;
  let out = '';
  let from = 0;
  while (at >= 0) {
    const end = at + n.length;
    if (n.length > SHORT_NAME || ownWord(text, at, end)) {
      out += text.slice(from, at) + to;
      from = end;
    }
    at = low.indexOf(n, end);
  }
  return out + text.slice(from);
}

/** Every string of a report scrubbed (a copy). */
export function scrubReport<T>(value: T, redact: readonly string[] = []): T {
  const names = redactable(redact);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      let out = v;
      for (const [re, to] of SCRUBBERS) out = out.replace(re, to);
      for (const name of names) out = replaceAllCase(out, name, '<name>');
      return out;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

// ------------------------------------------------------------------ making one

/** The frames of a JavaScript stack, each without its origin (scrubbed later anyway). */
export function framesOf(stack: string | undefined): string[] {
  if (!stack) return [];
  return stack
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^at\s|@/.test(l))
    .map((l) => l.replace(/^at\s+/, ''))
    .slice(0, 40);
}

/** What any thrown value says: its type, message and frames. */
export function describeError(e: unknown): CrashReport['exception'] {
  if (e instanceof Error) {
    return { type: (e.name || 'Error').slice(0, 200), message: String(e.message ?? '').slice(0, 2000), frames: framesOf(e.stack).map((f) => f.slice(0, 400)) };
  }
  if (e && typeof e === 'object' && 'message' in e) {
    // A problem described as `{ name, message }` (a freeze, a failed load): its name is its type.
    const { name, frames } = e as { name?: unknown; frames?: unknown };
    return {
      type: typeof name === 'string' && name ? name.slice(0, 200) : 'object',
      message: String((e as { message: unknown }).message).slice(0, 2000),
      ...(Array.isArray(frames) && frames.length ? { frames: frames.slice(0, 40).map((f) => String(f).slice(0, 400)) } : {}),
    };
  }
  return { type: typeof e, message: String(e).slice(0, 2000) };
}

/** A report cut to fit the schema's limits and `MAX_REPORT_BYTES` (the log, then the actions, then frames give way). */
export function fitReport(r: CrashReport): CrashReport {
  const cut = (s: string | undefined, n: number) => (s === undefined ? undefined : s.length > n ? s.slice(0, n) : s);
  const out: CrashReport = {
    ...r,
    appVersion: cut(r.appVersion, 40) || '?',
    platform: cut(r.platform, 20),
    os: cut(r.os, 200),
    browser: cut(r.browser, 200),
    gpu: cut(r.gpu, 200),
    renderer: cut(r.renderer, 40),
    language: cut(r.language, 20),
    created: cut(r.created, 40),
    context: cut(r.context, 300),
    session: cut(r.session, 20),
    reportFile: r.reportFile && REPORT_FILE_ID.test(r.reportFile) ? r.reportFile : undefined,
    exception: {
      type: cut(r.exception.type, 200) || 'Error',
      ...(r.exception.message !== undefined ? { message: cut(r.exception.message, 2000) } : {}),
      ...(r.exception.frames ? { frames: r.exception.frames.slice(0, 40).map((f) => f.slice(0, 400)) } : {}),
      ...(r.exception.text !== undefined ? { text: cut(r.exception.text, 16000) } : {}),
    },
    ...(r.actions ? { actions: r.actions.slice(-60).map((a) => a.slice(0, 120)) } : {}),
    ...(r.log !== undefined ? { log: r.log.length > 12000 ? r.log.slice(-12000) : r.log } : {}),
  };
  for (const k of Object.keys(out) as (keyof CrashReport)[]) if (out[k] === undefined) delete out[k];
  if (out.uptimeS !== undefined) out.uptimeS = Math.max(0, Math.min(100_000_000, Math.round(out.uptimeS)));
  if (out.memoryMB !== undefined) out.memoryMB = Math.max(0, Math.min(10_000_000, Math.round(out.memoryMB)));
  const size = () => new TextEncoder().encode(JSON.stringify(out)).length;
  while (size() > MAX_REPORT_BYTES && out.log) out.log = out.log.length > 500 ? out.log.slice(Math.floor(out.log.length / 2)) : undefined;
  while (size() > MAX_REPORT_BYTES && out.actions?.length) out.actions = out.actions.slice(Math.ceil(out.actions.length / 2));
  if (size() > MAX_REPORT_BYTES) out.exception = { type: out.exception.type, message: out.exception.message?.slice(0, 500), frames: out.exception.frames?.slice(0, 10) };
  return out;
}

// ------------------------------------------------------------------ the same problem

/** A frame without what changes from build to build: the origin, the bundle's hash, line and column. */
export function normalizeFrame(frame: string): string {
  return String(frame || '')
    .replace(/^\s*at\s+/, '')
    .replace(/<origin>/g, '')
    .replace(/-[A-Za-z0-9_]{6,12}\.js/g, '.js')
    .replace(/:\d+:\d+\)?$/, ')')
    .replace(/:\d+\)?$/, ')')
    .replace(/\(\)$/, '')
    .trim();
}

/** What makes two reports the same problem: kind, error type, the message without numbers, top frames, version. */
export function fingerprintSource(r: Pick<CrashReport, 'kind' | 'exception' | 'appVersion'>): string {
  const frames = (r.exception.frames ?? []).map(normalizeFrame).filter(Boolean).slice(0, 5);
  const message = (r.exception.message ?? '').replace(/\d+/g, 'N').slice(0, 120);
  return [r.kind, r.exception.type, frames.length ? '' : message, ...frames, r.appVersion.replace(/^v/i, '')].join('|');
}
