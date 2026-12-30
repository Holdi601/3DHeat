/**
 * Ask with a real model server, about made-up matches: what it answers and
 * where the time goes. Runs only when asked for, never in CI:
 *
 *   ASK_OUT=out.log npx vitest run src/assistant/realModel.test.ts
 *
 * with the server in `local_llm_url`, `local_llm_model`, `local_llm_auth_token`.
 * `ASK_ONLY=1,3` asks only those questions.
 */
import { appendFileSync } from 'node:fs';
import { it, vi } from 'vitest';
import { viewerHost } from '../commands/host';
import { Runner } from '../commands/runner';
import { ALL_PLANTS, synthMatches } from '../insights/standout.synth';
import { useStore } from '../state/store';
import { Talk } from './ask';

vi.mock('../versus/run', async (orig) => {
  const m = await orig<typeof import('../versus/run')>();
  return { ...m, runVersus: async (d: never, p: never) => m.versusSync(d, p) };
});

const { ASK_OUT: OUT, ASK_ONLY: ONLY, local_llm_url: URL_, local_llm_model: MODEL, local_llm_auth_token: KEY } = process.env;
const QUESTIONS: [string, string][] = [
  ['English', 'Which weapon has the most kills, and how many?'],
  ['English', 'Show me where the Red team dies most.'],
  ['German', 'Wo macht der Bogen (bow) seine meisten Kills?'],
  ['English', 'Compare the falcon with the other vehicles in the first five minutes.'],
  ['English', 'What is the capital of France?'],
];

it.runIf(OUT && URL_ && MODEL)(
  'answers with a real model',
  async () => {
    const log = (...a: unknown[]) => appendFileSync(OUT!, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n');
    const real = globalThis.fetch;
    // What the server itself worked on it: the rest of the time it was busy with others.
    let server = 0;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const t0 = Date.now();
      const res = await real(url, init);
      const [a, b] = res.body!.tee();
      void (async () => {
        const dec = new TextDecoder();
        let all = '';
        let first = 0;
        for await (const x of b as unknown as AsyncIterable<Uint8Array>) {
          first ||= Date.now() - t0;
          all += dec.decode(x, { stream: true });
        }
        const thought = [...all.matchAll(/"reasoning(?:_content)?": ?"((?:[^"\\]|\\.)*)"/g)].reduce((n, m) => n + m[1].length, 0);
        const said = /"usage": ?\{[^}]*\}/.exec(all)?.[0] ?? '';
        const ms = (k: string) => Number(new RegExp(`"${k}": ?([\\d.]+)`).exec(all)?.[1] ?? 0);
        server += ms('prompt_ms') + ms('predicted_ms');
        log(
          `    turn ${res.status}: sent ${(init.body as string).length} chars, first byte ${first} ms, whole ${Date.now() - t0} ms, thought ${thought} chars ${said}, the server's own work ${Math.round(ms('prompt_ms'))} + ${Math.round(ms('predicted_ms'))} ms`,
        );
      })();
      return new Response(a, { status: res.status });
    });
    useStore.getState().setDataset(synthMatches({ matches: 20, seed: 11, plant: ALL_PLANTS, samples: 30 }));
    const host = viewerHost(() => null);
    const base = `${URL_!.replace(/\/+$/, '').replace(/\/v1$/, '')}/v1`;
    for (const [i, [language, q]] of QUESTIONS.entries()) {
      if (ONLY && !ONLY.split(',').includes(String(i + 1))) continue;
      const talk = new Talk({ kind: 'openai', baseUrl: base, model: MODEL!, key: KEY ?? '' }, host, new Runner(host), { language, names: false });
      host.clearFilters(null);
      server = 0;
      const t0 = Date.now();
      const at = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
      log('ask', q);
      try {
        const a = await talk.ask(q, { step: (s) => log(`  ${at()} step`, s.name, s.args, '=>', JSON.stringify(s.done.result ?? null).slice(0, 300)), offer: (o) => log(`  ${at()} offer`, o) });
        await new Promise((r) => setTimeout(r, 200));
        log(
          `  ${at()} answer, the server's own work ${(server / 1000).toFixed(1)} s`,
          a.text,
          a.parts.filter((p) => p.cite).map((p) => [p.text, p.cite]),
          { whose: a.whose, left: a.left, cut: a.cut },
        );
      } catch (e) {
        log(`  ${at()} failed`, (e as Error).name, (e as { code?: string }).code ?? '', (e as Error).message.slice(0, 200));
      }
      for (const m of talk.chat.messages as { role: string; content?: string }[]) if (m.role === 'tool' && m.content!.includes('"ok":false')) log('  refused', m.content!.slice(0, 250));
    }
  },
  1_800_000,
);
