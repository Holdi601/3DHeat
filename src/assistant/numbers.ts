/**
 * Numbers in the assistant's answer have to come from the program's counts.
 * A number is backed when it is one the model was given (rounded as it wrote
 * it), or a share, ratio, sum or difference of two that belong together.
 */

export function numbersIn(s: string): { value: number; digits: number; text: string }[] {
  const out: { value: number; digits: number; text: string }[] = [];
  // Times (4:27) are read as their seconds; stand-ins (P3) are not numbers.
  for (const m of s.matchAll(/(?<![\p{L}\p{N}_.,:])(\d+):(\d{2})(?::(\d{2}))?(?![\p{N}:])|(?<![\p{L}\p{N}_:])\d[\d.,\u00a0\u202f]*(?:\d)?/gu)) {
    const text = m[0].replace(/[.,\u00a0\u202f]+$/, '');
    if (m[1] !== undefined) {
      out.push({ value: m[3] === undefined ? Number(m[1]) * 60 + Number(m[2]) : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]), digits: 0, text });
      continue;
    }
    const plain = text.replace(/[\u00a0\u202f]/g, '');
    // A separator before exactly three digits groups thousands; any other is the decimal point.
    const grouped = /^\d{1,3}([.,]\d{3})+$/.test(plain);
    const reads = grouped ? [plain.replace(/[.,]/g, ''), ...(plain.match(/[.,]/g)!.length === 1 ? [plain.replace(',', '.')] : [])] : [plain.replace(/[.,](?=\d{3}(?:[.,]|$))/g, '').replace(',', '.')];
    const v = Number(reads[0]);
    if (Number.isFinite(v)) out.push({ value: v, digits: grouped ? 0 : (reads[0].split('.')[1]?.length ?? 0), text });
  }
  return out;
}

/**
 * What the model was given. A share or a difference is only backed by two
 * numbers that belong together - the same measure within one result, or the
 * totals of two results: with any two of a hundred numbers, nearly every
 * percentage could be made up.
 */
export class Counted {
  readonly all = new Set<number>();
  readonly groups: number[][] = [];
  private readonly totals = new Map<string, number[]>();

  /** Every number in it, by itself. */
  add(v: unknown): void {
    if (typeof v === 'number' && Number.isFinite(v)) this.all.add(Math.abs(v));
    else if (typeof v === 'string') for (const n of numbersIn(v)) this.all.add(n.value);
    else if (Array.isArray(v)) {
      this.all.add(v.length);
      for (const x of v) this.add(x);
    } else if (v && typeof v === 'object') for (const x of Object.values(v)) this.add(x);
  }

  /** A command's result: its numbers, and which of them belong together. */
  result(v: unknown): void {
    this.add(v);
    const by = new Map<string, number[]>();
    const total = (v as { total?: unknown } | null)?.total;
    const walk = (x: unknown) => {
      if (Array.isArray(x)) x.forEach(walk);
      else if (x && typeof x === 'object')
        for (const [k, n] of Object.entries(x)) {
          if (typeof n !== 'number') walk(n);
          else if (!PLACE.has(k)) by.set(k, [...(by.get(k) ?? []), Math.abs(n)]);
          if (typeof n === 'number' && (x as { label?: unknown }).label === 'total') this.totals.set(k, [...(this.totals.get(k) ?? []), n].slice(-8));
        }
    };
    walk(v);
    by.delete('total');
    for (const g of by.values()) this.groups.push(typeof total === 'number' ? [...g, total] : g);
  }

  pairs(): number[][] {
    return [...this.groups, ...this.totals.values()];
  }
}

/** Measures of a place, not of how much: a ratio of two of them says nothing. */
const PLACE = new Set(['x', 'z', 'radius', 'number', 'kd']);

/** The numbers of `answer` that nothing in `known` backs, as written. */
export function unbacked(answer: string, known: Counted): string[] {
  const list = [...known.all];
  const near = (a: number, want: number, digits: number) => Math.abs(a - want) <= 0.5 * 10 ** -digits + 1e-9 || (digits === 0 && want >= 1000 && Math.abs(a - want) / want < 0.005);
  const groups = known.pairs();
  return numbersIn(answer)
    .filter(({ value, digits }) => {
      // Counting words ("the 2 sides", "3 steps") say nothing about the data.
      if (digits === 0 && value <= 3) return false;
      if (list.some((k) => near(k, value, digits) || near(k * 100, value, digits))) return false;
      for (const g of groups)
        for (const a of g)
          for (const b of g) {
            if (near(a - b, value, digits) || near(a + b, value, digits)) return false;
            if (b && (near(a / b, value, digits) || near((100 * a) / b, value, digits) || near(100 * (a / b - 1), value, digits) || near((100 * a) / (a + b), value, digits))) return false;
          }
      return true;
    })
    .map((n) => n.text);
}

/** The answer without the sentences those numbers stand in. */
export function withoutUnbacked(answer: string, known: Counted): { text: string; left: number } {
  const parts = answer.match(/[^\n.!?]*(?:[.,!?:](?=\S)[^\n.!?]*)*(?:[.!?]+|\n+|$)\s*/g)?.filter((x) => x) ?? [answer];
  const keep = parts.filter((p) => !unbacked(p, known).length);
  return { text: keep.join('').trim(), left: parts.length - keep.length };
}
