# dsh-model-visibility

按提供商（Provider）控制 DeepSeek Harness（DSH）模型选择器中各模型的显示与隐藏，保留原始顺序，且同一模型出现在多个提供商下时各自独立开关、不影响模型配置。

![模型可见性设置界面](docs/screenshots/settings.png)

## 功能一览

- **独立显隐开关**：按与会话模型选择器相同的顺序分组展示，绿色启用、白色禁用，禁用后在选择器中彻底隐藏。
- **跨提供商精确过滤**：使用 `provider::modelId` 精确匹配，同一模型名挂在多个提供商下时互不误伤。
- **配置持久化**：状态通过宿主 `settings.replace()` 持久写入 profile patch，重启与刷新后不丢失。
- **实时同步**：支持定时轮询与页面回到前台时自动刷新，避免与异步更新的模型目录（如 `opencode-go`）脱节。
- **中英文双语**：内置中文 / 英文设置卡片文案。

> **说明**：原创插件，无第三方上游仓库。

## 环境要求

- Node.js `^22.19.0 || >=24.0.0`.
- pnpm `11.7.0` (as declared in `packageManager`).

## Install

```sh
pnpm install
```

作为 DSH `web` profile 依赖安装（示例）：

```sh
dsh plugin --profile web add github:user27c/dsh-model-visibility
```

或本地链接开发：

```sh
dsh plugin --profile web add link:/path/to/dsh-model-visibility
```

## Build

```sh
pnpm build
```

This emits `lib/` (via `tsdown`) plus the client type declarations. `lib/` is a
build artifact and is not tracked in git — rebuild after changing `src/`.

## Test

```sh
pnpm test        # vitest: unit + DOM tests
pnpm typecheck   # tsc for the host and client tsconfigs
```

`scripts/runtime-verify.mjs` is an additional harness that drives the built
`lib/index.js` against a mock cordis context.

## Layout

- `src/index.ts` — host entry, re-exports `Config` / `apply` / `inject`.
- `src/service.ts` — host service: model enumeration cache and the
  `/plugins/model-visibility/{state,models}` control routes.
- `src/config.ts` — `hidden` settings schema.
- `src/client/` — settings card and client-side filtering.
- `cordis.patch.yml` — registers the `model-visibility` bundle row.
