/**
 * A dataset's hits as columns. A hit as an object of its own had 36 fields, two arrays and a boxed number for each
 * that is not whole: 541 bytes and some ten things for every collection of the page's memory to go through, for the
 * load and again for the figure overlay. Here it is one small object that reads its columns.
 */

import { OUTCOMES, type BoxPoint, type HitKind, type Outcome, type VehicleHit } from './hits';
import type { HitPart, PartsBasis } from './hitParts';
import type { Vec3 } from '../race/geometry';

/** Hits a block of columns holds: blocks are added, never copied into larger ones. */
const BLOCK = 1 << 12;
const KINDS: HitKind[] = ['hit', 'module'];
const BASES = ['exact', 'matched', 'group', 'none'] as const;
const SPEEDS = ['recorded', 'measured', 'none'] as const;
const PARTS: PartsBasis[] = ['all', 'listed', 'out', 'none'];
/** The text columns, in this order in `Block.text`. */
const enum T { vehicle, victim, life, shooter, shooterVehicle, weapon, match, region, code, ammoType, ammoName, ammoSlot, ammoBelt, damageKind, partName, parts, count }
/** The number columns, in this order in `Block.num`; NaN: null. */
const enum N { time, distance, damage, armorDamage, healthAfter, toDeath, share, calibre, part, groupDamage, groupShells, speed, local, dir = local + 3, count = dir + 3 }
/** The whole-number columns, in this order in `Block.int`. */
const enum I { victimPerson, shooterPerson, row, modules, count }

interface Block {
  text: Int32Array;
  num: Float64Array;
  int: Int32Array;
  /** Bit 0: the victim's side, 1: fatal, 2: the killing shot, 3: of a module; from 4 the damage's basis (0: not said). */
  flags: Uint8Array;
  /** How the speed is known (bits 0-1) and what the parts hold (from 2): 0 not said, else a place in its list and one. */
  known: Uint8Array;
  outcome: Uint8Array;
}

const VICTIM = 1;
const FATAL = 2;
const KILLING = 4;
const MODULE = 8;

export class HitStore {
  /** The hits in the order added: a hit's place here is its `id`. */
  readonly hits: VehicleHit[] = [];
  readonly blocks: Block[] = [];
  readonly words: string[] = [];
  /** The few with a box or a way out (World of Tanks). */
  readonly boxes = new Map<number, BoxPoint>();
  readonly exits = new Map<number, Vec3>();
  private ids = new Map<string, number>();

  word(s: string | null | undefined): number {
    if (s === null || s === undefined) return -1;
    let i = this.ids.get(s);
    if (i === undefined) this.ids.set(s, (i = this.words.push(s) - 1));
    return i;
  }

  add(h: Omit<VehicleHit, 'id'>): VehicleHit {
    const id = this.hits.length;
    const i = id % BLOCK;
    if (i === 0)
      this.blocks.push({ text: new Int32Array(BLOCK * T.count), num: new Float64Array(BLOCK * N.count), int: new Int32Array(BLOCK * I.count), flags: new Uint8Array(BLOCK), known: new Uint8Array(BLOCK), outcome: new Uint8Array(BLOCK) });
    const b = this.blocks[this.blocks.length - 1];
    const x = b.text;
    let o = i * T.count;
    x[o + T.vehicle] = this.word(h.vehicle);
    x[o + T.victim] = this.word(h.victim);
    x[o + T.life] = this.word(h.life);
    x[o + T.shooter] = this.word(h.shooter);
    x[o + T.shooterVehicle] = this.word(h.shooterVehicle);
    x[o + T.weapon] = this.word(h.weapon);
    x[o + T.match] = this.word(h.match);
    x[o + T.region] = this.word(h.region);
    x[o + T.code] = this.word(h.code);
    x[o + T.ammoType] = this.word(h.ammoType);
    x[o + T.ammoName] = this.word(h.ammoName);
    x[o + T.ammoSlot] = this.word(h.ammoSlot);
    x[o + T.ammoBelt] = this.word(h.ammoBelt);
    x[o + T.damageKind] = this.word(h.damageKind);
    x[o + T.partName] = this.word(h.partName);
    x[o + T.parts] = this.word(h.parts && JSON.stringify(h.parts));
    const n = b.num;
    o = i * N.count;
    n[o + N.time] = h.time;
    n[o + N.distance] = h.distance ?? NaN;
    n[o + N.damage] = h.damage ?? NaN;
    n[o + N.armorDamage] = h.armorDamage ?? NaN;
    n[o + N.healthAfter] = h.healthAfter ?? NaN;
    n[o + N.toDeath] = h.toDeath ?? NaN;
    n[o + N.share] = h.share ?? NaN;
    n[o + N.calibre] = h.calibre ?? NaN;
    n[o + N.part] = h.part ?? NaN;
    n[o + N.groupDamage] = h.groupDamage ?? NaN;
    n[o + N.groupShells] = h.groupShells ?? NaN;
    n[o + N.speed] = h.speed ?? NaN;
    for (let k = 0; k < 3; k++) {
      n[o + N.local + k] = h.local ? h.local[k] : NaN;
      n[o + N.dir + k] = h.dir ? h.dir[k] : NaN;
    }
    o = i * I.count;
    b.int[o + I.victimPerson] = h.victimPerson;
    b.int[o + I.shooterPerson] = h.shooterPerson;
    b.int[o + I.row] = h.row;
    b.int[o + I.modules] = h.modules;
    b.flags[i] =
      (h.side === 'victim' ? VICTIM : 0) | (h.fatal ? FATAL : 0) | (h.killingShot ? KILLING : 0) | (h.kind === 'module' ? MODULE : 0) | (h.damageBasis ? (BASES.indexOf(h.damageBasis) + 1) << 4 : 0);
    b.known[i] = (h.speedBasis ? SPEEDS.indexOf(h.speedBasis) + 1 : 0) | ((h.partsBasis ? PARTS.indexOf(h.partsBasis) + 1 : 0) << 2);
    b.outcome[i] = OUTCOMES.indexOf(h.outcome);
    if (h.box) this.boxes.set(id, h.box);
    if (h.exit) this.exits.set(id, h.exit);
    const hit = new StoredHit(this, id);
    this.hits.push(hit);
    return hit;
  }

