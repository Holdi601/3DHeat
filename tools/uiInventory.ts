/**
 * Everything a user can reach in the viewer, read from the source: per tab
 * its side panel sections, in every section its controls, every labelled
 * control anywhere under App.tsx, every shortcut with its keys and tabs, and
 * every action of the command palette. `src/ui/shell/uiInventory.json` keeps
 * it as it was before a rework of the layout, and
 * `src/ui/shell/uiInventory.test.ts` fails when something in it can no
 * longer be found, so a rework moves things and loses none.
 *
 * `node tools/uiInventory.ts` prints what is lost and what is new;
 * `node tools/uiInventory.ts --update` adds what is new to the kept file (it
 * never takes anything out: that is written down in the test, with a reason).
 */

import { parseAst } from 'rolldown/parseAst';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildCommandIndex } from './commandIndex.ts';

export interface UiInventory {
  /** Each tab's sections, by the message keys of their titles, a nested one as `outer > inner`. */
  tabs: Record<string, string[]>;
  /** Each section's controls, by the message keys of their labels, whatever tab it is on. */
  sections: Record<string, string[]>;
  /** Every control drawn anywhere in the viewer, in a section or over the view, by its label's or tooltip's message key. */
  controls: string[];
  /** The components App.tsx draws itself: the bars, windows, overlays and panels. */
  parts: string[];
  /** Every component drawn anywhere under App.tsx: where a part may have moved to. Not kept in the file. */
  drawn?: string[];
  /** The shortcuts: `keys @ tabs`. */
  shortcuts: Record<string, string>;
  /** The command palette's own actions, by id. */
  actions: string[];
}

type Node = { type: string; [k: string]: unknown };
/** Wrappers that draw nothing of their own: a layout may do without them. */
const WRAPPERS = new Set(['Staged', 'More', 'TaskGroup', 'Segmented', 'Movable']);
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && typeof (v as Node).type === 'string';

/** Elements a click or a key works, besides components named like one. */
const CONTROL = /^(button|input|select|textarea|summary|label|a)$|(Button|Check|Slider|Select|Segmented|Box|Field|Picker|Toggle|Pick|CloseX)$/;
/** The attributes that name a control. */
const NAMES = new Set(['label', 'title', 'aria-label', 'data-tip', 'placeholder']);

function children(n: Node, visit: (c: Node) => void): void {
  for (const [k, v] of Object.entries(n)) {
    if (k === 'type' || k === 'start' || k === 'end') continue;
    if (Array.isArray(v)) {
      for (const c of v) if (isNode(c)) visit(c);
    } else if (isNode(v)) visit(v);
  }
}

/** The message keys written in an expression: every string that is a message, `t('k')` or in a condition. */
function keysIn(e: Node, isKey: (k: string) => boolean, out: Set<string>): void {
  if (e.type === 'Literal' && typeof e.value === 'string' && isKey(e.value)) out.add(e.value);
  // A handler's own strings are not the control's name.
  if (e.type === 'ArrowFunctionExpression' || e.type === 'FunctionExpression') return;
  children(e, (c) => keysIn(c, isKey, out));
}

function resolveModule(dir: string, spec: string): string | null {
  const base = resolve(dir, spec);
  for (const p of [base, `${base}.tsx`, `${base}.ts`, join(base, 'index.tsx'), join(base, 'index.ts')]) if (existsSync(p) && /\.tsx?$/.test(p)) return p;
  return null;
}

const sorted = (x: Iterable<string>) => [...new Set(x)].sort();

