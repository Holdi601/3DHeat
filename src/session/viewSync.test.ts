import { describe, expect, it } from 'vitest';
import { cutBig } from './viewParts';
import { shaped, ViewSync, type ClockAnchor, type ViewSlice } from './viewSync';
import { datasetOrigin, lineClock, sharedClock, type LineClock } from './sharedTime';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A viewer: a settings object, a clock, and its sync. */
interface Peer {
  id: number;
  state: { tab: string; mode: string; heat: { radius: number; ramp: number[] } };
  clock: { playing: boolean; speed: number; t: number; n: number; anchor: ClockAnchor | null; made: number; glide: number | null; lc: LineClock | null };
  sync: ViewSync;
  /** Each step's playhead while playing (to check it moves evenly). */
  seen: number[];
  /**
   * Where this viewer's dataset time 0 is in the data's own time (`sharedTime.ts`): its clock says the data's time,
   * its playhead (`clock.t`) its own.
   */
  origin: number;
}

/**
 * Members wired through a stand-in server with a shared clock: it passes messages on at once, or (`net`) each
 * after a delay with jitter, in the order each member sent them (TCP), stamped with when the server passed them.
 * `loss`: the chance a message's packet is lost and sent again after `rto` ms, everything behind it waiting
 * (TCP: head-of-line blocking, as `tools/net-impair.mjs` does).
 * `opts.ease`: a playing clock eases onto a line as the app's play slice does (`lineClock`), and says its line
 * (`lineTime`); else it is on a new line at once. `opts.keys`: each member's data and clock keys (`ViewEnv`).
 * `opts.frame`: what each member's page does in a frame, once its playhead is where the clock says; `opts.before`:
 * what it does before it reads a message; `opts.open`: whether member `id` may say its mode (`ViewSlice.open`).
 */
function world(
  n: number,
  hostId = 1,
  net?: { delay: number; jitter: number; seed?: number; loss?: number; rto?: number },
  origins: number[] = [],
  opts: { ease?: boolean; keys?: (id: number) => { data: () => string; clock: () => string }; frame?: (p: Peer) => void; before?: (p: Peer) => void; open?: (id: number) => boolean } = {},
) {
  let now = 0;
  const peers: Peer[] = [];
  const outbox: { from: number; kind: string; json: string; to: number[]; due?: number; at?: number }[] = [];
  let seed = net?.seed ?? 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const lastDue = new Map<string, number>();
  const way = (a: number, b: number) => {
    if (!net) return 0;
    const key = `${a}>${b}`;
    const lost = net.loss && rand() < net.loss ? (net.rto ?? 220) : 0;
    const due = Math.max(lastDue.get(key) ?? 0, now + net.delay + (rand() * 2 - 1) * net.jitter + lost);
    lastDue.set(key, due);
    return due;
  };
  for (let i = 1; i <= n; i++) {
    const p = {
      id: i,
      state: { tab: 'heat', mode: 'heat', heat: { radius: 1, ramp: [0, 1] } },
      clock: { playing: false, speed: 1, t: 0, n: 0, anchor: null, made: 0, glide: null, lc: null },
      seen: [],
      origin: origins[i - 1] ?? 0,
    } as unknown as Peer;
    const slices: ViewSlice[] = [
      {
        key: 'tab',
        settles: ['mode'],
        deps: () => [p.state.tab],
        capture: () => p.state.tab,
        apply: (v) => typeof v === 'string' && (p.state.tab = v),
      },
      {
        key: 'mode',
        deps: () => [p.state.mode],
        capture: () => p.state.mode,
        apply: (v) => typeof v === 'string' && (p.state.mode = v),
        ...(opts.open ? { open: () => opts.open!(i) } : {}),
      },
      {
        key: 'heat',
        deps: () => [p.state.heat],
        capture: () => p.state.heat,
        apply: (v) => (p.state.heat = shaped(p.state.heat, v)),
      },
      {
        key: 'play',
        deps: () => [p.clock.playing, p.clock.speed, p.clock.n],
        capture: () => ({
          playing: p.clock.playing,
          speed: p.clock.speed,
          reverse: false,
        }),
        apply: (v) => {
          const c = v as { playing: boolean; speed: number };
          p.clock.playing = c.playing;
          p.clock.speed = c.speed;
        },
        clock: {
          // As the slice's: a line played from says the time now, else the step's playhead.
          time: () => {
            const a = p.clock.anchor;
            if (p.clock.glide !== null) return p.origin + p.clock.glide;
            if (opts.ease) return p.clock.lc?.() ?? p.origin + p.clock.t;
            return p.clock.playing && a && p.clock.made === p.clock.n ? a.t + ((now - a.w) / 1000) * a.rate : p.origin + p.clock.t;
          },
          ...(opts.ease ? { lineTime: () => p.clock.lc?.line() ?? null } : {}),
          seek: (t) => {
            p.clock.t = t - p.origin;
            p.clock.glide = null;
          },
          // As the engine's: the line holds for the seek it was made at (a seek here ends it).
          drive: (a) => {
            // Easing: from the time it plays now (its line's, or its own), as the app's slice does.
            const was = p.clock.playing ? (p.clock.lc?.() ?? p.origin + p.clock.t) : null;
            p.clock.anchor = a;
            p.clock.made = p.clock.n;
            if (opts.ease) p.clock.lc = a ? lineClock(a, () => now, was === null ? null : () => was, () => p.clock.playing && p.clock.made === p.clock.n) : null;
          },
          glide: (t) => (p.clock.glide = t - p.origin),
        },
      },
    ];
    p.sync = new ViewSync({
      slices: () => slices,
      me: () => i,
      now: () => now,
      serverNow: () => now,
      send: (kind, json, to) => outbox.push({ from: i, kind, json, to: to ?? [], at: now }),
      ...(opts.keys ? { dataKey: opts.keys(i).data, clockKey: opts.keys(i).clock } : {}),
    });
    p.sync.hostId = () => hostId;
    // Out of step: the host's whole view asked for (the client does this).
    p.sync.onResync = (host) => p.sync.want(host);
    peers.push(p);
  }
  /** Each message for each member, due when the way there says (`net`), else now. */
  const inbound: { to: Peer; m: (typeof outbox)[number]; due: number; at: number }[] = [];
  /** Messages lost on the way (a connection dropped and its messages with it): kind and member. */
  const lose: { kind: string; to: number }[] = [];
  const deliver = (): void => {
    if (!outbox.length && !(inbound.length && inbound[0].due <= now)) return;
    while (outbox.length) {
      const m = outbox.shift()!;
      for (const p of peers) {
        if (p.id === m.from || (m.to.length && !m.to.includes(p.id))) continue;
        const l = lose.findIndex((x) => x.kind === m.kind && x.to === p.id);
        if (l >= 0) {
          lose.splice(l, 1);
          continue;
        }
        // The server passes it on half way.
        const due = way(m.from, p.id);
        inbound.push({ to: p, m, due, at: net ? (m.at ?? now) + (due - (m.at ?? now)) / 2 : now });
      }
    }
    inbound.sort((x, y) => x.due - y.due);
    while (inbound.length && inbound[0].due <= now) {
      const { to: p, m, at } = inbound.shift()!;
      opts.before?.(p);
      if (m.kind === 'state') {
        p.sync.takeState(m.from, m.json, at, false);
        p.sync.resynced();
      }
      else p.sync.receive(m.from, m.kind as 'change', m.json, at);
    }
    // What the ones who got something said in turn ("send me your view" answered).
    deliver();
  };
  /** Moves the clock on (playing clocks advance: from the session's line where one drives, else by the step) and ticks everyone. */
  const step = (ms: number, every = 100) => {
    for (let k = 0; k < ms / every; k++) {
      now += every;
      for (const p of peers) {
        if (p.clock.playing && p.clock.glide !== null) {
          p.clock.t = p.clock.glide;
          p.clock.glide = null;
        }
        // The line is in the data's time; the playhead in this viewer's (its origin read each step: it may move).
        const eased = opts.ease && p.clock.playing ? (p.clock.lc?.() ?? null) : null;
        if (eased !== null) p.clock.t = eased - p.origin;
        else if (opts.ease && p.clock.playing) p.clock.t += (every / 1000) * p.clock.speed;
        else if (p.clock.playing && p.clock.anchor && p.clock.made === p.clock.n) p.clock.t = sharedClock(() => p.clock.anchor!.t + ((now - p.clock.anchor!.w) / 1000) * p.clock.anchor!.rate, () => -p.origin)()!;
        else if (p.clock.playing) p.clock.t += (every / 1000) * p.clock.speed;
        else if (p.clock.glide !== null) p.clock.t += (p.clock.glide - p.clock.t) * 0.5;
        opts.frame?.(p);
        if (p.clock.playing) p.seen.push(p.clock.t);
      }
      for (const p of peers) p.sync.tick();
      deliver();
    }
  };
  /** Moves the clock on and ticks only some (a busy page ticks late: messages pile up between its ticks). */
  const stepSome = (ids: number[], ms: number) => {
    for (let k = 0; k < ms / 100; k++) {
      now += 100;
      for (const p of peers) if (ids.includes(p.id)) p.sync.tick();
      deliver();
    }
  };
  return { peers, step, stepSome, deliver, outbox, lose, at: () => now };
}

