/**
 * Client-side model picker filter: hides disabled models from the dropdown.
 * Runs as a DOM MutationObserver + low-frequency polling.
 *
 * Matching semantics (helpers.ts):
 * - hidden keys are "provider::id"; a key applies only inside its own
 *   provider group — switches are per-provider and independent,
 * - legacy provider-less keys apply everywhere,
 * - a hidden id that is a strict prefix of a sibling id in the evaluated
 *   group ("glm-5" vs "glm-5.3-flash") only matches exactly,
 * - removing a model from the hidden map RESTORES rows the filter hid
 *   (display + marker are cleared the next pass).
 */
import {
  entriesForGroup,
  norm,
  parseHiddenEntries,
  rowMatches,
  withEntryNames,
  type HiddenEntry,
  type HiddenMap,
  type ProviderGroup,
  type ScopedHiddenEntry,
} from "../helpers.ts";

export function createModelFilter(
  getHidden: () => HiddenMap,
  getModels?: () => ProviderGroup[],
) {
  let observer: MutationObserver | undefined;
  let timer: number | undefined;

  /** B6: rows the filter hid but that no longer match are restored. */
  function restore(el: Element): void {
    (el as HTMLElement).style.display = "";
    el.removeAttribute("data-model-visibility-hidden");
  }

  function restoreAllMarked(): void {
    for (const el of Array.from(
      document.querySelectorAll<HTMLElement>("[data-model-visibility-hidden]"),
    ))
      restore(el);
  }

  function filterOnce(): void {
    const hidden = getHidden();
    const entries = parseHiddenEntries(hidden);
    if (entries.length === 0) {
      restoreAllMarked();
      return;
    }
    const models = getModels?.() ?? [];
    const nameById = new Map<string, string>();
    const displayNameByProvider = new Map<string, string>();
    for (const g of models) {
      if (g.displayName)
        displayNameByProvider.set(g.provider, norm(g.displayName));
      for (const m of g.models) if (m.name) nameById.set(m.id, m.name);
    }
    const scoped = withEntryNames(entries, nameById);

    /** Read an attribute from the element itself or from a descendant span. */
    const attributeOf = (el: Element, name: string): string | undefined => {
      const own = el.getAttribute(name);
      if (own) return own;
      const nested = el.querySelector(`[${name}]`);
      const value = nested?.getAttribute(name);
      return value ?? undefined;
    };

    /** Resolve the provider group a DOM section belongs to (exact or prefix). */
    const groupTitleOf = (el: Element): string | undefined => {
      const section = el.closest("section, [role='group']");
      // The picker renders a decorative empty start span before the heading,
      // so the first element child carries no text; prefer the heading slot.
      const heading = section?.querySelector(
        "[data-menu-group-heading], [role='heading']",
      );
      const first = heading ?? section?.firstElementChild;
      const t = first ? (first.textContent ?? "").trim() : undefined;
      return t && t.length < 40 ? t : undefined;
    };

    const scopedEntries = (groupTitle: string | undefined) => {
      let scope: string | undefined;
      if (groupTitle) {
        const t = norm(groupTitle);
        if (t.length > 0) {
          for (const [provider, dn] of displayNameByProvider) {
            if (
              dn === t ||
              norm(provider) === t ||
              (t.length >= 4 && t.startsWith(dn)) ||
              (dn.length >= 4 && dn.startsWith(t))
            ) {
              scope = provider;
              break;
            }
          }
        }
      }
      if (scope) {
        const group = models.find((g) => g.provider === scope);
        if (group) return entriesForGroup(scoped, group);
      }
      // Scope unresolved (title mismatch, models unknown): fall back to
      // id-presence semantics — an entry hides a row only if some known
      // group lists the same id, evaluated per group with its own
      // ambiguity. Never a group-agnostic substring wipe.
      const out: ScopedHiddenEntry[] = [];
      for (const g of models) out.push(...entriesForGroup(scoped, g));
      return out;
    };

    const matches = (raw: string, e: ScopedHiddenEntry): boolean =>
      rowMatches(e, raw);

    const shouldHide = (el: Element): boolean => {
      // The picker stamps the row's own provider and model id on a span inside
      // the button. Prefer them: the id scopes the entries to the owning group
      // and the raw text becomes the canonical id, so a display-name collision
      // with another provider can no longer hide this row.
      const provider = attributeOf(el, "data-provider-id");
      const group =
        provider === undefined
          ? undefined
          : models.find((g) => g.provider === provider);
      const list =
        group !== undefined
          ? entriesForGroup(scoped, group)
          : scopedEntries(groupTitleOf(el));
      if (list.length === 0) return false;
      const raw =
        attributeOf(el, "data-model-id") ??
        el.getAttribute("data-value") ??
        el.getAttribute("aria-label") ??
        el.getAttribute("title") ??
        el.textContent ??
        "";
      if (!raw.trim()) return false;
      for (const e of list) if (matches(raw, e)) return true;
      return false;
    };

    const applyHide = (el: Element): void => {
      if (el.closest("[data-model-visibility-hidden]")) return;
      (el as HTMLElement).style.display = "none";
      el.setAttribute("data-model-visibility-hidden", "true");
    };

    // Only genuine model option rows may be hidden. Navigation rows of the
    // picker's first-level menu ("模型 <current model>" / "推理等级 <effort>")
    // are role="menuitem" too, and `norm` strips every non-[a-z0-9] character,
    // so "模型 Kimi K3" normalizes to exactly the hidden id "kimi-k3": hiding on
    // such rows makes the model-list entry itself disappear whenever the
    // session's current model is itself hidden, which locks the whole picker.
    const isModelRow = (el: Element): boolean => {
      if (el.hasAttribute("data-model-id")) return true;
      const role = el.getAttribute("role");
      return role === "menuitemradio" || role === "option" || role === "radio";
    };
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        "[role='menuitemradio'], [role='option'], [data-model-id]",
      ),
    );
    for (const el of candidates) {
      if (!isModelRow(el)) continue;
      const inPicker = el.closest(
        "[role='listbox'], [role='menu'], [data-radix-popper-content-wrapper], [role='dialog']",
      );
      if (!inPicker) continue;
      const marked = el.closest("[data-model-visibility-hidden]") !== null;
      const hide = shouldHide(el);
      if (marked && !hide) restore(el);
      else if (!marked && hide) applyHide(el);
    }
  }

  function start(): void {
    filterOnce();
    observer = new MutationObserver(() => {
      if (document.visibilityState === "hidden") return;
      filterOnce();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      filterOnce();
    }, 2000) as unknown as number;
  }

  function stop(): void {
    observer?.disconnect();
    if (timer !== undefined) window.clearInterval(timer);
  }

  function refresh(): void {
    filterOnce();
  }

  return { start, stop, refresh, filterOnce };
}

export type { HiddenEntry };
