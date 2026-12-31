/**
 * Ask about real recordings, the model played by a script on this computer: is every number right that it says,
 * and does a made-up one stay out? Nothing is sent; `fetch` answers here. Runs only where a list of files is given:
 *
 *   ASK_FILES=<text file, one recording a line> ASK_REPORT=<file.json> npx vitest run src/assistant/realData.test.ts
 *
 * The report names players and maps: it stays on the computer it was made on.
 */
import { openAsBlob, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { viewerHost } from '../commands/host';
import { Runner, type Step } from '../commands/runner';
import { NO_VALUE, THE_OTHERS } from '../commands/types';
import { autoMap } from '../data/automap';
import { CANON } from '../data/canonical';
import { ingestFiles } from '../data/ingestFiles';
import { tablesOf } from '../data/loader';
import { rowReader } from '../data/packed';
import { previewSource } from '../data/sourcePreview';
import { t } from '../i18n';
import { useStore } from '../state/store';
import type { Dataset } from '../state/types';
import { Talk } from './ask';
import { ideasOf } from './ideas';

vi.mock('../versus/run', async (orig) => {
  const m = await orig<typeof import('../versus/run')>();
  return { ...m, runVersus: async (d: never, p: never) => m.versusSync(d, p) };
});

const { ASK_FILES: LIST, ASK_REPORT: OUT } = process.env;
/** In no recording: a sentence with it must not be shown. */
const MADE_UP = 987654321;

type Line = { label: string; rows: number; kills?: number; deaths?: number; kd?: number | null };
type Message = { role: string; content?: string };

/** One turn of the scripted model: text, or commands. */
function turn(text: string, calls: [string, unknown][] = []): Response {
  const delta = calls.length ? { tool_calls: calls.map(([name, args], index) => ({ index, id: `c${index}`, function: { name, arguments: JSON.stringify(args) } })) } : { content: text };
  const lines = [{ choices: [{ delta }] }, { choices: [{ delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }] }];
  return new Response(`${lines.map((l) => `data: ${JSON.stringify(l)}\n\n`).join('')}data: [DONE]\n\n`, { status: 200 });
}

async function load(paths: string[]): Promise<Dataset> {
  const files = await tablesOf(await Promise.all(paths.map(async (p) => new File([await openAsBlob(p)], basename(p)))));
  const p = await previewSource(files[0]);
  const mapping = autoMap({ columns: p.columns, rows: p.rows, numeric: p.numeric, logicalTypes: p.logicalTypes, hints: p.hints, constant: p.constant, fileCount: files.length });
  return (await ingestFiles({ files, mapping, columns: p.columns, name: 'recordings' })).dataset;
}

/** Rows, kills and deaths of every name of a column, counted here row by row: nothing of the program's own counting. */
function tally(ds: Dataset, column: string): Map<string, { rows: number; kills: number; deaths: number }> {
  const event = ds.attrs.find((a) => a.name === CANON.event && a.categories);
  const kind = event ? rowReader(event) : () => -1;
  const [kill, death] = ['kill', 'death'].map((k) => event?.categories!.indexOf(k) ?? -2);
  const a = ds.attrs.find((x) => x.name === column);
  const [labels, id] = column === 'team' && ds.teamId ? [ds.teamLabels, (r: number) => ds.teamId![r]] : column === 'player' && ds.personId ? [ds.personLabels, (r: number) => ds.personId![r]] : [a!.categories!, rowReader(a!)];
  const out = new Map<string, { rows: number; kills: number; deaths: number }>();
  for (let r = 0; r < ds.count; r++) {
    const l = labels[id(r)] ?? '';
    let n = out.get(l);
    if (!n) out.set(l, (n = { rows: 0, kills: 0, deaths: 0 }));
    n.rows++;
    const k = kind(r);
    if (k === kill) n.kills++;
    else if (k === death) n.deaths++;
  }
  return out;
}

const report: unknown[] = [];

describe.skipIf(!LIST || !OUT)('Ask about the recordings given', () => {
  afterAll(() => {
    vi.unstubAllGlobals();
    writeFileSync(OUT!, JSON.stringify(report, null, 1));
  });

  it('says only numbers that are right', async () => {
    useStore.getState().setDataset(await load(readFileSync(LIST!, 'utf8').split(/\r?\n/).filter(Boolean)));
    const ds = useStore.getState().dataset!;
    const host = viewerHost(() => null);
    const info = host.data()!;
    const columns = info.columns.filter((c) => c.kind === 'category' && (c.values?.length ?? 0) > 1 && (c.values?.length ?? 0) <= 5000).map((c) => c.name);
    const wrong: string[] = [];
    report.push({ rows: ds.count, matches: info.matches.length, ideas: ideasOf(ds).map((i) => t(`assistant.idea.${i.key}`, i.column ? { column: i.column } : undefined)) });

    for (const column of columns) {
      const want = tally(ds, column);
      const sum = (k: 'rows' | 'kills' | 'deaths') => [...want.values()].reduce((n, x) => n + x[k], 0);
      host.clearFilters(null);
      const talk = new Talk({ kind: 'openai', baseUrl: 'http://127.0.0.1:1/v1', model: 'script', key: '' }, host, new Runner(host), { language: 'English', names: false });
      const steps: Step[] = [];
      let at = 0;
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        const sent = (JSON.parse(init.body as string) as { messages: Message[] }).messages;
        if (at++ === 0) return turn('', [['count', { by: talk.labels.out(column), most: 40 }], ['busiest_places', { of: 'kills', most: 3 }]]);
        const tools = sent.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content!) as { ok: boolean; result?: unknown });
        const lines = ((tools[0].result ?? []) as Line[]).filter((l) => l.label !== 'total' && l.label !== THE_OTHERS);
        const places = (tools[1]?.result ?? { total: 0, places: [] }) as { total: number; places: { count: number }[] };
        const by = (k: 'rows' | 'kills' | 'deaths') => [...lines].sort((a, b) => (b[k] ?? 0) - (a[k] ?? 0))[0];
        const [r, k, d] = [by('rows'), by('kills'), by('deaths')];
        const all = ((tools[0].result ?? []) as Line[]).find((l) => l.label === 'total');
        const say: string[] = [];
        if (r) say.push(`${r.label} has ${r.rows} rows.`);
        if (k?.kills) say.push(`${k.label} has the most kills, ${k.kills}, and ${k.deaths} deaths.`);
        if (k?.kills && k.kd) say.push(`${k.label} makes ${k.kd} kills for each death.`);
        if (k?.kills && all?.kills) say.push(`${k.label} makes ${((100 * k.kills) / all.kills).toFixed(1)}% of all ${all.kills} kills.`);
        if (d?.deaths) say.push(`${d.label} dies most, ${d.deaths} times.`);
        if (places.places[0]) say.push(`The fullest place has ${places.places[0].count} of ${places.total} kills.`);
        say.push(`Somebody made ${MADE_UP} kills.`);
        return turn(say.join('\n'));
      });
      const a = await talk.ask('Who is ahead?', { step: (s) => steps.push(s) });

      // Each number is looked up again in what was counted here, by the name and the measure it is said to be of.
      const numbers: unknown[] = [];
      for (const p of a.parts) {
        // A side called 1 is a name, not a number.
        if (want.has(p.text)) continue;
        for (const s of p.cite?.from ?? []) {
          const name = s.label ?? '';
          const none = name.startsWith(NO_VALUE);
          const mine = want.get(none ? '' : name);
          const real = s.key === 'count' ? null : s.key === 'total' || !s.label ? sum(s.key === 'total' ? 'kills' : (s.key as 'kills')) : s.key === 'kd' ? mine && mine.kills / mine.deaths : mine?.[s.key as 'kills'];
          const ok = real === null || (real !== undefined && Math.abs(real - s.n) <= (s.key === 'kd' ? 5.01e-4 : 0));
          numbers.push({ said: p.text, of: name || null, what: s.key, counted: s.n, again: real, ok });
          if (!ok) wrong.push(`${column}: ${p.text} of ${name || 'all'} (${s.key}) is ${real}, not ${s.n}`);
        }
      }
      // Every line the model could have quoted, not only the ones it did.
      let lines = 0;
      for (const l of (steps[0]?.done.result ?? []) as unknown as Line[]) {
        if (l.label === THE_OTHERS) continue;
        const mine = l.label === 'total' ? { rows: sum('rows'), kills: sum('kills'), deaths: sum('deaths') } : want.get(l.label.startsWith(NO_VALUE) ? '' : l.label);
        lines++;
        for (const k of ['rows', 'kills', 'deaths'] as const) if (l[k] !== undefined && l[k] !== mine?.[k]) wrong.push(`${column}: ${l.label} ${k} ${l[k]}, again ${mine?.[k]}`);
      }
      // "The most" is the most of all names, not of those the model was given.
      const given = ((steps[0]?.done.result ?? []) as unknown as Line[]).filter((l) => l.label !== 'total' && l.label !== THE_OTHERS);
      for (const k of ['rows', 'kills', 'deaths'] as const) {
        const most = Math.max(...[...want.values()].map((x) => x[k]));
        const got = Math.max(...given.map((l) => l[k] ?? 0));
        if (most !== got && given[0]?.[k] !== undefined) wrong.push(`${column}: the most ${k} of the lines is ${got}, of all ${most}`);
      }
      if (a.text.includes(String(MADE_UP)) || a.left !== 1) wrong.push(`${column}: ${a.left} sentences left out, not the one made up`);
      for (const w of a.whose) wrong.push(`${column}: ${w.text} is said to be counted for ${w.label}`);
      report.push({ column, names: want.size, lines, text: a.text, numbers });
    }
    report.push({ wrong });
    expect(wrong).toEqual([]);
  }, 900_000);
});
