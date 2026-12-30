import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { PartSender } from "./messageParts";
import { COPY_STEP, copyInSteps, RawBodies } from "./rawBodies";

/** A fake app: shared buffers by key, each command's bodies as the viewport would get them. */
function app(opts: { shared?: boolean; takes?: string[] } = {}) {
  const got: { cmd: string; bytes: number[]; via: "ipc" | "shared" }[] = [];
  const buffers = new Map<number, ArrayBuffer>();
  let next = 1;
  const takes = new Set(
    opts.takes ?? ["viewport_mesh", "viewport_tracks", "viewport_level"],
  );
  const s: PartSender = {
    async invoke(cmd: string, args?: unknown) {
      if (cmd === "viewport_upload") {
        const key = next++;
        buffers.set(key, new ArrayBuffer((args as { bytes: number }).bytes));
        return key;
      }
      if (cmd === "viewport_upload_done") {
        const { id, cmd: named } = args as { id: number; cmd: string };
        if (!takes.has(named)) throw new Error(`no upload for ${named}`);
        got.push({
          cmd: named,
          bytes: [...new Uint8Array(buffers.get(id)!)],
          via: "shared",
        });
        buffers.delete(id);
        return undefined;
      }
      got.push({ cmd, bytes: [...(args as Uint8Array)], via: "ipc" });
      return undefined;
    },
    shared:
      opts.shared === false
        ? null
        : {
            prepare() {},
            take: async (id: number) => buffers.get(id)!,
            release() {},
          },
    sharedWorks: null,
    warn() {},
  };
  return { s, got };
}

const body = (n: number, v = 7) => new Uint8Array(n).fill(v);

describe("raw bodies to the native viewport", () => {
  // An arriving model's mesh and atlas slices (a megabyte each a frame) through the IPC held the app's page 60-70 ms
  // a frame: WebView2 reads a request body at ~30 MB/s on the page's thread.
  it("sends large bodies in shared memory, small ones through the IPC, the same bytes either way", async () => {
    const { s, got } = app();
    const r = new RawBodies(s, 64);
    await Promise.all([
      r.send("viewport_mesh", body(16, 1)),
      r.send("viewport_mesh", body(100, 2)),
      r.send("viewport_tracks", body(200, 3)),
    ]);
    expect(got.map((g) => [g.cmd, g.via, g.bytes.length, g.bytes[0]])).toEqual([
      ["viewport_mesh", "ipc", 16, 1],
      ["viewport_mesh", "shared", 100, 2],
      ["viewport_tracks", "shared", 200, 3],
    ]);
    expect(r.inFlight).toBe(0);
  });

  it("keeps a command's shared bodies in the order they were sent", async () => {
    const { s, got } = app();
    const r = new RawBodies(s, 64);
    await Promise.all(
      [1, 2, 3, 4].map((v) => r.send("viewport_mesh", body(100, v))),
    );
    expect(got.map((g) => g.bytes[0])).toEqual([1, 2, 3, 4]);
  });

  it("counts bytes on their way until the app has them", async () => {
    const { s } = app();
    const r = new RawBodies(s, 64);
    const p = r.send("viewport_mesh", body(100));
    expect(r.inFlight).toBe(100);
    await p;
    await Promise.resolve();
    expect(r.inFlight).toBe(0);
  });

  it("an app that takes no such command in shared memory gets it through the IPC, from then on", async () => {
    const { s, got } = app({ takes: ["viewport_level"] });
    const r = new RawBodies(s, 64);
    await r.send("viewport_mesh", body(100, 5));
    await r.send("viewport_mesh", body(100, 6));
    expect(got.map((g) => [g.via, g.bytes[0]])).toEqual([
      ["ipc", 5],
      ["ipc", 6],
    ]);
    // Asked for one shared buffer only (the first body's), then not again.
    expect(r.shares("viewport_mesh", 100)).toBe(false);
  });

  it("without shared memory (Linux) everything goes through the IPC", async () => {
    const { s, got } = app({ shared: false });
    const r = new RawBodies(s, 64);
    await r.send("viewport_mesh", body(1000));
    expect(got.map((g) => g.via)).toEqual(["ipc"]);
  });

  it("the native renderer sends meshes, atlases and the tracks store only this way", () => {
    const src = readFileSync(
      new URL("./nativeRenderer.ts", import.meta.url),
      "utf8",
    );
    expect(src).not.toMatch(/this\.invoke\('viewport_(mesh|tracks)'/);
    expect(
      src.match(/this\.raw\.send\('viewport_mesh'/g)?.length ?? 0,
    ).toBeGreaterThanOrEqual(5);
    expect(src).toMatch(/this\.raw\.send\('viewport_tracks'/);
  });

  // A body of tens of megabytes written whole into new shared memory held a frame 29-34 ms.
  it("copies a large body in short tasks, every byte of it", async () => {
    const from = new Uint8Array(COPY_STEP * 5 + 123).map((_, i) => i % 251);
    const to = new Uint8Array(from.length);
    let clock = 0;
    let steps = 0;
    const tasks: number[] = [];
    await copyInSteps(
      to,
      from,
      async () => {
        tasks.push(steps);
        steps = 0;
      },
      // Each step asks once: a millisecond a step.
      () => (steps++, (clock += 1)),
    );
    expect(tasks.length).toBeGreaterThanOrEqual(2);
    expect(Buffer.compare(Buffer.from(to), Buffer.from(from))).toBe(0);
  });
});
