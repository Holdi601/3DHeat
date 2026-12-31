/**
 * Laps in a file as a session's host shares them (`lapFile.ts`): number for number, whatever the game's channels are,
 * and nothing but whole laps comes out of a broken or hostile one.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { LapTrace } from './lap';
import { decodeLaps, encodeLaps, UnreadableLaps } from './lapFile';
import { DEMO_CARS, syntheticLap } from './synthetic';

const laps = (): LapTrace[] => [
  syntheticLap(DEMO_CARS[0], { wheels: true }, 'a'),
  {
    ...syntheticLap(DEMO_CARS[1], { offset: 1.2 }, 'b'),
    game: 'another-game',
    meta: { slip: 'physical', surface: 'loose' },
    car: { id: 'car_7', name: 'Örtlicher Wagen 日本', driver: 'Fahrerin Ö', class: 'S1', pi: 801 },
    number: 7,
    place: 2,
  },
];

const refused = async (b: Uint8Array) => expect(decodeLaps(b)).rejects.toBeInstanceOf(UnreadableLaps);
/** The file with its header changed. */
async function withHeader(change: (h: { version: number; laps: Record<string, unknown>[] }) => void): Promise<Uint8Array> {
  const raw = gunzipSync(await encodeLaps(laps()));
  const size = raw.readUInt32LE(8);
  const h = JSON.parse(raw.subarray(12, 12 + size).toString('utf8'));
  change(h);
  const head = Buffer.from(JSON.stringify(h));
  const len = Buffer.alloc(4);
  len.writeUInt32LE(head.length);
  return new Uint8Array(gzipSync(Buffer.concat([raw.subarray(0, 8), len, head, raw.subarray(12 + size)])));
}

describe('laps in a file', () => {
  it('come back as they were, ids, cars and every number', async () => {
    const before = laps();
    // Not a number and minus zero are values too: a channel's gaps stay gaps.
    before[0].channels.speed[3] = NaN;
    before[0].channels.speed[4] = -0;
    const file = await encodeLaps(before);
    const back = await decodeLaps(file);
    expect(back.map((l) => l.id)).toEqual(['a', 'b']);
    for (const [i, l] of back.entries()) {
      const { channels, label: _, ...rest } = l;
      const { channels: was, label: __, ...restWas } = before[i];
      expect(rest).toEqual(restWas);
      expect(Object.keys(channels)).toEqual(Object.keys(was));
      for (const [name, c] of Object.entries(channels)) expect(Buffer.from(c.buffer).equals(Buffer.from(was[name].buffer, was[name].byteOffset, was[name].byteLength)), name).toBe(true);
    }
    // Smaller than the numbers themselves.
    expect(file.length).toBeLessThan(before.reduce((n, l) => n + Object.keys(l.channels).length * l.count * 4, 0) * 0.8);
  });

  it('refuses what is no such file, one cut short, and laps that are none', async () => {
    await refused(new Uint8Array(0));
    await refused(new TextEncoder().encode('{"laps":[]}'));
    await refused(new Uint8Array(gzipSync(Buffer.from('something else entirely'))));
    const file = await encodeLaps(laps());
    await refused(file.subarray(0, file.length >> 1));
    const raw = gunzipSync(file);
    await refused(new Uint8Array(gzipSync(raw.subarray(0, raw.length - 100))));
    await refused(await withHeader((h) => (h.version = 2)));
    await refused(await withHeader((h) => (h.laps[1].id = 'a')));
    await refused(await withHeader((h) => (h.laps[0].count = 4_000_000)));
    await refused(await withHeader((h) => (h.laps[0].count = -1)));
    await refused(await withHeader((h) => (h.laps[0].channels = ['__proto__', 'time', 'x'])));
    await refused(await withHeader((h) => (h.laps[0].channels = (h.laps[0].channels as string[]).map((n) => (n === 'x' ? 'y' : n)))));
  });

  it('channels named as a logger names them, with spaces, come back too', async () => {
    const [lap] = await decodeLaps(await withHeader(() => undefined));
    const names = ['Best Lap Time', 'CG Height', 'Tire Dirt Level.FL', '3rd spring', 'Öltemperatur °C'];
    const more = { ...lap, channels: { ...lap.channels, ...Object.fromEntries(names.map((n) => [n, new Float32Array(lap.count).fill(3)])) } };
    expect(Object.keys((await decodeLaps(await encodeLaps([more])))[0].channels)).toEqual(Object.keys(more.channels));
    for (const bad of ['constructor', 'toString', '', ' x', 'a\u0000b', 'x'.repeat(200)]) await expect(decodeLaps(await withHeader((h) => (h.laps[0].channels = [bad, 'time', 'x'])))).rejects.toThrow();
  });

  it('takes only the texts and numbers a lap has, cut to a length', async () => {
    const back = await decodeLaps(
      await withHeader((h) => {
        h.laps[0].car = { name: 'x'.repeat(5000), pi: 'much', other: { deep: 1 } };
        h.laps[0].meta = { slip: 'nonsense', surface: 'snow' };
        h.laps[0].extra = 'no';
      }),
    );
    expect(back[0].car).toEqual({ name: 'x'.repeat(200) });
    expect(back[0].meta).toEqual({ surface: 'snow' });
    expect(back[0]).not.toHaveProperty('extra');
  });
});