describe('view sync', () => {
  it('a part that may not be said is in no message of anyone, and goes out once it may', () => {
    let open = false;
    const w = world(3, 1, undefined, [], { open: () => open });
    const said: string[] = [];
    for (const p of w.peers) {
      const send = p.sync['env'].send;
      p.sync['env'].send = (kind, json, to) => {
        said.push(json);
        send(kind, json, to);
      };
    }
    const [host, b, c] = w.peers;
    w.step(500);
    host.state.mode = 'mine alone';
    b.state.mode = 'only here';
    host.state.tab = 'match';
    w.step(12_000);
    // Asked for the whole view too (a member who joins, or is out of step).
    c.sync.want(1);
    w.step(2000);
    expect(said.length).toBeGreaterThan(5);
    expect(said.join()).not.toMatch(/mine alone|only here|"mode"/);
    expect(w.peers.map((p) => [p.state.tab, p.state.mode])).toEqual([['match', 'mine alone'], ['match', 'only here'], ['match', 'heat']]);
    expect(c.sync.resyncs).toEqual([]);
    // Now it may: the host's is everyone's, a member's own is no news.
    open = true;
    w.step(1500);
    expect(w.peers.map((p) => p.state.mode)).toEqual(['mine alone', 'mine alone', 'mine alone']);
    b.state.mode = 'theirs';
    w.step(500);
    expect(w.peers.map((p) => p.state.mode)).toEqual(['theirs', 'theirs', 'theirs']);
    // And not any more.
    open = false;
    w.step(300);
    said.length = 0;
    host.state.mode = 'mine again';
    w.step(12_000);
    expect(said.join()).not.toMatch(/mine again|"mode"/);
    expect(b.state.mode).toBe('theirs');
  });

  it('a member change reaches everyone in sync, and nobody sends it back', () => {
    const w = world(3);
    w.step(300);
    const [, b, c] = w.peers;
    b.state.mode = 'lines';
    w.step(500);
    expect(w.peers.map((p) => p.state.mode)).toEqual(['lines', 'lines', 'lines']);
    w.step(1000);
    expect(w.outbox.length).toBe(0);
    // Out of sync: keeps its own, and its own stay with it.
    c.sync.enabled = false;
    b.state.mode = 'team';
    w.step(500);
    expect(c.state.mode).toBe('lines');
    c.state.mode = 'mine';
    w.step(500);
    expect(b.state.mode).toBe('team');
  });

  it("takes the host's changes without asking; a part kept to itself is asked about: apply, ignore, and back", () => {
    const w = world(3);
    w.step(300);
    const [host, b, c] = w.peers;
    // Full sync (the default): it goes in, nobody is asked.
    host.state.mode = 'lines';
    w.step(500);
    expect([b.state.mode, c.state.mode]).toEqual(['lines', 'lines']);
    expect([b.sync.pending, c.sync.pending]).toEqual([null, null]);
    // The heat kept to themselves: asked about, the rest still goes in.
    for (const p of [b, c]) p.sync.own.add('heat');
    host.state.heat = { radius: 5, ramp: [0, 0.5, 1] };
    host.state.mode = 'team';
    w.step(500);
    expect(b.sync.pending?.from).toBe(1);
    expect(Object.keys(b.sync.pending?.slices ?? {})).toEqual(['heat']);
    expect(b.state.heat.radius).toBe(1);
    expect(b.state.mode).toBe('team');
    // Their own change of it stays with them.
    c.state.heat = { radius: 9, ramp: [0, 1] };
    w.step(500);
    expect(host.state.heat.radius).toBe(5);
    c.state.heat = { radius: 1, ramp: [0, 1] };
    b.sync.answer(true);
    expect(b.state.heat).toEqual({ radius: 5, ramp: [0, 0.5, 1] });
    c.sync.answer(false);
    expect(c.state.heat.radius).toBe(1);
    // Back to what it had before taking them.
    w.step(2000);
    expect(b.sync.back()).toBe(true);
    expect(b.state.heat.radius).toBe(1);
    // Going back is this viewer's own: nobody else moves.
    w.step(500);
    expect(host.state.heat.radius).toBe(5);
    // Not asked any more: ignored.
    c.sync.askOwn = false;
    host.state.heat = { radius: 6, ramp: [0, 1] };
    w.step(500);
    expect(c.sync.pending).toBe(null);
    expect(c.state.heat.radius).toBe(1);
  });

  it('two changing the same slice at once end at the same value', () => {
    const w = world(3);
    w.step(300);
    w.peers[1].state.mode = 'b';
    w.peers[2].state.mode = 'c';
    w.step(800);
    const modes = new Set(w.peers.map((p) => p.state.mode));
    expect(modes.size).toBe(1);
  });

  it("a change right after someone else's of the same slice is not lost (a busy page ticks late)", () => {
    // Whenever the second member changes it after the first's arrived (inside the ticks the
    // stores settle in, or after), everyone ends at the same value: nobody keeps one alone.
    for (let ticks = 0; ticks <= 6; ticks++) {
      const w = world(3);
        w.step(300);
      w.peers[0].state.mode = 'b';
      // Until the second member has it.
      for (let i = 0; i < 20 && w.peers[1].state.mode !== 'b'; i++) w.step(100);
      w.step(100 * ticks);
      w.peers[1].state.mode = 'c';
      w.step(1500);
      const modes = w.peers.map((p) => p.state.mode);
      expect(new Set(modes).size, `changed ${ticks} ticks later: ${modes.join(',')}`).toBe(1);
    }
    // The same for a workspace switch, whose stores settle other slices too.
    for (let busy = 0; busy <= 4; busy++)
    for (let ticks = 0; ticks <= 6; ticks++) {
      const w = world(3);
        w.step(300);
      w.peers[2].state.tab = 'match';
      w.peers[2].state.mode = 'm';
      for (let i = 0; i < 20 && w.peers[0].state.tab !== 'match'; i++) w.step(100);
      // Another of its slices right after (the workspace's figures), its own message, while the
      // first one's page is busy and does not tick.
      w.peers[2].state.heat = { radius: 5, ramp: [0, 1] };
      w.stepSome([2, 3], 100 * busy);
      w.step(100 * ticks);
      w.peers[0].state.tab = 'plan';
      w.step(1500);
      const tabs = w.peers.map((p) => p.state.tab);
      expect(new Set(tabs).size, `busy ${busy}, switched ${ticks} ticks later: ${tabs.join(',')} | ${w.peers[0].sync.events.join(' ; ')}`).toBe(1);
    }
  });

  it('a workspace switch that loads data with it still reaches everyone', () => {
    const w = world(3);
    w.step(300);
    // The switch and the load it brings land in the same tick: the load holds the resets back.
    w.peers[2].state.tab = 'plan';
    w.peers[2].state.mode = 'board-own';
    w.peers[2].sync.hold(1000);
    w.step(1500);
    expect(w.peers.map((p) => p.state.tab)).toEqual(['plan', 'plan', 'plan']);
    // What the load reset stays this viewer's alone.
    expect(w.peers.map((p) => p.state.mode)).toEqual(['heat', 'heat', 'board-own']);
  });

  it('playback starts at the same moment for everyone, and drift is caught up', () => {
    const w = world(3);
    w.step(300);
    const [a, b, c] = w.peers;
    a.clock.t = 10;
    a.clock.playing = true;
    a.clock.speed = 2;
    w.step(1000);
    for (const p of [b, c]) {
      expect(p.clock.playing).toBe(true);
      expect(p.clock.speed).toBe(2);
      expect(Math.abs(p.clock.t - a.clock.t)).toBeLessThan(0.25);
    }
    // c falls behind (a slow machine); the beat brings it back.
    c.clock.t -= 3;
    w.step(2500);
    expect(Math.abs(c.clock.t - a.clock.t)).toBeLessThan(0.5);
    // A seek while playing goes out too.
    b.clock.t = 100;
    w.step(500);
    expect(Math.abs(a.clock.t - b.clock.t)).toBeLessThan(0.5);
    // Pause.
    b.clock.playing = false;
    w.step(500);
    expect(a.clock.playing).toBe(false);
    expect(c.clock.playing).toBe(false);
  });

  it('over a bad line (80 ms ± 60 ms, jittery steps) everyone plays one clock: the same time, moving evenly', () => {
    const w = world(3, 1, { delay: 80, jitter: 60 });
    w.step(500);
    const [a, b, c] = w.peers;
    a.clock.t = 10;
    a.clock.playing = true;
    a.clock.speed = 8;
    w.step(1000, 20);
    for (const p of w.peers) p.seen = [];
    // Ten seconds of playing, beats and all: every member on the same line, each step the same size.
    w.step(10_000, 20);
    for (const p of [b, c]) expect(Math.abs(p.clock.t - a.clock.t)).toBeLessThan(1e-6);
    for (const p of w.peers) {
      const steps = p.seen.slice(1).map((t, i) => t - p.seen[i]);
      expect(Math.max(...steps) - Math.min(...steps), `member ${p.id}`).toBeLessThan(1e-6);
    }
    // A seek while playing reaches everyone on the new line.
    b.clock.t = 100;
    b.clock.n++;
    w.step(600, 20);
    for (const p of [a, c]) expect(Math.abs(p.clock.t - b.clock.t)).toBeLessThan(1e-6);
    // Pause, and drag the timeline while paused: the others ease after it and end exactly where it was let go.
    b.clock.playing = false;
    w.step(600, 20);
    expect(w.peers.map((p) => p.clock.playing)).toEqual([false, false, false]);
    for (let x = 0; x < 10; x++) {
      a.clock.t = 50 + x * 3;
      a.clock.n++;
      w.step(60, 20);
    }
    w.step(1500, 20);
    for (const p of [b, c]) expect(p.clock.glide ?? p.clock.t).toBeCloseTo(77, 6);
  });

  it("a member's playhead moved by its own stores (a mode's range, a load) goes back on the session's line", () => {
    const w = world(2, 1, { delay: 80, jitter: 60 });
    w.step(500);
    const [a, b] = w.peers;
    a.clock.t = 10;
    a.clock.playing = true;
    a.clock.speed = 8;
    w.step(1000, 20);
    // What came in sets off a reaction here: the playhead put back to the start, nobody's doing.
    b.sync.hold(300);
    b.clock.t = 0;
    b.clock.n++;
    w.step(400, 20);
    expect(b.clock.made).toBe(b.clock.n);
    expect(Math.abs(b.clock.t - a.clock.t)).toBeLessThan(1e-6);
    w.step(3000, 20);
    expect(Math.abs(b.clock.t - a.clock.t)).toBeLessThan(1e-6);
    expect(a.clock.t).toBeGreaterThan(40);
  });

  it('heals itself: a member that lost a change or went its own way takes the host’s view again, and only then', () => {
    const w = world(3, 1, { delay: 100, jitter: 50 });
    w.step(1500, 20);
    const [a, b, c] = w.peers;
    // Clean: changes from everyone, playing, a few seconds of digests - nobody resyncs.
    a.state.mode = 'lines';
    w.step(400, 20);
    b.state.heat = { radius: 3, ramp: [0, 1] };
    a.clock.t = 10;
    a.clock.playing = true;
    a.clock.speed = 4;
    w.step(4000, 20);
    expect(w.peers.map((p) => p.sync.resyncs.length)).toEqual([0, 0, 0]);
    expect(c.state.heat.radius).toBe(3);
    // A change lost on its way to one member: found at the next digest, the whole view taken again.
    w.lose.push({ kind: 'change', to: 3 });
    a.state.mode = 'teams';
    w.step(2500, 20);
    expect(c.state.mode).toBe('teams');
    expect(c.sync.resyncs.map((r) => r.why)).toEqual(['behind mode']);
    // A member's settings moved by something that is not a change (no version): the same.
    c.state.heat = { radius: 9, ramp: [0, 1] };
    (c.sync as unknown as { last: Map<string, unknown> }).last.delete('heat');
    c.sync.hold(50);
    w.step(4000, 20);
    expect(c.state.heat.radius).toBe(3);
    expect(c.sync.resyncs.length).toBe(2);
    // Its clock a little off the host's line: eased back, no resync; far off: the whole view again.
    c.clock.anchor = { ...c.clock.anchor!, t: c.clock.anchor!.t + 0.2 };
    w.step(3000, 20);
    expect(c.sync.eased, c.sync.events.slice(-12).join(" | ")).toBeGreaterThan(0);
    expect(c.sync.resyncs.length).toBe(2);
    expect(Math.abs(c.clock.t - a.clock.t)).toBeLessThan(1e-6);
    // The host's seek lost on its way: the playhead far off the host's (a resync, not a race to catch up).
    w.lose.push({ kind: 'change', to: 3 });
    a.clock.t = 100;
    a.clock.n++;
    w.step(4000, 20);
    expect(c.sync.resyncs.map((r) => r.why)).toEqual(['behind mode', 'differs heat', 'behind play']);
    expect(Math.abs(c.clock.t - a.clock.t)).toBeLessThan(1e-6);
    // The host and the other member never asked.
    expect([a.sync.resyncs.length, b.sync.resyncs.length]).toEqual([0, 0]);
  });

  it('a difference a resync does not mend is left as it is after one try (no loop)', () => {
    const w = world(2, 1, { delay: 60, jitter: 20 });
    w.step(1000, 20);
    const [a, b] = w.peers;
    // This member cannot take that mode (its data has none): what comes in does not stick.
    const mode = b.sync['env'].slices().find((x) => x.key === 'mode')!;
    mode.apply = (v) => v === 'heat' && (b.state.mode = 'heat');
    a.state.mode = 'special';
    w.step(8000, 20);
    expect(b.sync.resyncs.length).toBe(1);
    expect(b.sync.events.some((e) => e.endsWith('stays different mode'))).toBe(true);
  });

  it('a part kept to itself is not played from the session’s clock, and sync off plays by itself', () => {
    const w = world(2);
    w.step(300);
    const [a, b] = w.peers;
    b.sync.own.add('play');
    a.clock.playing = true;
    w.step(500);
    expect(b.clock.playing).toBe(false);
    b.sync.own.delete('play');
    a.clock.speed = 3;
    w.step(500);
    expect(b.clock.playing).toBe(true);
    expect(b.clock.anchor?.rate).toBe(3);
    b.sync.enabled = false;
    w.step(200);
    expect(b.clock.anchor).toBe(null);
  });

  it('looking through someone’s eyes takes their view, then comes back', () => {
    const w = world(3);
    w.step(300);
    const [, b, c] = w.peers;
    c.sync.enabled = false;
    c.state.mode = 'theirs';
    w.step(300);
    b.sync.startPeek(3);
    w.deliver();
    expect(b.state.mode).toBe('theirs');
    // Their later changes come too, even though c is not in sync.
    c.state.mode = 'later';
    w.step(500);
    expect(b.state.mode).toBe('later');
    b.sync.endPeek();
    w.deliver();
    expect(b.state.mode).toBe('heat');
    c.state.mode = 'after';
    w.step(500);
    expect(b.state.mode).toBe('heat');
  });
});

