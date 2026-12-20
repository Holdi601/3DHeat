import { describe, expect, it, vi } from "vitest";
import {
  restoreOnStart,
  setRestoreOnStart,
  useRestorePref,
} from "./restorePref";

// User 2026-12-20: whether reopening restores the last level, data and session is a visible setting (default on).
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

describe("restore on start", () => {
  it("is on by default, as it always was", () => {
    expect(restoreOnStart(memory())).toBe(true);
    expect(restoreOnStart(null)).toBe(true);
  });

  it("switched off stays off for later starts, and on again", () => {
    const s = memory();
    setRestoreOnStart(false, s);
    expect(restoreOnStart(s)).toBe(false);
    expect(useRestorePref.getState().on).toBe(false);
    setRestoreOnStart(true, s);
    expect(restoreOnStart(s)).toBe(true);
    expect(useRestorePref.getState().on).toBe(true);
  });

  it("restoreWorkspace puts nothing back while it is off", async () => {
    const s = memory();
    vi.stubGlobal("localStorage", s);
    vi.resetModules();
    const keep = await import("./workspaceKeep");
    const pref = await import("./restorePref");
    const { SESSION_SCHEMA } = await import("./sessionFile");
    const file = {
      schema: SESSION_SCHEMA,
      savedAt: 1,
      name: "",
      docs: {},
      views: [],
      current: null,
      data: [],
      level: { name: "lvl" },
      settings: {
        waitingRoom: true,
        follow: { mode: "off", leader: "" },
        invites: [],
        roles: [],
      },
    };
    keep.writeWorkspace({ v: 1, savedAt: 1, tab: "match", file } as never, s);
    pref.setRestoreOnStart(false);
    expect(await keep.restoreWorkspace({} as never)).toBe("none");
    expect(keep.useRestored.getState().what).toBeNull();
    vi.unstubAllGlobals();
  }, 60_000);
});
