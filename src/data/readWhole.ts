import type { AsyncBuffer } from 'hyparquet';
import { asyncBufferFromFile } from './parquet';

/**
 * Tables up to this size are read in one go when a scan reads them. A scan reads the table's footer and
 * some thirty column chunks: each one a read of its own, and the browser opens and checks the file for
 * every read. On a network share that is slow to open a file (seconds each, on a busy NAS) those opens,
 * not the bytes, were the load's time: one read of the whole table takes one open. A match's table is
 * 5-25 MB.
 */
export const WHOLE_READ_MAX = 64 * 1024 ** 2;

const buffers = new WeakMap<File, AsyncBuffer>();

/**
 * The table as one buffer: the whole of it read once, at its first slice, then every slice served from
 * memory - an ArrayBuffer, which the garbage collector counts, not a copy of the file as a Blob (whose
 * bytes it does not see, so they stayed long after the scan). Past `WHOLE_READ_MAX`, read in parts.
 * The same buffer for the same file while it lives.
 */
export function wholeBuffer(file: File): AsyncBuffer {
  if (file.size > WHOLE_READ_MAX) return asyncBufferFromFile(file);
  let buf = buffers.get(file);
  if (!buf) {
    let bytes: Promise<ArrayBuffer> | null = null;
    buf = {
      byteLength: file.size,
      slice: async (start: number, end?: number) => {
        bytes ??= file.arrayBuffer();
        return (await bytes).slice(start, end ?? file.size);
      },
    };
    buffers.set(file, buf);
  }
  return buf;
}