describe('shaped', () => {
  it('takes only known fields of the same types', () => {
    const cur = {
      a: 1,
      b: 'x',
      c: true,
      d: [1, 2],
      e: { f: 1 },
      g: null as string | null,
      list: [{ x: 1 }],
    };
    const out = shaped(cur, {
      a: 'no',
      b: 'y',
      c: 1,
      d: [3, 'x'],
      e: { f: 2, evil: 1 },
      g: 'set',
      h: 5,
      list: [{ x: 2 }, { x: 3 }],
    });
    expect(out).toEqual({
      a: 1,
      b: 'y',
      c: true,
      d: [1, 2],
      e: { f: 2 },
      g: 'set',
      list: [{ x: 2 }, { x: 3 }],
    });
    expect(shaped({ a: [1] }, { a: null })).toEqual({ a: [1] });
    expect(shaped({ a: [1] as number[] | null }, { a: null }, { nullable: new Set(['a']) })).toEqual({ a: null });
    expect(shaped({ a: 1 }, { a: Infinity })).toEqual({ a: 1 });
    expect(shaped({ s: '' }, { s: 'x'.repeat(5000) })).toEqual({ s: '' });
  });
});

describe('view sync and roles (user test 2026-12-12)', () => {
  it("S4: a viewer's change reaches nobody, stays its own, and the host's digest does not take it back", () => {
    const w = world(3);
    w.step(300);
    const [host, viewer, c] = w.peers;
    viewer.sync.readOnly = () => true;
    const local: string[][] = [];
    viewer.sync.onLocalOnly = (keys) => local.push(keys);
    w.outbox.length = 0;
    viewer.state.mode = 'lines';
    viewer.state.heat = { radius: 9, ramp: [0, 1] };
    w.step(3000);
    expect([host.state.mode, c.state.mode]).toEqual(['heat', 'heat']);
    expect(host.state.heat.radius).toBe(1);
    // Its own still, after three digests.
    expect(viewer.state.mode).toBe('lines');
    expect(viewer.state.heat.radius).toBe(9);
    expect(local.flat().sort()).toEqual(['heat', 'mode']);
    expect([...viewer.sync.own].sort()).toEqual(['heat', 'mode']);
    expect(viewer.sync.resyncs.length).toBe(0);
    // Nothing of it went out.
    expect(viewer.sync.events.some((e) => e.includes('send'))).toBe(false);
    // The rest of the session's view still reaches it.
    host.state.tab = 'race';
    w.step(800);
    expect(viewer.state.tab).toBe('race');
  });

  it('S4: a viewer someone looks through still shows them its view', () => {
    const w = world(3);
    w.step(300);
    const [host, viewer, c] = w.peers;
    viewer.sync.readOnly = () => true;
    c.sync.startPeek(viewer.id);
    w.step(500);
    viewer.state.mode = 'lines';
    w.step(800);
    expect(c.state.mode).toBe('lines');
    expect(host.state.mode).toBe('heat');
  });

  it("S6: a member's own change the host reads otherwise stays on the member's screen (no resync takes it back)", () => {
    const w = world(3);
    w.step(300);
    const [host, b] = w.peers;
    // The host cannot take this value as it came (a filter on a column it has not read): it keeps its own.
    const apply = host.sync['env'].slices().find((s) => s.key === 'heat')!;
    const real = apply.apply;
    apply.apply = () => undefined;
    b.state.heat = { radius: 4, ramp: [0, 1] };
    w.step(4000);
    expect(b.state.heat.radius).toBe(4);
    expect(b.sync.resyncs.length).toBe(0);
    apply.apply = real;
    // The host's own later change still goes in everywhere.
    host.state.heat = { radius: 7, ramp: [0, 1] };
    w.step(1000);
    expect(b.state.heat.radius).toBe(7);
  });
});

