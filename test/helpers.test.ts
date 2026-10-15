import { describe, expect, it } from "vitest";
import {
  compareModelIds,
  entriesForGroup,
  flattenModelGroups,
  isModelHidden,
  isDangerousKey,
  parseHiddenEntries,
  rowMatches,
  safeModels,
  toggleModel,
  validateHiddenMap,
  withEntryNames,
} from "../src/helpers.ts";

const GROUP_DS: Parameters<typeof entriesForGroup>[1] = {
  provider: "deepseek-official",
  displayName: "DeepSeek",
  models: [
    { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
    { id: "deepseek-v4-flash-vision-exp", name: "DeepSeek V4 Flash Vision Exp" },
  ],
};
const GROUP_OG: Parameters<typeof entriesForGroup>[1] = {
  provider: "opencode-go",
  displayName: "opencode-go",
  models: [
    { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
    { id: "glm-5", name: "GLM-5" },
    { id: "glm-5.3", name: "GLM-5.3" },
    { id: "glm-5.3-flash", name: "GLM-5.3-Flash" },
  ],
};
const GROUPS = [GROUP_DS, GROUP_OG];

describe("validateHiddenMap (S2)", () => {
  it("accepts a valid provider-scoped map", () => {
    expect(validateHiddenMap({ "opencode-go::glm-5": true })).toBe(true);
    expect(validateHiddenMap({})).toBe(true);
  });
  it("rejects non-boolean values", () => {
    expect(validateHiddenMap({ a: "yes" })).toBe(false);
    expect(validateHiddenMap({ a: 1 })).toBe(false);
  });
  it("rejects empty / oversized keys", () => {
    expect(validateHiddenMap({ "": true })).toBe(false);
    expect(validateHiddenMap({ x: true, y: "a".repeat(201) })).toBe(false);
  });
  it("rejects prototype-pollution keys", () => {
    for (const k of ["__proto__", "constructor", "prototype"]) {
      expect(validateHiddenMap({ [k]: true })).toBe(false);
      expect(isDangerousKey(k)).toBe(true);
    }
  });
  it("rejects arrays and null", () => {
    expect(validateHiddenMap([])).toBe(false);
    expect(validateHiddenMap(null)).toBe(false);
  });
});

describe("safeModels (B4)", () => {
  it("drops entries without a usable id, keeps valid ones", () => {
    const raw = [
      { name: "no-id" },
      null,
      "junk",
      { id: "", name: "empty-id" },
      { id: "ok-1", name: "OK 1" },
      { id: "ok-2" },
    ];
    expect(safeModels(raw)).toEqual([
      { id: "ok-1", name: "OK 1" },
      { id: "ok-2" },
    ]);
  });
  it("handles non-array input", () => {
    expect(safeModels(null)).toEqual([]);
    expect(safeModels({})).toEqual([]);
  });
});

describe("flattenModelGroups", () => {
  it("passes arrays through", () => {
    expect(flattenModelGroups([{ id: "a" }])).toEqual([{ id: "a" }]);
  });
  it("flattens { models: [...] }", () => {
    expect(flattenModelGroups({ models: [{ id: "a" }] })).toEqual([{ id: "a" }]);
  });
  it("flattens grouped objects two levels", () => {
    // {grp:[a]} -> a; {sub:{deep:[b]}} -> one extra level, stays nested
    expect(
      flattenModelGroups({ grp: [{ id: "a" }], sub: { deep: [{ id: "b" }] } }),
    ).toEqual([{ id: "a" }, [{ id: "b" }]]);
  });
});

describe("compareModelIds", () => {
  it("sorts by prefix then numeric", () => {
    const ids = ["glm-10", "glm-5", "glm-5.3", "kimi-k2.5", "glm-5.3-flash"];
    const sorted = [...ids].sort(compareModelIds);
    expect(sorted).toEqual([
      "glm-5",
      "glm-5.3",
      "glm-5.3-flash",
      "glm-10",
      "kimi-k2.5",
    ]);
  });
});

describe("parseHiddenEntries / withEntryNames", () => {
  it("splits provider::id keys and legacy bare ids", () => {
    const es = parseHiddenEntries({
      "opencode-go::glm-5": true,
      "deepseek-v4-flash": true,
      "opencode-go::glm-9": false,
    });
    expect(es.map((e) => [e.provider, e.id])).toEqual([
      ["opencode-go", "glm-5"],
      ["", "deepseek-v4-flash"],
    ]);
  });
  it("attaches display names for id matches", () => {
    const es = withEntryNames(
      parseHiddenEntries({ "opencode-go::glm-5": true }),
      new Map([["glm-5", "GLM-5"]]),
    );
    expect(es[0]?.normName).toBe("glm5");
  });
});

describe("entriesForGroup — per-provider scope", () => {
  it("keeps a key inside its own group even when another group lists the id", () => {
    const es = parseHiddenEntries({ "opencode-go::deepseek-v4-flash": true });
    expect(entriesForGroup(es, GROUP_DS)).toEqual([]);
    expect(entriesForGroup(es, GROUP_OG).map((e) => e.key)).toEqual([
      "opencode-go::deepseek-v4-flash",
    ]);
  });
  it("does not apply to a group that never lists the id", () => {
    const es = parseHiddenEntries({ "opencode-go::glm-5": true });
    expect(entriesForGroup(es, GROUP_DS)).toEqual([]);
  });
  it("applies legacy provider-less keys everywhere", () => {
    const es = parseHiddenEntries({ "glm-5": true });
    expect(entriesForGroup(es, GROUP_DS).length).toBe(1);
    expect(entriesForGroup(es, GROUP_OG).length).toBe(1);
  });
});

describe("ambiguity: prefix siblings hide exactly only (B5)", () => {
  const es = parseHiddenEntries({ "opencode-go::glm-5": true });
  const scoped = entriesForGroup(es, GROUP_OG);
  const entry = scoped[0]!;
  expect(entry.ambiguous).toBe(true);
  it("exact id row still matches", () => {
    expect(rowMatches(entry, "GLM-5")).toBe(true);
  });
  it("sibling rows do not match", () => {
    expect(rowMatches(entry, "GLM-5.3")).toBe(false);
    expect(rowMatches(entry, "GLM-5.3-Flash (2x usage)")).toBe(false);
  });
  const ds = entriesForGroup(parseHiddenEntries({ "glm-5": true }), {
    provider: "other",
    displayName: "Other",
    models: [{ id: "glm-5" }],
  })[0]!;
  expect(ds.ambiguous).toBe(false);
  it("non-ambiguous entries match by substring (name/id inside row text)", () => {
    expect(rowMatches(ds, "GLM-5 Pro Max")).toBe(true);
  });
});

describe("toggleModel / isModelHidden — per-provider switches", () => {
  it("hiding touches exactly the clicked provider's key", () => {
    const next = toggleModel({}, "deepseek-v4-flash", "deepseek-official");
    expect(next).toEqual({ "deepseek-official::deepseek-v4-flash": true });
  });
  it("un-hiding removes only that key", () => {
    const hidden = {
      "deepseek-official::deepseek-v4-flash": true,
      "opencode-go::deepseek-v4-flash": true,
    };
    const next = toggleModel(hidden, "deepseek-v4-flash", "opencode-go");
    expect(next).toEqual({ "deepseek-official::deepseek-v4-flash": true });
  });
  it("is involutive: click flips, click flips back", () => {
    const once = toggleModel({}, "glm-5", "opencode-go");
    expect(once).toEqual({ "opencode-go::glm-5": true });
    expect(toggleModel(once, "glm-5", "opencode-go")).toEqual({});
  });
  it("isModelHidden reads only the queried provider (legacy bare ids count everywhere)", () => {
    const hidden = { "opencode-go::deepseek-v4-flash": true };
    expect(isModelHidden(hidden, "deepseek-v4-flash", "opencode-go")).toBe(true);
    expect(isModelHidden(hidden, "deepseek-v4-flash", "deepseek-official")).toBe(false);
    expect(
      isModelHidden({ "deepseek-v4-flash": true }, "deepseek-v4-flash", "deepseek-official"),
    ).toBe(true);
    expect(isModelHidden({}, "deepseek-v4-flash", "opencode-go")).toBe(false);
  });
});