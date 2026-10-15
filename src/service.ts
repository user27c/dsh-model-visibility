import { Context } from "@deepseek-ai/cordis";
import { BUNDLE_ROW_ID, CONTROL_PREFIX } from "./contract.ts";
import {
  collectVolatileRefs,
  readConfigField,
  resolveConfig,
} from "./config.ts";
import type { Config as ConfigType, SectionInput } from "./config.ts";
import {
  safeModels,
  validateHiddenMap,
  type ProviderGroup,
} from "./helpers.ts";

/**
 * dsh >= 0.1.7 addresses settings by Loader entry id, which is exactly the
 * bundle id for this plugin — same string the old namespace helper produced.
 */
export const NS = BUNDLE_ROW_ID;

/**
 * Time-to-live for the provider/model enumeration result. Tunable via env
 * (mostly so tests can set a tiny value); defaults to 60s so the client's
 * 3s polling no longer re-queries the llm service on every request.
 */
function enumTtlMs(): number {
  const n = Number(process.env.MV_ENUM_TTL_MS ?? 60_000);
  // 0 / negative = never cache (used by tests and debugging); NaN = default.
  return Number.isFinite(n) && n >= 0 ? n : 60_000;
}

function json(
  res: import("node:http").ServerResponse,
  status: number,
  value: unknown,
): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(value));
}

function methodOf(req: import("node:http").IncomingMessage): string {
  return typeof req.method === "string" ? req.method.toUpperCase() : "";
}

function trustedRequest(req: import("node:http").IncomingMessage): boolean {
  const remote = req.socket.remoteAddress;
  if (
    remote !== "127.0.0.1" &&
    remote !== "::1" &&
    remote !== "::ffff:127.0.0.1"
  )
    return false;
  const host = req.headers.host;
  if (typeof host !== "string" || host.length === 0) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  return origin === `http://${host}` || origin === `https://${host}`;
}

function readBody(
  req: import("node:http").IncomingMessage,
  limit = 64 * 1024,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let overflow = false;
    req.on("data", (c: Buffer) => {
      if (overflow) return;
      if (total + c.byteLength > limit) {
        overflow = true;
        return;
      }
      chunks.push(c);
      total += c.byteLength;
    });
    req.on("end", () => {
      if (overflow)
        reject(Object.assign(new Error("body too large"), { status: 413 }));
      else resolve(Buffer.concat(chunks).toString("utf-8"));
    });
    req.on("error", () =>
      reject(Object.assign(new Error("body unreadable"), { status: 400 })),
    );
  });
}

interface LlmLike {
  listProviders?: () => Array<{ id: string; name?: string }>;
  listModels?: (
    provider: string,
  ) => Promise<Array<{ id: string; name?: string }>>;
}

/**
 * Enumerate the exact model catalog the model picker dialog shows: the
 * picker builds its groups from `llm.listProviders()` (registered, active
 * adapters) plus `llm.listModels(provider)` (adapter-advertised models),
 * dropping groups with no models (dsh-host-apiproxy buildModelCatalog).
 * This endpoint mirrors that 1:1 — no provider directories, no pi-ai data
 * files, no catalog merges — so the settings page can never list a model
 * the dialog does not also show. Picker order is preserved.
 */
async function enumerateProviders(ctx: Context): Promise<ProviderGroup[]> {
  const llm = (ctx as unknown as { llm?: LlmLike }).llm;
  if (
    llm === undefined ||
    typeof llm.listProviders !== "function" ||
    typeof llm.listModels !== "function"
  )
    return [];
  const providers = llm.listProviders();
  const settled = await Promise.all(
    providers.map(async (p, index) => {
      try {
        if (typeof p?.id !== "string" || p.id.length === 0) return null;
        const models = await llm.listModels!(p.id);
        const refs = safeModels(models);
        if (refs.length === 0) return null;
        return {
          index,
          group: {
            provider: p.id,
            displayName:
              typeof p.name === "string" && p.name.length > 0 ? p.name : p.id,
            models: refs,
          } satisfies ProviderGroup,
        };
      } catch {
        // Like the picker: a provider whose catalog fails is not shown.
        return null;
      }
    }),
  );
  return settled
    .filter(
      (item): item is { index: number; group: ProviderGroup } => item !== null,
    )
    .sort((a, b) => a.index - b.index)
    .map((item) => item.group);
}

