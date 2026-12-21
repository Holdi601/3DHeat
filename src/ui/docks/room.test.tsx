/** Memory in the window "Data, map, memory": what it is measured against; and the line over the view for a part-load. */

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => vi.stubGlobal('location', { search: '?layout=docks' }));

import { detectBudgets } from '../../data/memory';
import type { HostMemory } from '../../data/hostMemory';
import type { PurposeOffer } from '../../data/purpose';
import { HowMuch } from './HowMuch';
import { ramNote } from './MemoryRoom';
import { insteadOf } from './PurposeLine';
import { ramRoom } from './room';

const GB = 1024 ** 3;
const host = (total: number, free: number): HostMemory =>
  ({ totalBytes: total * GB, freeBytes: free * GB, cpus: 32, platform: 'win32', vramBytes: 16 * GB, vramSource: 'test' }) as HostMemory;

afterEach(() => vi.unstubAllGlobals());

const much = (need: number, budget: number, fit: 'fits' | 'too-big') =>
  renderToStaticMarkup(
    <HowMuch way="all" fit={fit} need={need * GB} budget={budget * GB} onGpu={false} someOffered recommended={fit === 'too-big'} stride={1} onWay={() => {}} onStride={() => {}} />,
  );

describe('what memory is measured against', () => {
  it('in the app the computer itself, however much that is; in a browser what a tab may take', () => {
    const big = host(192, 150);
    const b = detectBudgets(null, big);
    expect(ramRoom(b, big, true)).toBe(192 * GB);
    expect(ramRoom(b, null, false)).toBe(b.ram);
    expect(b.ram).toBeLessThan(16 * GB);
  });

  it('a load in the app may take what the computer has free, past what a tab could', () => {
    const b = detectBudgets(null, host(192, 150));
    expect(b.ramCore).toBeGreaterThan(140 * GB);
  });

  it('names the cap as the browser’s, and the computer’s own free memory in the app', () => {
    const b = detectBudgets(null, host(64, 40));
    expect(ramNote(1000, b, null, false)).toMatch(/browser may use .* desktop app has no such limit/);
    const app = ramNote(1000, b, host(64, 40), true);
    expect(app).toMatch(/40.* free now/);
    expect(app).not.toMatch(/browser|limit/);
  });

  it('says the same where one picks how much to load', () => {
    expect(much(31, 8, 'too-big')).toMatch(/of the 8.* a browser may use.*desktop app/);
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    expect(much(1.4, 26, 'fits')).toMatch(/this computer has 26.* free for it/);
    expect(much(200, 26, 'too-big')).not.toMatch(/browser|desktop app/);
  });
});

describe('the line over the view for a part-load', () => {
  const offers = (...ids: PurposeOffer['id'][]) => ids.map((id) => ({ id, offered: true })) as PurposeOffer[];
  it('offers everything once only a part was loaded, and nothing when all of it is there', () => {
    expect(insteadOf({ current: 'kills', offers: offers('kills', 'everything') })).toBe('everything');
    expect(insteadOf({ current: 'everything', offers: offers('kills', 'everything') })).toBeNull();
    expect(insteadOf({ current: null, offers: offers('everything') })).toBeNull();
  });
});
