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

  // Seen with Rainbow Six: a person who drew their pistol kept the rifle, as the figure with the pistol was asked for
  // by its movements alone, and those were thrown away and asked for again each frame.
  it("movements that come before their figure fetch it, wait for it, and are asked for once", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("document", {});
    const { installPackModels } = await import("./packModels");
    const rs = await import("./residency");
    const clips = await import("./clipSets");
    installPackModels();
    rs.setMeshUploader(true);
    const up = () => {
      for (let m = rs.nextToUpload(); m; m = rs.nextToUpload()) rs.markResident(m.id, true);
    };
    const names = { idle: { seconds: 1, loop: true } };
    clips.setClipSources(new Map([["held", { clips: "c", model: "m", names, tag: "", hand: "palm" } as unknown as import("./clipSets").ClipSource]]));
    const asks = () => posted.filter((p) => p.name === "held").map((p) => ("clips" in p ? "clips" : "figure"));
    expect(clips.personClipsHere("held")).toBe(false);
    expect(asks()).toEqual(["clips"]);
    const set = { joints: 1, clips: {}, rows: 1, data: new Uint16Array(512 * 12) };
    worker!.onmessage!({ data: { name: "held", clips: true, poses: set, meshes: [mesh(3)], coarse: -1, far: -1 } });
    for (let f = 0; f < 5; f++) expect(clips.personClipsHere("held")).toBe(false);
    expect(asks().filter((a) => a === "figure")).toHaveLength(1);
    worker!.onmessage!({ data: { name: "held", lods: [plain()], meshes: [mesh(3)], coarse: -1, far: -1 } });
    up();
    up();
    expect(clips.personClipsHere("held")).toBe(true);
    expect(asks()).toEqual(["clips", "figure"]);
    rs.setMeshUploader(false);
  });

  it("asks the worker again for vertices the GPU lost, and gives them to the same meshes", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("document", {});
    const { installPackModels } = await import("./packModels");
    const { meshOf } = await import("./instances");
    const { hasVertices } = await import("./meshVertices");
    const rs = await import("./residency");
    installPackModels();
    rs.setMeshUploader(true);
    let said: { meshes?: unknown } = {};
    const answer = () => worker!.onmessage!({ data: (said = { name: "n", lods: [plain(), plain()], meshes: [mesh(3), mesh(2)], coarse: 1, far: -1 } as object) });
    const up = () => {
      for (let m = rs.nextToUpload(); m; m = rs.nextToUpload()) rs.uploaded(m);
    };
    answer();
    // What the figure keeps of the answer is not its vertices (1.4 GB of them stayed for 153 models).
    expect(said.meshes).toBeUndefined();
    up();
    const t = source.get!("n")!;
    const [full, coarse] = [meshOf(t), meshOf(t.coarse!())];
    expect([hasVertices(full), hasVertices(coarse)]).toEqual([false, false]);
    // The full build's copy went: the coarse one stands in while its vertices are asked for, once.
    rs.markResident(full.id, false);
    const before = posted.length;
    expect(t.drawnAs!(t)).toBe(t.coarse!());
    expect(t.drawnAs!(t)).toBe(t.coarse!());
    expect(posted.slice(before)).toEqual([{ name: "n" }]);
    answer();
    expect([hasVertices(full), hasVertices(coarse)]).toEqual([true, false]);
    up();
    expect(t.drawnAs!(t)).toBe(t);
    // The figure is the same one, not a second copy.
    expect(source.get!("n")).toBe(t);
    rs.setMeshUploader(false);
  });
});
