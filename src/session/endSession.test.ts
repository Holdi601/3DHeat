import { beforeEach, describe, expect, it, vi } from "vitest";

// User 2026-12-20: a member's Leave, and the host's End the session with a question that names the members.
const calls: string[] = [];
let inApp = true;
let ok = true;
vi.mock("../ui/shell/kit", () => ({
  confirmDialog: (text: string) => (
    calls.push(`ask:${text}`),
    Promise.resolve(ok)
  ),
  toast: (text: string) => calls.push(`toast:${text}`),
}));
vi.mock("./appHosting", () => ({
  inAppSession: () => inApp,
  stopHosting: () => (calls.push("stopHosting"), Promise.resolve()),
  useAppHosting: { getState: () => ({ status: { running: false } }) },
}));
vi.mock("./client", () => ({
  session: {
    leave: () => calls.push("leave"),
    serverUrl: () => "https://203.0.113.5:7878",
    hostToken: () => "tok",
  },
}));

const { endQuestion, endSession, leaveSession, othersInSession } =
  await import("./endSession");
const { useSessionStore } = await import("./store");

const m = (id: number, name: string, connected = true) => ({
  id,
  name,
  connected,
});

beforeEach(() => {
  calls.length = 0;
  inApp = true;
  ok = true;
  useSessionStore.setState({
    me: 1,
    members: [
      m(1, "Host"),
      m(2, "Anna"),
      m(3, "Ben"),
      m(4, "Gone", false),
    ] as never,
  });
});

describe("leaving and ending a session", () => {
  it("names the others who are in the session now, not the host, not those away", () => {
    expect(othersInSession(useSessionStore.getState().members, 1)).toEqual([
      "Anna",
      "Ben",
    ]);
  });

  it("the question names them; alone, it says nobody else is in it; many are counted", () => {
    expect(endQuestion(["Anna", "Ben"])).toContain("Anna");
    expect(endQuestion(["Anna", "Ben"])).toContain("Ben");
    expect(endQuestion([])).not.toContain("{");
    const many = endQuestion(["A1", "B2", "C3", "D4", "E5", "F6"]);
    expect(many).toContain("A1");
    expect(many).not.toContain("F6");
    expect(many).toContain("3");
  });

  it("the app's own session ends by Stop hosting, after the question", async () => {
    expect(await endSession()).toBe(true);
    expect(calls[0]).toMatch(/^ask:.*Anna.*Ben/);
    expect(calls).toContain("stopHosting");
    expect(calls).not.toContain("leave");
  });

  it("a session server of its own is stopped, then left", async () => {
    inApp = false;
    const fetched: string[] = [];
    vi.stubGlobal(
      "fetch",
      (url: string) => (fetched.push(url), Promise.resolve(new Response("{}"))),
    );
    vi.stubGlobal("location", {
      href: "https://203.0.113.5:7878/",
      origin: "https://203.0.113.5:7878",
    });
    expect(await endSession()).toBe(true);
    expect(fetched).toEqual(["https://203.0.113.5:7878/__heat3d/server/stop"]);
    expect(calls).toContain("leave");
    vi.unstubAllGlobals();
  });

  it("No to the question ends nothing", async () => {
    ok = false;
    expect(await endSession()).toBe(false);
    expect(calls).not.toContain("stopHosting");
    expect(calls).not.toContain("leave");
  });

  it("a member's Leave leaves at once", () => {
    leaveSession();
    expect(calls[0]).toBe("leave");
  });
});
