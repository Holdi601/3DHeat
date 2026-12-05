/**
 * A TCP proxy that makes a connection behave like the internet: delay, jitter, loss and bursts.
 *
 *   node tools/net-impair.mjs --listen 7979 --target 127.0.0.1:7878 [--delay 80] [--jitter 40]
 *        [--loss 0.03] [--rto 220] [--burst 0.02] [--seed 1]
 *
 * Or from a probe: `import { impair } from './net-impair.mjs'` -> `{ port, close(), stats }`.
 *
 * Every chunk each way waits `delay` +/- `jitter` ms (one way). TCP never hands the other side a
 * chunk out of order or not at all, so what loss and reordering do on the wire shows up here as
 * they show up to a page: a lost packet is sent again after a retransmission timeout (`rto`, with
 * `loss` the chance per chunk), and everything behind it waits (head-of-line blocking); a packet
 * held up on the way (`burst`, the chance per chunk, up to three times the jitter more) holds the
 * ones behind it too and then they all arrive at once. Each direction keeps its own order.
 * WebSocket frames (the session's) ride inside, so the page sees what a member far away sees.
 */
import net from 'node:net';
import { pathToFileURL } from 'node:url';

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
 * Starts the proxy. `target`: "host:port". Returns the port it listens on (0 picks one), its
 * figures (chunks, bytes, losses, the longest hold) and `close()`.
 */
export function impair({ listen = 0, target, delay = 80, jitter = 40, loss = 0.02, rto = 220, burst = 0.02, seed = 1, host = '127.0.0.1' } = {}) {
  const [th, tp] = String(target).includes(':') ? String(target).split(':') : ['127.0.0.1', String(target)];
  const rand = rng(seed);
  const stats = { connections: 0, chunks: 0, bytes: 0, lost: 0, bursts: 0, maxHoldMs: 0 };
  const sockets = new Set();
  /** One direction: chunks released in order, each no earlier than its own time nor the one before it. */
  const pipe = (from, to) => {
    let last = 0;
    from.on('data', (buf) => {
      const now = Date.now();
      let wait = delay + (rand() * 2 - 1) * jitter;
      if (rand() < loss) {
        stats.lost++;
        wait += rto * (1 + rand());
      }
      if (rand() < burst) {
        stats.bursts++;
        wait += jitter * 3 * rand();
      }
      const at = Math.max(last, now + Math.max(0, wait));
      last = at;
      stats.chunks++;
      stats.bytes += buf.length;
      stats.maxHoldMs = Math.max(stats.maxHoldMs, at - now);
      setTimeout(() => {
        if (!to.destroyed) to.write(buf);
      }, at - now);
    });
    const end = () => setTimeout(() => to.end(), Math.max(0, last - Date.now()) + 1);
    from.on('end', end);
    from.on('error', () => to.destroy());
  };
  const server = net.createServer((client) => {
    stats.connections++;
    const up = net.connect(Number(tp), th);
    sockets.add(client);
    sockets.add(up);
    client.setNoDelay(true);
    up.setNoDelay(true);
    pipe(client, up);
    pipe(up, client);
    const drop = () => {
      sockets.delete(client);
      sockets.delete(up);
    };
    client.on('close', () => {
      up.destroy();
      drop();
    });
    up.on('close', () => {
      client.destroy();
      drop();
    });
    up.on('error', () => client.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listen, host, () =>
      resolve({
        port: server.address().port,
        stats,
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
    seed: Number(arg('seed', 1)),
  });
  console.log(`impairing 127.0.0.1:${p.port} -> ${arg('target', '127.0.0.1:7878')}`);
  setInterval(() => console.log(JSON.stringify(p.stats)), 10_000).unref();
  process.on('SIGINT', () => p.close().then(() => process.exit(0)));
}
