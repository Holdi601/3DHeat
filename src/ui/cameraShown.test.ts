import { beforeEach, expect, it, vi } from 'vitest';

const kept = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
const { cameraShown, setCameraShown } = await import('./cameraShown');
const { useShell } = await import('./shell/shellStore');

beforeEach(() => useShell.setState({ layout: 'classic' }));

it('shows the camera\'s numbers from the start in the classic layout, in the docks only once asked for, each kept on its own', () => {
  expect(cameraShown()).toBe(true);
  useShell.setState({ layout: 'docks' });
  expect(cameraShown()).toBe(false);
  setCameraShown(true);
  useShell.setState({ layout: 'classic' });
  setCameraShown(false);
  useShell.setState({ layout: 'docks' });
  expect(cameraShown()).toBe(true);
  expect(JSON.parse(kept.get('heat3d.inspect')!)).toMatchObject({ showCamera: false, showCameraDocks: true });
});
