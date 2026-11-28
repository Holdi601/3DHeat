/**
 * Heat bricks off the main thread (`source.ts`): decodes them (zstd), keeps them, and lays a set of them into the
 * cloud grid's sums (`cloudGrid.ts`) - hundreds of megabytes of sums never built on a frame.
 */

import { BrickStoreLocal, type CloudJob, type CloudReply } from './cloudJobs';

const store = new BrickStoreLocal();

self.onmessage = (e: MessageEvent<CloudJob>) => {
  const reply: CloudReply = store.run(e.data);
  const transfer: ArrayBuffer[] = reply.kind === 'sums' ? [reply.sums.buffer as ArrayBuffer] : [];
  (self as unknown as Worker).postMessage(reply, transfer);
};
