# AGENTS.md

ShowMeWay (下面一way) is a YAML-driven travel itinerary PWA (Svelte 5 runes, TypeScript, Vite+, Tailwind v4, valibot, Vitest, Playwright; `pnpm`). User-facing copy and validation errors are Traditional Chinese.

`pnpm run check` is the gate: it runs what CI runs and changes no file. `pnpm run fix` repairs what can be repaired.

`eslint.shared.js` is a copy: the original is in `hsin19/actions`, so change it there and let `lint-repo --fix` bring it here. A rule only this project needs goes in `eslint.config.js`.

Never run `vp migrate`, which Vite+ suggests for upgrades: it replaces ESLint with Oxlint, which cannot see mistakes in `.svelte`. Change the versions in the `pnpm-workspace.yaml` catalog by hand.
