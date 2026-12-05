/**
 * A TCP proxy that makes a connection behave like the internet: delay, jitter, loss and bursts,
 * a bandwidth cap, and a line that drops.
 *
 *   node tools/net-impair.mjs --listen 7979 --target 127.0.0.1:7878 [--delay 80] [--jitter 40]
 *        [--loss 0.03] [--rto 220] [--burst 0.02] [--mbit 0] [--seed 1]
 *
 * Or from a probe: `import { impair } from './net-impair.mjs'` -> `{ port, close(), stats, drop(ms) }`.
 *
 * Every chunk each way waits `delay` +/- `jitter` ms (one way). TCP never hands the other side a
 * chunk out of order or not at all, so what loss and reordering do on the wire shows up here as
 * they show up to a page: a lost packet is sent again after a retransmission timeout (`rto`, with
 * `loss` the chance per chunk), and everything behind it waits (head-of-line blocking); a packet
 * held up on the way (`burst`, the chance per chunk, up to three times the jitter more) holds the
 * ones behind it too and then they all arrive at once. Each direction keeps its own order: one
 * queue and one timer a direction (timers of their own, one a chunk, can fire out of order and
 * would hand the reader bytes in the wrong order). Chunks are cut to at most 16 KiB.
 * `mbit` caps each direction's bandwidth, shared by all connections (one line). A side that
 * closes closes the other once the bytes ahead of its close have gone through. `drop(ms)` cuts
 * every connection and refuses new ones for `ms` (a line that drops).
 * WebSocket frames (the session's) ride inside, so the page sees what a member far away sees.
 */
import net from 'node:net';
import { pathToFileURL } from 'node:url';

const CHUNK = 16 * 1024;

/** A small seeded random source: the same seed, the same impairment. */
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/**
 * Starts the proxy. `target`: "host:port" (or a port on 127.0.0.1). Returns the port it listens on
 * (0 picks one), its figures (chunks, bytes, losses, bursts, the longest hold, drops), `drop(ms)`
 * and `close()`.
 */
export function impair({ listen = 0, target, delay = 80, jitter = 40, loss = 0.02, rto = 220, burst = 0.02, mbit = 0, seed = 1, host = '127.0.0.1' } = {}) {
  const [th, tp] = String(target).includes(':') ? String(target).split(':') : ['127.0.0.1', String(target)];
  const rand = rng(seed);
  const stats = { connections: 0, chunks: 0, bytes: 0, lost: 0, bursts: 0, maxHoldMs: 0, drops: 0 };
  const sockets = new Set();
  /** Bytes a millisecond each way, 0 for no cap; when each direction's line is free again. */
  const rate = mbit > 0 ? (mbit * 1e6) / 8 / 1000 : 0;
  const free = { up: 0, down: 0 };
  let downUntil = 0;

  /** One direction: chunks released in order, each no earlier than its own time nor the one before it. */
  const pipe = (from, to, dir) => {
    const queue = [];
    let timer = null;
    let last = 0;
    let ended = false;
    const pump = () => {
      timer = null;
      const now = Date.now();
      while (queue.length && queue[0].at <= now) {
        const { buf } = queue.shift();
        if (to.destroyed) continue;
        if (buf) to.write(buf);
        else to.end();
      }
      if (queue.length) timer = setTimeout(pump, Math.max(0, queue[0].at - now));
    };
    const push = (buf) => {
      const now = Date.now();
      let wait = delay + (rand() * 2 - 1) * jitter;
      if (buf && rand() < loss) {
        stats.lost++;
        wait += rto * (1 + rand());
      }
      if (buf && rand() < burst) {
        stats.bursts++;
        wait += jitter * 3 * rand();
      }
      let at = now + Math.max(0, wait);
      if (buf && rate) {
        free[dir] = Math.max(free[dir], now) + buf.length / rate;
        at = Math.max(at, free[dir]);
      }
      at = Math.max(last, at);
      last = at;
      if (buf) {
        stats.chunks++;
        stats.bytes += buf.length;
      }
      stats.maxHoldMs = Math.max(stats.maxHoldMs, at - now);
      queue.push({ at, buf });
      if (!timer) timer = setTimeout(pump, Math.max(0, at - now));
    };
    from.on('data', (b) => {
      for (let i = 0; i < b.length; i += CHUNK) push(b.subarray(i, Math.min(b.length, i + CHUNK)));
    });
    const end = () => {
      if (ended) return;
      ended = true;
      push(null);
    };
    from.on('end', end);
    from.on('close', end);
    from.on('error', () => to.destroy());
  };
  const server = net.createServer((client) => {
    if (Date.now() < downUntil) {
      client.destroy();
      return;
    }
    stats.connections++;
    const up = net.connect(Number(tp), th);
    for (const s of [client, up]) {
      sockets.add(s);
      s.setNoDelay(true);
      s.on('close', () => sockets.delete(s));
      s.on('error', () => undefined);
    }
    pipe(client, up, 'up');
    pipe(up, client, 'down');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listen, host, () =>
      resolve({
        port: server.address().port,
        stats,
        /** Every connection cut, and none let through for `ms`: a line that drops. */
        drop(ms = 5000) {
          downUntil = Date.now() + ms;
          stats.drops++;
          for (const s of sockets) s.destroy();
        },
        close: () =>
          new Promise((r) => {
            for (const s of sockets) s.destroy();
            server.close(() => r());
          }),
      }),
    );
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const arg = (n, d) => {
    const i = process.argv.indexOf(`--${n}`);
    return i >= 0 ? process.argv[i + 1] : d;
  };
  const p = await impair({
    listen: Number(arg('listen', 0)),
    target: arg('target', '127.0.0.1:7878'),
    delay: Number(arg('delay', 80)),
    jitter: Number(arg('jitter', 40)),
    loss: Number(arg('loss', 0.02)),
    rto: Number(arg('rto', 220)),
    burst: Number(arg('burst', 0.02)),
    mbit: Number(arg('mbit', 0)),
    seed: Number(arg('seed', 1)),
  });
  console.log(`impairing 127.0.0.1:${p.port} -> ${arg('target', '127.0.0.1:7878')}`);
  setInterval(() => console.log(JSON.stringify(p.stats)), 10_000).unref();
  process.on('SIGINT', () => p.close().then(() => process.exit(0)));
}
