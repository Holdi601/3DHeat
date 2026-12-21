import { beforeEach, describe, expect, it, vi } from 'vitest';

/** This browser's storage, for the store that reads it as it starts. */
const kept = new Map<string, string>();
const page = (search: string) => {
  vi.resetModules();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal('location', { search });
  return import('./shellStore').then((m) => m.useShell);
};

describe('the layout: classic or the docks', () => {
  beforeEach(() => kept.clear());

  it('is classic until somebody picks the new one, and then kept', async () => {
    const a = await page('');
    expect(a.getState().layout).toBe('classic');
    a.getState().setLayout('docks');
    expect((await page('')).getState().layout).toBe('docks');
    (await page('')).getState().setLayout('classic');
    expect((await page('')).getState().layout).toBe('classic');
  });

  it('takes the address for this page only', async () => {
    const a = await page('?layout=docks');
    expect(a.getState().layout).toBe('docks');
    // Another choice kept from that page does not keep the address's layout with it.
    a.getState().setTheme('light');
    expect((await page('')).getState().layout).toBe('classic');
    expect((await page('')).getState().theme).toBe('light');
    // The setting used on such a page is a choice like any other.
    const b = await page('?layout=docks');
    b.getState().setLayout('docks');
    expect((await page('')).getState().layout).toBe('docks');
    expect((await page('?layout=classic')).getState().layout).toBe('classic');
  });

  it('keeps everything else as it was, whichever layout is on', async () => {
    kept.set('heat3d.shell', JSON.stringify({ theme: 'dark', sidebarHidden: true, task: { heat: 'explore' }, more: { x: true }, devTools: false }));
    const a = await page('');
    a.getState().setLayout('docks');
    a.getState().setLayout('classic');
    expect(JSON.parse(kept.get('heat3d.shell')!)).toMatchObject({ sidebarHidden: true, task: { heat: 'explore' }, more: { x: true }, layout: 'classic' });
  });
});
