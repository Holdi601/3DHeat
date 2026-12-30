/**
 * The converter's own verdict on a match (docs/converters.md "The verdict"): `selfCheck.check` of the match document,
 * the same object as the table's footer key `heat3d_check`. It knows the game, never the level the viewer lays under
 * the data, so Map check shows it beside its own findings, not as one of them.
 */

export interface FileCheckItem {
  id: string;
  ok: boolean | null;
  text: string;
  value?: number | string | null;
  expected?: number | string | null;
}

export interface FileCheck {
  verdict: 'good' | 'incomplete';
  reasons: string[];
  unknown: string[];
  checks: FileCheckItem[];
  game: string | null;
}

/** The verdict a match document carries, or null (a file from an older converter has none). */
export function fileCheckOf(doc: unknown): FileCheck | null {
  if (!doc || typeof doc !== 'object') return null;
  const self = (doc as { selfCheck?: unknown }).selfCheck;
  const c = self && typeof self === 'object' ? (self as { check?: unknown }).check : null;
  if (!c || typeof c !== 'object') return null;
  const j = c as Record<string, unknown>;
  if (j.verdict !== 'good' && j.verdict !== 'incomplete') return null;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const checks = (Array.isArray(j.checks) ? j.checks : []).flatMap((x): FileCheckItem[] => {
    if (!x || typeof x !== 'object') return [];
    const k = x as Record<string, unknown>;
    if (typeof k.id !== 'string') return [];
    const scalar = (v: unknown) => (typeof v === 'number' || typeof v === 'string' ? v : null);
    return [{ id: k.id, ok: k.ok === true ? true : k.ok === false ? false : null, text: typeof k.text === 'string' ? k.text : '', value: scalar(k.value), expected: scalar(k.expected) }];
  });
  return { verdict: j.verdict, reasons: strings(j.reasons), unknown: strings(j.unknown), checks, game: typeof j.game === 'string' ? j.game : null };
}
