import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { useGlobeLayers } from "../../globe/layerStore";
import { ownOnMap, useGlobeYes } from "../../session/globeOwn";
import { useSessionStore } from "../../session/store";
import { GlobeAlone } from "./GlobeAlone";

// (A page rendered to text reads a store's first state.)
const session = useSessionStore.getInitialState();
const before = { ...session };
const layers = useGlobeLayers.getState();
afterEach(() => {
  Object.assign(session, before);
  Object.assign(useGlobeYes.getInitialState(), { yes: "" });
  useGlobeLayers.setState(layers, true);
});

const member = (id: number, connected: boolean) =>
  ({ id, connected, name: `m${id}` }) as unknown as (typeof session.members)[0];

it("says that only you see where you look while a shape of your own is on the map, and only with others there", () => {
  Object.assign(session, {
    state: "joined",
    me: 1,
    members: [member(1, true), member(2, true)],
  });
  expect(renderToStaticMarkup(<GlobeAlone />)).toBe("");
  useGlobeLayers.setState({ shapes: {} as never });
  expect(renderToStaticMarkup(<GlobeAlone />)).toContain("globe-show-place");
  Object.assign(useGlobeYes.getInitialState(), { yes: ownOnMap() });
  expect(renderToStaticMarkup(<GlobeAlone />)).toBe("");
  Object.assign(useGlobeYes.getInitialState(), { yes: "" });
  Object.assign(session, { members: [member(1, true), member(2, false)] });
  expect(renderToStaticMarkup(<GlobeAlone />)).toBe("");
});
