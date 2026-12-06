import { afterEach, describe, expect, it, vi } from "vitest";
import type { Template } from "./kit";

// The page's side of the pack worker, with a stand-in worker that keeps what it is asked.
const source: { get?: (name: string) => Template | undefined } = {};
vi.mock("./figurepack", () => ({
  packFigureArrived: () => undefined,
  setPackTemplateSource: (s: { get: (name: string) => Template | undefined } | null) => {
    source.get = s?.get;
  },
}));

const posted: { name: string; fine?: boolean }[] = [];
let worker: { onmessage?: (e: { data: unknown }) => void } | null = null;

class FakeWorker {
  onmessage?: (e: { data: unknown }) => void;
  onerror?: () => void;
  constructor() {
    worker = this;
  }
  postMessage(m: { name: string; fine?: boolean }): void {
    posted.push(m);
  }
}

const plain = () => ({ team: new Float32Array(0), fixed: new Float32Array(0) }) as unknown as Template;
const mesh = (n: number) => ({ data: new Float32Array(24 * n), count: n });

describe("pack models: a full-detail model's finest build", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is asked of the worker once, also while it is on its way to the GPU", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("document", {});
    const { installPackModels } = await import("./packModels");
    const rs = await import("./residency");
    expect(installPackModels()).toBe(true);
    rs.setMeshUploader(true);
    // The figure itself, with a finest build to be had.
    worker!.onmessage!({ data: { name: "m", lods: [plain()], meshes: [mesh(3)], coarse: -1, far: -1, fine: true } });
    const up = () => {
      for (let m = rs.nextToUpload(); m; m = rs.nextToUpload()) rs.markResident(m.id, true);
    };
    up();
    const t = source.get!("m")!;
    expect(t.fine).toBeTypeOf("function");
    // Drawn big: asked for, and asked for once however many frames ask.
    expect(t.fine!()).toBeNull();
    expect(t.fine!()).toBeNull();
    expect(posted.filter((p) => p.fine)).toHaveLength(1);
    // Back from the worker, but not on the GPU yet: still not asked again.
    worker!.onmessage!({ data: { name: "m", lods: [plain()], meshes: [mesh(9)], coarse: -1, far: -1, finest: true } });
    for (let f = 0; f < 5; f++) expect(t.fine!()).toBeNull();
    expect(posted.filter((p) => p.fine)).toHaveLength(1);
    // Whole on the GPU: drawn from then on.
    up();
    expect(t.fine!()).not.toBeNull();
    expect(posted.filter((p) => p.fine)).toHaveLength(1);
    rs.setMeshUploader(false);
  });
});
