# AGENTS.md

ShowMeWay, `下面一way`, is a YAML-driven travel itinerary PWA (Svelte 5 runes, TypeScript, Vite+, Tailwind v4, valibot, Vitest, Playwright; `pnpm`). User-facing copy and validation errors are Traditional Chinese.

Run `pnpm run check:slim` after every change. `pnpm run check`, for before a pull request, adds the e2e tests, so it runs what CI runs. Neither changes a file; `pnpm run fix` repairs what can be repaired.

`vite.shared.ts` (formatting) and `eslint.shared.js` (lint rules) are copies: the originals are in `hsin19/repolint`, so change them there and let `pnpm run lint:repo --fix` bring them here. What only this project needs goes in `vite.config.ts` and `eslint.config.js`.

Never run `vp migrate`, which Vite+ suggests for upgrades: it replaces ESLint with Oxlint, which cannot see mistakes in `.svelte`. `pnpm run lint:repo --fix` moves the versions that belong together.