  /** Every hit is added: the table that finds the texts again is let go. */
  done(): VehicleHit[] {
    this.ids = new Map();
    return this.hits;
  }
}

const nil = (v: number): number | null => (v === v ? v : null);

class StoredHit implements VehicleHit {
  constructor(
    private readonly s: HitStore,
    readonly id: number,
  ) {}

  private num(c: number): number {
    return this.s.blocks[(this.id / BLOCK) | 0].num[(this.id % BLOCK) * N.count + c];
  }
  private setNum(c: number, v: number | null): void {
    this.s.blocks[(this.id / BLOCK) | 0].num[(this.id % BLOCK) * N.count + c] = v ?? NaN;
  }
  private word(c: number): string | undefined {
    const w = this.s.blocks[(this.id / BLOCK) | 0].text[(this.id % BLOCK) * T.count + c];
    return w < 0 ? undefined : this.s.words[w];
  }
  private int(c: number): number {
    return this.s.blocks[(this.id / BLOCK) | 0].int[(this.id % BLOCK) * I.count + c];
  }
  private get flags(): number {
    return this.s.blocks[(this.id / BLOCK) | 0].flags[this.id % BLOCK];
  }
  private flag(bit: number, on: boolean): void {
    const f = this.s.blocks[(this.id / BLOCK) | 0].flags;
    const i = this.id % BLOCK;
    f[i] = on ? f[i] | bit : f[i] & ~bit;
  }
  private three(c: number): Vec3 | null {
    const n = this.s.blocks[(this.id / BLOCK) | 0].num;
    const o = (this.id % BLOCK) * N.count + c;
    return n[o] === n[o] ? [n[o], n[o + 1], n[o + 2]] : null;
  }

  get side(): VehicleHit['side'] { return this.flags & VICTIM ? 'victim' : 'shooter'; }
  get kind(): HitKind { return KINDS[this.flags & MODULE ? 1 : 0]; }
  get fatal(): boolean { return (this.flags & FATAL) !== 0; }
  set fatal(v: boolean) { this.flag(FATAL, v); }
  get killingShot(): boolean { return (this.flags & KILLING) !== 0; }
  set killingShot(v: boolean) { this.flag(KILLING, v); }
  get damageBasis(): VehicleHit['damageBasis'] { const b = this.flags >> 4; return b ? BASES[b - 1] : undefined; }
  get outcome(): Outcome { return OUTCOMES[this.s.blocks[(this.id / BLOCK) | 0].outcome[this.id % BLOCK]]; }
  set outcome(v: Outcome) { this.s.blocks[(this.id / BLOCK) | 0].outcome[this.id % BLOCK] = OUTCOMES.indexOf(v); }

  get victimPerson(): number { return this.int(I.victimPerson); }
  get shooterPerson(): number { return this.int(I.shooterPerson); }
  get row(): number { return this.int(I.row); }
  get modules(): number { return this.int(I.modules); }
  set modules(v: number) { this.s.blocks[(this.id / BLOCK) | 0].int[(this.id % BLOCK) * I.count + I.modules] = v; }

