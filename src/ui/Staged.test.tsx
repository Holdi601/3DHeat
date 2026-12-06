import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Staged } from "./Staged";

describe("panels put on screen one a frame", () => {
  it("shows every child at once without the viewer frame loop, and skips the empty ones", () => {
    const html = renderToStaticMarkup(
      <Staged first={0}>
        <i>a</i>
        {false}
        <i>b</i>
        {null}
        <i>c</i>
      </Staged>,
    );
    expect(html).toBe("<i>a</i><i>b</i><i>c</i>");
  });
});
