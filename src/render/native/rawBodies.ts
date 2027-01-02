/**
 * Raw command bodies to the native viewport (`viewport_mesh`: figure meshes and their atlases,
 * `viewport_tracks`: the GPU tracks' store) through WebView2 shared memory where the app has it.
 *
 * WebView2 reads an IPC request body at about 30 MB/s, and the page's thread waits in `fetch`
 * meanwhile (`messageParts.ts`): a megabyte of an arriving model's mesh, and a megabyte of its
 * atlas, each frame were 60-70 ms frames in the app for as long as models came in, and a 4 MB slice
 * of the tracks' store was over 100 ms. From `SHARED_RAW_MIN` up, a body goes into a shared buffer
 * of its own instead (`viewport_upload`), named with its command once written
 * (`viewport_upload_done`): the viewport gets the same bytes as the command's body. Smaller bodies,
 * an app without shared memory (Linux) and an app from before this (it says no to the command) take
 * the IPC as before.
 */

import type { PartSender } from "./messageParts";

/** Bodies from this size up go in shared memory (by the IPC 4 ms and more on the page's thread). */
export const SHARED_RAW_MIN = 128 * 1024;
/** Bytes copied in one go: under a millisecond, the memory's first touch counted. */
export const COPY_STEP = 1 << 20;
/** Milliseconds a task copies before the page's thread goes on with other work. */
const COPY_TASK_MS = 2;

/** Lets a frame in: a message round trip, not a 4 ms-clamped timeout. */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
}

/**
 * Copies `from` into `to` in tasks of about `COPY_TASK_MS`: shared memory is new to the page, so each page of it is
 * mapped at its first write, and a body of tens of megabytes copied whole held a frame 29-34 ms.
 */
export async function copyInSteps(
  to: Uint8Array,
  from: Uint8Array,
  pause: () => Promise<void> = nextTask,
  now: () => number = () => performance.now(),
): Promise<void> {
  let t0 = now();
  for (let at = 0; at < from.byteLength; at += COPY_STEP) {
    if (at > 0 && now() - t0 >= COPY_TASK_MS) {
      await pause();
      t0 = now();
    }
    to.set(from.subarray(at, at + COPY_STEP), at);
  }
}

export class RawBodies {
  /** Per command: unknown until the first, false once the app said no to it (the IPC from then on). */
  private readonly works = new Map<string, boolean>();
  /** Bytes sent and not yet the app's (`send`'s promise not settled). */
  inFlight = 0;

  constructor(
    private readonly s: PartSender,
    private readonly min = SHARED_RAW_MIN,
  ) {}

  /** Whether `cmd`'s bodies of `bytes` go in shared memory. */
  shares(cmd: string, bytes: number): boolean {
    return (
      !!this.s.shared &&
      bytes >= this.min &&
      this.works.get(cmd) !== false &&
      this.s.sharedWorks !== false
    );
  }

  /** Each command's last body through shared memory: the next waits for it (an atlas's first slice ahead of its surface atlas's). */
  private readonly last = new Map<string, Promise<unknown>>();

  /**
   * Sends `body` as `cmd`'s raw body; settles once the app has it. A command's bodies through shared memory reach
   * the app in the order they were sent; one through the IPC may overtake them (as IPC calls may overtake each
   * other): the viewport draws a mesh or atlas once it is whole, whichever way its slices came.
   */
  send(cmd: string, body: Uint8Array): Promise<unknown> {
    const n = body.byteLength;
    this.inFlight += n;
    const done = () => {
      this.inFlight -= n;
    };
    if (!this.shares(cmd, n)) {
      const p = this.s.invoke(cmd, body);
      p.then(done, done);
      return p;
    }
    const p = (this.last.get(cmd) ?? Promise.resolve()).then(() =>
      this.shared(cmd, body),
    );
    const settled = p.then(done, done);
    this.last.set(cmd, settled);
    void settled.then(() => {
      if (this.last.get(cmd) === settled) this.last.delete(cmd);
    });
    return p;
  }

  private async shared(cmd: string, body: Uint8Array): Promise<unknown> {
    // Said no to meanwhile (by a body sent before this one).
    if (!this.shares(cmd, body.byteLength)) return this.s.invoke(cmd, body);
    const shared = this.s.shared!;
    const n = body.byteLength;
    let key = -1;
    let buf: ArrayBuffer;
    try {
      shared.prepare();
      key = (await this.s.invoke("viewport_upload", { bytes: n })) as number;
      buf = await shared.take(key, 30_000);
    } catch (e) {
      if (key >= 0) this.s.drop?.(key);
      if (this.s.sharedWorks === null) {
        this.s.sharedWorks = false;
        this.s.warn?.(
          "native viewport: no shared memory for large messages, the IPC carries them",
          e,
        );
      }
      return this.s.invoke(cmd, body);
    }
    await copyInSteps(new Uint8Array(buf, 0, n), body);
    shared.release(buf);
    try {
      await this.s.invoke("viewport_upload_done", { id: key, cmd });
    } catch (e) {
      this.s.drop?.(key);
      // An app from before this takes no `cmd` this way: the IPC for it from now on.
      if (this.works.get(cmd) === undefined) {
        this.works.set(cmd, false);
        this.s.warn?.(
          `native viewport: ${cmd} through the IPC (no shared memory for it)`,
          e,
        );
      }
      return this.s.invoke(cmd, body);
    }
    this.works.set(cmd, true);
    this.s.sharedWorks = true;
    return undefined;
  }
}
