/**
 * Numbers in the assistant's answer have to come from the program's counts.
 * A number is backed when it is one the model was given (rounded as it wrote
 * it), or a share, ratio, sum or difference of two that belong together.
 */

/** A number as a text says it, and where in the text. */
export interface Said {
  value: number;
  digits: number;
  text: string;
  at: number;
  /** A percent sign or word behind it: a share, never a count. */
  percent: boolean;
  /** The other reading of one separator before three digits: 1.125 as a decimal, three places. */
  also?: number;
}

export function numbersIn(s: string): Said[] {
  const out: Said[] = [];
  const percent = (text: string, at: number) => /^[\s\u00a0\u202f]?(%|percent|per cent|prozent)/i.test(s.slice(at + text.length));
  // Times (4:27) are read as their seconds; stand-ins (P3) are not numbers.
  for (const m of s.matchAll(/(?<![\p{L}\p{N}_.,:])(\d+):(\d{2})(?::(\d{2}))?(?![\p{N}:])|(?<![\p{L}\p{N}_:])\d[\d.,\u00a0\u202f]*(?:\d)?/gu)) {
    const text = m[0].replace(/[.,\u00a0\u202f]+$/, '');
    if (m[1] !== undefined) {
      out.push({ value: m[3] === undefined ? Number(m[1]) * 60 + Number(m[2]) : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]), digits: 0, text, at: m.index, percent: false });
      continue;
    }
    const plain = text.replace(/[\u00a0\u202f]/g, '');
    // A separator before exactly three digits groups thousands; any other is the decimal point.
    const grouped = /^[1-9]\d{0,2}([.,]\d{3})+$/.test(plain);
    const read = grouped ? plain.replace(/[.,]/g, '') : /^0[.,]\d+$/.test(plain) ? plain.replace(',', '.') : plain.replace(/[.,](?=\d{3}(?:[.,]|$))/g, '').replace(',', '.');
    const v = Number(read);
    if (Number.isFinite(v)) out.push({ value: v, digits: grouped ? 0 : (read.split('.')[1]?.length ?? 0), text, at: m.index, percent: percent(text, m.index), ...(grouped && plain.match(/[.,]/g)!.length === 1 ? { also: Number(plain.replace(',', '.')) } : {}) });
  }
  return out;
}

/** A number a step counted, and whose it is. */
export interface Source {
  n: number;
  /** The step's id (`Runner`). */
  step: number;
  /** Its line in the step's result, from 0. */
  row: number;
  /** What the line is about, as the model read it; null for a place or a total. */
  label: string | null;
  /** What was counted: `kills`, `rows`, `count` ... */
  key: string;
}

/** Where a number of the answer comes from: one count, or two it was worked out from. None: from the question or the data summary. */
export interface Cite {
  from: Source[];
  /** The count is another line's than the sentence speaks of: whose. */
  whose?: string;
}

/**
 * What the model was given. A share or a difference is only backed by two
 * numbers that belong together - the same measure within one result, or the
 * totals of two results: with any two of a hundred numbers, nearly every
 * percentage could be made up.
 */
export class Counted {
  readonly all = new Set<number>();
  /** Those of them that are from no count: the question, the summary of the data, what a command was given. */
  readonly told = new Set<number>();
  readonly groups: Source[][] = [];
  readonly sources: Source[] = [];
  /** The labels of each step's lines. */
  readonly labels = new Map<number, string[]>();
  private readonly totals = new Map<string, Source[]>();

  /** Every number in it, by itself. */
  add(v: unknown): void {
    this.note(v, [this.all, this.told]);
  }

  private note(v: unknown, into: Set<number>[]): void {
    const put = (n: number) => into.forEach((x) => x.add(n));
    if (typeof v === 'number' && Number.isFinite(v)) put(Math.abs(v));
    else if (typeof v === 'string') for (const n of numbersIn(v)) put(n.value);
    else if (Array.isArray(v)) {
      put(v.length);
      for (const x of v) this.note(x, into);
    } else if (v && typeof v === 'object') for (const x of Object.values(v)) this.note(x, into);
  }

  /** A command's result: its numbers, which of them belong together, and the step they are from. */
  result(v: unknown, step = 0): void {
    this.note(v, [this.all]);
    const by = new Map<string, Source[]>();
    const lines = linesOf(v);
    const names: string[] = [];
    lines.forEach((line, row) => {
      const label = typeof line.label === 'string' && line.label !== 'total' ? line.label : null;
      if (label) names.push(label);
      for (const [key, n] of Object.entries(line)) {
        if (typeof n === 'string' && key === 'text') for (const x of numbersIn(n)) this.sources.push({ n: x.value, step, row, label: null, key });
        if (typeof n !== 'number') continue;
        const s: Source = { n: Math.abs(n), step, row, label, key };
        this.sources.push(s);
        if (!PLACE.has(key)) by.set(key, [...(by.get(key) ?? []), s]);
        if (line.label === 'total') this.totals.set(key, [...(this.totals.get(key) ?? []), s].slice(-8));
      }
    });
    if (step) this.labels.set(step, names);
    const total = (v as { total?: unknown } | null)?.total;
    const all: Source[] = typeof total === 'number' ? [{ n: Math.abs(total), step, row: -1, label: null, key: 'total' }] : [];
    this.sources.push(...all);
    for (const g of by.values()) this.groups.push([...g, ...all]);
  }

  pairs(): Source[][] {
    return [...this.groups, ...this.totals.values()];
  }
}

/** The lines of a result: a list, or the places of `busiest_places`. */
export function linesOf(v: unknown): Record<string, unknown>[] {
  const list = Array.isArray(v) ? v : v && typeof v === 'object' ? (Object.values(v).find(Array.isArray) as unknown[] | undefined) : undefined;
  return (list ?? []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x));
}

