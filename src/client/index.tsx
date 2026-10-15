import type { ClientContext } from "@deepseek-ai/dsh-client-runtime/client";
import type {} from "@deepseek-ai/dsh-client-ui-settings-plugins/client";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import type {} from "@deepseek-ai/dsh-client-ui-slots";
import { createElement, useEffect, useState } from "react";
import { BUNDLE_ROW_ID, PLUGIN_NAME } from "../contract.ts";
import { VisibilityCard } from "./visibility-card.tsx";
import { createModelFilter } from "./filter.ts";
import { en, zh } from "./locales.ts";
import type { VisibilityCardKey } from "./locales.ts";
import type { HiddenMap, ProviderGroup } from "../helpers.ts";

export const name = `${PLUGIN_NAME}-client` as const;
export const inject = ["slots", "locale"] as const;
export const LOCALE_NS = "settings.model-visibility" as const;

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface LocaleNamespaceMap {
    "settings.model-visibility": VisibilityCardKey;
  }
}

type ModelsPayload = {
  providers: ProviderGroup[];
  hidden: HiddenMap;
};

async function fetchModels(): Promise<ModelsPayload> {
  const res = await fetch("/plugins/model-visibility/models", {
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`models fetch ${res.status}`);
  const j = (await res.json()) as ModelsPayload;
  return j;
}

async function putState(hidden: HiddenMap): Promise<void> {
  const res = await fetch("/plugins/model-visibility/state", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hidden }),
  });
  if (!res.ok) throw new Error(`put state ${res.status}`);
}

/**
 * Timestamp of the newest completed write. Any /models answer requested before
 * it carries the pre-write hidden map; applying such a stale snapshot is what
 * made freshly flipped switches snap back.
 */
let lastWriteAt = 0;

function CardHost() {
  const [data, setData] = useState<ModelsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    const startedAt = Date.now();
    try {
      const d = await fetchModels();
      if (startedAt < lastWriteAt) return;
      setData(d);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  useEffect(() => {
    // The model catalog can change while the page stays open (providers
    // refresh their catalogs asynchronously, e.g. the opencode-go provider
    // pulls from models.dev on its own schedule). Poll while the page is
    // visible and refresh on every return to the foreground, so the list
    // never lags behind the dialog's picker.
    void load();
    const poll = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void load();
    }, 10_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  if (error !== null)
    return (
      <div style={{ padding: 16, color: "#dc2626" }}>{error}</div>
    ) as unknown as JSX.Element;
  if (data === null)
    return (
      <div style={{ padding: 16, opacity: 0.6 }}>加载中…</div>
    ) as unknown as JSX.Element;
  return (
    <VisibilityCard
      models={data.providers}
      hidden={data.hidden}
      setHidden={async (next) => {
        // Claim the write window BEFORE the round trip. The server applies the
        // write by editing the profile patch (hundreds of ms, plus host
        // reload), so any /models answer *requested* during that window still
        // carries the pre-write map — adopting it snapped freshly flipped
        // switches back. Stamp on entry and again on settle.
        lastWriteAt = Date.now();
        try {
          await putState(next);
        } finally {
          lastWriteAt = Date.now();
        }
        setData((prev) => (prev ? { ...prev, hidden: next } : prev));
      }}
    />
  ) as unknown as JSX.Element;
}

export function apply(ctx: ClientContext): void {
  ctx.effect(
    () => ctx.locale.register(LOCALE_NS, { zh, en }),
    `${PLUGIN_NAME}-client: locale`,
  );

  let hiddenCache: HiddenMap = {};
  let modelsCache: ProviderGroup[] = [];
  const filter = createModelFilter(
    () => hiddenCache,
    () => modelsCache,
  );
  ctx.effect(() => {
    filter.start();
    return () => filter.stop();
  }, `${PLUGIN_NAME}-client: picker filter`);

  let timer: number | undefined;
  const syncHidden = async () => {
    if (document.visibilityState === "hidden") return;
    const startedAt = Date.now();
    try {
      const d = await fetchModels();
      if (startedAt < lastWriteAt) return;
      hiddenCache = d.hidden;
      modelsCache = d.providers;
      filter.refresh();
    } catch {
      // transient; next poll retries
    }
  };
  void syncHidden();
  timer = window.setInterval(
    () => void syncHidden(),
    3000,
  ) as unknown as number;
  ctx.effect(
    () => () => window.clearInterval(timer),
    `${PLUGIN_NAME}-client: hidden sync`,
  );

  const sectionTabs = () => ({
    hooks: {
      tabs: {
        getSnapshot: () => [
          {
            id: "list",
            order: 0,
            label: ctx.locale.bind(LOCALE_NS)("tabLabel") ?? "Models",
          },
        ],
        subscribe: (_cb: () => void) => () => {},
      },
    },
  });
  function ModelVisibilitySection() {
    const entries = (
      ctx.slots as unknown as {
        entries: (n: string) => Array<{ inject: () => unknown }>;
      }
    ).entries("settings.model-visibility.tab");
    const first = entries[0];
    const data = first ? (first.inject() as { Card: unknown }) : null;
    const Card = data ? (data as { Card: React.ComponentType }).Card : null;
    return Card
      ? (createElement(Card as React.ComponentType) as unknown as JSX.Element)
      : (null as unknown as JSX.Element);
  }
  function ModelVisibilityTab() {
    return CardHost() as unknown as JSX.Element;
  }
  ctx.slots.inject(
    "settings.section" as unknown as Parameters<typeof ctx.slots.inject>[0],
    () =>
      ctx.slots.register(
        {
          name: "settings.section",
          id: "model-visibility",
          order: 16,
          label: () => ctx.locale.bind(LOCALE_NS)("nav"),
          locale: LOCALE_NS,
          inject: sectionTabs,
          children: {
            "settings.model-visibility.tab": {
              kind: "list",
              scope: "root",
            } as const,
          },
        } as unknown as Parameters<typeof ctx.slots.register>[0],
        ModelVisibilitySection as unknown as Parameters<
          typeof ctx.slots.register
        >[1],
      ),
  );
  ctx.slots.inject(
    "settings.model-visibility.tab" as unknown as Parameters<
      typeof ctx.slots.inject
    >[0],
    () =>
      ctx.slots.register(
        {
          name: "settings.model-visibility.tab",
          id: "list",
          order: 0,
          label: () => ctx.locale.bind(LOCALE_NS)("tabLabel"),
          locale: LOCALE_NS,
          inject: () => ({ Card: ModelVisibilityTab }),
        } as unknown as Parameters<typeof ctx.slots.register>[0],
        (() => null) as unknown as Parameters<typeof ctx.slots.register>[1],
      ),
  );
}

export { VisibilityCard } from "./visibility-card.tsx";
export { createModelFilter } from "./filter.ts";