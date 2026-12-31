/**
 * What a report's ZIP holds: gathered here, each thing scrubbed, and shown to the user as a list with sizes and ticks
 * before anything goes. The match file itself (other players' names in it) and what a crash left in memory are never
 * ticked by themselves; a level or a game's models are never offered.
 */

import { rawAnswer } from '../data/native/rawAnswer';
import { listReports } from '../crash/reports';
import { reportFacts } from '../crash/capture';
import { scrubReport, scrubRules } from '../crash/report';
import { namesToRedact, recentActions, recentLog } from '../crash/trail';
import { containerOf, isContainer, openContainer } from '../data/container';
import { thumbnail } from '../notes/capture';
import type { Engine } from '../render/engine';
import { loadedData } from '../session/dataRefs';
import { captureWorkspace } from '../session/workspaceKeep';
import { useMatchStore } from '../state/matchStore';
import { useStore } from '../state/store';
import { plainState, redactor } from './redact';
import { tauri } from './vault';
import type { Item } from './zip';

export type ContentId = 'versions' | 'system' | 'logs' | 'steps' | 'settings' | 'workspace' | 'frames' | 'match' | 'level' | 'auto' | 'picture' | 'windows' | 'dump' | 'matchFile';
export interface Content {
  id: ContentId;
  on: boolean;
  items: Item[];
  size: number;
  /** A picture to look at before it goes. */
  preview?: string;
  /** Said beside it: the level's name. */
  name?: string;
}

const json = (path: string, v: unknown): Item => ({ path, data: new Blob([JSON.stringify(v, null, 1) + '\n']) });
const text = (path: string, t: string): Item => ({ path, data: new Blob([t]) });

function content(id: ContentId, on: boolean, items: Item[], more: Partial<Content> = {}): Content | null {
  const size = items.reduce((n, i) => n + i.data.size, 0);
  return size ? { id, on, items, size, ...more } : null;
}

/** How long frames took: the middle, the slow ones and the slowest of the last few thousand. */
export function frameTimes(work: { n: number; cpu: Float32Array }): Record<string, number> {
  const v = Float32Array.from(work.cpu.subarray(0, Math.min(work.n, work.cpu.length))).sort();
  if (!v.length) return { frames: work.n };
  const at = (p: number) => Math.round(v[Math.min(v.length - 1, Math.floor(p * v.length))] * 100) / 100;
  return { frames: work.n, p50ms: at(0.5), p95ms: at(0.95), p99ms: at(0.99), maxMs: at(1) };
}

/** A setting's key of ours in the browser's storage; what holds words, people or secrets stays out. */
export const settingKey = (k: string) => /^heat3d[.:-]/.test(k) && !/report|crash|key|password|\bai\b|\bme\b|identity|loadchoice|bookmark|maneuver|names|token|secret|note|chat|invite|session|recent|workspace|usage/i.test(k);

function storedSettings(clean: (t: string) => string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!;
    if (!settingKey(k) || clean(k) !== k) continue;
    const v = localStorage.getItem(k) ?? '';
    let read: unknown = v;
    try {
      read = JSON.parse(v);
    } catch {
      // Not JSON: a plain word.
    }
    out[k] = plainState(read, clean);
  }
  return out;
}

/** The match file each loaded table came from, once each: never a level or a layout beside it. */
export function matchFiles(files: File[]): File[] {
  return [...new Set(files.map((f) => containerOf(f)?.file ?? f))].filter((f) => /\.(3dheat|parquet|csv|json|jsonl|acmi|tsv)$|\.zip\.acmi$/i.test(f.name));
}

async function headerOf(f: File, clean: (t: string) => string): Promise<unknown> {
  const out: Record<string, unknown> = { bytes: f.size, kind: f.name.split('.').pop()?.toLowerCase() };
  try {
    if (isContainer(f.name)) {
      const m = (await openContainer(f)).manifest;
      out.manifest = {
        ...(plainState({ format_version: m.format_version, game: m.game, source: m.source, mode: m.mode, extensions: m.extensions, coverage: m.coverage, verdict: m.verdict }, clean) as object),
        converter: { name: clean(scrubRules(String(m.converter?.name ?? ''))), version: String(m.converter?.version ?? '').slice(0, 40) },
        matches: m.matches?.length ?? 1,
        members: m.members.slice(0, 200).map((x) => ({ role: x.role, bytes: x.bytes, rows: x.rows ?? undefined, compression: x.compression, schema: x.schema?.id, version: x.schema?.version ?? undefined })),
      };
    }
    const table = isContainer(f.name) ? (await openContainer(f)).table : /\.parquet$/i.test(f.name) ? f : null;
    if (table) {
      const { parquetMetadataAsync } = await import('hyparquet');
      const p = await parquetMetadataAsync({ byteLength: table.size, slice: (a, b) => table.slice(a, b ?? table.size).arrayBuffer() });
      out.table = { rows: Number(p.num_rows), groups: p.row_groups.length, by: clean(scrubRules(p.created_by ?? '')).slice(0, 100), columns: p.schema.slice(1, 400).map((c) => `${clean(c.name)}: ${c.type ?? ''} ${c.converted_type ?? ''}`.trim()) };
    }
  } catch (e) {
    out.error = clean(scrubRules(String((e as Error).message)));
  }
  return out;
}