describe('the digest on a bad line (user test 2026-12-12, S9)', () => {
  it('says only what changed between its whole ones, and still heals a member that lost a change', () => {
    const w = world(3);
    w.step(300);
    const [host, b] = w.peers;
    const sent: Record<string, unknown>[] = [];
    const send = host.sync['env'].send;
    host.sync['env'].send = (kind, json, to) => {
      if (kind === 'clock' && json.startsWith('{"dg"')) sent.push(JSON.parse(json));
      send(kind, json, to);
    };
    w.step(20_000);
    const whole = sent.filter((s) => s.dg === 1);
    const part = sent.filter((s) => s.dg === 2);
    expect(whole.length).toBeGreaterThanOrEqual(2);
    expect(part.length).toBeGreaterThan(whole.length * 5);
    // A still session: the parts carry no slice at all (versions, hashes, the shared layers), the whole ones every slice.
    expect(part.every((p) => !('ver' in p) && !('h' in p) && !('x' in p))).toBe(true);
    expect(whole.every((p) => Object.keys(p.h as object).length === 4)).toBe(true);
    // Clocks as microseconds and whole milliseconds, not 17 digits each.
    const clocks = sent.flatMap((p) => Object.values(p.c as Record<string, { t: number; w: number }>));
    expect(clocks.length).toBeGreaterThan(0);
    expect(clocks.every((c) => Number.isInteger(c.w) && Math.abs(c.t * 1e6 - Math.round(c.t * 1e6)) < 1e-3)).toBe(true);
    // A change lost on its way to b: the next digest (a part) says so, and b takes the host's view.
    w.lose.push({ kind: 'change', to: b.id });
    host.state.mode = 'lines';
    w.step(2500);
    expect(b.state.mode).toBe('lines');
    // A member that came back (a new connection) waits for the next whole one before it compares again.
    b.sync.forgetDigest();
    w.lose.push({ kind: 'change', to: b.id });
    host.state.mode = 'team';
    w.step(12_000);
    expect(b.state.mode).toBe('team');
  });
});

