/** What a count in the app's core hands back (native/crates/search/src/out.rs): arrays by name over one buffer. */

const TYPES = { f64: Float64Array, f32: Float32Array, i32: Int32Array, u32: Uint32Array, u16: Uint16Array, i16: Int16Array, u8: Uint8Array, i8: Int8Array };
type TypeName = keyof typeof TYPES;
type Of<K extends TypeName> = InstanceType<(typeof TYPES)[K]>;
/** Name, type, first byte, count. */
export type BagEntry = [name: string, type: TypeName, at: number, count: number];

export interface Bag {
  head: BagEntry[];
  bytes: ArrayBuffer;
}

export class BagReader {
  private readonly at = new Map<string, BagEntry>();
  constructor(private readonly bag: Bag) {
    for (const e of bag.head) this.at.set(e[0], e);
  }

  has(name: string): boolean {
    return this.at.has(name);
  }

  /** The array, over the bag's own bytes. */
  get<K extends TypeName>(name: string, type: K): Of<K> {
    const e = this.at.get(name);
    if (!e || e[1] !== type) throw new Error(`the core's count has no ${name} (${type})`);
    return new TYPES[type](this.bag.bytes, e[2], e[3]) as Of<K>;
  }

  /** The array, whatever it holds. */
  any(name: string): Of<TypeName> {
    const e = this.at.get(name);
    if (!e) throw new Error(`no column ${name}`);
    return this.get(name, e[1]);
  }

  num(name: string): number {
    return this.get(name, 'f64')[0];
  }
}

/** The arrays whose names start with one of `heads` alone, in a buffer of their own: for the one thread that reads them. */
export function part(bag: Bag, heads: string[]): Bag {
  const mine = bag.head.filter((e) => heads.some((h) => e[0].startsWith(h)));
  const size = (e: BagEntry) => Math.ceil((e[3] * TYPES[e[1]].BYTES_PER_ELEMENT) / 8) * 8;
  const bytes = new Uint8Array(mine.reduce((a, e) => a + size(e), 0));
  let at = 0;
  const head = mine.map((e): BagEntry => {
    bytes.set(new Uint8Array(bag.bytes, e[2], e[3] * TYPES[e[1]].BYTES_PER_ELEMENT), at);
    const out: BagEntry = [e[0], e[1], at, e[3]];
    at += size(e);
    return out;
  });
  return { head, bytes: bytes.buffer };
}
