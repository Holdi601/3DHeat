import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ on: false }));
vi.mock('../../data/native/core', async (real) => ({ ...(await real<object>()), inNativeApp: () => app.on }));

import { DropKinds } from './OpenData';

// The field named thirteen endings and none of a game's own replays, which the app opens too (2026-12-31).
it('the drop field says that the app takes a game\'s own replays', () => {
  expect(renderToStaticMarkup(<DropKinds />)).not.toContain('Replays');
  app.on = true;
  const html = renderToStaticMarkup(<DropKinds />);
  expect(html).toContain('.parquet');
  expect(html).toContain('Replays and demos as your game wrote them');
});
