# dsh-model-visibility

Per-provider model visibility toggle for DeepSeek Harness (DSH): a settings
card that hides or shows individual models of an LLM route. The picker order is
preserved, and the same model exposed by two providers can be toggled
independently.

> **Status: local source of truth.** This package is not published to npm. The
> running DSH web profile links to this directory, so `lib/` here is what the
> host actually loads.

## Requirements

- Node.js `^22.19.0 || >=24.0.0`.
- pnpm `11.7.0` (as declared in `packageManager`).

## Install

```sh
pnpm install
```

The DSH profile consumes the package through a `link:` dependency; nothing is
published or fetched from a registry at install time.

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
