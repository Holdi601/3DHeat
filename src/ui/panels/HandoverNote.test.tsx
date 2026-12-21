/** What has not reached the view is said over it, with its numbers, until it is there. */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handedOver, notTaken, useHandover } from '../../data/handover';

// The server's render reads a store's first state; here the state now.
vi.mock('../../data/handover', async (orig) => {
  const real = (await orig()) as typeof import('../../data/handover');
  return { ...real, useHandover: Object.assign((f: (s: ReturnType<typeof real.useHandover.getState>) => unknown) => f(real.useHandover.getState()), real.useHandover) };
});
const { HandoverNote, megabytes } = await import('./HandoverNote');

const text = () => renderToStaticMarkup(createElement(HandoverNote)).replace(/<[^>]+>/g, ' ');

describe('the note over the view while something has not reached it', () => {
  beforeEach(() => {
    useHandover.setState({ waiting: {} });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('says how many units, how much is missing and how often it was tried', () => {
    expect(text().trim()).toBe('');
    notTaken('tracks', { kind: 'units', count: 3346, bytes: 412_000_000, sent: 12_000_000, tries: 3 }, new Error('x'));
    expect(text()).toMatch(/3[.,]?346 units are not shown yet: 400 MB .* \(tried 3 times\)/);
    handedOver('tracks');
    expect(text().trim()).toBe('');
  });

  it('never says 0 MB', () => {
    expect(megabytes(1)).toBe(0.1);
    expect(megabytes(2_340_000)).toBe(2.3);
    expect(megabytes(4e9)).toBe(4000);
  });

  it('is on the view', () => {
    expect(readFileSync(new URL('../../App.tsx', import.meta.url), 'utf8')).toMatch(/<EffectScopeNote \/>\}?\s*<HandoverNote \/>/);
  });
});
