/**
 * The page's workers in tests: each worker file bundled as the build does it and run in a thread of its own (Node's),
 * so a test runs the search in the threads and over the copies it has in the browser. A worker's own workers too.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Worker as Thread } from 'node:worker_threads';
import { rolldown } from 'rolldown';
import { vi } from 'vitest';

/** `Worker` as the browser has it, over Node's threads; `CODE` is where the bundles are. */
const SHIM = (dir: string) => `
const NodeThreads = require('node:worker_threads');
const NodePath = require('node:path');
globalThis.Worker = class {
  constructor(url) {
    this.onmessage = null; this.onerror = null;
    const name = String(url).replace(/^file:\\/\\/\\/src\\//, '').replace(/[\\\\/]/g, '__') + '.cjs';
    this.inner = new NodeThreads.Worker(NodePath.join(${JSON.stringify(dir)}, name), { resourceLimits: { maxOldGenerationSizeMb: 8000 } });
    this.inner.on('message', (data) => this.onmessage && this.onmessage({ data }));
    this.inner.on('error', (e) => this.onerror && this.onerror({ message: String(e && e.stack || e) }));
  }
  postMessage(m, t) { this.inner.postMessage(m, t); }
  terminate() { this.inner.terminate(); }
};
if (NodeThreads.parentPort) {
  globalThis.self = globalThis;
  globalThis.postMessage = (m, t) => NodeThreads.parentPort.postMessage(m, t);
  NodeThreads.parentPort.on('message', (data) => globalThis.onmessage && globalThis.onmessage({ data }));
}
`;

/** Bundles these worker files (paths from `src/`) and puts `Worker` in place; returns how to undo it. */
export async function withThreads(files: string[]): Promise<() => void> {
  const src = resolve(__dirname, '..');
  const dir = mkdtempSync(join(tmpdir(), 'heat3d-workers-'));
  for (const f of files) {
    const plugins = [
      {
        name: 'as-built',
        transform: (code: string, id: string) => {
          let out = code;
          // The catalogs Vite's glob brings in are the page's: a worker says nothing.
          if (out.includes('import.meta.glob')) out = out.replace(/import\.meta\.glob(<[^(]*>)?\(/g, '(() => ({}))(');
          // A worker's address, by its place under src.
          if (out.includes('import.meta.url')) {
            const at = resolve(id, '..').slice(src.length).replace(/\\/g, '/');
            out = out.replace(/import\.meta\.url/g, JSON.stringify(`file:///src${at}/x`));
          }
          return out === code ? null : out;
        },
      },
    ];
    const b = await rolldown({ input: join(src, f), logLevel: 'silent', platform: 'node', plugins, transform: { define: { 'import.meta.env': '({})' } } });
    const { output } = await b.generate({ format: 'cjs' });
    writeFileSync(join(dir, `${f.replace(/[\\/]/g, '__')}.cjs`), `${SHIM(dir)}\n${output[0].code}`);
  }
  class PageWorker {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    onerror: ((e: { message: string }) => void) | null = null;
    private readonly inner: Thread;
    constructor(url: URL | string) {
      const at = decodeURIComponent(String(url)).replace(/\\/g, '/');
      const name = at.slice(at.lastIndexOf('/src/') + 5).replace(/\//g, '__');
      this.inner = new Thread(join(dir, `${name}.cjs`), { resourceLimits: { maxOldGenerationSizeMb: 8000 } });
      this.inner.on('message', (data) => this.onmessage?.({ data }));
      this.inner.on('error', (e) => this.onerror?.({ message: String((e as Error).stack ?? e) }));
    }
    postMessage(m: unknown, t?: ArrayBuffer[]): void {
      this.inner.postMessage(m, t);
    }
    terminate(): void {
      void this.inner.terminate();
    }
  }
  vi.stubGlobal('Worker', PageWorker);
  return () => {
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  };
}

/** The search's thread and those it starts. */
export const SEARCH_WORKERS = ['insights/away/worker.ts', 'insights/worker.ts', 'insights/behaviour/worker.ts', 'insights/cqb/worker.ts'];
