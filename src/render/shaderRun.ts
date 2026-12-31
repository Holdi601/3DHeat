/**
 * Runs the plain functions of a shader in JavaScript, for tests only: that the arithmetic written twice more, in GLSL
 * and in WGSL, is the arithmetic of the CPU's own (`figures/personRig.ts`, `gpuTracks/people.ts`), with no graphics
 * card. Functions, `if`, `return`, declarations, assignments and the operators and built-ins those need; matrices only
 * as columns side by side (made, read by a written index, added); no loops, no pointers. Types are checked as the shader compilers check them: an int beside a float is an error.
 */

type Kind = 'f' | 'i' | 'u' | 'b' | 'n';
/** A scalar, a vector or a matrix: its component kind (`n`: a WGSL literal that fits any number), its components, a matrix's rows. */
interface Val {
  k: Kind;
  v: number[];
  rows?: number;
}
type Node = [string, ...unknown[]];
interface Fn {
  params: string[];
  types: string[];
  ret: string;
  body: Node[];
}

const TOKENS = /\s+|\/\/[^\n]*|#[^\n]*|(\d+\.\d*(?:[eE][-+]?\d+)?[fh]?|\.\d+|\d+[eE][-+]?\d+|\d+[uif]?|[A-Za-z_]\w*|->|&&|\|\||<<|>>|[<>=!+\-*/]=|[-+*/%<>=!&|^?:;,.(){}[\]@])/gy;
const PREC: Record<string, number> = { '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10 };
const SWIZZLE = 'xyzw';

const typeOf = (name: string): { k: Kind; n: number; rows?: number } | null => {
  const m = /^mat([234])x([234])(?:<f32>)?$/.exec(name);
  if (m) return { k: 'f', n: +m[1] * +m[2], rows: +m[2] };
  const g = /^(?:(b|i|u)?vec([234])|float|int|uint|bool|f32|i32|u32)$/.exec(name);
  if (!g) {
    const w = /^vec([234])<(f32|i32|u32|bool)>$/.exec(name);
    return w ? { k: w[2][0] as Kind, n: +w[1] } : null;
  }
  if (g[2]) return { k: (g[1] ?? 'f') as Kind, n: +g[2] };
  return { k: name[0] as Kind, n: 1 };
};

class Parser {
  toks: string[] = [];
  at = 0;
  constructor(
    src: string,
    readonly wgsl: boolean,
  ) {
    TOKENS.lastIndex = 0;
    while (TOKENS.lastIndex < src.length) {
      const from = TOKENS.lastIndex;
      const g = TOKENS.exec(src);
      if (!g) throw new Error(`shader: cannot read "${src.slice(from, from + 30)}"`);
      if (g[1]) this.toks.push(g[1]);
    }
  }
  peek = (o = 0) => this.toks[this.at + o];
  next = () => this.toks[this.at++];
  want(t: string): void {
    const g = this.next();
    if (g !== t) throw new Error(`shader: "${t}" wanted, "${g}" found near "${this.toks.slice(Math.max(0, this.at - 12), this.at + 3).join(' ')}"`);
  }
  has(t: string): boolean {
    if (this.peek() !== t) return false;
    this.at++;
    return true;
  }
  type(): string {
    let t = this.next();
    if (this.wgsl && /^(vec[234]|mat[234]x[234])$/.test(t) && this.has('<')) {
      t += `<${this.next()}>`;
      this.want('>');
    }
    return t;
  }

  /** The functions named, wherever they stand in the source. */
  functions(): Map<string, Fn> {
    const out = new Map<string, Fn>();
    while (this.at < this.toks.length) {
      const here = this.at;
      const start = this.wgsl ? this.peek() === 'fn' : !!typeOf(this.peek()) && /^[A-Za-z_]/.test(this.peek(1) ?? '') && this.peek(2) === '(';
      if (!start) {
        this.at++;
        continue;
      }
      const f: Fn = { params: [], types: [], ret: '', body: [] };
      if (this.wgsl) this.next();
      else f.ret = this.type();
      const name = this.next();
      this.want('(');
      let plain = true;
      while (!this.has(')')) {
        if (this.peek() === '@' || this.peek(1) === 'vec4' && !typeOf(this.peek())) {
          plain = this.wgsl && this.peek() !== '@';
          if (!plain) break;
        }
        if (this.wgsl) {
          f.params.push(this.next());
          this.want(':');
          f.types.push(this.type());
        } else {
          f.types.push(this.type());
          f.params.push(this.next());
        }
        this.has(',');
      }
      if (plain && this.wgsl) {
        this.want('->');
        f.ret = this.type();
      }
      if (!plain || this.peek() !== '{' || f.types.some((t) => !typeOf(t))) {
        this.at = here + 1;
        continue;
      }
      const body = this.at;
      try {
        f.body = this.block();
        out.set(name, f);
      } catch (e) {
        // One this reader has no words for (a loop, a texture): an error only where it is run.
        f.body = [['error', String(e)]];
        out.set(name, f);
        this.at = body;
        let deep = 0;
        do {
          const t = this.next();
          deep += t === '{' ? 1 : t === '}' ? -1 : 0;
        } while (deep > 0);
      }
    }
    return out;
  }

  block(): Node[] {
    this.want('{');
    const out: Node[] = [];
    while (!this.has('}')) out.push(this.statement());
    return out;
  }
  body(): Node[] {
    return this.peek() === '{' ? this.block() : [this.statement()];
  }
  statement(): Node {
    if (this.peek() === '{') return ['block', this.block()];
    if (this.has('if')) {
      this.want('(');
      const c = this.expr();
      this.want(')');
      const yes = this.body();
      return ['if', c, yes, this.has('else') ? this.body() : []];
    }
    if (this.has('return')) {
      const e = this.expr();
      this.want(';');
      return ['return', e];
    }
    if (/^(for|while|loop|switch|do)$/.test(this.peek())) throw new Error(`shader: no "${this.peek()}" here`);
    if (this.wgsl && /^(let|var|const)$/.test(this.peek())) {
      const how = this.next();
      const name = this.next();
      const type = this.has(':') ? this.type() : '';
      const e = this.has('=') ? this.expr() : null;
      this.want(';');
      return ['declare', type, name, e, how !== 'var'];
    }
    if (!this.wgsl && typeOf(this.peek()) && /^[A-Za-z_]/.test(this.peek(1))) {
      const type = this.type();
      const name = this.next();
      const e = this.has('=') ? this.expr() : null;
      this.want(';');
      return ['declare', type, name, e, false];
    }
    const target = this.next();
    const part = this.has('.') ? this.next() : '';
    const op = this.next();
    if (!/^[-+*/]?=$/.test(op)) throw new Error(`shader: "${op}" is no assignment`);
    const e = this.expr();
    this.want(';');
    return ['assign', target, part, op, e];
  }

  expr(): Node {
    const c = this.binary(1);
    if (this.wgsl || !this.has('?')) return c;
    const a = this.expr();
    this.want(':');
    return ['?', c, a, this.expr()];
  }
  binary(min: number): Node {
    let l = this.unary();
    for (;;) {
      const op = this.peek();
      const p = PREC[op];
      if (!p || p < min) return l;
      this.at++;
      l = ['op', op, l, this.binary(p + 1)];
    }
  }
  unary(): Node {
    if (this.has('-')) return ['neg', this.unary()];
    if (this.has('!')) return ['not', this.unary()];
    let e = this.primary();
    for (;;) {
      if (this.has('.')) e = ['.', e, this.next()];
      else if (this.has('[')) {
        e = ['column', e, this.next()];
        this.want(']');
      } else break;
    }
    return e;
  }
  primary(): Node {
    const t = this.next();
    if (t === '(') {
      const e = this.expr();
      this.want(')');
      return e;
    }
    if (/^[\d.]/.test(t)) {
      const k: Kind = /u$/.test(t) ? 'u' : /[.eEfh]/.test(t) ? 'f' : /i$/.test(t) ? 'i' : this.wgsl ? 'n' : 'i';
      return ['lit', { k, v: [k === 'f' ? Math.fround(parseFloat(t)) : parseFloat(t)] } as Val];
    }
    let name = t;
    if (this.wgsl && /^(vec[234]|mat[234]x[234])$/.test(t) && this.peek() === '<') {
      this.at--;
      name = this.type();
    }
    if (!this.has('(')) return ['name', name];
    const args: Node[] = [];
    while (!this.has(')')) {
      args.push(this.expr());
      this.has(',');
    }
    return ['call', name, args];
  }
}

const F = (v: number[]): Val => ({ k: 'f', v: v.map(Math.fround) });
const each1: Record<string, (x: number) => number> = { floor: Math.floor, fract: (x) => x - Math.floor(x), sin: Math.sin, cos: Math.cos, acos: Math.acos, asin: Math.asin, sqrt: Math.sqrt, abs: Math.abs, sign: Math.sign, exp: Math.exp };
const each2: Record<string, (x: number, y: number) => number> = { step: (edge, x) => (x < edge ? 0 : 1), min: Math.min, max: Math.max, pow: Math.pow, atan: Math.atan2, atan2: Math.atan2, mod: (x, y) => x - y * Math.floor(x / y) };
const each3: Record<string, (x: number, y: number, z: number) => number> = {
  clamp: (x, a, b) => Math.min(b, Math.max(a, x)),
  mix: (x, y, s) => x + (y - x) * s,
  smoothstep: (a, b, x) => {
    const s = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return s * s * (3 - 2 * s);
  },
};
/** Built-ins of one language only. */
const GLSL_ONLY = new Set(['atan', 'mod']);
const WGSL_ONLY = new Set(['atan2', 'select']);

/** `number[][]`: a matrix, column by column. */
export type Arg = number | boolean | number[] | number[][];

/** The functions of `src`, called by name with numbers, flags and vectors; `globals`: what they read besides (uniforms, attributes; `u.camera` as `u.camera`); `instead`: functions answered here, not from the source (one that reads a texture). */
export function shaderFunctions(src: string, lang: 'glsl' | 'wgsl', globals: Record<string, Arg> = {}, instead: Record<string, (...args: number[][]) => number[]> = {}): (name: string, ...args: Arg[]) => number[] {
  const wgsl = lang === 'wgsl';
  const fns = new Parser(src, wgsl).functions();
  const val = (a: Arg): Val => {
    if (typeof a === 'boolean') return { k: 'b', v: [a ? 1 : 0] };
    if (Array.isArray(a) && Array.isArray(a[0])) return { ...F(a.flat() as number[]), rows: a[0].length };
    return F(Array.isArray(a) ? (a as number[]) : [a]);
  };
  const G = new Map(Object.entries(globals).map(([k, v]) => [k, val(v)]));
  const fit = (v: Val, type: string, what: string): Val => {
    const t = typeOf(type);
    if (!t) throw new Error(`shader: no type ${type}`);
    if (v.k === 'n') v = { k: t.k, v: v.v };
    if (v.k !== t.k || v.v.length !== t.n || v.rows !== t.rows) throw new Error(`shader: ${what} is ${v.k}${v.v.length}, not ${type}`);
    return v;
  };
  /** Two values to one kind and length (a number beside a vector counts for each of its components). */
  const pair = (a: Val, b: Val, what: string): [number[], number[], Kind] => {
    const k = a.k === 'n' ? b.k : a.k;
    if (b.k !== k && b.k !== 'n') throw new Error(`shader: ${what} of ${a.k} and ${b.k}`);
    const n = Math.max(a.v.length, b.v.length);
    if (a.v.length !== n && a.v.length !== 1) throw new Error(`shader: ${what} of ${a.v.length} and ${n} parts`);
    if (b.v.length !== n && b.v.length !== 1) throw new Error(`shader: ${what} of ${n} and ${b.v.length} parts`);
    const wide = (v: number[]) => (v.length === n ? v : new Array<number>(n).fill(v[0]));
    return [wide(a.v), wide(b.v), k];
  };
  const op = (o: string, a: Val, b: Val): Val => {
    if (o === '<<' || o === '>>') {
      if (a.k === 'f' || (wgsl && b.k !== 'u' && b.k !== 'n')) throw new Error(`shader: ${o} by ${b.k}`);
      return { k: a.k, v: [o === '>>' ? (a.k === 'u' ? a.v[0] >>> b.v[0] : a.v[0] >> b.v[0]) : (a.v[0] << b.v[0]) >>> 0] };
    }
    if (a.rows || b.rows) {
      if (a.rows !== b.rows || a.v.length !== b.v.length || !/^[-+]$/.test(o)) throw new Error(`shader: ${o} of matrices`);
      return { ...F(a.v.map((p, i) => (o === '+' ? p + b.v[i] : p - b.v[i]))), rows: a.rows };
    }
    const [x, y, k] = pair(a, b, o);
    if (o === '&&' || o === '||') {
      if (k !== 'b') throw new Error(`shader: ${o} of ${k}`);
      return { k: 'b', v: [o === '&&' ? x[0] & y[0] : x[0] | y[0]] };
    }
    const cmp: Record<string, (p: number, q: number) => boolean> = { '==': (p, q) => p === q, '!=': (p, q) => p !== q, '<': (p, q) => p < q, '>': (p, q) => p > q, '<=': (p, q) => p <= q, '>=': (p, q) => p >= q };
    if (cmp[o]) return { k: 'b', v: x.map((p, i) => (cmp[o](p, y[i]) ? 1 : 0)) };
    if (k === 'b') throw new Error(`shader: ${o} of flags`);
    const calc: Record<string, (p: number, q: number) => number> = { '+': (p, q) => p + q, '-': (p, q) => p - q, '*': (p, q) => p * q, '/': (p, q) => (k === 'f' ? p / q : Math.trunc(p / q)), '%': (p, q) => p % q, '&': (p, q) => p & q, '|': (p, q) => p | q, '^': (p, q) => p ^ q };
    if (k === 'f' && /[&|^]/.test(o)) throw new Error(`shader: ${o} of numbers with a point`);
    if (k === 'f' && o === '%' && !wgsl) throw new Error('shader: % of numbers with a point');
    const r = x.map((p, i) => calc[o](p, y[i]));
    return k === 'f' ? F(r) : { k, v: r.map((n) => (k === 'u' ? n >>> 0 : n)) };
  };

  const call = (name: string, args: Val[]): Val => {
    const t = typeOf(name);
    if (t) {
      const flat = args.flatMap((a) => a.v);
      if (t.rows) {
        if (args.some((a) => a.k !== 'f' || a.rows || a.v.length !== t.rows) || flat.length !== t.n) throw new Error(`shader: ${name} of other than its columns`);
        return { k: 'f', v: flat, rows: t.rows };
      }
      if (args.some((a) => a.rows)) throw new Error(`shader: ${name} of a matrix`);
      if (t.n > 1) {
        if (args.some((a) => a.k !== t.k && a.k !== 'n' && args.length > 1)) throw new Error(`shader: ${name} of ${args.map((a) => a.k)}`);
        if (flat.length !== t.n && flat.length !== 1) throw new Error(`shader: ${name} of ${flat.length} parts`);
        return { k: t.k, v: flat.length === 1 ? new Array<number>(t.n).fill(flat[0]) : flat };
      }
      if (t.k === 'u') return { k: 'u', v: [Math.trunc(flat[0]) >>> 0] };
      if (t.k === 'i') return { k: 'i', v: [Math.trunc(flat[0]) | 0] };
      return t.k === 'b' ? { k: 'b', v: [flat[0] ? 1 : 0] } : F(flat);
    }
    if ((wgsl ? GLSL_ONLY : WGSL_ONLY).has(name)) throw new Error(`shader: no ${name} in ${lang}`);
    if (name === 'select') {
      if (args[2].k !== 'b') throw new Error('shader: select by no flag');
      const [no, yes, k] = pair(args[0], args[1], 'select');
      return { k, v: args[2].v[0] ? yes : no };
    }
    if (args.some((a) => a.rows) && !fns.has(name)) throw new Error(`shader: ${name} of a matrix`);
    if (name === 'length') return F([Math.hypot(...args[0].v)]);
    if (name === 'normalize') return F(args[0].v.map((x) => x / Math.hypot(...args[0].v)));
    if (name === 'cross') {
      const [a, b] = args.map((x) => x.v);
      if (a.length !== 3 || b.length !== 3) throw new Error('shader: cross of other than two directions');
      return F([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);
    }
    if (name === 'normalize') {
      const l = Math.hypot(...args[0].v);
      return F(args[0].v.map((x) => x / l));
    }
    if (name === 'dot') return F([args[0].v.reduce((s, x, i) => s + x * args[1].v[i], 0)]);
    const n = each1[name] ? 1 : each2[name] ? 2 : each3[name] ? 3 : 0;
    if (n) {
      if (args.length !== n) throw new Error(`shader: ${name} of ${args.length}`);
      const k = args.find((a) => a.k !== 'n')?.k ?? 'f';
      if (args.some((a) => a.k !== k && a.k !== 'n') || k === 'b') throw new Error(`shader: ${name} of ${args.map((a) => a.k)}`);
      const size = Math.max(...args.map((a) => a.v.length));
      // A number may stand for each component only where both languages say so.
      if (args.some((a, i) => a.v.length !== size && (a.v.length !== 1 || (wgsl ? name !== 'mix' || i !== 2 : i === 0)))) throw new Error(`shader: ${name} of ${args.map((a) => a.v.length)} parts`);
      const v = Array.from({ length: size }, (_, i) => {
        const [x, y, z] = args.map((a) => a.v[a.v.length === 1 ? 0 : i]);
        return n === 1 ? each1[name](x) : n === 2 ? each2[name](x, y) : each3[name](x, y, z);
      });
      return k === 'f' ? F(v) : { k, v };
    }
    if (instead[name]) return F(instead[name](...args.map((a) => a.v)));
    const f = fns.get(name);
    if (!f) throw new Error(`shader: no function ${name}`);
    if (args.length !== f.params.length) throw new Error(`shader: ${name} takes ${f.params.length}, not ${args.length}`);
    const env = new Map<string, { v: Val; fixed: boolean }>();
    f.params.forEach((p, i) => env.set(p, { v: fit(args[i], f.types[i], `${name} ${p}`), fixed: wgsl }));
    const got = run(f.body, [env]);
    if (!got) throw new Error(`shader: ${name} returns nothing`);
    return fit(got, f.ret, name);
  };

  type Env = Map<string, { v: Val; fixed: boolean }>[];
  const find = (env: Env, name: string) => {
    for (let i = env.length - 1; i >= 0; i--) if (env[i].has(name)) return env[i].get(name)!;
    return null;
  };
  const ev = (n: Node, env: Env): Val => {
    switch (n[0]) {
      case 'lit':
        return n[1] as Val;
      case 'name': {
        const v = find(env, n[1] as string)?.v ?? G.get(n[1] as string);
        if (n[1] === 'true' || n[1] === 'false') return { k: 'b', v: [n[1] === 'true' ? 1 : 0] };
        if (!v) throw new Error(`shader: no ${n[1] as string}`);
        return v;
      }
      case '.': {
        const of = n[1] as Node;
        // A uniform block's member.
        if (of[0] === 'name' && !find(env, of[1] as string)) {
          const g = G.get(`${of[1] as string}.${n[2] as string}`);
          if (g) return g;
        }
        const v = ev(of, env);
        const at = [...(n[2] as string)].map((c) => SWIZZLE.indexOf(c));
        if (at.some((i) => i < 0 || i >= v.v.length)) throw new Error(`shader: .${n[2] as string} of ${v.v.length} parts`);
        return { k: v.k, v: at.map((i) => v.v[i]) };
      }
      case 'column': {
        const v = ev(n[1] as Node, env);
        const at = +(n[2] as string);
        if (!v.rows || !(at >= 0 && at < v.v.length / v.rows)) throw new Error(`shader: [${n[2] as string}] of ${v.v.length} parts`);
        return { k: v.k, v: v.v.slice(at * v.rows, (at + 1) * v.rows) };
      }
      case 'neg': {
        const v = ev(n[1] as Node, env);
        if (v.k === 'b' || (wgsl && v.k === 'u')) throw new Error(`shader: minus ${v.k}`);
        return { k: v.k, v: v.v.map((x) => -x) };
      }
      case 'not': {
        const v = ev(n[1] as Node, env);
        if (v.k !== 'b') throw new Error(`shader: not ${v.k}`);
        return { k: 'b', v: [v.v[0] ? 0 : 1] };
      }
      case '?': {
        const c = ev(n[1] as Node, env);
        if (c.k !== 'b') throw new Error('shader: ? of no flag');
        // Both sides are read, so both are checked.
        const a = ev(n[2] as Node, env);
        const b = ev(n[3] as Node, env);
        if (a.k !== b.k || a.v.length !== b.v.length || a.rows !== b.rows) throw new Error('shader: the sides of ? differ');
        return c.v[0] ? a : b;
      }
      case 'op':
        return op(n[1] as string, ev(n[2] as Node, env), ev(n[3] as Node, env));
      case 'call':
        return call(n[1] as string, (n[2] as Node[]).map((a) => ev(a, env)));
      default:
        throw new Error(`shader: ${n[0]}`);
    }
  };
  const run = (body: Node[], env: Env): Val | null => {
    const here: Env = [...env, new Map()];
    for (const n of body) {
      if (n[0] === 'error') throw new Error(n[1] as string);
      if (n[0] === 'return') return ev(n[1] as Node, here);
      if (n[0] === 'block') {
        const r = run(n[1] as Node[], here);
        if (r) return r;
      } else if (n[0] === 'if') {
        const c = ev(n[1] as Node, here);
        if (c.k !== 'b') throw new Error('shader: if of no flag');
        const r = run((c.v[0] ? n[2] : n[3]) as Node[], here);
        if (r) return r;
      } else if (n[0] === 'declare') {
        const [, type, name, e, fixed] = n as [string, string, string, Node | null, boolean];
        const t = type ? typeOf(type) : null;
        const v: Val = e ? ev(e, here) : { k: t!.k, v: new Array<number>(t!.n).fill(0), rows: t!.rows };
        const top = here[here.length - 1];
        if (top.has(name)) throw new Error(`shader: ${name} twice`);
        top.set(name, { v: type ? fit(v, type, name) : v, fixed });
      } else {
        const [, name, part, o, e] = n as [string, string, string, string, Node];
        const slot = find(here, name);
        if (!slot) throw new Error(`shader: no ${name}`);
        if (slot.fixed) throw new Error(`shader: ${name} cannot be set`);
        const at = part ? [...part].map((c) => SWIZZLE.indexOf(c)) : slot.v.v.map((_, i) => i);
        if (wgsl && part.length > 1) throw new Error(`shader: .${part} cannot be set`);
        const was: Val = { k: slot.v.k, v: at.map((i) => slot.v.v[i]) };
        let v = ev(e, here);
        if (o !== '=') v = op(o[0], was, v);
        if ((v.k !== was.k && v.k !== 'n') || v.v.length !== was.v.length || (!part && v.rows !== slot.v.rows)) throw new Error(`shader: ${name} is ${was.k}${was.v.length}, not ${v.k}${v.v.length}`);
        const w = [...slot.v.v];
        at.forEach((i, j) => (w[i] = v.v[j]));
        slot.v = { k: was.k, v: w, rows: slot.v.rows };
      }
    }
    return null;
  };
  return (name, ...args) => call(name, args.map(val)).v;
}
