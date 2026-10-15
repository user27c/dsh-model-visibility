#!/usr/bin/env node
/**
 * Runtime harness against the BUILT lib/index.js — the exact artifact the
 * running dsh loads. Drives the registered route handlers through a mock
 * cordis context whose llm service mimics the picker's data source
 * (listProviders + async listModels) and asserts:
 *   PICKER  /models mirrors the picker catalog exactly: registered adapters
 *           in order, only adapter-advertised models, empty/failing
 *           providers dropped — no provider data files, no catalog merges
 *   B1      no hardcoded /home/ paths anywhere in the bundle
 *   B4      malformed adapter rows are sanitized per-entry
 *   B7      enumeration cached within TTL; MV_ENUM_TTL_MS=0 bypasses
 *   S2      __proto__/constructor/prototype hidden keys rejected (400)
 *   gates   403 (non-loopback / foreign origin), 405 (bad method)
 */
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { apply } = await import(join(ROOT, "lib", "index.js"));

let passed = 0;
let failed = 0;
function check(name, cond, extra = "") {
  if (cond) {
    passed += 1;
    console.log(`  PASS ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name} ${extra}`);
  }
}

function makeCtx(definitions, modelMap) {
  const routes = [];
  let hidden = {};
  const llmCalls = { count: 0 };
  const scope = {
    get: () => ({ hidden }),
    replace: async (p) => {
      hidden = p.hidden;
    },
    watch: () => {},
  };
  const settings = { register: () => scope, get: () => undefined };
  const ctx = {
    get: (k) => (k === "settings" ? settings : undefined),
    inject: (keys, cb) => {
      if (keys.includes("webServer")) cb(ctx);
    },
    effect: (cb) => cb(),
    webServer: {
      register: (route) => {
        routes.push(route);
        return () => {};
      },
    },
    llm: {
      listProviders: () =>
        definitions.map((d) => (d.name ? { id: d.id, name: d.name } : { id: d.id })),
      listModels: async (provider) => {
        llmCalls.count += 1;
        const entry = modelMap[provider];
        if (entry instanceof Error) throw entry;
        return entry ?? [];
      },
    },
  };
  apply(ctx, { hidden: {} });
  return { routes, llmCalls };
}

function makeReq(method, body, extra = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = "/plugins/model-visibility/state";
  req.socket = { remoteAddress: extra.remote ?? "127.0.0.1" };
  req.headers = { host: extra.host ?? "127.0.0.1:3080" };
  if (extra.origin !== undefined) req.headers.origin = extra.origin;
  queueMicrotask(() => {
    if (body !== undefined) req.emit("data", Buffer.from(body));
    req.emit("end");
  });
  return req;
}
function makeRes() {
  const out = { status: 0, body: undefined };
  const res = {
    writeHead: (s) => {
      out.status = s;
    },
    end: (b) => {
      out.body = b ? JSON.parse(b) : undefined;
    },
  };
  return { res, out };
}

console.log("== B1: no hardcoded home dirs, no provider-data file reads ==");
const libSrc = await readFile(join(ROOT, "lib", "index.js"), "utf-8");
check("lib/index.js contains no /home/ hardcoded path", !libSrc.includes("/home/"));
check(
  "lib no longer reads provider data files / catalogs",
  !libSrc.includes("providerDataRoots") &&
    !libSrc.includes("mergeOpencodeCache") &&
    !libSrc.includes("readProviderDataFiles"),
);

