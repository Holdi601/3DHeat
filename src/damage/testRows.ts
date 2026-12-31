import type { AttributeColumn, Dataset } from '../state/types';

export type Row = Record<string, string | number> & { time: number; who?: string };

/** Rows as objects: text columns categories, numbers numbers (NaN where a row has none), `who` the track. Synthetic only. */
export function dataset(rows: Row[]): Dataset {
  const names = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((n) => n !== 'time' && n !== 'who');
  const attrs: AttributeColumn[] = names.map((name) => {
    if (rows.some((r) => typeof r[name] === 'string')) {
      const cats = [''];
      const data = new Uint32Array(
        rows.map((r) => {
          const v = String(r[name] ?? '');
          let i = cats.indexOf(v);
          if (i < 0) i = cats.push(v) - 1;
          return i;
        }),
      );
      return { name, kind: 'category', data, min: 0, max: cats.length - 1, categories: cats };
    }
    return { name, kind: 'number', data: new Float32Array(rows.map((r) => (typeof r[name] === 'number' ? (r[name] as number) : NaN))), min: 0, max: 0 };
  });
  const labels: string[] = [];
  const personId = new Uint32Array(
    rows.map((r) => {
      const w = r.who ?? '';
      let i = labels.indexOf(w);
      if (i < 0) i = labels.push(w) - 1;
      return i;
    }),
  );
  return {
    id: 't',
    name: 't',
    count: rows.length,
    attrs,
    px: new Float32Array(rows.length),
    py: new Float32Array(rows.length),
    pz: new Float32Array(rows.length),
    time: new Float32Array(rows.map((r) => r.time)),
    personId,
    personLabels: labels,
    personTeam: null,
    sessionId: null,
    sessionLabels: [],
  } as unknown as Dataset;
}

export const person = (d: Dataset, label: string) => d.personLabels.indexOf(label);
