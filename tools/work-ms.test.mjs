import { expect, it } from 'vitest';
import { workMs } from './work-ms.mjs';

it('counts the work of this thread, not the time it waits', async () => {
  const from = workMs();
  await new Promise((done) => setTimeout(done, 300));
  const waited = workMs() - from;
  for (const end = performance.now() + 300; performance.now() < end; );
  const worked = workMs() - from - waited;
  expect(waited).toBeLessThan(150);
  expect(worked).toBeGreaterThan(waited);
});
