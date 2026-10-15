import z from "@deepseek-ai/schemastery";
import { BUNDLE_ROW_ID } from "./contract.ts";
import { validateHiddenMap } from "./helpers.ts";

export interface Config {
  hidden: Record<string, boolean>;
}

export type SectionInput = Partial<Config> & Record<string, unknown>;

/**
 * Mark a schema field as "volatile" — the dsh >= 0.1.7 settings form projects
 * such fields and edits their live reference in place. `.volatile()` exists on
 * schemastery >= 3.18.3; `extra("volatile", true)` is the exact same metadata
 * on older copies (which ignore it), so this declaration loads on both.
 */
const volatileField = (schema: any): any =>
  typeof schema?.volatile === "function"
    ? schema.volatile()
    : schema.extra("volatile", true);

export const Config: any = z.object({
  hidden: volatileField((z as any).dict(z.boolean()).default({})),
});

/** cosmokit's Volatile write-symbol; detected structurally (no cosmokit dep). */
const VOLATILE_WRITE = Symbol.for("cosmokit.volatile.write");

export interface VolatileRef {
  get: () => unknown;
  set?: (value: unknown) => void;
}

/** Unwrap a possible live settings reference; plain values pass through. */
export function readConfigField(value: unknown): unknown {
  const maybe = value as { get?: unknown } | null | undefined;
  return maybe != null && typeof maybe.get === "function"
    ? (maybe as VolatileRef).get()
    : value;
}

/**
 * Collect every live settings reference reachable from a raw config tree.
 * References are leaves (their contents are managed by the host), so we never
 * descend into one.
 */
export function collectVolatileRefs(
  value: unknown,
  refs: VolatileRef[] = [],
): VolatileRef[] {
  if (value === null || typeof value !== "object") return refs;
  if (VOLATILE_WRITE in (value as object)) {
    refs.push(value as VolatileRef);
    return refs;
  }
  for (const child of Object.values(value as Record<string, unknown>))
    collectVolatileRefs(child, refs);
  return refs;
}

/**
 * Host-provided configs are not always writable: values restored from the
 * profile patch arrive behind frozen references, and schemastery's dict
 * resolve writes defaults back into the object it is handed
 * ("Cannot assign to read only property ... of object '#<Object>'"). Always
 * pass the schema a plain writable copy of the hidden map.
 */
function writableHidden(value: unknown): Record<string, boolean> {
  const source = readConfigField(value);
  if (source === null || typeof source !== "object") return {};
  const out: Record<string, boolean> = {};
  for (const [key, child] of Object.entries(source as Record<string, unknown>))
    out[key] = child as boolean;
  return out;
}

/** Resolve a raw (possibly volatile) config tree into a validated snapshot. */
export function resolveConfig(raw: Record<string, unknown>): Config {
  const candidate = { hidden: writableHidden(raw.hidden) };
  // The schema itself resolves volatile fields into live references, so a
  // pass through Config() hands `hidden` back as a reference; unwrap it
  // again before validating the snapshot contents.
  const resolved = Config(candidate);
  const config: Config = {
    hidden: writableHidden(resolved.hidden),
  };
  assertServiceable(config);
  return config;
}

export function assertServiceable(config: Config): void {
  for (const key of Object.keys(config)) {
    if (key !== "hidden")
      throw new Error(
        `${BUNDLE_ROW_ID}: configuration key "${key}" is not supported`,
      );
  }
  if (!validateHiddenMap(readConfigField(config.hidden)))
    throw new Error(
      `${BUNDLE_ROW_ID}: hidden map invalid — boolean values, keys 1..200 chars, no __proto__/constructor/prototype`,
    );
}
