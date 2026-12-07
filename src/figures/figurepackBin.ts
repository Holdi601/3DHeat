/**
 * One figure of a local figure pack (`figurepack.ts`) as the servers hand it
 * out: binary rather than the pack file's JSON and base64, and coded so it
 * compresses well (the servers brotli- or gzip-compress it on the way). The
 * same 16-bit positions and indices come back out, bit for bit.
 *
 * Layout: u32 magic, u32 length of a UTF-8 JSON header (the figure without
 * its builds, plus `words`, each build's length in 16-bit words), the header
 * padded to 4 bytes, then each build padded to 4 bytes. A build is coded as
 * the packer wrote it (u16 part count, per part vertex and triangle counts
 * (`WIDE_COUNTS`: triangle counts in two words),
 * per part positions then indices), except that each part's positions are
 * stored axis by axis as differences from the one before, and its indices as
 * differences from the highest index seen so far plus one (both zigzag-coded
 * in 16 bits), and the build's bytes are split into all low bytes, then all
 * high bytes. Neighbouring vertices sit close and new indices mostly count up,
 * so the differences are small and the high bytes mostly zero. A model with
 * materials then has each build's look (`skins`, lengths in `skinWords`), its
 * bytes split the same way; its materials and images are in the header.
 */

/** A pack figure (`MeshFigureData` in `meshfig.ts`; this module stands alone so the servers' config can take it). */
export interface PackFigure {
  lods: (string | Uint16Array)[];
  /** How each build looks (`ModelFigure.skins` in `modelpack.ts`), where the model has materials. */
  skins?: (string | Uint16Array)[];
}

/**
 * Changes when what the servers make of a model changes (2: triangle counts over 65,535 kept, `WIDE_COUNTS`; 3: every
 * primitive of a part read, with its materials, colours and texture coordinates, `skins`; 4: normal and
 * metal/roughness maps, factors and looks, `modelSkin.ts`), so
 * a browser's copy kept for good under the old tag is asked for again.
 */
export const PACK_FIGURE_FORMAT = 4;

/** 'H3FP', little-endian. */
const MAGIC = 0x50463348;

/** A build's 16-bit words: base64 as the pack file holds it, or the words themselves. */
export function lodWords(l: string | Uint16Array): Uint16Array {
  if (typeof l !== 'string') return l;
  const s = atob(l);
  const u8 = new Uint8Array(s.length & ~1);
  for (let i = 0; i < u8.length; i++) u8[i] = s.charCodeAt(i);
  return new Uint16Array(u8.buffer);
}

const zig = (d: number) => ((d << 1) ^ (d >> 31)) & 0xffff;
const unzig = (z: number) => (z >>> 1) ^ -(z & 1);
/** A difference of two 16-bit values, wrapped into -32768..32767. */
const wrap = (d: number) => (d << 16) >> 16;

/**
 * Set on a build's first word (its part count) when each part's triangle count takes two words (low, then high): a
 * part of a full-detail model may have more than 65,535 triangles (its vertices stay within 16 bits). Builds without
 * it read as before.
 */
export const WIDE_COUNTS = 0x8000;

/** A build's part counts: vertices and triangles per part, and where the parts' data starts. Null when the header overruns. */
export function lodCounts(d: Uint16Array): { nv: number[]; nt: number[]; start: number } | null {
  const wide = (d[0] & WIDE_COUNTS) !== 0;
  const n = d[0] & ~WIDE_COUNTS;
  const per = wide ? 3 : 2;
  const start = 1 + n * per;
  if (start > d.length) return null;
  const nv: number[] = [];
  const nt: number[] = [];
  for (let i = 0; i < n; i++) {
    nv.push(d[1 + i * per]);
    nt.push(wide ? d[2 + i * per] + d[3 + i * per] * 0x10000 : d[2 + i * per]);
  }
  return { nv, nt, start };
}

/** Walks a build's parts: `f(offset of positions, vertices, offset of indices, triangles)`. False when the counts overrun. */
function eachPart(d: Uint16Array, f: (po: number, nv: number, io: number, nt: number) => void): boolean {
  const c = lodCounts(d);
  if (!c) return false;
  let o = c.start;
  for (let i = 0; i < c.nv.length; i++) {
    const nv = c.nv[i];
    const nt = c.nt[i];
    if (o + nv * 3 + nt * 3 > d.length) return false;
    f(o, nv, o + nv * 3, nt);
    o += nv * 3 + nt * 3;
  }
  return true;
}