const ctx = makeCtx(
  [
    { id: "deepseek-official", name: "DeepSeek" },
    { id: "opencode-go" },
    { id: "openai", name: "OpenAI" },
    { id: "emptyco" },
    { id: "brokeco" },
  ],
  {
    "deepseek-official": [
      { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
      { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
    ],
    "opencode-go": [{ id: "glm-5", name: "GLM-5" }],
    openai: [],
    emptyco: [],
    brokeco: new Error("adapter exploded"),
  },
);
const state = ctx.routes.find((r) => r.path.endsWith("/state")).handler;
const models = ctx.routes.find((r) => r.path.endsWith("/models")).handler;

console.log("== gates ==");
{
  const { res, out } = makeRes();
  await state(makeReq("GET", undefined, { origin: "http://evil.example" }), res);
  check("foreign origin -> 403", out.status === 403, `got ${out.status}`);
}
{
  const { res, out } = makeRes();
  await state(makeReq("GET", undefined, { remote: "10.1.2.3" }), res);
  check("non-loopback remote -> 403", out.status === 403, `got ${out.status}`);
}
{
  const { res, out } = makeRes();
  await state(makeReq("PATCH"), res);
  check("PATCH -> 405", out.status === 405, `got ${out.status}`);
}

console.log("== S2: dangerous hidden keys rejected ==");
for (const k of ["__proto__", "constructor", "prototype"]) {
  const { res, out } = makeRes();
  await state(makeReq("PUT", JSON.stringify({ hidden: { [k]: true } })), res);
  check(`PUT hidden[${k}] -> 400`, out.status === 400, `got ${out.status}`);
}
{
  const { res, out } = makeRes();
  await state(makeReq("PUT", JSON.stringify({ hidden: { "a::b": "yes" } })), res);
  check("PUT non-boolean value -> 400", out.status === 400, `got ${out.status}`);
}
{
  const { res, out } = makeRes();
  await state(
    makeReq("PUT", JSON.stringify({ hidden: { "opencode-go::glm-5": true } })),
    res,
  );
  check(
    "PUT valid key -> 200 + persisted",
    out.status === 200 && out.body.hidden["opencode-go::glm-5"] === true,
    `got ${out.status}`,
  );
}

console.log("== PICKER: /models mirrors the picker catalog exactly ==");
{
  const { res, out } = makeRes();
  await models(makeReq("GET"), res);
  check("GET /models -> 200", out.status === 200, `got ${out.status}`);
  const providers = out.body.providers;
  check(
    "only adapter groups, registration order preserved",
    JSON.stringify(providers.map((p) => p.provider)) ===
      JSON.stringify(["deepseek-official", "opencode-go"]),
    JSON.stringify(providers.map((p) => p.provider)),
  );
  check(
    "empty (openai/emptyco) and failing (brokeco) groups dropped, like the picker",
    providers.length === 2,
    `got ${providers.length} groups`,
  );
  check(
    "deepseek group = adapter models only (2), adapter order",
    JSON.stringify(providers[0].models.map((m) => m.id)) ===
      JSON.stringify(["deepseek-v4-flash", "deepseek-v4-pro"]),
  );
  check("displayName from provider metadata", providers[0].displayName === "DeepSeek");
  check("hidden map echoed", String(out.body.hidden["opencode-go::glm-5"]) === "true");
}

console.log("== B4: malformed adapter rows sanitized ==");
{
  const ctx2 = makeCtx([{ id: "slop" }], {
    slop: [
      { id: "ok-1", name: "OK 1" },
      { name: "no-id" },
      null,
      { id: "", name: "empty" },
      { id: "ok-2" },
    ],
  });
  const models2 = ctx2.routes.find((r) => r.path.endsWith("/models")).handler;
  const { res, out } = makeRes();
  await models2(makeReq("GET"), res);
  check("GET /models -> 200", out.status === 200, `got ${out.status}`);
  check(
    "only rows with usable ids survive",
    JSON.stringify(out.body.providers[0].models.map((m) => m.id)) ===
      JSON.stringify(["ok-1", "ok-2"]),
  );
}

console.log("== B7: enumeration TTL cache ==");
{
  const PER = 5; // providers in the main ctx — each enumeration queries once per provider
  // flush any cache warmed by earlier probes
  process.env.MV_ENUM_TTL_MS = "0";
  await models(makeReq("GET"), makeRes().res);
  const base = ctx.llmCalls.count;

  process.env.MV_ENUM_TTL_MS = "60000";
  await models(makeReq("GET"), makeRes().res);
  await models(makeReq("GET"), makeRes().res);
  check(
    "two requests within TTL -> llm queried once per provider",
    ctx.llmCalls.count === base + PER,
    `count ${ctx.llmCalls.count} (base ${base})`,
  );
  process.env.MV_ENUM_TTL_MS = "0";
  await models(makeReq("GET"), makeRes().res);
  check(
    "TTL=0 -> re-queries",
    ctx.llmCalls.count === base + 2 * PER,
    `count ${ctx.llmCalls.count} (base ${base})`,
  );
}
delete process.env.MV_ENUM_TTL_MS;

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);