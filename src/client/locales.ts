export type VisibilityCardKey = "title" | "description" | "nav" | "tabLabel";
export const zh: Record<VisibilityCardKey, string> = {
  title: "模型可见性",
  description: "按选择器同序，绿启用白禁用，禁用后彻底不显示。持久化到设置。",
  nav: "模型可见性",
  tabLabel: "模型列表",
};
export const en: Record<VisibilityCardKey, string> = {
  title: "Model Visibility",
  description:
    "Same order as picker. Green enabled, white disabled (hidden). Persisted to settings.",
  nav: "Model Visibility",
  tabLabel: "Models",
};
