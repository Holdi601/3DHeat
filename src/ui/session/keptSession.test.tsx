import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  answerKept,
  keptOf,
  readKeptSession,
  useKeptSession,
} from "../../session/keptSession";
import { session } from "../../session/client";
import { KeptSessionBar, KeptSessionBlock } from "./KeptSession";

const CARD = {
  joins: [],
  network: "local",
  kept: {
    since: 1_798_700_000_000,
    used: 1_798_730_000_000,
    members: 1,
    invites: 7,
    password: false,
    network: true,
    public: false,
  },
};
const asked: string[] = [];
let answer: () => Response;

beforeEach(() => {
  asked.length = 0;
  vi.spyOn(session, "serverUrl").mockReturnValue("http://127.0.0.1:7878");
  vi.spyOn(session, "hostToken").mockReturnValue("ab");
  answer = () => Response.json(CARD);
  vi.stubGlobal("location", new URL("http://127.0.0.1:5000/"));
  vi.stubGlobal("fetch", async (url: string, o: RequestInit) => {
    asked.push(
      `${o.method} ${url} ${(o.headers as Record<string, string>).Authorization}`,
    );
    return answer();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useKeptSession.setState({ kept: null, busy: false, answered: 0 });
});

// (A page rendered to text reads a store's first state.)
const shown = (el: React.ReactElement) => {
  Object.assign(useKeptSession.getInitialState(), {
    kept: useKeptSession.getState().kept,
  });
  return renderToStaticMarkup(el);
};

it("reads the session from before off the server's card, and none from an older server", async () => {
  expect(keptOf(null)).toBeNull();
  expect(keptOf({ joins: [], network: "local" })).toBeNull();
  expect(keptOf({ kept: { used: 5 } })).toMatchObject({
    since: 5,
    members: 0,
    network: false,
  });
  await readKeptSession();
  expect(useKeptSession.getState().kept).toEqual(CARD.kept);
});

it("asks with both answers, says what going on opens, and only asks: nothing is sent before the click", async () => {
  expect(shown(<KeptSessionBar />)).toBe("");
  await readKeptSession();
  for (const el of [<KeptSessionBar key="a" />, <KeptSessionBlock key="b" />]) {
    const html = shown(el);
    expect(html).toContain("kept-go-on");
    expect(html).toContain("kept-end");
    expect(html).toContain("open to your network again");
  }
  expect(asked).toEqual(["GET http://127.0.0.1:7878/__heat3d/server Bearer ab"]);
});

it("goes on or ends it with one click; a refusal leaves the question", async () => {
  await readKeptSession();
  answer = () => new Response("", { status: 503 });
  expect(await answerKept(true)).toBe("503");
  expect(useKeptSession.getState().kept).not.toBeNull();
  answer = () => Response.json({ network: "local", error: "port taken" });
  expect(await answerKept(true)).toBe("port taken");
  expect(useKeptSession.getState()).toMatchObject({ kept: null, answered: 1, busy: false });
  answer = () => Response.json({ network: "local" });
  expect(await answerKept(false)).toBeNull();
  expect(asked.slice(-2).map((a) => a.split("/server")[1])).toEqual([
    "/kept/go-on Bearer ab",
    "/kept/end Bearer ab",
  ]);
});
