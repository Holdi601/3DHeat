/**
 * What holds a page's memory: a V8 heap snapshot read as a stream (they reach gigabytes), every array buffer in it
 * charged to the way it is kept alive (the shortest path from the page's roots, list places left out). Then the plain
 * objects by the same ways: each takes the garbage collector its time, whatever its size.
 *
 *   import { heapHolders } from './heap-holders.mjs'
 *   node tools/heap-holders.mjs <file.heapsnapshot> [--top 40]
 */
import { createReadStream } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Numbers as they come, in typed arrays that grow. */
class Ints {
  constructor() {
    this.a = new Float64Array(1 << 20);
    this.n = 0;
  }
  push(v) {
    if (this.n === this.a.length) {
      const b = new Float64Array(this.a.length * 2);
      b.set(this.a);
      this.a = b;
    }
    this.a[this.n++] = v;
  }
}

/** The snapshot's meta, nodes, edges and strings. */
async function read(file) {
  let head = '', meta = null, mode = 'head', num = -1, tail = [];
  const nodes = new Ints(), edges = new Ints();
  let strings = null, key = '';
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 22 })) {
    let i = 0;
    while (i < chunk.length) {
      if (mode === 'head') {
        // Up to `"nodes":[`.
        head += chunk.toString('latin1', i);
        const at = head.indexOf('"nodes":[');
        if (at < 0) {
          i = chunk.length;
          continue;
        }
        meta = JSON.parse(`${head.slice(0, at).replace(/,\s*$/, '')}}`).snapshot;
        i = chunk.length - (head.length - at - 9);
        mode = 'nodes';
      } else if (mode === 'nodes' || mode === 'edges') {
        const out = mode === 'nodes' ? nodes : edges;
        for (; i < chunk.length; i++) {
          const c = chunk[i];
          if (c >= 48 && c <= 57) num = (num < 0 ? 0 : num) * 10 + c - 48;
          else {
            if (num >= 0) out.push(num), (num = -1);
            if (c === 93) {
              mode = 'between';
              key = '';
              i++;
              break;
            }
          }
        }
      } else if (mode === 'between') {
        const from = i;
        i = chunk.length;
        key += chunk.toString('latin1', from);
        const e = key.indexOf('"edges":['), s = key.indexOf('"strings":[');
        if (e >= 0 && (s < 0 || e < s)) {
          i = chunk.length - (key.length - e - 9);
          mode = 'edges';
        } else if (s >= 0) {
          tail.push(Buffer.from(chunk.subarray(chunk.length - (key.length - s - 10))));
          mode = 'strings';
        } else if (key.length > 4096) key = key.slice(-64);
      } else {
        tail.push(Buffer.from(chunk.subarray(i)));
        i = chunk.length;
      }
    }
  }
  // The strings one by one: together they may be longer than a string can be.
  strings = [];
  const buf = Buffer.concat(tail);
  tail = null;
  for (let i = 1; i < buf.length; ) {
    while (i < buf.length && buf[i] !== 34 && buf[i] !== 93) i++;
    if (buf[i] !== 34) break;
    let j = i + 1;
    while (buf[j] !== 34) j += buf[j] === 92 ? 2 : 1;
    strings.push(j - i > 300 ? buf.toString('utf8', i + 1, i + 121) : JSON.parse(buf.toString('utf8', i, j + 1)));
    i = j + 1;
  }
  return { meta: meta.meta, nodes, edges, strings };
}

