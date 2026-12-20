import { describe, expect, it } from 'vitest';
import { create } from 'zustand';
import { ViewSync, type ViewSlice } from '../../session/viewSync';
import { cleanChoice, cleanFilter, hitsSlice, type HitsSide, type SharedHits } from './sessionHits';

/**
 * The hit analysis in a session over a bad line: a host and two members, each with its own analysis state and its
 * own store of shared packs; messages delayed with jitter, packets lost and sent again (TCP: the ones behind wait),
 * and the pack's fetch taking its time. Everyone ends on the host's pack, vehicle, filters and heat.
 */
interface Peer {
  id: number;
  st: Record<string, unknown> & { active: boolean };
  shared: ReturnType<typeof makeShared>;
  sync: ViewSync;
  loads: number;
}

const makeShared = () => create<{ pack: SharedHits | null; loading: SharedHits | null; error: string | null }>(() => ({ pack: null, loading: null, error: null }));
const PACK: SharedHits = { hash: 'a'.repeat(64), size: 80_000, vehicle: 'germ_test_tank', grouping: 'model', hits: 1330 };
const PACK2: SharedHits = { hash: 'b'.repeat(64), size: 40_000, vehicle: 'ussr_test_tank', grouping: 'model', hits: 700 };

function session(n: number, net: { delay: number; jitter: number; loss: number; rto: number; fetchMs: number }) {
  let now = 0;
  let seed = 11;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const outbox: { from: number; kind: string; json: string; to: number[]; at: number }[] = [];
  const inbound: { to: Peer; m: (typeof outbox)[number]; due: number }[] = [];
  const timers: { due: number; f: () => void }[] = [];
  const lastDue = new Map<string, number>();
  const peers: Peer[] = [];
  for (let i = 1; i <= n; i++) {
    const p = { id: i, loads: 0, shared: makeShared(), st: { active: false, vehicle: null, grouping: 'model', filter: {}, filterB: null, metric: 'rate', metricAuto: true, centre: 'overall', minHits: 5, compare: null, markBy: 'result', marks: 1500, plate: -1, layer: 'heat', heatValue: 'hits', heatRadius: 0, heatShow: 'a', showMarks: true } } as unknown as Peer;
    const side: HitsSide = {
      state: () => p.st,
      apply: (c) => (p.st = { ...p.st, ...c, active: true }),
      // The fetch of the pack takes its time (and the line's).
      loadPack: (pk) => {
        p.shared.setState({ loading: pk });
        return new Promise((ok) =>
          timers.push({
            due: now + net.fetchMs,
            f: () => {
              p.loads++;
              p.shared.setState({ pack: pk, loading: null });
              p.st = { ...p.st, active: true };
              ok();
            },
          }),
        );
      },
      close: () => (p.st = { ...p.st, active: false }),
    };
    const slices: ViewSlice[] = [hitsSlice(() => side, undefined, () => i === 1, p.shared)];
    p.sync = new ViewSync({ slices: () => slices, me: () => i, now: () => now, serverNow: () => now, send: (kind, json, to) => outbox.push({ from: i, kind, json, to: to ?? [], at: now }) });
    p.sync.hostId = () => 1;
    p.sync.onResync = (host) => p.sync.want(host);
    peers.push(p);
  }
  const way = (a: number, b: number) => {
    const key = `${a}>${b}`;
    const lost = rand() < net.loss ? net.rto : 0;
    const due = Math.max(lastDue.get(key) ?? 0, now + net.delay + (rand() * 2 - 1) * net.jitter + lost);
    lastDue.set(key, due);
    return due;
  };
  const deliver = () => {
    while (outbox.length) {
      const m = outbox.shift()!;
      for (const p of peers) if (p.id !== m.from && (!m.to.length || m.to.includes(p.id))) inbound.push({ to: p, m, due: way(m.from, p.id) });
    }
    inbound.sort((x, y) => x.due - y.due);
    while (inbound.length && inbound[0].due <= now) {
      const { to, m } = inbound.shift()!;
      if (m.kind === 'state') {
        to.sync.takeState(m.from, m.json, m.at, false);
        to.sync.resynced();
      } else to.sync.receive(m.from, m.kind as 'change', m.json, m.at);
    }
    for (let k = timers.length - 1; k >= 0; k--)
      if (timers[k].due <= now) {
        const t = timers.splice(k, 1)[0];
        t.f();
      }
  };
  const step = (ms: number) => {
    for (let k = 0; k < ms / 50; k++) {
      now += 50;
      for (const p of peers) p.sync.tick();
      deliver();
    }
  };
  return { peers, step };
}

