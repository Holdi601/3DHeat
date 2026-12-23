/**
 * The buffers of the typed arrays in a value (objects and arrays, a few levels deep): handed over with the result
 * rather than copied. A copy is made on the page's thread as the message arrives, and a level's part runs and plant
 * shapes copied there were a 50-70 ms frame.
 */
export function buffersIn(value: unknown, into = new Set<ArrayBuffer>(), depth = 6): Set<ArrayBuffer> {
  if (!value || typeof value !== 'object') return into;
  if (ArrayBuffer.isView(value)) {
    if (value.buffer instanceof ArrayBuffer) into.add(value.buffer);
    return into;
  }
  if (depth <= 0) return into;
  if (Array.isArray(value)) {
    for (const v of value) if (v && typeof v === 'object') buffersIn(v, into, depth - 1);
    return into;
  }
  if (value instanceof Blob || value instanceof Map || value instanceof Set) return into;
  for (const v of Object.values(value)) if (v && typeof v === 'object') buffersIn(v, into, depth - 1);
  return into;
}
