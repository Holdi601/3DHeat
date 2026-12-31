/**
 * The words over the view, placed in one pass for every kind (the units' names, the heroes' status signs and
 * ability names, the tactical lines' words, the events): one kind's word never lies over another's. The units'
 * names come first, placed by their own layer (`ReplayOverlay`); after them by `tier` - the status signs, the
 * ability names, the lines' words, the events - and within a tier the nearest first. A word that would lie over
 * one written is left out and counted at that one ("+3"), whatever kind either is. No fixed number: as many as the
 * picture has room for.
 *
 * Each layer hands its words in during its frame callback (`ask`, `placed`) with what to do with the outcome; the
 * pass runs once they all have, right after them (`frameEnd.late`), and calls each back.
 */

import { frameEnd } from '../../render/frameEnd';
import { inPicture, Placer, type Written } from './abilityDraw';

/** The order of the kinds, nearest first within each. */
export const TIER = { status: 0, ability: 1, lines: 2, events: 3 } as const;

export type Outcome<T> = { item: T; more: number }[];

interface Ask {
  owner: string;
  tier: number;
  items: readonly Written[];
  write: (written: Outcome<Written>) => void;
}

/** A word to be placed, whose it is, and its turn. */
interface Candidate {
  item: Written;
  ask: number;
  tier: number;
  rank: number;
}

export class LabelRoom {
  private readonly room = new Placer<Written>(0);
  /** The pass's candidates, the same objects from pass to pass: made anew for each word of a frame they were garbage. */
  private readonly pool: Candidate[] = [];
  private readonly cands: Candidate[] = [];
  private fixed: Ask[] = [];
  private asks: Ask[] = [];
  private width = 0;
  private height = 0;
  private due = false;
  /** Per layer, the pass each key was written in last: those of the last keep their place against one only a little nearer. */
  private readonly was = new Map<string, { keys: Map<number, number>; pass: number }>();

  /** Words a layer placed itself (the units' names): in first; `write` gets how many each covers. */
  placed<T extends Written>(owner: string, items: readonly T[], width: number, height: number, write: (written: Outcome<T>) => void): void {
    this.fixed.push({ owner, tier: -1, items, write: write as (w: Outcome<Written>) => void });
    this.sized(width, height);
  }

  /** Words to place in the pass; `write` gets those that can be read, each with how many it covers. */
  ask<T extends Written>(owner: string, tier: number, items: readonly T[], width: number, height: number, write: (written: Outcome<T>) => void): void {
    this.asks.push({ owner, tier, items, write: write as (w: Outcome<Written>) => void });
    this.sized(width, height);
  }

  private sized(width: number, height: number): void {
    this.width = Math.max(this.width, width);
    this.height = Math.max(this.height, height);
    if (this.due) return;
    this.due = true;
    // Without an engine drawing frames (the layers on the browser's own clock): once the frame's callbacks ran.
    if (!frameEnd.live) queueMicrotask(() => this.flush());
  }

  /** The pass: everything handed in since the last one, each layer called back once. */
  flush(): void {
    if (!this.due) return;
    this.due = false;
    const { width, height, fixed, asks } = this;
    this.fixed = [];
    this.asks = [];
    this.width = this.height = 0;
    const { room, pool, cands } = this;
    room.begin(width);
    const all = [...fixed, ...asks];
    for (let a = 0; a < fixed.length; a++) for (const i of fixed[a].items) room.add(i, a);
    let n = 0;
    for (let a = fixed.length; a < all.length; a++) {
      const ask = all[a];
      const was = this.was.get(ask.owner);
      for (const i of ask.items) {
        if (!inPicture(i, width, height)) continue;
        const c = (pool[n] ??= { item: i, ask: a, tier: 0, rank: 0 });
        c.item = i;
        c.ask = a;
        c.tier = ask.tier;
        c.rank = was && was.keys.get(i.key) === was.pass ? i.far * 0.8 : i.far;
        cands[n++] = c;
      }
    }
    // Not emptied and filled again: an emptied list lets go of its room.
    if (cands.length > n) cands.length = n;
    cands.sort(byTurn);
    for (const c of cands) room.place(c.item, c.ask);
    const out: Outcome<Written>[] = all.map(() => []);
    for (let k = 0; k < room.out.length; k++) out[room.owners[k]].push(room.out[k]);
    for (let a = fixed.length; a < all.length; a++) {
      let was = this.was.get(all[a].owner);
      if (!was) this.was.set(all[a].owner, (was = { keys: new Map(), pass: 0 }));
      if (was.keys.size > 4 * out[a].length + 256) was.keys.clear();
      was.pass++;
      for (const o of out[a]) was.keys.set(o.item.key, was.pass);
    }
    for (let a = 0; a < all.length; a++) {
      try {
        all[a].write(out[a]);
      } catch (e) {
        console.error(e);
      }
    }
  }
}

const byTurn = (x: Candidate, y: Candidate) => x.tier - y.tier || (x.rank < y.rank ? -1 : x.rank > y.rank ? 1 : 0);

export const labelRoom = new LabelRoom();
frameEnd.late.add(() => labelRoom.flush());
