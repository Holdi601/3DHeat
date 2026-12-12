/**
 * A synthetic live feed: the 3DHeat Watcher's live stream (docs/live.md) with made-up units, for probes and
 * tests that need a running game without one. Units fly circles and figure-eights; a feed line comes now and
 * then; `ms` is the wall clock, as the Watcher stamps rows.
 *
 *   node tools/live-feed.mjs [--port 41980] [--units 200] [--hz 5] [--seconds 0]
 *
 * As a module: `startFeed({ port, units, hz })` resolves to { url, stop, rowsSent }.
 */
import http from 'node:http';

export function startFeed({ port = 0, units = 200, hz = 5, game = 'Probe Game', backlogSeconds = 0 } = {}) {
  const sid = `Probe-Game/${new Date().toISOString().replace(/[:.]/g, '-')}_probe`;
  const started = Date.now() / 1000;
  const session = {
    id: sid,
    game,
    adapter: 'probe',
    source: 'tools/live-feed.mjs',
    multiplayer: false,
    started,
    axes: { up: 'y', flip_x: false, flip_y: false, flip_z: true, scale: 1, units: 'metres' },
    hints: {
      version: 1,
      kind: 'heat3d-watch',
      game,
      axes: { up: 'y', flipX: false, flipY: false, flipZ: true, scale: 1 },
      columns: { x: 'x', y: 'y', z: 'z', time: 'time', timeUnit: 'seconds', personId: 'player', teamId: 'team', sessionId: 'session', extra: ['event'] },
    },
    meta: {},
    geo: null,
    mapImage: false,
  };
  /** Every row so far, as lines of JSON (the backlog a viewer gets first). */
  const lines = [];
  const clients = new Set();
  const t0 = Date.now() - backlogSeconds * 1000;
  let tick = 0;
  const row = (t, i) => {
    const a = t * (0.05 + (i % 7) * 0.01) + i;
    const r = 300 + (i % 13) * 40;
    const fig8 = i % 3 === 0;
    const x = fig8 ? r * Math.sin(a) : r * Math.cos(a);
    const z = fig8 ? r * Math.sin(a) * Math.cos(a) : r * Math.sin(a);
    return { time: Math.round(t * 1e4) / 1e4, ms: Math.round(t0 + t * 1000), event: 'position', x: Math.round(x * 100) / 100, y: 100 + (i % 5) * 20, z: Math.round(z * 100) / 100, player: `unit ${i}`, team: i % 2 ? 'Red' : 'Blue', speed: Math.round(200 + 50 * Math.sin(a) * 10) / 10 };
  };
  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${data}\n\n`);
  const step = 1 / hz;
  const emitUntil = (tEnd) => {
    const out = [];
    while (tick * step <= tEnd) {
      const t = tick * step;
      for (let i = 0; i < units; i++) out.push(JSON.stringify(row(t, i)));
      if (tick % Math.max(1, Math.round(hz * 5)) === 0 && tick > 0) out.push(JSON.stringify({ time: t, ms: Math.round(t0 + t * 1000), event: 'kill_feed', text: `unit ${tick % units} shot down unit ${(tick * 7) % units}` }));
      tick++;
    }
    return out;
  };
  lines.push(...emitUntil((Date.now() - t0) / 1000));
  let rowsSent = 0;
  const timer = setInterval(() => {
    const fresh = emitUntil((Date.now() - t0) / 1000);
    if (!fresh.length) return;
    const from = lines.length;
    lines.push(...fresh);
    for (const res of clients) send(res, 'rows', `{"id":${JSON.stringify(sid)},"from":${from},"rows":[${fresh.join(',')}]}`);
    rowsSent += fresh.length;
  }, 50);
  const ping = setInterval(() => {
    for (const res of clients) res.write(': ping\n\n');
  }, 2000);
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
    if (req.url.startsWith('/live/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      send(res, 'hello', JSON.stringify({ v: 1, watcher: 'probe' }));
      send(res, 'session', JSON.stringify(session));
      for (let at = 0; at < lines.length; at += 4000) send(res, 'rows', `{"id":${JSON.stringify(sid)},"from":${at},"rows":[${lines.slice(at, at + 4000).join(',')}]}`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (req.url.startsWith('/live/sessions')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ v: 1, watcher: 'probe', sessions: [{ ...session, rows: lines.length }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((done) => {
    server.listen(port, '127.0.0.1', () => {
      done({
        url: `http://127.0.0.1:${server.address().port}`,
        sid,
        get rowsSent() {
          return rowsSent;
        },
        rowsSoFar: () => lines.length,
        stop: () => {
          clearInterval(timer);
          clearInterval(ping);
          for (const res of clients) res.end();
          server.close();
        },
      });
    });
  });
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/').replace(/^\//, '')}`) {
  const arg = (k, d) => {
    const i = process.argv.indexOf(`--${k}`);
    return i > 0 ? Number(process.argv[i + 1]) : d;
  };
  const feed = await startFeed({ port: arg('port', 41980), units: arg('units', 200), hz: arg('hz', 5) });
  console.log(`synthetic live feed on ${feed.url}/live/stream`);
  const seconds = arg('seconds', 0);
  if (seconds > 0) setTimeout(() => feed.stop(), seconds * 1000);
}