  get vehicle(): string { return this.word(T.vehicle)!; }
  get victim(): string { return this.word(T.victim)!; }
  get life(): string { return this.word(T.life)!; }
  get shooter(): string { return this.word(T.shooter)!; }
  get shooterVehicle(): string { return this.word(T.shooterVehicle)!; }
  get weapon(): string { return this.word(T.weapon)!; }
  get match(): string { return this.word(T.match)!; }
  get code(): string { return this.word(T.code)!; }
  get region(): string | null { return this.word(T.region) ?? null; }
  get ammoType(): string | null { return this.word(T.ammoType) ?? null; }
  get ammoName(): string | null { return this.word(T.ammoName) ?? null; }
  get ammoSlot(): string | null { return this.word(T.ammoSlot) ?? null; }
  get ammoBelt(): string | null { return this.word(T.ammoBelt) ?? null; }
  get damageKind(): string | undefined { return this.word(T.damageKind); }
  get partName(): string | undefined { return this.word(T.partName); }

  get time(): number { return this.num(N.time); }
  get distance(): number | null { return nil(this.num(N.distance)); }
  set distance(v: number | null) { this.setNum(N.distance, v); }
  get damage(): number | null { return nil(this.num(N.damage)); }
  get armorDamage(): number | null { return nil(this.num(N.armorDamage)); }
  get healthAfter(): number | null { return nil(this.num(N.healthAfter)); }
  get toDeath(): number | null { return nil(this.num(N.toDeath)); }
  set toDeath(v: number | null) { this.setNum(N.toDeath, v); }
  get share(): number | null { return nil(this.num(N.share)); }
  set share(v: number | null) { this.setNum(N.share, v); }
  get calibre(): number | null { return nil(this.num(N.calibre)); }
  get part(): number | null { return nil(this.num(N.part)); }
  get groupDamage(): number | undefined { return nil(this.num(N.groupDamage)) ?? undefined; }
  get groupShells(): number | undefined { return nil(this.num(N.groupShells)) ?? undefined; }

  get speed(): number | undefined { return nil(this.num(N.speed)) ?? undefined; }
  get speedBasis(): VehicleHit['speedBasis'] { const b = this.s.blocks[(this.id / BLOCK) | 0].known[this.id % BLOCK] & 3; return b ? SPEEDS[b - 1] : undefined; }
  get partsBasis(): PartsBasis | undefined { const b = this.s.blocks[(this.id / BLOCK) | 0].known[this.id % BLOCK] >> 2; return b ? PARTS[b - 1] : undefined; }
  set partsBasis(v: PartsBasis | undefined) {
    const k = this.s.blocks[(this.id / BLOCK) | 0].known;
    const i = this.id % BLOCK;
    k[i] = (k[i] & 3) | ((v ? PARTS.indexOf(v) + 1 : 0) << 2);
  }
  /** Read from the text they are kept as: a list of its own each time, so a change of it is given back whole. */
  get parts(): HitPart[] | undefined { const p = this.word(T.parts); return p === undefined ? undefined : (JSON.parse(p) as HitPart[]); }
  set parts(v: HitPart[] | undefined) { this.s.blocks[(this.id / BLOCK) | 0].text[(this.id % BLOCK) * T.count + T.parts] = this.s.word(v && JSON.stringify(v)); }

  get local(): Vec3 | null { return this.three(N.local); }
  get dir(): Vec3 | null { return this.three(N.dir); }
  get box(): BoxPoint | null { return this.s.boxes.get(this.id) ?? null; }
  get exit(): Vec3 | null { return this.s.exits.get(this.id) ?? null; }
}

/** Every field of a hit, by name: what a copy of one takes along. */
const FIELDS = [
  'id', 'side', 'victimPerson', 'shooterPerson', 'distance', 'vehicle', 'victim', 'life', 'shooter', 'shooterVehicle', 'weapon', 'match', 'time', 'row', 'local', 'exit', 'box', 'dir', 'region', 'part', 'code',
  'damage', 'armorDamage', 'healthAfter', 'outcome', 'fatal', 'killingShot', 'toDeath', 'share', 'calibre', 'ammoType', 'ammoName', 'ammoSlot', 'ammoBelt', 'modules', 'kind', 'damageKind', 'partName',
  'damageBasis', 'groupDamage', 'groupShells', 'speed', 'speedBasis', 'parts', 'partsBasis',
] as const satisfies readonly (keyof VehicleHit)[];
// A field of `VehicleHit` that is not in the list does not compile.
type Missing = Exclude<keyof VehicleHit, (typeof FIELDS)[number]>;
const all: Missing extends never ? true : Missing = true;
void all;

/** `h` with some fields of its own, an object by itself (spreading a hit takes none of its columns along). */
export function hitWith<H extends object>(h: H, own: Partial<H>): H {
  if (!(h instanceof StoredHit)) return { ...h, ...own };
  const out: Record<string, unknown> = {};
  for (const f of FIELDS) out[f] = h[f];
  return Object.assign(out, own) as H;
}