describe('changes as the fields that changed (user test 2026-12-12, S9)', () => {
  it('a slider dragged sends its one number, and everyone ends with the whole value', () => {
    const w = world(3);
    w.step(300);
    const [host, b, c] = w.peers;
    // b keeps the heat to itself: asked about, and what it is asked to take is the whole value.
    b.sync.own.add('heat');
    const sent: string[] = [];
    const send = host.sync['env'].send;
    host.sync['env'].send = (kind, json, to) => {
      if (kind === 'change') sent.push(json);
      send(kind, json, to);
    };
    host.state.heat = { ...host.state.heat, ramp: [0, 0.25, 0.5, 0.75, 1, 1, 1, 1, 1, 1, 1, 1] };
    w.step(500);
    host.state.heat = { ...host.state.heat, radius: 2.5 };
    w.step(500);
    host.state.heat = { ...host.state.heat, radius: 3.5 };
    w.step(500);
    const last = JSON.parse(sent[sent.length - 1]);
    expect(last.p?.heat).toEqual({ radius: 3.5 });
    expect(last.s?.heat).toBeUndefined();
    expect(c.state.heat).toEqual(host.state.heat);
    expect(b.sync.pending?.slices.heat.value).toEqual(host.state.heat);
    b.sync.answer(true);
    expect(b.state.heat).toEqual(host.state.heat);
  });
});

describe('two members changing different settings of one slice at once', () => {
  type Heat = Peer['state']['heat'] & { falloff: number };
  const heat = (p: Peer) => p.state.heat as Heat;
  const set = (p: Peer, v: Partial<Heat>) => (p.state.heat = { ...heat(p), ...v } as Heat);
  const start = (w: ReturnType<typeof world>) => {
    for (const p of w.peers) set(p, { falloff: 1, ramp: Array.from({ length: 40 }, (_, i) => i / 40) });
    // Each took the host's view as it joined.
    for (const p of w.peers) if (p.id !== 1) p.sync.want(1);
    w.step(3000);
  };

  it('both hold for everyone, whoever\u2019s came first where, and nobody has to take the whole view again for it', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const w = world(4, 1, { delay: 160, jitter: 80, loss: 0.03, seed });
      start(w);
      const [a, b] = [w.peers[seed % 4], w.peers[(seed + 1 + (seed % 3)) % 4]];
      set(a, { radius: 5 });
      if (seed % 2) w.step(100);
      set(b, { falloff: 3 });
      w.step(1500);
      for (const p of w.peers) expect([heat(p).radius, heat(p).falloff], `seed ${seed}, member ${p.id}`).toEqual([5, 3]);
      w.step(4000);
      expect(w.peers.map((p) => p.sync.resyncs.map((x) => x.why).join())).toEqual(['', '', '', '']);
    }
  });

  it('one dragging a slider takes nothing back of what another sets meanwhile', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const w = world(3, 1, { delay: 160, jitter: 80, loss: 0.03, seed });
      start(w);
      const [host, b] = w.peers;
      for (let i = 0; i < 60; i++) {
        set(host, { radius: 1 + i / 10 });
        if (i % 7 === 0) set(b, { falloff: 1 + i / 10 });
        w.step(100);
        // What this member set stays on its own screen from then on.
        expect(heat(b).falloff, `seed ${seed}, step ${i}`).toBeCloseTo(1 + (i - (i % 7)) / 10, 9);
      }
      w.step(1500);
      for (const p of w.peers) expect([heat(p).radius, heat(p).falloff], `seed ${seed}, member ${p.id}`).toEqual([6.9, 6.6]);
    }
  });

  it('a change made just as someone asks for the whole view still reaches the others', () => {
    const w = world(3);
    start(w);
    const [host, b, c] = w.peers;
    // Set, but not looked at yet (the sync looks ten times a second): the whole view goes out in between.
    set(host, { radius: 4 });
    w.step(100);
    set(host, { radius: 5 });
    c.sync.want(1);
    w.deliver();
    w.step(500);
    expect(heat(b).radius).toBe(5);
    expect(b.sync.resyncs).toEqual([]);
  });

  it('someone sending ever new fields does not fill the memory here', () => {
    const w = world(2);
    start(w);
    const b = w.peers[1];
    for (let i = 0; i < 60; i++) {
      const p = Object.fromEntries(Array.from({ length: 1000 }, (_, k) => [`f${i}_${k}`, 'x'.repeat(20)]));
      b.sync.receive(1, 'change', JSON.stringify({ l: 100 + i, p: { heat: p }, ver: { heat: [100 + i, 1] } }), 0);
    }
    const kept = JSON.parse((b.sync as unknown as { base: Map<string, string> }).base.get('heat')!) as object;
    expect(Object.keys(kept).length).toBeLessThanOrEqual(10_000);
    expect(heat(b).radius).toBe(1);
  });
});

