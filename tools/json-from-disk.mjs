/**
 * For test runs only: a collection of JSON files (`import.meta.glob('./x/*.json', { import: 'default' })`) is read from
 * disk where it is used. As modules, every one of them is loaded again for every test file: the English texts alone
 * were more than half of all modules a full run loaded, inside the time limit of whichever test came first.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Paths of the files a pattern means, as the pattern begins (`./locales/de/data.json`), `*` standing for one name. */
function files(base, pattern) {
  let found = [''];
  for (const part of pattern.split('/')) {
    const name = new RegExp(`^${part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '[^/]*')}$`);
    found = found.flatMap((at) => {
      if (!part.includes('*')) return [at + part + '/'];
      return readdirSync(resolve(base, at)).filter((n) => name.test(n)).map((n) => `${at}${n}/`);
    });
  }
  return found.map((p) => p.slice(0, -1));
}

/** What `import.meta.glob` gives for JSON files with `import: 'default'`. */
export function jsonFiles(url, patterns, { eager = false } = {}) {
  const base = dirname(fileURLToPath(url));
  const all = [patterns].flat();
  const not = new Set(all.filter((p) => p.startsWith('!')).flatMap((p) => files(base, p.slice(1))));
  const read = (p) => JSON.parse(readFileSync(resolve(base, p), 'utf8'));
  const kept = [...new Set(all.filter((p) => !p.startsWith('!')).flatMap((p) => files(base, p)))].filter((p) => !not.has(p)).sort();
  return Object.fromEntries(kept.map((p) => [p, eager ? read(p) : async () => read(p)]));
}

/** The source with its JSON collections read from disk; null when it has none. */
export function rewrite(code) {
  let out = '';
  let at = 0;
  for (const m of code.matchAll(/import\.meta\.glob(?:<[^()]*>)?\(/g)) {
    let end = m.index + m[0].length;
    for (let open = 1; open > 0 && end < code.length; end++) open += code[end] === '(' ? 1 : code[end] === ')' ? -1 : 0;
    const args = code.slice(m.index + m[0].length, end - 1);
    const patterns = [...args.matchAll(/['"`]([^'"`]*\/[^'"`]*)['"`]/g)].map((p) => p[1]);
    if (!/import:\s*'default'/.test(args) || !patterns.length || patterns.some((p) => !/^!?\.\.?\/.*\.json$/.test(p) || p.includes('**'))) continue;
    out += `${code.slice(at, m.index)}globalThis.__heat3dJsonFiles(import.meta.url, ${args})`;
    at = end;
  }
  return at ? out + code.slice(at) : null;
}

/** The Vite plugin: before Vite looks at the collections itself. */
export function jsonFromDisk() {
  return {
    name: 'heat3d-json-from-disk',
    enforce: 'pre',
    transform(code, id) {
      if (!process.env.VITEST || !/\.tsx?$/.test(id.split('?')[0]) || !code.includes('import.meta.glob')) return null;
      const out = rewrite(code);
      return out === null ? null : { code: out, map: null };
    },
  };
}
