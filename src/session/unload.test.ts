import { beforeEach, describe, expect, it, vi } from "vitest";

// User 2026-12-20: clear buttons to put the data and the level away, and New for another level and other data;
// what is put away must not come back by itself at the next start.
const sent: unknown[] = [];
vi.mock("./client", () => ({
  session: { dataset: (d: unknown) => sent.push(d) },
}));
const shown = vi.fn();
vi.mock("../ui/panels/OpenData", () => ({ showLoadGroup: () => shown() }));

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

const store = memory();
vi.stubGlobal("localStorage", store);

const { useStore } = await import("../state/store");
const { loadedData, noteDataFiles } = await import("./dataRefs");
const { useLevelRequest, requestLevel } = await import("./levelRequest");
const { useSessionStore } = await import("./store");
const { startNew, unloadData, unloadLevel } = await import("./unload");
const { useRestored } = await import("./workspaceKeep");

const fakeDataset = {
  name: "a.parquet",
  count: 1,
  bounds: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 },
  timeRange: [0, 1],
} as unknown as NonNullable<ReturnType<typeof useStore.getState>["dataset"]>;
const fakeLevel = { kind: "model", name: "map.glb" } as unknown as NonNullable<
  ReturnType<typeof useStore.getState>["level"]
>;

beforeEach(() => {
  sent.length = 0;
  shown.mockClear();
  store.clear();
  useSessionStore.setState({ state: "off", role: null, info: null });
  useStore.setState({ dataset: fakeDataset, level: fakeLevel });
  noteDataFiles([new File(["x"], "a.parquet")]);
  useRestored.setState({ what: "data" });
});

describe("putting things away", () => {
  it("Unload the data: nothing drawn, its files forgotten (the next start loads none back)", () => {
    expect(loadedData().picked.length).toBe(1);
    unloadData();
    expect(useStore.getState().dataset).toBeNull();
    expect(loadedData().picked).toEqual([]);
    expect(loadedData().refs).toEqual([]);
    expect(useStore.getState().level).toBe(fakeLevel);
    expect(useRestored.getState().what).toBeNull();
  });

  it("Unload the data does nothing while a load runs", () => {
    useStore.setState({ load: { ...useStore.getState().load, active: true } });
    unloadData();
    expect(useStore.getState().dataset).toBe(fakeDataset);
    useStore.setState({ load: { ...useStore.getState().load, active: false } });
  });

  it("Unload the level: the map goes, and a level asked for by name is asked for no more", () => {
    requestLevel("map");
    unloadLevel();
    expect(useStore.getState().level).toBeNull();
    expect(useLevelRequest.getState().name).toBeNull();
    expect(useStore.getState().dataset).toBe(fakeDataset);
  });

  it("a host's unload clears the session's data, so members are no longer offered it", async () => {
    useSessionStore.setState({
      state: "joined",
      role: "host",
      info: {
        dataset: {
          name: "a",
          hash: "ab",
          size: 1,
          levelName: "",
          levelHash: "",
          published: true,
        },
      } as never,
    });
    unloadData();
    await vi.waitFor(() =>
      expect(sent).toEqual([{ name: "", hash: "", size: 0, published: false }]),
    );
  });

  it("a member's unload leaves the session's data alone", async () => {
    useSessionStore.setState({
      state: "joined",
      role: "draw",
      info: {
        dataset: {
          name: "a",
          hash: "ab",
          size: 1,
          levelName: "",
          levelHash: "",
          published: true,
        },
      } as never,
    });
    unloadData();
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toEqual([]);
  });

  it("New: data and level gone, nothing kept for the next start, the load step shown", async () => {
    store.setItem("heat3d.workspace", '{"v":1}');
    await startNew();
    expect(useStore.getState().dataset).toBeNull();
    expect(useStore.getState().level).toBeNull();
    expect(store.getItem("heat3d.workspace")).toBeNull();
    expect(shown).toHaveBeenCalledOnce();
  });
});