function codeLod(d: Uint16Array): Uint8Array {
  const c = d.slice();
  eachPart(d, (po, nv, io, nt) => {
    for (let a = 0; a < 3; a++) {
      let prev = 0;
      for (let v = 0; v < nv; v++) {
        const x = d[po + v * 3 + a];
        c[po + a * nv + v] = zig(wrap(x - prev));
        prev = x;
      }
    }
    let hw = 0;
    for (let t = 0; t < nt * 3; t++) {
      const x = d[io + t];
      c[io + t] = zig(wrap(hw - x));
      if (x + 1 > hw) hw = x + 1;
    }
  });
  const b = new Uint8Array(c.buffer, c.byteOffset, c.byteLength);
  const out = new Uint8Array(b.length);
  const h = c.length;
  for (let i = 0; i < h; i++) {
    out[i] = b[2 * i];
    out[h + i] = b[2 * i + 1];
  }
  return out;
}

function uncodeLod(b: Uint8Array, words: number): Uint16Array | null {
  const c = new Uint16Array(words);
  for (let i = 0; i < words; i++) c[i] = b[i] | (b[words + i] << 8);
  const d = c.slice();
  const ok = eachPart(c, (po, nv, io, nt) => {
    for (let a = 0; a < 3; a++) {
      let prev = 0;
      for (let v = 0; v < nv; v++) {
        prev = (prev + unzig(c[po + a * nv + v])) & 0xffff;
        d[po + v * 3 + a] = prev;
      }
    }
    let hw = 0;
    for (let t = 0; t < nt * 3; t++) {
      const x = (hw - unzig(c[io + t])) & 0xffff;
      d[io + t] = x;
      if (x + 1 > hw) hw = x + 1;
    }
  });
  return ok ? d : null;
}

const pad4 = (n: number) => (n + 3) & ~3;

/** A build's skin words (`PackFigure.skins`) as bytes: all low bytes, then all high bytes. */
function codeSkin(d: Uint16Array): Uint8Array {
  const b = new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  const out = new Uint8Array(b.length);
  const h = d.length;
  for (let i = 0; i < h; i++) {
    out[i] = b[2 * i];
    out[h + i] = b[2 * i + 1];
  }
  return out;
}

function uncodeSkin(b: Uint8Array, words: number): Uint16Array {
  const c = new Uint16Array(words);
  for (let i = 0; i < words; i++) c[i] = b[i] | (b[words + i] << 8);
  return c;
}

/** A pack figure as the servers send it (before compression); its skins, where it has them, after its builds. */
export function encodePackFigure(m: PackFigure): Uint8Array {
  const lods = m.lods.map(lodWords);
  const skins = m.skins?.map(lodWords);
  const header = new TextEncoder().encode(JSON.stringify({ ...m, lods: undefined, skins: undefined, words: lods.map((l) => l.length), ...(skins ? { skinWords: skins.map((l) => l.length) } : {}) }));
  const coded = [...lods.map(codeLod), ...(skins ?? []).map(codeSkin)];
  let size = 8 + pad4(header.length);
  for (const c of coded) size += pad4(c.length);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint32(4, header.length, true);
  out.set(header, 8);
  let o = 8 + pad4(header.length);
  for (const c of coded) {
    out.set(c, o);
    o += pad4(c.length);
  }
  return out;
}

/** A pack figure back from what `encodePackFigure` made (its builds as 16-bit words), or null when it is not one. */
export function decodePackFigure(buf: ArrayBuffer | Uint8Array): PackFigure | null {
  try {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.length < 8 || dv.getUint32(0, true) !== MAGIC) return null;
    const hl = dv.getUint32(4, true);
    const head = JSON.parse(new TextDecoder().decode(b.subarray(8, 8 + hl))) as { words: number[]; skinWords?: number[]; [field: string]: unknown };
    if (!Array.isArray(head.words)) return null;
    let o = 8 + pad4(hl);
    const lods: Uint16Array[] = [];
    for (const w of head.words) {
      if (o + w * 2 > b.length) return null;
      const l = uncodeLod(b.subarray(o, o + w * 2), w);
      if (!l) return null;
      lods.push(l);
      o += pad4(w * 2);
    }
    let skins: Uint16Array[] | undefined;
    if (Array.isArray(head.skinWords)) {
      skins = [];
      for (const w of head.skinWords) {
        if (o + w * 2 > b.length) return null;
        skins.push(uncodeSkin(b.subarray(o, o + w * 2), w));
        o += pad4(w * 2);
      }
    }
    const { words: _words, skinWords: _skinWords, ...rest } = head;
    return { ...rest, lods, ...(skins ? { skins } : {}) };
  } catch {
    return null;
  }
}
