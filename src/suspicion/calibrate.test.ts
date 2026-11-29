/**
 * The fair baseline per signal, dumped for calibrating limits (skipped unless SUS_PROF names a folder of analysed
 * matches, as `measure.test.ts` caches them; SUS_PROF_OUT gets the quantiles per signal). Local data only.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deserialize } from 'node:v8';
import { it } from 'vitest';
import type { MatchResult } from './analyse';
it.skipIf(!process.env.SUS_PROF)(
  'calibration dump',
  () => {
    const dir = process.env.SUS_PROF!;
    const rs: MatchResult[] = [];
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.bin')))
      rs.push(...(deserialize(readFileSync(`${dir}/${f}`)) as MatchResult[]));
    const clean = rs.filter((r) => !/\((test|multi)\)$/.test(r.match));
    const out: Record<string, unknown> = { matches: clean.length };
    const vals = new Map<string, number[]>();
    const fa: unknown[] = [];
    for (const r of clean)
      for (const b of r.blocks) {
        let a = vals.get(b.id);
        if (!a) vals.set(b.id, (a = []));
        for (const v of b.value) if (Number.isFinite(v)) a.push(v);
        if (b.id === 'fakeangle' || b.id === 'fakelag')
          for (const o of b.picks)
            fa.push({
              id: b.id,
              m: r.match,
              t: o.t0 + 1,
              v: o.value,
              f: o.facts,
            });
      }
    const q = (a: number[], x: number) => a[Math.min(a.length - 1, Math.max(0, Math.round(x * (a.length - 1))))];
    for (const [id, a] of vals) {
      a.sort((x, y) => x - y);
      out[id] = {
        n: a.length,
        min: a[0],
        q001: q(a, 0.001),
        q01: q(a, 0.01),
        q50: q(a, 0.5),
        q99: q(a, 0.99),
        q999: q(a, 0.999),
        max: a[a.length - 1],
        top: a.slice(-6),
        bottom: a.slice(0, 6),
      };
    }
    out.fake = fa.slice(0, 40);
    out.fakeCount = fa.length;
    writeFileSync(process.env.SUS_PROF_OUT!, JSON.stringify(out, null, 1));
  },
  600000,
);