describe('a view too big for one message', () => {
  const big = Array.from({ length: 20_000 }, (_, i) => i / 7);

  it("pieces do what the message they came in may do: a member who only watches changes nobody's view", () => {
    const w = world(2);
    w.step(300);
    const host = w.peers[0];
    const change = JSON.stringify({ l: 90, s: { mode: 'team' }, ver: { mode: [90, 2] } });
    // The server passes on a watcher's `state` (an answer to "send me your view"), never its `change`.
    // As the client reads it: whole first, then by what it is.
    const take = (kind: 'state' | 'change', id: number) => {
      for (const part of cutBig(change, id, 'change', 44 * 1024)) {
        const m = host.sync.whole(2, kind, part);
        if (m) host.sync.receive(2, m.kind, m.json, 0);
      }
    };
    take('state', 1);
    expect(host.state.mode).toBe('heat');
    take('change', 2);
    expect(host.state.mode).toBe('team');
  });

  it("a watcher's request that needs pieces goes as what the server lets a watcher send, and is a request", () => {
    const w = world(2);
    w.step(300);
    const [host, b] = w.peers;
    b.sync.readOnly = () => true;
    b.state.heat = { radius: 2, ramp: big };
    b.sync.ask([1]);
    const said: { kind: string; json: string }[] = [];
    for (let i = 0; i < 100; i++) {
      b.sync.tick();
      said.push(...w.outbox.splice(0));
    }
    expect(said.length).toBeGreaterThan(1);
    expect(new Set(said.map((m) => m.kind))).toEqual(new Set(['state']));
    expect(said.map((m) => host.sync.whole(2, m.kind, m.json)).at(-1)?.kind).toBe('ask');
  });

  it('what this viewer just changed stays when the rest of the view it asked for comes after', () => {
    const w = world(2);
    w.step(300);
    const b = w.peers[1];
    b.state.heat = { radius: 8, ramp: [0, 1] };
    w.stepSome([2], 100);
    b.sync.takeState(1, JSON.stringify({ l: 1, s: { mode: 'lines' }, ver: {} }), 0, false);
    b.sync.receive(1, 'change', JSON.stringify({ l: 1, s: { heat: { radius: 3, ramp: [0, 1] } }, ver: {}, st: 1 }), 0);
    expect([b.state.mode, b.state.heat.radius]).toEqual(['lines', 8]);
  });
});

describe('one clock for viewers whose datasets begin at different rows (live, 2026-12-13)', () => {
  it('plays the same moment of the data on a bad line, also when a member\'s time 0 moves while it plays', () => {
    // The host's live table began at the game's 100 s, the member's (joined late, rows from a snapshot still to come)
    // at 107 s: on dataset time they were 7 s apart on "one" clock.
    const w = world(2, 1, { delay: 120, jitter: 40 }, [100, 107]);
    w.step(1500, 20);
    const [host, m] = w.peers;
    host.clock.t = 20;
    host.clock.playing = true;
    w.step(4000, 20);
    expect(m.clock.playing).toBe(true);
    // The same moment of the game: the member's own playhead 7 s less.
    expect(Math.abs(host.origin + host.clock.t - (m.origin + m.clock.t))).toBeLessThan(0.05);
    expect(Math.abs(host.clock.t - m.clock.t - 7)).toBeLessThan(0.05);
    // The snapshot's earlier rows arrive: the member's time 0 moves to the host's. Still the same moment, no resync.
    const before = m.sync.resyncs.length;
    m.origin = 100;
    w.step(200, 20);
    expect(Math.abs(host.clock.t - m.clock.t)).toBeLessThan(0.05);
    // A change lost on the way, and a seek by the host: the member follows in the data's time.
    w.lose.push({ kind: 'change', to: 2 });
    host.clock.t = 60;
    host.clock.n++;
    w.step(4000, 20);
    expect(Math.abs(host.clock.t - m.clock.t)).toBeLessThan(0.05);
    expect(m.sync.resyncs.length).toBeLessThanOrEqual(before + 1);
  });

  it('the data\'s own time: epoch for wall-clock data, the time origin else', () => {
    expect(datasetOrigin({ epochMs: 1_700_000_000_000, timeOrigin: 5 })).toBe(1_700_000_000);
    expect(datasetOrigin({ epochMs: null, timeOrigin: 107 })).toBe(107);
    expect(datasetOrigin(null)).toBe(0);
  });

  it('the play slice says and takes the data\'s time (not the dataset\'s)', () => {
    const src = readFileSync(join(__dirname, 'viewSlices.ts'), 'utf8');
    expect(src).toMatch(/return origin \+ \(e\.glideTarget \?\? e\.sessionClock\?\.\(\) \?\? e\.live\.playhead\);/);
    expect(src).toMatch(/seek: \(t\) => useStore\.getState\(\)\.seek\(t - playOrigin\(\)\)/);
    expect(src).toMatch(/e\.sessionClock = sharedClock\(line, \(\) => -playOrigin\(\)\);/);
  });
});

