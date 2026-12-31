/**
 * The bytes a desktop command answers with. They come as an ArrayBuffer; but once one request of the page has failed,
 * Tauri's script in the page takes a text channel for every later command, and there the same bytes come as a list of
 * numbers. Read as a buffer that list is garbage: a capture of 240 x 4 points, an exposure of nothing.
 */
export function rawAnswer(v: unknown): ArrayBuffer {
  if (Array.isArray(v)) return Uint8Array.from(v as number[]).buffer;
  return v as ArrayBuffer;
}
