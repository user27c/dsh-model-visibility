import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";

import { apply } from "../src/service.ts";

const OLD_TTL = process.env.MV_ENUM_TTL_MS;

type ModelRow = { id: string; name?: string };
type Definition = { id: string; name?: string };

beforeEach(() => {
  process.env.MV_ENUM_TTL_MS = "60000";
});

afterEach(() => {
  if (OLD_TTL === undefined) delete process.env.MV_ENUM_TTL_MS;
  else process.env.MV_ENUM_TTL_MS = OLD_TTL;
});

/**
 * Build a plugin context whose llm service mimics the real one used by the
 * picker: listProviders() (registered adapters in order) + async listModels()
 * (adapter-advertised models per provider).
 */
function makeCtx(
  definitions: Definition[],
  modelMap: Record<string, ModelRow[] | Error>,
) {
  const routes: Array<{
    kind: string;
    path: string;
    handler: (req: unknown, res: unknown) => Promise<void>;
  }> = [];
  let hidden: Record<string, boolean> = {};
  let replaceCalls = 0;
  const cleanups: Array<() => void> = [];
  const llmCalls = { count: 0 };
  // dsh >= 0.1.7 host: SettingsForms persists by entry id; no register().
  const settings = {
    replace: async (
      _ns: string,
      section: { hidden: Record<string, boolean> },
    ) => {
      replaceCalls += 1;
      hidden = section.hidden;
    },
  };
  const llm = {
    listProviders: () =>
      definitions.map((d) =>
        d.name ? { id: d.id, name: d.name } : { id: d.id },
      ),
    listModels: async (provider: string): Promise<ModelRow[]> => {
      llmCalls.count += 1;
      const entry = modelMap[provider];
      if (entry instanceof Error) throw entry;
      return entry ?? [];
    },
  };
  const ctx: any = {
    get: (k: string) => (k === "settings" ? settings : undefined),
    settings,
    inject: (keys: string[], cb: (c: unknown) => void) => {
      if (keys.includes("webServer") || keys.includes("settings")) cb(ctx);
    },
    effect: (cb: () => unknown) => {
      const c = cb();
      if (typeof c === "function") cleanups.push(c as () => void);
      return c;
    },
    webServer: {
      register: (route: {
        kind: string;
        path: string;
        handler: (req: unknown, res: unknown) => Promise<void>;
      }) => {
        routes.push(route);
        return () => {
          const i = routes.indexOf(route);
          if (i !== -1) routes.splice(i, 1);
        };
      },
    },
    llm,
  };
  apply(ctx, { hidden: {} });
  return {
    routes,
    getHidden: () => hidden,
    llmCalls,
    llm,
    get replaceCalls() {
      return replaceCalls;
    },
    cleanups,
  };
}

function findRoute(
  ctx: ReturnType<typeof makeCtx>,
  path: string,
): (req: unknown, res: unknown) => Promise<void> {
  const route = ctx.routes.find((r) => r.path === path);
  if (!route) throw new Error(`route ${path} not registered`);
  return route.handler;
}

function makeReq(
  method: string,
  body?: string,
  extra: { remote?: string; host?: string; origin?: string } = {},
) {
  const req = new EventEmitter() as unknown as {
    method: string;
    url: string;
    socket: { remoteAddress: string };
    headers: Record<string, string>;
    on: (e: string, cb: (c: Buffer) => void) => void;
  };
  (req as any).method = method;
  (req as any).url = "/plugins/model-visibility/state";
  (req as any).socket = { remoteAddress: extra.remote ?? "127.0.0.1" };
  (req as any).headers = { host: extra.host ?? "127.0.0.1:3080" };
  if (extra.origin !== undefined) (req as any).headers.origin = extra.origin;
  queueMicrotask(() => {
    if (body !== undefined) (req as any).emit("data", Buffer.from(body));
    (req as any).emit("end");
  });
  return req;
}

function makeRes() {
  const out: {
    status: number;
    headers: Record<string, string>;
    body: unknown;
  } = { status: 0, headers: {}, body: undefined };
  const res = {
    writeHead: (s: number, h: Record<string, string>) => {
      out.status = s;
      Object.assign(out.headers, h);
    },
    end: (b?: string) => {
      out.body = b ? (JSON.parse(b) as unknown) : undefined;
    },
  };
  return { res, out };
}

describe("GET /state", () => {
  it("returns the current hidden map (200) and rejects foreign origins", async () => {
    const ctx = makeCtx([], {});
    const handler = findRoute(ctx, "/plugins/model-visibility/state");
    const ok = makeRes();
    await handler(makeReq("GET"), ok.res);
    expect(ok.out.status).toBe(200);
    expect(ok.out.body).toEqual({ hidden: {} });

    const bad = makeRes();
    await handler(
      makeReq("GET", undefined, { origin: "http://evil.example" }),
      bad.res,
    );
    expect(bad.out.status).toBe(403);

    const ext = makeRes();
    await handler(makeReq("GET", undefined, { remote: "10.0.0.5" }), ext.res);
    expect(ext.out.status).toBe(403);
  });
});