/** `{ total, js, buffers, holders: [{ path, bytes, count, biggest }] }`, the holders by bytes. */
export async function heapHolders(file) {
  const { meta, nodes: N, edges: E, strings } = await read(file);
  const nf = meta.node_fields.length, ef = meta.edge_fields.length;
  const at = (f) => meta.node_fields.indexOf(f), eat = (f) => meta.edge_fields.indexOf(f);
  const [NAME, SIZE, EDGES, ID] = [at('name'), at('self_size'), at('edge_count'), at('id')];
  const [ETYPE, ENAME, TO] = [eat('type'), eat('name_or_index'), eat('to_node')];
  const etypes = meta.edge_types[0];
  const n = N.n / nf, first = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) first[i + 1] = first[i] + N.a[i * nf + EDGES];
  // The shortest way to each node; weak links keep nothing.
  const from = new Int32Array(n).fill(-1), by = new Uint32Array(n), queue = new Uint32Array(n);
  let head = 0, tail = 1;
  from[0] = 0;
  while (head < tail) {
    const i = queue[head++];
    for (let e = first[i]; e < first[i + 1]; e++) {
      const o = e * ef;
      if (etypes[E.a[o + ETYPE]] === 'weak') continue;
      const to = E.a[o + TO] / nf;
      if (from[to] >= 0) continue;
      // A WeakMap's table keeps no value by itself, only its key does: the snapshot draws the way from both.
      const table = etypes[E.a[o + ETYPE]] === 'internal' ? /pair in WeakMap \(table @(\d+)\)$/.exec(strings[E.a[o + ENAME]]) : null;
      if (table && Number(table[1]) === N.a[i * nf + ID]) continue;
      from[to] = i;
      by[to] = e;
      queue[tail++] = to;
    }
  }
  let total = 0, buffers = 0;
  const held = new Map();
  for (let i = 0; i < n; i++) {
    const size = N.a[i * nf + SIZE];
    total += size;
    if (strings[N.a[i * nf + NAME]] !== 'system / JSArrayBufferData') continue;
    buffers += size;
    if (size < 65536) continue;
    const path = [];
    for (let k = i; k !== 0 && from[k] >= 0 && path.length < 24; k = from[k]) {
      const o = by[k] * ef, type = etypes[E.a[o + ETYPE]];
      const name = type === 'element' || type === 'hidden' ? '[]' : strings[E.a[o + ENAME]];
      const owner = strings[N.a[from[k] * nf + NAME]];
      if (/^(buffer|backing_store|elements|table|context|properties|code|shared|map)$/.test(name) || (name === '[]' && path[0] === '[]')) continue;
      path.unshift(name === '[]' ? '[]' : `${/^(Object|Array|system|)$/.test(owner) || owner.length > 40 || owner.startsWith('system') ? '' : `${owner}.`}${name}`);
    }
    const p = path.slice(-9).join(' > ');
    const h = held.get(p) ?? { path: p, bytes: 0, count: 0, biggest: 0 };
    h.bytes += size;
    h.count++;
    h.biggest = Math.max(h.biggest, size);
    held.set(p, h);
  }
  // The objects: each node belongs to its way's first names, as many as `DEEP`.
  const DEEP = 9;
  const label = new Uint32Array(n), depth = new Uint8Array(n), names = [''], ids = new Map(), count = [0], bytes = [0];
  for (let q = 1; q < tail; q++) {
    const i = queue[q], p = from[i], o = by[i] * ef, type = etypes[E.a[o + ETYPE]];
    const name = type === 'element' || type === 'hidden' ? '[]' : strings[E.a[o + ENAME]];
    if (depth[p] >= DEEP || (name === '[]' && names[label[p]].endsWith('[]')) || /^(buffer|backing_store|elements|table|context|properties|code|shared|map|__proto__)$/.test(name)) {
      label[i] = label[p];
      depth[i] = depth[p];
    } else {
      const k = `${label[p]}|${name}`;
      let id = ids.get(k);
      if (id === undefined) {
        ids.set(k, (id = names.length));
        names.push(`${names[label[p]]} > ${name}`.slice(-220));
        count.push(0);
        bytes.push(0);
      }
      label[i] = id;
      depth[i] = depth[p] + 1;
    }
    if (strings[N.a[i * nf + NAME]] === 'system / JSArrayBufferData') continue;
    count[label[i]]++;
    bytes[label[i]] += N.a[i * nf + SIZE];
  }
  const objects = names.map((path, i) => ({ path, count: count[i], bytes: bytes[i] })).sort((a, b) => b.count - a.count);
  return { total, buffers, js: total - buffers, nodes: n, objects, holders: [...held.values()].sort((a, b) => b.bytes - a.bytes) };
}

export function holdersText(r, top = 40) {
  const mb = (x) => (x / 1048576).toFixed(0).padStart(6);
  return [`${mb(r.total)} MB in all, ${mb(r.buffers)} MB of it array buffers, ${mb(r.js)} MB objects (${r.nodes} of them)`, ...r.holders.slice(0, top).map((h) => `${mb(h.bytes)} MB ${String(h.count).padStart(6)}x (biggest ${(h.biggest / 1048576).toFixed(1)}) ${h.path}`),
    'objects, by number:', ...r.objects.slice(0, top).map((h) => `${mb(h.bytes)} MB ${String(h.count).padStart(8)}x ${h.path}`)].join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const k = process.argv.indexOf('--top');
  console.log(holdersText(await heapHolders(process.argv[2]), k > 0 ? Number(process.argv[k + 1]) : 40));
}
