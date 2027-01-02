/**
 * Release notes as text a person reads: the headings, points and words of a
 * release's Markdown, without its marks. The tools' own windows read them the
 * same way (tools/extractor-kit/app/dialogs.py): what stands before a heading
 * "Details" is for everybody, the rest is folded away at first.
 */

export interface NoteBlock {
  kind: 'head' | 'item' | 'text';
  /** How deep a point lies under another (0-2). */
  depth: number;
  spans: NoteSpan[];
}
export interface NoteSpan {
  text: string;
  style: '' | 'b' | 'code';
}

const INLINE = /\*\*(.+?)\*\*|__(.+?)__|`([^`]+)`|!?\[([^\]]*)\]\([^)\s]+[^)]*\)/g;

/** A line of Markdown as plain and bold pieces; a link leaves its words. */
export function noteSpans(line: string): NoteSpan[] {
  const out: NoteSpan[] = [];
  const plain = (text: string) => text && out.push({ text, style: '' });
  let at = 0;
  for (const m of line.matchAll(INLINE)) {
    plain(line.slice(at, m.index));
    at = m.index + m[0].length;
    const bold = m[1] ?? m[2];
    if (bold) for (const s of noteSpans(bold)) out.push({ text: s.text, style: s.style || 'b' });
    else if (m[3]) out.push({ text: m[3], style: 'code' });
    else plain((m[4] ?? '').replace(/[`*]/g, ''));
  }
  plain(line.slice(at));
  return out;
}

/** The notes as blocks: wrapped lines joined, comments, rules and fences left out. */
export function noteBlocks(md: string): NoteBlock[] {
  const raw: { kind: NoteBlock['kind']; depth: number; text: string }[] = [];
  let fresh = true;
  for (const line of md.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)) {
    const head = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    const item = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)/.exec(line);
    if (!line.trim() || /^\s*([-*_]\s*){3,}$/.test(line) || line.trim().startsWith('```')) fresh = true;
    else if (head) {
      raw.push({ kind: 'head', depth: 0, text: head[1] });
      fresh = true;
    } else if (item) {
      raw.push({ kind: 'item', depth: Math.min(2, Math.floor(item[1].replace(/\t/g, '    ').length / 2)), text: item[2].trim() });
      fresh = false;
    } else if (fresh || !raw.length) {
      raw.push({ kind: 'text', depth: 0, text: line.trim() });
      fresh = false;
    } else raw[raw.length - 1].text += ` ${line.trim()}`;
  }
  return raw.filter((b) => b.text).map((b) => ({ kind: b.kind, depth: b.depth, spans: noteSpans(b.text) }));
}

const words = (b: NoteBlock) => b.spans.map((s) => s.text).join('').trim();

/**
 * The part for everybody and the folded one. A first heading that only says
 * the version again (`## 0.4.0`) goes: the window says it above the notes.
 */
export function noteParts(md: string, version = ''): { short: NoteBlock[]; more: NoteBlock[] } {
  let blocks = noteBlocks(md);
  if (version && blocks[0]?.kind === 'head' && words(blocks[0]).replace(/^v/i, '').startsWith(version)) blocks = blocks.slice(1);
  const at = blocks.findIndex((b) => b.kind === 'head' && words(b).toLowerCase() === 'details');
  if (at < 0) return { short: blocks, more: [] };
  // Nothing before it: nothing is hidden.
  return at === 0 ? { short: blocks.slice(1), more: [] } : { short: blocks.slice(0, at), more: blocks.slice(at + 1) };
}