describe("PUT /state", () => {
  it("valid map persists via settings.replace", async () => {
    const ctx = makeCtx([], {});
    const handler = findRoute(ctx, "/plugins/model-visibility/state");
    const { res, out } = makeRes();
    await handler(
      makeReq("PUT", JSON.stringify({ hidden: { "a::b": true } })),
      res,
    );
    expect(out.status).toBe(200);
    expect(ctx.replaceCalls).toBe(1);
    expect(ctx.getHidden()).toEqual({ "a::b": true });
  });

  it("rejects prototype-pollution keys (S2)", async () => {
    const ctx = makeCtx([], {});
    const handler = findRoute(ctx, "/plugins/model-visibility/state");
    for (const k of ["__proto__", "constructor", "prototype"]) {
      const { res, out } = makeRes();
      await handler(
        makeReq("PUT", JSON.stringify({ hidden: { [k]: true } })),
        res,
      );
      expect(out.status).toBe(400);
      expect(ctx.replaceCalls).toBe(0);
    }
  });

  it("rejects non-boolean values and oversized keys", async () => {
    const ctx = makeCtx([], {});
    const handler = findRoute(ctx, "/plugins/model-visibility/state");
    const badBody = makeRes();
    await handler(
      makeReq("PUT", JSON.stringify({ hidden: { a: "yes" } })),
      badBody.res,
    );
    expect(badBody.out.status).toBe(400);
    const longKey = makeRes();
    await handler(
      makeReq("PUT", JSON.stringify({ hidden: { x: "a".repeat(201) } })),
      longKey.res,
    );
    expect(longKey.out.status).toBe(400);
  });

  it("405 for non-GET/PUT methods", async () => {
    const ctx = makeCtx([], {});
    const handler = findRoute(ctx, "/plugins/model-visibility/state");
    const { res, out } = makeRes();
    await handler(makeReq("OPTIONS"), res);
    expect(out.status).toBe(405);
  });
});

type ModelsBody = {
  providers: Array<{
    provider: string;
    displayName: string;
    models: Array<{ id: string; name?: string }>;
  }>;
  hidden: Record<string, boolean>;
};

describe("GET /models — mirrors the picker catalog", () => {
  it("lists registered adapters in order with only adapter models (no data files)", async () => {
    const ctx = makeCtx(
      [
        { id: "deepseek-official", name: "DeepSeek" },
        { id: "opencode-go" },
        { id: "openai", name: "OpenAI" },
      ],
      {
        "deepseek-official": [
          { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash" },
          { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
        ],
        "opencode-go": [
          { id: "glm-5", name: "GLM-5" },
          { id: "glm-5.3", name: "GLM-5.3" },
        ],
        // openai has no models advertised -> group dropped, like the picker
        openai: [],
      },
    );
    const handler = findRoute(ctx, "/plugins/model-visibility/models");
    const { res, out } = makeRes();
    await handler(makeReq("GET"), res);
    expect(out.status).toBe(200);
    const body = out.body as ModelsBody;
    expect(body.providers.map((p) => p.provider)).toEqual([
      "deepseek-official",
      "opencode-go",
    ]);
    expect(body.providers[0]!.displayName).toBe("DeepSeek");
    expect(body.providers[0]!.models.map((m) => m.id)).toEqual([
      "deepseek-v4-flash",
      "deepseek-v4-pro",
    ]);
    expect(body.providers[1]!.models.map((m) => m.id)).toEqual([
      "glm-5",
      "glm-5.3",
    ]);
    expect(body.hidden).toEqual({});
  });

  it("skips providers whose catalog throws, like the picker", async () => {
    const ctx = makeCtx([{ id: "good" }, { id: "broken" }], {
      good: [{ id: "g-1", name: "G1" }],
      broken: new Error("adapter exploded"),
    });
    const handler = findRoute(ctx, "/plugins/model-visibility/models");
    const { res, out } = makeRes();
    await handler(makeReq("GET"), res);
    expect(out.status).toBe(200);
    expect((out.body as ModelsBody).providers.map((p) => p.provider)).toEqual([
      "good",
    ]);
  });

  it("sanitizes malformed adapter rows (B4)", async () => {
    const ctx = makeCtx([{ id: "slop" }], {
      slop: [
        { id: "ok-1", name: "OK 1" },
        { name: "no-id" },
        null,
        { id: "", name: "empty" },
        { id: "ok-2" },
      ] as unknown as ModelRow[],
    });
    const handler = findRoute(ctx, "/plugins/model-visibility/models");
    const { res, out } = makeRes();
    await handler(makeReq("GET"), res);
    expect(out.status).toBe(200);
    const body = out.body as ModelsBody;
    expect(body.providers[0]!.models.map((m) => m.id)).toEqual([
      "ok-1",
      "ok-2",
    ]);
  });

  it("caches enumeration within the TTL (B7)", async () => {
    process.env.MV_ENUM_TTL_MS = "60000";
    const ctx = makeCtx([{ id: "a" }], { a: [{ id: "a-1" }] });
    const handler = findRoute(ctx, "/plugins/model-visibility/models");
    await handler(makeReq("GET"), makeRes().res);
    await handler(makeReq("GET"), makeRes().res);
    expect(ctx.llmCalls.count).toBe(1);

    process.env.MV_ENUM_TTL_MS = "0"; // bypass cache
    await handler(makeReq("GET"), makeRes().res);
    expect(ctx.llmCalls.count).toBe(2);
  });

  it("returns empty list when llm lacks the picker API", async () => {
    const ctx = makeCtx([{ id: "a" }], { a: [{ id: "a-1" }] });
    (ctx.llm as any).listProviders = undefined;
    (ctx.llm as any).listModels = undefined;
    const handler = findRoute(ctx, "/plugins/model-visibility/models");
    const { res, out } = makeRes();
    await handler(makeReq("GET"), res);
    expect(out.status).toBe(200);
    expect((out.body as ModelsBody).providers).toEqual([]);
  });
});