const choice = (p: Peer) => JSON.stringify(['vehicle', 'filter', 'filterB', 'heatValue', 'heatRadius', 'heatShow', 'layer', 'marks'].map((k) => p.st[k]));

describe('the hit analysis follows the session', () => {
  it('over a bad line (120 ms ± 60 ms, 3 % loss) members load the host pack and show the same vehicle, filters and heat', () => {
    const s = session(3, { delay: 120, jitter: 60, loss: 0.03, rto: 250, fetchMs: 1500 });
    s.step(500);
    const [host, a, b] = s.peers;
    // The host opens the analysis on the Tiger with its hits published, a filter and the heat's settings.
    host.shared.setState({ pack: PACK });
    host.st = { ...host.st, active: true, vehicle: PACK.vehicle, filter: { ammoTypes: ['APHE'], calibre: [75, 128] }, heatValue: 'rate', heatRadius: 0.2 };
    s.step(4000);
    for (const m of [a, b]) {
      expect(m.shared.getState().pack?.hash).toBe(PACK.hash);
      expect(m.st.active).toBe(true);
      expect(choice(m)).toBe(choice(host));
      expect(m.loads).toBe(1);
    }
    // Changes keep arriving while nothing is fetched again: two filter sets compared.
    host.st = { ...host.st, filterB: { ammoTypes: ['HEAT'] }, heatShow: 'diff' };
    s.step(2000);
    for (const m of [a, b]) {
      expect(choice(m)).toBe(choice(host));
      expect(m.loads).toBe(1);
    }
    // A member picks another vehicle: the host takes it, publishes its hits, and everyone loads them.
    a.st = { ...a.st, vehicle: PACK2.vehicle };
    s.step(2000);
    expect(host.st.vehicle).toBe(PACK2.vehicle);
    host.shared.setState({ pack: PACK2 });
    s.step(4000);
    for (const m of [a, b]) {
      expect(m.shared.getState().pack?.hash).toBe(PACK2.hash);
      expect(m.st.vehicle).toBe(PACK2.vehicle);
      expect(m.loads).toBe(2);
    }
    // The host closes the analysis: the members' close too.
    host.st = { ...host.st, active: false };
    s.step(2000);
    expect(a.st.active).toBe(false);
    expect(b.st.active).toBe(false);
  });

  it('choices that arrive while the pack loads are the ones shown once it has', () => {
    const s = session(2, { delay: 80, jitter: 30, loss: 0.02, rto: 220, fetchMs: 3000 });
    s.step(300);
    const [host, m] = s.peers;
    host.shared.setState({ pack: PACK });
    host.st = { ...host.st, active: true, vehicle: PACK.vehicle, filter: { results: ['penetration'] } };
    s.step(800);
    host.st = { ...host.st, filter: { results: ['kill'] }, heatValue: 'lethal' };
    s.step(5000);
    expect(m.shared.getState().pack?.hash).toBe(PACK.hash);
    expect(choice(m)).toBe(choice(host));
  });

  it('takes only the fields a choice has, of their types', () => {
    const c = cleanChoice({ vehicle: 'x', heatValue: 'nope', heatRadius: 9, marks: 50, layer: 'heat', filter: { calibre: [10, 'a'], ammoTypes: ['AP', 3], maps: ['m'], bogus: 1, results: ['kill'] } });
    expect(c.vehicle).toBe('x');
    expect(c.heatValue).toBeUndefined();
    expect(c.heatRadius).toBeUndefined();
    expect(c.marks).toBe(50);
    expect(c.filter).toEqual({ calibre: [10, null], maps: ['m'], results: ['kill'] });
    expect(cleanFilter('x')).toEqual({});
  });
});
