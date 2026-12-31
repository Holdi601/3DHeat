/**
 * Where the reports of this PC are kept until they are answered: the list, the secret that proves they are its own,
 * and the ZIPs waiting to be sent. The app: files in its data folder (`report_kit.rs`). A browser: its local storage,
 * and IndexedDB for the ZIPs.
 */

import { rawAnswer } from '../data/native/rawAnswer';

interface Tauri {
  invoke(cmd: string, args?: unknown, options?: { headers?: Record<string, string> }): Promise<unknown>;
}
export function tauri(): Tauri | null {
  return (globalThis as unknown as { __TAURI_INTERNALS__?: Tauri }).__TAURI_INTERNALS__ ?? null;
}

const KEY = { mine: 'heat3d.reports.mine', reporter: 'heat3d.reports.reporter' };
export type Name = keyof typeof KEY;

export async function readText(name: Name): Promise<string | null> {
  const t = tauri();
  if (t) return (await t.invoke('reports_read', { name })) as string | null;
  return localStorage.getItem(KEY[name]);
}

export async function writeText(name: Name, text: string): Promise<void> {
  const t = tauri();
  if (t) await t.invoke('reports_write', { name, text });
  else localStorage.setItem(KEY[name], text);
}

function zips<T>(mode: IDBTransactionMode, ask: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((ok, no) => {
    const open = indexedDB.open('heat3d-reports', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('zip');
    open.onerror = () => no(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('zip', mode);
      const r = ask(tx.objectStore('zip'));
      tx.oncomplete = () => (db.close(), ok(r.result));
      tx.onerror = tx.onabort = () => (db.close(), no(tx.error ?? r.error));
    };
  });
}

/** Pieces handed to the app. */
const PIECE = 8 << 20;

export async function putZip(id: string, zip: Blob, said: (done: number, all: number) => void = () => {}): Promise<void> {
  const t = tauri();
  if (!t) return void (await zips('readwrite', (s) => s.put(zip, id)));
  for (let at = 0; at < zip.size; at += PIECE) {
    await t.invoke('reports_zip_add', await zip.slice(at, at + PIECE).arrayBuffer(), { headers: { 'x-id': id, 'x-at': String(at) } });
    said(Math.min(zip.size, at + PIECE), zip.size);
  }
}

/** `len` bytes from `from`; null when the ZIP is gone. */
export async function readZip(id: string, from: number, len: number): Promise<Blob | null> {
  const t = tauri();
  if (!t) return ((await zips('readonly', (s) => s.get(id))) as Blob | undefined)?.slice(from, from + len) ?? null;
  const out: ArrayBuffer[] = [];
  for (let at = from; at < from + len; at += PIECE) {
    const b = rawAnswer(await t.invoke('reports_zip_read', { id, from: at, len: Math.min(PIECE, from + len - at) }).catch(() => null)) as ArrayBuffer | null;
    if (!b) return null;
    out.push(b);
  }
  return new Blob(out);
}

/** Every ZIP but these goes. */
export async function keepZips(ids: string[]): Promise<void> {
  const t = tauri();
  if (t) return void (await t.invoke('reports_zip_keep', { ids }));
  if (typeof indexedDB === 'undefined') return;
  for (const k of await zips('readonly', (s) => s.getAllKeys())) if (!ids.includes(String(k))) await zips('readwrite', (s) => s.delete(k));
}

/** This PC's secret, made once: whoever has it reads and answers these reports. The relay keeps only what it signs with it. */
export async function reporter(): Promise<string> {
  const kept = await readText('reporter').catch(() => null);
  if (kept && /^[0-9a-f]{64}$/.test(kept)) return kept;
  const made = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await writeText('reporter', made);
  return made;
}
