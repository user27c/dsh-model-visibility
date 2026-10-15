import { useCallback, useEffect, useState } from "react";
import {
  isModelHidden,
  toggleModel,
  type HiddenMap,
  type ProviderGroup,
} from "../helpers.ts";

export type VisibilityCardInjected = {
  models: ProviderGroup[];
  hidden: HiddenMap;
  setHidden: (next: HiddenMap) => Promise<void>;
};

function keyOf(provider: string, modelId: string): string {
  return `${provider}::${modelId}`;
}

/** Effective key set (values that are actually true), order-insensitive. */
function sameHidden(a: HiddenMap, b: HiddenMap): boolean {
  const ka = Object.keys(a).filter((k) => a[k]);
  const kb = Object.keys(b).filter((k) => b[k]);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (b[k] !== true) return false;
  return true;
}

export function VisibilityCard({
  models,
  hidden,
  setHidden,
}: VisibilityCardInjected) {
  const [localHidden, setLocalHidden] = useState(hidden);
  useEffect(() => {
    // Adopt the server snapshot only when it really differs. The host polls
    // and hands a fresh object each time; replacing state unconditionally made
    // an in-flight poll (started before the user's write) blank the toggle the
    // user had just flipped.
    setLocalHidden((prev) => (sameHidden(prev, hidden) ? prev : hidden));
  }, [hidden]);

  const toggle = useCallback(
    async (provider: string, modelId: string) => {
      const next = toggleModel(localHidden, modelId, provider);
      setLocalHidden(next);
      await setHidden(next);
    },
    [localHidden, setHidden],
  );

  if (models.length === 0) {
    return (
      <div style={{ padding: 16, opacity: 0.7 }}>
        暂无模型，请先配置 Provider 后刷新页面。
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ padding: "4px 2px" }}>
        <div style={{ fontWeight: 700, fontSize: 14 }}>模型可见性</div>
        <div style={{ fontSize: 12, opacity: 0.6, marginTop: 4 }}>
          按选择器同序，绿启用白禁用，禁用后彻底不显示。持久化到设置。
          同一模型出现在多个 Provider 时各自独立——点哪个就只动哪个。
        </div>
      </div>
      {models.map((group) => (
        <div
          key={group.provider}
          style={{
            border: "1px solid var(--border, #e5e7eb)",
            borderRadius: 8,
            overflow: "hidden",
          }}
        >
          <div
            style={{
              padding: "8px 12px",
              fontWeight: 600,
              background: "var(--muted, #f9fafb)",
              borderBottom: "1px solid var(--border, #e5e7eb)",
              color: "#111827",
            }}
          >
            {group.displayName || group.provider}{" "}
            <span style={{ opacity: 0.5, fontWeight: 400, marginLeft: 8 }}>
              {group.models.length}
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {group.models.map((m) => {
              const k = keyOf(group.provider, m.id);
              const enabled = !isModelHidden(localHidden, m.id, group.provider);
              return (
                <label
                  key={k}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "8px 12px",
                    borderTop: "1px solid var(--border, #f3f4f6)",
                    cursor: "pointer",
                    gap: 12,
                  }}
                >
                  <span style={{ fontSize: 13, wordBreak: "break-all" }}>
                    {m.name || m.id}
                    <span style={{ opacity: 0.5, marginLeft: 6, fontSize: 11 }}>
                      {m.id !== (m.name ?? "") ? m.id : ""}
                    </span>
                  </span>
                  <span
                    role="switch"
                    aria-checked={enabled}
                    onClick={(e) => {
                      e.preventDefault();
                      void toggle(group.provider, m.id);
                    }}
                    style={{
                      width: 36,
                      height: 20,
                      borderRadius: 999,
                      background: enabled ? "#22c55e" : "#e5e7eb",
                      position: "relative",
                      flexShrink: 0,
                      transition: "background 0.15s",
                      display: "inline-block",
                      border: enabled
                        ? "1px solid #16a34a"
                        : "1px solid #d1d5db",
                    }}
                  >
                    <span
                      style={{
                        position: "absolute",
                        top: 2,
                        left: enabled ? 18 : 2,
                        width: 14,
                        height: 14,
                        borderRadius: 999,
                        background: "#fff",
                        boxShadow: "0 1px 2px rgba(0,0,0,0.2)",
                        transition: "left 0.15s",
                      }}
                    />
                  </span>
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={() => void toggle(group.provider, m.id)}
                    style={{ display: "none" }}
                  />
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}