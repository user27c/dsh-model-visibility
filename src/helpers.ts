/**
 * Pure, testable helpers shared by the host bundle (service.ts) and the
 * client bundle (filter.ts / visibility-card.tsx).
 */

export interface ModelRef {
  id: string;
  name?: string;
}

export interface ProviderGroup {
  provider: string;
  displayName: string;
  models: ModelRef[];
}

export type HiddenMap = Record<string, boolean>;

export interface HiddenEntry {
  /** Original settings key ("provider::id", or bare "id" for legacy keys). */
  key: string;
  /** "" for legacy keys without the provider:: prefix. */
  provider: string;
  id: string;
  normId: string;
  name: string;
  normName: string;
}

export interface ScopedHiddenEntry extends HiddenEntry {
  /**
   * True when a shorter id is a strict prefix of a sibling id in the group
   * under evaluation ("glm-5" vs "glm-5.3") — forces exact-only matching so
   * hiding a family member never hides its siblings by accident.
   */
  ambiguous: boolean;
}

/** Keys that must never enter the hidden map (prototype-pollution hygiene). */
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isDangerousKey(key: string): boolean {
  return DANGEROUS_KEYS.has(key);
}

export function validateHiddenMap(value: unknown): value is HiddenMap {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "boolean") return false;
    if (k.length === 0 || k.length > 200) return false;
    if (isDangerousKey(k)) return false;
  }
  return true;
}

/** Case + punctuation-insensitive normalization used by every comparison. */
export function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Map raw catalog entries to ModelRef, dropping anything without a usable id
 * (B4): one malformed upstream entry must never sink the whole enumeration.
 */
export function safeModels(raw: unknown): ModelRef[] {
  if (!Array.isArray(raw)) return [];
  const out: ModelRef[] = [];
  for (const m of raw) {
    if (typeof m !== "object" || m === null) continue;
    const id = (m as { id?: unknown }).id;
    if (typeof id !== "string" || id.length === 0) continue;
    const name = (m as { name?: unknown }).name;
    if (typeof name === "string") out.push({ id, name });
    else out.push({ id });
  }
  return out;
}

/**
 * Flatten a pi-ai provider entry: an array of models, `{ models: [...] }`,
 * or a group-object of arrays (two levels, matching the picker's shape).
 */
export function flattenModelGroups(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "object" || value === null) return [];
  const out: unknown[] = [];
  for (const group of Object.values(value as Record<string, unknown>)) {
    if (Array.isArray(group)) out.push(...group);
    else if (typeof group === "object" && group !== null)
      out.push(...Object.values(group as Record<string, unknown>));
  }
  return out;
}

/** Same ordering as the picker: alphabetic prefix, then numeric-aware. */
export function compareModelIds(a: string, b: string): number {
  const pa = /^[a-z]+/.exec(a)?.[0] ?? a;
  const pb = /^[a-z]+/.exec(b)?.[0] ?? b;
  if (pa !== pb) return pa < pb ? -1 : 1;
  const c = new Intl.Collator(undefined, {
    numeric: true,
    sensitivity: "base",
  }).compare(a, b);
  return c !== 0 ? c : a < b ? -1 : a > b ? 1 : 0;
}

export function parseHiddenEntries(hidden: HiddenMap): HiddenEntry[] {
  const out: HiddenEntry[] = [];
  for (const [k, on] of Object.entries(hidden)) {
    if (!on) continue;
    const sep = k.indexOf("::");
    const provider = sep >= 0 ? k.slice(0, sep) : "";
    const id = sep >= 0 ? k.slice(sep + 2) : k;
    out.push({
      key: k,
      provider,
      id,
      normId: norm(id),
      name: "",
      normName: "",
    });
  }
  return out;
}

export function withEntryNames(
  entries: HiddenEntry[],
  nameById: Map<string, string>,
): HiddenEntry[] {
  return entries.map((e) => {
    const name = nameById.get(e.id) ?? "";
    if (name === "") return e;
    return { ...e, name, normName: norm(name) };
  });
}

/**
 * The entries that apply to a provider group: the group's own keys plus
 * legacy provider-less keys. A key written for one provider never leaks into
 * another provider's group — every switch is independent, exactly as the
 * card renders it.
 */
export function entriesForGroup(
  entries: HiddenEntry[],
  group: ProviderGroup,
): ScopedHiddenEntry[] {
  const models = group.models ?? [];
  const out: ScopedHiddenEntry[] = [];
  for (const e of entries) {
    if (e.provider !== "" && e.provider !== group.provider) continue;
    const ambiguous = models.some(
      (m) => m.id !== e.id && m.id.startsWith(e.id),
    );
    out.push({ ...e, ambiguous });
  }
  return out;
}

/** Row-text match against a scoped entry (normalized, prefix-inclusive unless ambiguous). */
export function rowMatches(e: ScopedHiddenEntry, text: string): boolean {
  const t = norm(text);
  if (!t) return false;
  if (t === e.normId || (e.normName !== "" && t === e.normName)) return true;
  if (e.ambiguous) return false;
  if (t.includes(e.normId)) return true;
  return e.normName !== "" && t.includes(e.normName);
}

/**
 * Next hidden map after toggling one card switch: exactly one key moves.
 * Display (`isModelHidden`), the click (`toggleModel`) and the picker filter
 * (`entriesForGroup`) all read the same per-provider key, so what the switch
 * shows is always what the next click flips — no cross-group coupling that
 * made switches appear to flip themselves.
 */
export function toggleModel(
  hidden: HiddenMap,
  modelId: string,
  provider: string,
): HiddenMap {
  const key = `${provider}::${modelId}`;
  const next: HiddenMap = { ...hidden };
  if (next[key] === true) delete next[key];
  else next[key] = true;
  return next;
}

/** Whether THIS provider's switch is off (legacy bare ids count everywhere). */
export function isModelHidden(
  hidden: HiddenMap,
  modelId: string,
  provider: string,
): boolean {
  return hidden[`${provider}::${modelId}`] === true || hidden[modelId] === true;
}