/** Measures of a place, not of how much: a ratio of two of them says nothing. */
const PLACE = new Set(['x', 'z', 'radius', 'number', 'kd', 'hit_share', 'slowest', 'slowest_diff', 'brakes_later']);

const near = (a: number, want: number, digits: number) => Math.abs(a - want) <= 0.5 * 10 ** -digits + 1e-9 || (digits === 0 && want >= 1000 && Math.abs(a - want) / want < 0.005);
/** Counting words ("the 2 sides", "3 steps") say nothing about the data. */
const word = (v: number, digits: number) => digits === 0 && v <= 3;

const says = (sentence: string, label: string) => {
  const i = sentence.toLowerCase().indexOf(label.toLowerCase());
  return i >= 0 && !/[\p{L}\p{N}]/u.test(sentence[i - 1] ?? '') && !/[\p{L}\p{N}]/u.test(sentence[i + label.length] ?? '');
};

/** What backs a number said in `sentence`; null when nothing does. */
export function cite(value: number, digits: number, sentence: string, known: Counted, percent = false): Cite | null {
  // The line the sentence is about first, then the later step.
  const rank = (s: Source) => (s.label && says(sentence, s.label) ? 2 : s.label ? 0 : 1);
  // Two counts of one line can be the same number: the one the sentence names ("1 death" is not the 1 player).
  const named = (s: Source) => sentence.toLowerCase().includes(s.key.replace(/s$/, ''));
  const best = (list: Source[][]) => list.map((from) => ({ from, r: Math.min(...from.map(rank)) * 1e6 + Math.max(...from.map((x) => x.step)) + (from.every(named) ? 1.5e6 : from.some((s) => s.key === 'players') ? -0.5 : 0) })).sort((a, b) => b.r - a.r)[0]?.from;
  // "Corner 2" is not the 1.98 s lost.
  // "30%" is not the 30 players either: a share is worked out, or stands in a finding's own sentence.
  const said = known.sources.filter((s) => (word(value, digits) ? s.n === value : near(s.n, value, digits)) && (!percent || s.key === 'text'));
  const direct = best(said.map((s) => [s]));
  const given = !said.length && [...(percent ? known.told : known.all)].some((k) => near(k, value, digits) || near(k * 100, value, digits));
  if (direct && rank(direct[0]) > 0) return { from: direct };
  const shares = known.sources.filter((s) => (/share/.test(s.key) || (!Number.isInteger(s.n) && s.key !== 'kd')) && near(s.n * 100, value, digits)).map((s) => [s]);
  if (word(value, digits)) return { from: [] };
  const two: Source[][] = [];
  for (const g of known.pairs())
    for (const a of g)
      for (const b of g) {
        // A count is always 100% of itself, and says nothing by it.
        if (a === b) continue;
        const [x, y] = [a.n, b.n];
        if (
          near(x - y, value, digits) ||
          near(x + y, value, digits) ||
          (y && (near(x / y, value, digits) || near((100 * x) / y, value, digits) || near(100 * (x / y - 1), value, digits) || near((100 * x) / (x + y), value, digits)))
        )
          two.push([a, b]);
      }
  if (!direct) return given && !(percent && (shares.length || two.length)) ? { from: [] } : shares.length ? { from: best(shares)! } : two.length ? { from: best(two)! } : null;
  // The number is there, but the sentence names others of that list and not the one it was counted for.
  const others = (known.labels.get(direct[0].step) ?? []).some((l) => says(sentence, l));
  const other = best(two);
  if (others && other && other.every((s) => rank(s) > 0)) return { from: other };
  return others ? { from: direct, whose: direct[0].label! } : { from: direct };
}

/** What backs a number as it is written: as a decimal too, where 1.125 may be one. */
export const backing = (n: Said, sentence: string, known: Counted): Cite | null => cite(n.value, n.digits, sentence, known, n.percent) ?? (n.also === undefined ? null : cite(n.also, 3, sentence, known, n.percent));

/** The numbers of `answer` that nothing in `known` backs, as written. */
export function unbacked(answer: string, known: Counted): string[] {
  return numbersIn(answer)
    .filter((n) => !word(n.value, n.digits) && !backing(n, answer, known))
    .map((n) => n.text);
}

const sentences = (answer: string) => answer.match(/[^\n.!?]*(?:[.,!?:](?=\S)[^\n.!?]*)*(?:[.!?]+|\n+|$)\s*/g)?.filter((x) => x) ?? [answer];

/** The answer without the sentences those numbers stand in. */
export function withoutUnbacked(answer: string, known: Counted): { text: string; left: number } {
  const parts = sentences(answer);
  const keep = parts.filter((p) => !unbacked(p, known).length);
  return { text: keep.join('').trim(), left: parts.length - keep.length };
}

/** The answer in pieces: its numbers each with where they come from, the words between them. */
export interface Part {
  text: string;
  cite?: Cite;
}

export function parts(answer: string, known: Counted): Part[] {
  const out: Part[] = [];
  let words = '';
  for (const sentence of sentences(answer)) {
    let at = 0;
    for (const n of numbersIn(sentence)) {
      const c = backing(n, sentence, known);
      if (!c?.from.length) continue;
      if (n.at > at || words) out.push({ text: words + sentence.slice(at, n.at) });
      words = '';
      out.push({ text: n.text, cite: c });
      at = n.at + n.text.length;
    }
    words += sentence.slice(at);
  }
  if (words) out.push({ text: words });
  return out.filter((p) => p.text);
}
