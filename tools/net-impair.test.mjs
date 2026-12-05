import { createHash, randomBytes } from 'node:crypto';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import { impair } from './net-impair.mjs';

/** A server that sends `data` to whoever connects, then closes. */
function sender(data) {
  return new Promise((resolve) => {
    const s = net.createServer((c) => c.end(data));
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

function receive(port) {
  return new Promise((resolve, reject) => {
    const parts = [];
    const c = net.connect(port, '127.0.0.1');
    c.on('data', (b) => parts.push(b));
    c.on('end', () => resolve(Buffer.concat(parts)));
    c.on('error', reject);
  });
}

const sha = (b) => createHash('sha256').update(b).digest('hex');

describe('the bad line', () => {
  it('delivers every byte in order through delay, jitter, loss and bursts', async () => {
    const data = randomBytes(3 << 20);
    const server = await sender(data);
    const line = await impair({ target: server.address().port, delay: 5, jitter: 5, loss: 0.03, rto: 50, burst: 0.05, seed: 7 });
    const got = await receive(line.port);
    expect(got.length).toBe(data.length);
    expect(sha(got)).toBe(sha(data));
    expect(line.stats.lost + line.stats.bursts).toBeGreaterThan(0);
    await line.close();
    server.close();
  }, 30_000);

  it('caps the bandwidth', async () => {
    const data = randomBytes(1 << 20);
    const server = await sender(data);
    const line = await impair({ target: server.address().port, delay: 0, jitter: 0, loss: 0, burst: 0, mbit: 40 });
    const t0 = Date.now();
    const got = await receive(line.port);
    // 1 MiB at 40 Mbit/s: about 210 ms.
    expect(Date.now() - t0).toBeGreaterThan(150);
    expect(sha(got)).toBe(sha(data));
    await line.close();
    server.close();
  }, 30_000);

  it('drops every connection and refuses new ones for a while', async () => {
    const server = net.createServer(() => undefined);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const line = await impair({ target: server.address().port, delay: 0, jitter: 0, loss: 0, burst: 0 });
    const c = net.connect(line.port, '127.0.0.1');
    await new Promise((r) => c.once('connect', r));
    await new Promise((r) => setTimeout(r, 50));
    const closed = new Promise((r) => c.once('close', r));
    line.drop(500);
    await closed;
    const refused = await new Promise((r) => {
      const d = net.connect(line.port, '127.0.0.1');
      d.on('close', () => r(true));
      d.on('data', () => r(false));
    });
    expect(refused).toBe(true);
    await line.close();
    server.close();
  }, 30_000);
});