async function matchPart(clean: (t: string) => string): Promise<unknown> {
  const { dataset: d } = useStore.getState();
  const s = useMatchStore.getState();
  const files = matchFiles(loadedData().files);
  if (!d && !files.length) return null;
  return {
    files: await Promise.all(files.slice(0, 20).map((f) => headerOf(f, clean))),
    ...(files.length > 20 ? { filesInAll: files.length } : {}),
    ...(d
      ? {
          data: {
            rows: d.count,
            persons: d.personLabels.length,
            teams: d.teamLabels.length,
            matches: d.sessionLabels.length,
            seconds: d.timeRange[1] - d.timeRange[0],
            bounds: d.bounds,
            metresPerUnit: d.metresPerUnit,
            has: { time: !!d.time, yaw: !!d.yaw, pitch: !!d.pitch, person: !!d.personId, team: !!d.teamId, geo: !!d.geo },
            columns: d.attrs.slice(0, 300).map((a) => clean(a.name)),
            warnings: d.warnings.map((w) => clean(scrubRules(w))),
          },
        }
      : {}),
    documents: { cs2: s.docs.length, games: s.games.length, summaries: s.summaries.length },
  };
}

/** The level's own record: its kind, sizes and counts, never its shape or its picture. */
function levelPart(clean: (t: string) => string): { name: string; items: Item[] } | null {
  const l = useStore.getState().level;
  if (!l) return null;
  const record: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(l)) if (k !== 'name' && k !== 'url' && k !== 'id') record[k] = v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) !== Object.prototype ? `(${v.constructor?.name ?? 'object'})` : plainState(v, clean, 5);
  return { name: l.name, items: [json('level.json', { name: scrubRules(l.name), record })] };
}

async function bytesOf(url: string): Promise<Blob> {
  return (await fetch(url)).blob();
}

/** Everything a report could hold now, in the order the list shows it. */
export async function gather(engine: Engine | null): Promise<Content[]> {
  const t = tauri();
  const native = t ? ((await t.invoke('report_parts').catch(() => null)) as { parts: Array<{ path: string; group: string; text: string }>; names: string[] } | null) : null;
  const names = [...namesToRedact(), ...(native?.names ?? [])];
  const clean = redactor(names);
  const of = (group: string) => (native?.parts ?? []).filter((p) => p.group === group).map((p) => text(p.path, clean(p.text)));
  const facts = reportFacts();
  const log = recentLog();
  const auto = (await listReports().catch(() => [])).slice(0, 20).map((r) => ({ savedAt: r.savedAt, issue: r.issue, report: JSON.parse(clean(JSON.stringify(scrubReport(r.report)))) as unknown }));
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  const picture = engine ? await thumbnail(engine, 1600, 0.85) : null;
  const dumps = t ? ((await t.invoke('report_dumps').catch(() => [])) as number[]) : [];
  const level = levelPart(clean);
  const match = await matchPart(clean).catch(() => null);
  const files = matchFiles(loadedData().files);
  const nav = navigator as Navigator & { deviceMemory?: number };
  const out = [
    content('versions', true, [json('page.json', facts), ...of('versions')]),
    content('system', true, [json('browser.json', { threads: nav.hardwareConcurrency, memoryGB: nav.deviceMemory, screen: [screen.width, screen.height], ratio: devicePixelRatio, window: [innerWidth, innerHeight], gpu: facts.gpu, renderer: facts.renderer }), ...of('system')]),
    content('logs', true, [...(log.length ? [text('logs/page.log', clean(scrubRules(log.join('\n'))) + '\n')] : []), ...of('logs')]),
    content('steps', true, [text('steps.txt', recentActions().join('\n'))]),
    content('settings', true, [json('settings/page.json', storedSettings(clean)), ...of('settings')]),
    content('workspace', true, [json('workspace.json', plainState(captureWorkspace(engine), clean))]),
    engine && content('frames', true, [json('frames.json', { ...frameTimes(engine.frameWork), usedMB: memory && Math.round(memory.usedJSHeapSize / 1e6), limitMB: memory && Math.round(memory.jsHeapSizeLimit / 1e6) })]),
    match ? content('match', true, [json('match.json', match)]) : null,
    level && content('level', true, level.items, { name: level.name }),
    auto.length ? content('auto', true, [json('automatic-reports.json', auto)]) : null,
    picture ? content('picture', false, [{ path: 'view.jpg', data: await bytesOf(picture) }], { preview: picture }) : null,
    // About the whole computer, not about 3DHeat: not ticked.
    content('windows', false, of('windows')),
    // Read only when it goes: `withDumps`.
    dumps.length ? { id: 'dump' as const, on: false, items: [], size: dumps.reduce((a, b) => a + b, 0) } : null,
    content('matchFile', false, files.map((f, i) => ({ path: `match/file-${i + 1}.bin`, data: f }))),
  ];
  return out.filter((c): c is Content => !!c);
}

/** The ticked contents' files, with the user's words first. */
export async function itemsOf(list: Content[], topic: string, words: string): Promise<Item[]> {
  const on = list.filter((c) => c.on);
  const items = [text('report.txt', `${topic}\n${new Date().toISOString()}\n\n${words}\n`), ...on.flatMap((c) => c.items)];
  const dump = on.find((c) => c.id === 'dump');
  if (dump) {
    for (let i = 0; i < 2; i++) {
      const b = rawAnswer(await tauri()!.invoke('report_dump', { index: i }).catch(() => null)) as ArrayBuffer | null;
      if (b) items.push({ path: `crash/page-${i + 1}.dmp`, data: new Blob([b]) });
    }
  }
  return items;
}
