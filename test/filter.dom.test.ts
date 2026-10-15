// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createModelFilter } from "../src/client/filter.ts";
import type { HiddenMap, ProviderGroup } from "../src/helpers.ts";

const MODELS: ProviderGroup[] = [
  {
    provider: "deepseek-official",
    displayName: "DeepSeek",
    models: [{ id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" }],
  },
  {
    provider: "opencode-go",
    displayName: "opencode-go",
    models: [
      { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
      { id: "glm-5", name: "GLM-5" },
      { id: "glm-5.3", name: "GLM-5.3" },
    ],
  },
];

function mountDom(groupTitles: [string, string] = ["DeepSeek", "opencode-go"]) {
  document.body.innerHTML = `
    <div data-test="picker" role="listbox">
      <div role="group">
        <div>${groupTitles[0]}</div>
        <div role="option" data-model-id="deepseek-v4-flash">DeepSeek V4 Flash</div>
      </div>
      <div role="group">
        <div>${groupTitles[1]}</div>
        <div role="option" data-model-id="glm-5">GLM-5</div>
        <div role="option" data-model-id="glm-5.3">GLM-5.3</div>
      </div>
    </div>`;
  return {
    dsRow: document.querySelector<HTMLElement>('[data-model-id="deepseek-v4-flash"]')!,
    glm5: document.querySelector<HTMLElement>('[data-model-id="glm-5"]')!,
    glm53: document.querySelector<HTMLElement>('[data-model-id="glm-5.3"]')!,
  };
}

function makeFilter(hidden: () => HiddenMap) {
  return createModelFilter(hidden, () => MODELS);
}

describe("client filter — DOM behaviour", () => {
  it("hides only the clicked provider's row (switches stay independent)", () => {
    const { dsRow } = mountDom();
    let hidden: HiddenMap = { "opencode-go::deepseek-v4-flash": true };
    const f = makeFilter(() => hidden);
    f.filterOnce();
    // A key written for opencode-go must not touch the DeepSeek group row.
    expect(dsRow.style.display).not.toBe("none");
    hidden = { "deepseek-official::deepseek-v4-flash": true };
    f.filterOnce();
    expect(dsRow.style.display).toBe("none");
    expect(dsRow.hasAttribute("data-model-visibility-hidden")).toBe(true);
  });

  it("never hides a sibling that extends a hidden prefix id (B5)", () => {
    const { glm5, glm53 } = mountDom();
    let hidden: HiddenMap = { "opencode-go::glm-5": true };
    const f = makeFilter(() => hidden);
    f.filterOnce();
    expect(glm5.style.display).toBe("none");
    expect(glm53.style.display).not.toBe("none");
  });

  it("restores previously hidden rows when un-hidden (B6)", () => {
    const { dsRow } = mountDom();
    let hidden: HiddenMap = { "deepseek-official::deepseek-v4-flash": true };
    const f = makeFilter(() => hidden);
    f.filterOnce();
    expect(dsRow.style.display).toBe("none");
    hidden = {};
    f.filterOnce();
    expect(dsRow.style.display).toBe("");
    expect(dsRow.hasAttribute("data-model-visibility-hidden")).toBe(false);
  });

  it("restores everything when the hidden map is empty", () => {
    const { glm5 } = mountDom();
    let hidden: HiddenMap = { "opencode-go::glm-5": true };
    const f = makeFilter(() => hidden);
    f.filterOnce();
    expect(glm5.style.display).toBe("none");
    hidden = {};
    f.filterOnce();
    expect(glm5.style.display).toBe("");
  });

  it("resolves provider scope via prefix group titles (B5 hardening)", () => {
    const { dsRow } = mountDom(["DeepSeek 3", "opencode-go"]);
    let hidden: HiddenMap = { "deepseek-official::deepseek-v4-flash": true };
    const f = makeFilter(() => hidden);
    f.filterOnce();
    expect(dsRow.style.display).toBe("none");
  });

  it("does not hide rows of other providers when scope matches", () => {
    const { glm5 } = mountDom();
    let hidden: HiddenMap = { "deepseek-official::deepseek-v4-flash": true };
    const f = makeFilter(() => hidden);
    f.filterOnce();
    expect(glm5.style.display).not.toBe("none");
  });
});