describe('the live edge kept by moving the line (live, 2026-12-13)', () => {
  // The host keeps its playhead a set distance behind the newest row (`live/live.ts`). Playing from its own line,
  // a catch-up of the playhead alone was undone by the line every frame: the gap grew until a 5 s jump, which the
  // members took late (live smoke: playhead apart p90 1.7 s, a 5.5 s hop). Now the line itself moves, eased.
  it('the host moves its line; the members follow on a bad line, without a resync, also when its beat is lost', () => {
    const w = world(3, 1, { delay: 120, jitter: 40 });
    w.step(1500, 20);
    const [host, a, b] = w.peers;
    host.clock.t = 30;
    host.clock.playing = true;
    w.step(3000, 20);
    expect(Math.abs(host.clock.t - a.clock.t)).toBeLessThan(0.05);
    const resyncs = [a, b].map((p) => p.sync.resyncs.length);
    const ver = host.sync.digest().ver.play ?? null;
    // Member B's next beat from the host never comes (a lost packet): the digest puts it right.
    w.lose.push({ kind: 'clock', to: 3 });
    expect(host.sync.retime('play', 0.4)).toBe(true);
    w.step(100, 20);
    // The host is on the new line at once (the slice eases it there); it is not a seek: no new version.
    expect(Math.abs(host.clock.t - (a.clock.t + 0.4))).toBeLessThan(0.1);
    w.step(2500, 20);
    for (const p of [a, b]) expect(Math.abs(host.clock.t - p.clock.t)).toBeLessThan(0.05);
    expect([a, b].map((p) => p.sync.resyncs.length)).toEqual(resyncs);
    expect(host.sync.digest().ver.play ?? null).toEqual(ver);
  });

  it('only the line\'s owner moves it', () => {
    const w = world(2, 1);
    w.step(500);
    const [host, m] = w.peers;
    host.clock.playing = true;
    w.step(500);
    expect(m.sync.retime('play', 0.3)).toBe(false);
    expect(host.sync.retime('play', Number.NaN)).toBe(false);
    host.clock.playing = false;
    w.step(300);
    expect(host.sync.retime('play', 0.3)).toBe(false);
  });

  it('the live host moves the session\'s line, not only its own playhead', () => {
    const src = readFileSync(join(__dirname, '..', 'live', 'live.ts'), 'utf8');
    // The line taken once the load settled, moved by at most RETIME_MAX_S at a time; a playhead of its own catches up.
    expect(src).toMatch(/else if \(playbackDriver\.lead\?\.\(\)\) \{[\s\S]{0,600}Math\.min\(RETIME_MAX_S, err\)[\s\S]{0,200}playbackDriver\.retime\?\.\(dt\)/);
    expect(src).toMatch(/else if \(!playbackDriver\.session && Math\.abs\(err\) > 0\.05\) e\.catchUp = err/);
    // The first build sets no distance behind the edge (its time is the start's, not a build's).
    expect(src).toMatch(/if \(first\) \{\s*useLive\.setState\(\{ shownRows: r\.dataset\.count \}\);\s*sh\.nextAt = performance\.now\(\) \+ MIN_PERIOD_MS;\s*return;\s*\}\s*const buildMs/);
    const client = readFileSync(join(__dirname, 'client.ts'), 'utf8');
    expect(client).toMatch(/playbackDriver\.retime = \(dt\) => this\.view\.retime\('play', dt\)/);
    expect(client).toMatch(/playbackDriver\.lead = \(\) => \{[\s\S]{0,200}st\.role === 'host' && this\.view\.lead\('play'\)/);
  });
});

/**
 * A live game watched in a session on a bad line (live smoke 2026-12-13, "plays with the host" p90 0.8-1.6 s, hops of
 * 2-6 s). The host's play began while the game's first rows loaded - held back as a load's - so the line was never
 * the host's: its catch-ups to the live edge reached nobody, and the members' clocks were checked only when their
 * row counts happened to match the host's. A line the host did move went out mid-ease (its old place), so the members
 * took each move a beat late; a line taken by a playing member was sought, a hop.
 */
describe('live: one clock on a bad line (live smoke 2026-12-13)', () => {
  const BAD = { delay: 100, jitter: 50, loss: 0.03, rto: 220, seed: 11 };
  /** The host's live edge minus its distance: the time it wants to play. Moves at the wall clock, jittered as rows come in bursts, and once 1.2 s further back (a slow build). */
  const edge = (ms: number, k: number) => 30 + ms / 1000 - (ms > 9000 ? 1.2 : 0) + 0.15 * Math.sin(k * 1.7);
  /** The host's live follow (`live/live.ts`): four times a second, the line taken and moved toward the edge. */
  const follow = (host: Peer, at: number, k: number, st: { last: number }) => {
    const err = edge(at, k) - host.sync['env'].slices().find((x) => x.key === 'play')!.clock!.time();
    if (!host.sync.lead('play')) return;
    if (Math.abs(err) > 0.1 && at - st.last >= 1000 && host.sync.retime('play', Math.max(-0.5, Math.min(0.5, err)))) st.last = at;
  };
  /** Each step's playhead move beyond the step's own time, seconds: the largest is the worst hop. */
  const worstHop = (seen: number[], dt: number) => {
    let hop = 0;
    for (let i = 1; i < seen.length; i++) hop = Math.max(hop, Math.abs(seen[i] - seen[i - 1] - dt));
    return hop;
  };

  it('the host takes the line once its load settled and moves it; members play with it, never hopping', () => {
    for (const seed of [11, 12, 13]) {
      const w = world(3, 1, { ...BAD, seed }, [], { ease: true });
      w.step(1500, 20);
      const [host, a, b] = w.peers;
      // The game's first rows: each one's play starts as a load's (held back), the member's from its own first rows.
      for (const p of w.peers) p.sync.hold(1000);
      host.clock.t = 30;
      host.clock.playing = true;
      a.clock.t = 28.3;
      a.clock.playing = true;
      b.clock.t = 31.8;
      b.clock.playing = true;
      const t0 = w.at();
      const st = { last: -Infinity };
      const gaps: number[] = [];
      for (let k = 0; k < 4 * 25; k++) {
        follow(host, w.at() - t0, k, st);
        w.step(250, 20);
        if (w.at() - t0 > 6000) for (const m of [a, b]) gaps.push(Math.abs(host.clock.t - m.clock.t));
      }
      // The line is the host's, and it kept the edge.
      expect(host.sync.events.some((e) => e.endsWith('lead play')), host.sync.events.slice(-8).join(' | ')).toBe(true);
      expect(Math.abs(edge(w.at() - t0, 100) - host.clock.t)).toBeLessThan(0.45);
      // One clock: the members within a tenth of a second of the host, nearly always.
      gaps.sort((x, y) => x - y);
      expect(gaps[Math.floor(gaps.length * 0.9)], `seed ${seed}`).toBeLessThan(0.1);
      expect(gaps[gaps.length - 1], `seed ${seed}`).toBeLessThan(0.3);
      // Eased onto the line, and along each move of it: no step of any playhead jumps.
      for (const p of w.peers) expect(worstHop(p.seen, 0.02), `seed ${seed} peer ${p.id}`).toBeLessThan(0.02);
    }
  });

  it('a move of the line goes out as the line, not the moment of easing onto it', () => {
    const w = world(2, 1, BAD, [], { ease: true });
    w.step(1500, 20);
    const [host, m] = w.peers;
    host.clock.t = 30;
    host.clock.playing = true;
    w.step(3000, 20);
    expect(host.sync.lead('play')).toBe(true);
    w.step(1000, 20);
    expect(host.sync.retime('play', 0.5)).toBe(true);
    // The next beat (at once) carries the moved line: the member is on it within a line's way plus its ease.
    w.step(1500, 20);
    expect(Math.abs(host.clock.t - m.clock.t)).toBeLessThan(0.01);
    expect(m.sync.events.filter((e) => / line play /.test(e)).length).toBeGreaterThan(0);
  });

  it('a live member\'s clock is checked against the host\'s while their row counts differ', () => {
    // The same game, each with other rows built so far: the data differs, the clock's data does not.
    const rows = [5000, 4800];
    const w = world(2, 1, BAD, [], { ease: true, keys: (id) => ({ data: () => `${rows[id - 1]}:1`, clock: () => 'live:g1' }) });
    w.step(1500, 20);
    const [host, m] = w.peers;
    host.clock.t = 30;
    host.clock.playing = true;
    w.step(3000, 20);
    expect(Math.abs(host.clock.t - m.clock.t)).toBeLessThan(0.01);
    // Its line lost hold of a little (nobody's doing): the host's digest eases it back.
    m.clock.lc = lineClock({ ...m.clock.anchor!, t: m.clock.anchor!.t - 0.6 }, () => w.at(), null, () => m.clock.playing);
    w.step(3000, 20);
    expect(Math.abs(host.clock.t - m.clock.t)).toBeLessThan(0.01);
    expect(m.sync.eased).toBeGreaterThan(0);
  });
});

describe('a playing clock off again after a resync (live smoke 2026-12-13)', () => {
  // A live member's clock off by seconds a second time at the same version was left off for good ("stays different
  // play"): it played 2-3 s from the host for the rest of the session. A playing clock is asked for again, not every
  // digest.
  it('is put back on the host\'s line again later, on a bad line, never left off for good', () => {
    const w = world(2, 1, { delay: 120, jitter: 40 });
    w.step(1500, 20);
    const [host, m] = w.peers;
    host.clock.t = 30;
    host.clock.playing = true;
    w.step(3000, 20);
    expect(Math.abs(host.clock.t - m.clock.t)).toBeLessThan(0.05);
    // The member's clock falls 2.9 s behind in two steps, neither one a seek of its own (each under the jump a
    // seek takes): as a live member's did when its line let go and the playhead held at the end of its rows.
    const off = () => {
      for (let i = 0; i < 2; i++) {
        const a = m.clock.anchor!;
        m.clock.anchor = { ...a, t: a.t - 1.45 };
        w.step(20, 20);
      }
    };
    const n0 = m.sync.resyncs.length;
    off();
    w.step(3000, 20);
    expect(m.sync.resyncs.length).toBe(n0 + 1);
    expect(Math.abs(host.clock.t - m.clock.t)).toBeLessThan(0.05);
    // Off again at once: not asked for at every digest...
    off();
    w.step(3000, 20);
    expect(m.sync.resyncs.length).toBe(n0 + 1);
    // ...but again after a while, and back on the line.
    w.step(10_000, 20);
    expect(m.sync.resyncs.length).toBe(n0 + 2);
    expect(Math.abs(host.clock.t - m.clock.t)).toBeLessThan(0.05);
    expect(m.sync.events.some((e) => e.endsWith('stays different play'))).toBe(false);
  });
});

/**
 * A match played round by round (`match/roundPlay.ts`): at a round's end everyone goes on in the next, its
 * preparation skipped, without a word sent; what was said before the end and comes after it takes nobody back.
 */
describe('rounds: everyone in the same round at the same time', () => {
  const LONG = 6;
  const PREP = 2;
  /** Each page's frames come at their own moments; the last member's page is in the background, on a slow timer. */
  const play = (net: { delay: number; jitter: number; loss?: number; rto?: number; seed?: number }) => {
    const frames = new Map<number, number>();
    const pass = (p: Peer): void => {
      const k = Number(p.state.mode);
      const line = p.clock.playing ? (p.clock.lc?.line() ?? p.clock.t) : 0;
      if (line <= (k + 1) * LONG) return;
      const from = (k + 1) * LONG + PREP;
      const dt = line >= from ? 0 : from - (k + 1) * LONG;
      p.state.mode = String(k + 1);
      p.clock.t = line + dt;
      p.clock.n++;
      p.sync.carry('play', dt, ['mode']);
    };
    const w = world(4, 1, net, [], {
      ease: true,
      frame: (p) => {
        frames.set(p.id, (frames.get(p.id) ?? 0) + 1);
        if (frames.get(p.id)! % (p.id === 4 ? 12 : p.id) === 0) pass(p);
      },
      before: pass,
    });
    for (const p of w.peers) p.state.mode = '0';
    w.step(1500, 20);
    return w;
  };

  it('on a bad line, with a page in the background, whoever started it', () => {
    for (const seed of [3, 11, 12, 13, 21])
      for (const who of [0, 1, 3]) {
        const w = play({ delay: 120, jitter: 60, loss: 0.04, rto: 250, seed });
        w.peers[who].clock.t = PREP;
        w.peers[who].clock.playing = true;
        w.step(1500, 20);
        let apart = 0;
        let worst = 0;
        for (let i = 0; i < 1500; i++) {
          w.step(20, 20);
          const rounds = new Set(w.peers.map((p) => p.state.mode));
          apart = rounds.size > 1 ? apart + 20 : 0;
          worst = Math.max(worst, apart);
          expect(w.peers.every((p) => p.clock.playing)).toBe(true);
        }
        const what = `seed ${seed}, started by ${who + 1}`;
        // Apart for as long as the slowest page takes to its next frame, and no longer.
        expect(worst, what).toBeLessThanOrEqual(260);
        const host = w.peers[0];
        expect(Number(host.state.mode), what).toBeGreaterThanOrEqual(6);
        for (const p of w.peers) {
          expect(p.state.mode, what).toBe(host.state.mode);
          expect(Math.abs(p.clock.t - host.clock.t), what).toBeLessThan(0.02);
          // Never back into a round's preparation or the round before: the time only goes forward.
          for (let i = 1; i < p.seen.length; i++) expect(p.seen[i] - p.seen[i - 1], `${what}, member ${p.id}`).toBeGreaterThan(-0.05);
          expect(p.sync.resyncs, `${what}: ${p.sync.events.slice(-12).join(' | ')}`).toEqual([]);
        }
      }
  });

  it('a round picked by hand reaches everyone', () => {
    const w = play({ delay: 120, jitter: 60, loss: 0.04, rto: 250, seed: 5 });
    const [, b] = w.peers;
    b.clock.t = PREP;
    b.clock.playing = true;
    w.step(9000, 20);
    b.state.mode = '4';
    b.clock.t = 4 * LONG + PREP;
    b.clock.n++;
    w.step(1200, 20);
    for (const p of w.peers) {
      expect(p.state.mode).toBe('4');
      expect(Math.abs(p.clock.t - b.clock.t)).toBeLessThan(0.02);
    }
  });
});
