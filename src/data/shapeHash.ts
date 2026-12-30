/**
 * A level's shape in a few characters: a hash over its geometry arrays (vertices, texture coordinates, tiles,
 * blend weights, colours, index sets), made in the model worker as it finishes a level.
 *
 * When the same level is read again only for its textures (`ui/panels/levelSurfaces.ts`: its surface maps at Level
 * detail Full), the worker compares the new level's hash with the drawn one's and, where they match, sends no
 * geometry back: the page then neither receives nor compares nor frees hundreds of megabytes it already draws. Those
 * big arrays, thrown away at once, were what held the frame (a V8 array-buffer sweep of 170 ms).
 */

/** Two 32-bit lanes over every array's words, with each array's length: equal hashes mean equal arrays. */
export function shapeHash(arrays: readonly (ArrayBufferView | null | undefined)[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9747b28c;
  const mix = (v: number) => {
    h1 = Math.imul(h1 ^ v, 0x01000193);
    h2 = Math.imul(h2 ^ v, 0x5bd1e995) ^ (h2 >>> 15);
  };
  for (const a of arrays) {
    if (!a) {
      mix(0xffffffff);
      continue;
    }
    mix(a.byteLength);
    let bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    // A view off a 4-byte boundary (a subarray of 16-bit tiles) is copied to one on it: the same values, the same hash.
    if ((a.byteOffset & 3) !== 0) bytes = bytes.slice();
    const words = a.byteLength >> 2;
    const w = new Uint32Array(bytes.buffer, bytes.byteOffset, words);
    for (let i = 0; i < words; i++) mix(w[i]);
    for (let i = words << 2; i < a.byteLength; i++) mix(bytes[i]);
  }
  return `${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}`;
}

/** The shape hash of each level the model loader produced, by its vertex array (the level keeps that array). */
const shapes = new WeakMap<object, string>();

export function rememberShape(vertices: object, shape: string | undefined): void {
  if (shape) shapes.set(vertices, shape);
}

/** The shape hash a level's vertex array was made with; undefined for one from elsewhere. */
export function shapeOf(vertices: object | null | undefined): string | undefined {
  return vertices ? shapes.get(vertices) : undefined;
}