export function apply(ctx: Context, rawConfig?: SectionInput): void {
  const raw = (rawConfig ?? {}) as Record<string, unknown>;
  let liveConfig = resolveConfig(raw);
  // dsh >= 0.1.7 passes volatile fields as live references: the settings form
  // edits them in place and never remounts the plugin, so reads must poll the
  // reference instead of caching the boot-time snapshot.
  const volatileRefs = collectVolatileRefs(raw);
  let volatileValues = volatileRefs.map((ref) => readConfigField(ref));

  const current = (): ConfigType => {
    if (volatileRefs.length === 0) return liveConfig;
    const values = volatileRefs.map((ref) => readConfigField(ref));
    if (values.some((value, index) => value !== volatileValues[index])) {
      volatileValues = values;
      liveConfig = resolveConfig(raw);
    }
    return liveConfig;
  };

  // New-host settings model: the "settings" service (SettingsForms) persists
  // edits onto the profile patch itself — there is no per-plugin register().
  // Remember it so the PUT control route can write back durably; without it
  // (or if the write fails) updates stay in-process only.
  //
  // Durable path is `replace()`: the host service keeps a legacy `register()`
  // method around for old plugins, so the presence of `register` must NOT be
  // read as "legacy-only host" — that made the durable write unreachable and
  // silently dropped every toggle on restart.
  let settingsForms:
    { replace?: (ns: string, section: object) => Promise<void> } | undefined;
  ctx.inject(["settings"], (sctx) => {
    const s = (sctx as unknown as { settings?: unknown }).settings as
      { replace?: unknown } | undefined;
    if (s === undefined || typeof s.replace !== "function") return;
    settingsForms = s as typeof settingsForms;
  });

  ctx.inject(["webServer"], (webCtx) => {
    const webServer = (
      webCtx as unknown as { webServer: { register: Function } }
    ).webServer;
    const disposers: Function[] = [];

    // Enumeration cache: llm service queries happen at most once per TTL.
    let enumCache: { at: number; providers: ProviderGroup[] } | undefined;

    const listProviders = async (): Promise<ProviderGroup[]> => {
      const now = Date.now();
      const ttl = enumTtlMs();
      if (enumCache !== undefined && now - enumCache.at < ttl)
        return enumCache.providers;
      const providers = await enumerateProviders(ctx);
      // TTL 0 means "never cache": discard any previously cached entry as
      // well, otherwise a later TTL bump would serve the stale one as fresh.
      enumCache = ttl > 0 ? { at: now, providers } : undefined;
      return providers;
    };

    // state: GET returns hidden map, PUT updates hidden map
    disposers.push(
      webServer.register({
        kind: "exact",
        path: `${CONTROL_PREFIX}/state`,
        handler: async (
          req: import("node:http").IncomingMessage,
          res: import("node:http").ServerResponse,
        ) => {
          if (!trustedRequest(req)) {
            json(res, 403, { error: "forbidden" });
            return;
          }
          const method = methodOf(req);
          if (method === "GET") {
            json(res, 200, { hidden: current().hidden });
            return;
          }
          if (method !== "PUT") {
            json(res, 405, { error: "method not allowed" });
            return;
          }
          try {
            const body = await readBody(req);
            const parsed = JSON.parse(body) as { hidden?: unknown };
            if (!validateHiddenMap(parsed.hidden)) throw new Error("invalid");
            const nextHidden = parsed.hidden as Record<string, boolean>;
            if (
              settingsForms !== undefined &&
              typeof settingsForms.replace === "function"
            ) {
              try {
                await settingsForms.replace(NS, { hidden: nextHidden });
              } catch (e) {
                // Host refused the durable write (read-only patch, missing
                // Config schema on the entry, validation race); keep the
                // in-process update but leave a trace — a silently dropped
                // toggle is exactly how "settings never persist" happened.
                try {
                  ctx.logger?.warn?.(
                    "model-visibility: durable write failed, hidden kept in-process only: %s",
                    String(e),
                  );
                } catch {}
              }
            }
            liveConfig = { ...liveConfig, hidden: nextHidden };
            // The durable write edits the profile patch, which hot-reloads this
            // entry and disposes the fiber serving this request. Never re-read
            // the live volatile reference afterwards — echo back the value we
            // just committed so a successful save still answers 200.
            json(res, 200, { hidden: nextHidden });
          } catch (e: unknown) {
            try {
              ctx.logger?.warn?.(
                "model-visibility: state PUT failed: %s",
                String(e),
              );
            } catch {}
            const status = (e as { status?: number })?.status ?? 400;
            json(res, status, { error: "invalid request" });
          }
        },
      }),
    );

    // GET models - the same catalog the model picker dialog shows
    disposers.push(
      webServer.register({
        kind: "exact",
        path: `${CONTROL_PREFIX}/models`,
        handler: async (
          req: import("node:http").IncomingMessage,
          res: import("node:http").ServerResponse,
        ) => {
          if (methodOf(req) !== "GET") {
            json(res, 405, { error: "method not allowed" });
            return;
          }
          if (!trustedRequest(req)) {
            json(res, 403, { error: "forbidden" });
            return;
          }
          try {
            json(res, 200, {
              providers: await listProviders(),
              hidden: current().hidden,
            });
          } catch {
            // fail safe: never 500 the UI, but never fabricate providers
            json(res, 200, { providers: [], hidden: current().hidden });
          }
        },
      }),
    );

    (webCtx as unknown as { effect: Function }).effect(
      () => () => {
        for (const d of disposers) (d as Function)();
      },
      "model-visibility: control routes",
    );
  });
}

export const inject = ["llm"] as const;