/** The viewer's controls as its source has them now. */
export async function buildUiInventory(root: string): Promise<UiInventory> {
  const src = join(root, 'src');
  const english: Record<string, string> = {};
  const en = join(src, 'i18n', 'locales', 'en');
  for (const f of readdirSync(en)) if (f.endsWith('.json')) Object.assign(english, JSON.parse(readFileSync(join(en, f), 'utf8')));
  const isKey = (k: string) => typeof english[k] === 'string';

  const tabs: Record<string, Set<string>> = {};
  const sections: Record<string, Set<string>> = {};
  for (const e of buildCommandIndex(root)) {
    const path = e.path.join(' > ');
    (tabs[e.tab] ??= new Set()).add(path);
    const s = (sections[path] ??= new Set());
    if (e.label) s.add(e.label);
  }

  // Every component drawn under App.tsx, followed through the imports, and the controls in their modules.
  const controls = new Set<string>();
  const parts = new Set<string>();
  const drawn = new Set<string>();
  const app = join(src, 'App.tsx');
  const seen = new Set<string>();
  const visitFile = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const ast = parseAst(readFileSync(file, 'utf8'), { lang: file.endsWith('x') ? 'tsx' : 'ts' }) as unknown as Node;
    const imports = new Map<string, string>();
    for (const st of ast.body as Node[]) {
      if (st.type !== 'ImportDeclaration') continue;
      const spec = (st.source as Node).value as string;
      const target = spec.startsWith('.') ? resolveModule(dirname(file), spec) : null;
      if (target) for (const sp of st.specifiers as Node[]) imports.set((sp.local as Node).name as string, target);
    }
    const walk = (n: Node) => {
      if (n.type === 'ImportExpression' && isNode(n.source) && typeof n.source.value === 'string' && file.endsWith('x')) {
        // A window drawn once asked for: `lazy(() => import('./Window'))`.
        const target = n.source.value.startsWith('.') ? resolveModule(dirname(file), n.source.value) : null;
        if (target?.endsWith('x')) visitFile(target);
      }
      if (n.type === 'JSXElement') {
        const open = n.openingElement as Node;
        const name = open.name as Node;
        const tag = name.type === 'JSXIdentifier' ? (name.name as string) : '';
        if (/^[A-Z]/.test(tag)) {
          if (file === app && !WRAPPERS.has(tag)) parts.add(tag);
          drawn.add(tag);
          const from = imports.get(tag);
          if (from) visitFile(from);
        }
        if (CONTROL.test(tag)) {
          for (const a of open.attributes as Node[])
            if (a.type === 'JSXAttribute' && NAMES.has((a.name as Node).name as string) && isNode(a.value)) keysIn(a.value, isKey, controls);
          for (const c of n.children as Node[]) if (c.type === 'JSXExpressionContainer') keysIn(c.expression as Node, isKey, controls);
        }
      }
      // Options and tool tables: `{ value, label: t('...') }`, `{ id, label: '...' }`.
      if (n.type === 'Property' && (n.key as Node).type === 'Identifier' && (n.key as Node).name === 'label' && isNode(n.value)) keysIn(n.value, isKey, controls);
      children(n, walk);
    };
    walk(ast);
  };
  visitFile(app);

  const { SHORTCUTS, placesOf, comboText } = (await import(pathToFileURL(join(src, 'ui/shell/shortcuts.ts')).href)) as typeof import('../src/ui/shell/shortcuts.ts');
  const shortcuts: Record<string, string> = {};
  for (const s of [...SHORTCUTS].sort((a, b) => (a.id < b.id ? -1 : 1))) shortcuts[s.id] = `${s.keys.map(comboText).join(' / ')} @ ${placesOf(s).join(' ')}`;

  const palette = readFileSync(join(src, 'ui/shell/commands.ts'), 'utf8');
  const actions = sorted([...palette.matchAll(/\baction\(\s*(?:'([\w.]+)'|`([\w.]+)\$\{)/g)].map((m) => m[1] ?? `${m[2]}*`));

  const flat = (r: Record<string, Set<string>>) => Object.fromEntries(Object.keys(r).sort().map((k) => [k, sorted(r[k])]));
  return { tabs: flat(tabs), sections: flat(sections), controls: sorted(controls), parts: sorted(parts), drawn: sorted(drawn), shortcuts, actions };
}

/** What `was` has and `now` has not, one line each, as `kind|...`: the ids the test's list of what left on purpose uses. */
export function lostFrom(was: UiInventory, now: UiInventory): string[] {
  const lost: string[] = [];
  const has = (list: string[] | undefined) => new Set(list ?? []);
  for (const [tab, list] of Object.entries(was.tabs)) {
    const n = has(now.tabs[tab]);
    for (const s of list) if (!n.has(s)) lost.push(`section|${tab}|${s}`);
  }
  // A control may move to another section or out over the view: lost only when it is nowhere.
  const everywhere = new Set([...now.controls, ...Object.values(now.sections).flat()]);
  for (const [path, list] of Object.entries(was.sections)) for (const c of list) if (!everywhere.has(c)) lost.push(`control|${path}|${c}`);
  for (const c of was.controls) if (!everywhere.has(c)) lost.push(`control||${c}`);
  const parts = has(now.drawn ?? now.parts);
  for (const p of was.parts) if (!parts.has(p)) lost.push(`part|${p}`);
  for (const [id, text] of Object.entries(was.shortcuts)) {
    const n = now.shortcuts[id];
    if (!n) {
      lost.push(`shortcut|${id}`);
      continue;
    }
    const [keys, at] = text.split(' @ ');
    const [nk, na] = n.split(' @ ');
    const k = new Set(nk.split(' / '));
    for (const x of keys.split(' / ')) if (!k.has(x)) lost.push(`shortcut|${id}|key ${x}`);
    const a = new Set(na.split(' '));
    for (const x of at.split(' ')) if (!a.has(x)) lost.push(`shortcut|${id}|on ${x}`);
  }
  const act = has(now.actions);
  for (const x of was.actions) if (!act.has(x)) lost.push(`action|${x}`);
  return lost;
}

/** `was` with everything new in `now` added. */
export function mergeInventory(was: UiInventory, now: UiInventory): UiInventory {
  const both = (a: Record<string, string[]>, b: Record<string, string[]>) =>
    Object.fromEntries(sorted([...Object.keys(a), ...Object.keys(b)]).map((k) => [k, sorted([...(a[k] ?? []), ...(b[k] ?? [])])]));
  return {
    tabs: both(was.tabs, now.tabs),
    sections: both(was.sections, now.sections),
    controls: sorted([...was.controls, ...now.controls]),
    parts: sorted([...was.parts, ...now.parts]),
    shortcuts: Object.fromEntries(sorted([...Object.keys(was.shortcuts), ...Object.keys(now.shortcuts)]).map((k) => [k, was.shortcuts[k] ?? now.shortcuts[k]])),
    actions: sorted([...was.actions, ...now.actions]),
  };
}

export const INVENTORY_FILE = 'src/ui/shell/uiInventory.json';

if (process.argv[1] && /uiInventory\.ts$/.test(process.argv[1])) {
  const root = resolve(import.meta.dirname, '..');
  const file = join(root, INVENTORY_FILE);
  const now = await buildUiInventory(root);
  const was: UiInventory = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as UiInventory) : { tabs: {}, sections: {}, controls: [], parts: [], shortcuts: {}, actions: [] };
  for (const x of lostFrom(was, now)) console.log(`lost  ${x}`);
  for (const x of lostFrom(now, { ...was, drawn: undefined })) console.log(`new   ${x}`);
  if (process.argv.includes('--update')) {
    writeFileSync(file, `${JSON.stringify(mergeInventory(was, now), null, 1)}\n`);
    console.log(`written ${INVENTORY_FILE}`);
  }
}
