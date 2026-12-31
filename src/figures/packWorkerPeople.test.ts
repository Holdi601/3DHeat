import { afterEach, expect, it, vi } from "vitest";
import type { PackAnswer } from "./packWorker";

vi.mock("./catalog", async (orig) => ({
  ...(await orig<typeof import("./catalog")>()),
  figurePackReady: Promise.resolve(),
  CATALOG: { a: { build: () => ({}) }, b: { build: () => ({}) }, c: { build: () => ({}) } },
}));
vi.mock("./figurepack", async (orig) => ({ ...(await orig<typeof import("./figurepack")>()), loadPackFigures: async () => undefined, ensureHeld: () => undefined, packFigureLoaded: () => true }));
vi.mock("./clipFigure", async (orig) => ({ ...(await orig<typeof import("./clipFigure")>()), bakePoses: () => null, readSkeleton: () => ({ scale: 1, skeleton: { names: [], parent: [], rest: [], inverseBind: [] } }) }));
vi.mock("./clips", async (orig) => ({ ...(await orig<typeof import("./clips")>()), readClipFile: () => ({ clips: [], joints: [], hip: 0 }) }));
vi.mock("./clipBuilds", async (orig) => ({ ...(await orig<typeof import("./clipBuilds")>()), clipBuilds: () => [[], [0, 0, 0]] }));
vi.mock("./clipSets", async (orig) => ({ ...(await orig<typeof import("./clipSets")>()), clipSource: (n: string) => ({ model: "m", tag: "", names: {}, skin: `skin-${n}`, clips: "everyone", shared: "everyone" }) }));

const wait = () => new Promise((r) => setTimeout(r, 5));

/** The worker with its files held back until asked for by name. */
async function worker() {
  const out: PackAnswer[] = [];
  const self = { postMessage: (a: PackAnswer) => out.push(a), onmessage: null as null | ((e: { data: unknown }) => void) };
  vi.stubGlobal("self", self);
  const files = new Map<string, (ok: boolean) => void>();
  vi.stubGlobal("fetch", (url: string) => {
    const name = url.split("?")[0];
    const answer = (ok: boolean) => ({ status: ok ? 200 : 503, headers: new Headers(), arrayBuffer: async () => new ArrayBuffer(4) });
    if (name !== "everyone") return Promise.resolve(answer(true));
    return new Promise((r) => files.set(name, (ok) => (files.delete(name), r(answer(ok)))));
  });
  vi.resetModules();
  await import("./packWorker");
  return { out, files, ask: (name: string) => self.onmessage!({ data: { name, clips: true } }) };
}

afterEach(() => vi.unstubAllGlobals());

it("nobody's joints come before the clips they share: the page could not use them and never asks again", async () => {
  const w = await worker();
  w.ask("a");
  w.ask("b");
  await wait();
  expect(w.out).toEqual([]);
  w.files.get("everyone")!(true);
  await wait();
  expect(w.out.map((a) => [a.name, !!a.person?.library, a.error])).toEqual([["a", true, undefined], ["b", false, undefined]]);
});

it("the shared clips failed for the first: the next fetches them, and hands them over", async () => {
  const w = await worker();
  w.ask("a");
  w.ask("b");
  w.ask("c");
  await wait();
  w.files.get("everyone")!(false);
  await wait();
  w.files.get("everyone")!(true);
  await wait();
  expect(w.out.map((a) => [a.name, !!a.person?.library, !!a.error])).toEqual([["a", false, true], ["b", true, false], ["c", false, false]]);
});
