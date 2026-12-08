# AGENTS.md

ShowMeWay (下面一way) is a YAML-driven travel itinerary PWA (Svelte 5 runes, TypeScript, Vite, Tailwind v4, valibot, Vitest, Playwright; `pnpm`). User-facing copy and validation errors are Traditional Chinese.

This file holds only what no check catches. Layer boundaries, storage access, design tokens, icon imports, legacy Svelte syntax, asset paths, schema descriptions and the canonical example are enforced by ESLint, `svelte-check` and the tests; their messages say what to do. The reasoning behind a subsystem lives in its module comment: read the file you are about to change.

## Where code goes (`src/lib/`)

Cut by what a file is, not by feature: `domain/` computes, `infra/` talks to the outside, `services/` decides, `stores/` holds state, `ui/` renders.

- `domain/` is the answer to "can this be unit-tested": no browser global at import time. A `domain/` test that has to stub `localStorage` is testing something that belongs in `infra/`.
- `infra/` is split by failure mode, not by API: `http/` dies offline, `storage/` is localStorage (synchronous, quota-bound), `pwa/` is a device adapter. Ask what breaks a file, not what it calls.
- A decision the app and `trip:sync` share lives in `services/` (`drive-sync.ts` is the sync both run).
- `ui/shared/` means generic, not merely "used twice".
- `config.ts` holds only what a deployment would change or several modules share; a constant one module owns stays beside its reason.

## Invariants

1. **Storage keys.** Each key is declared once, in the module that owns it; code that needs someone else's keys asks that module for a `*Keys()` / `clear*()` function. Production shares its origin with other projects: never clear all of localStorage, use `clearAppLocalStorage()`.
2. **Derived, never authored.** `trip.start`, `trip.end`, `trip.departure` and `days[].day` are computed by `normalizeTripData` and stripped on save. `trip.id` is also minted there but kept on save: it is the trip's identity and what binds it to its Drive file.
3. **Writes.** Trip bytes reach storage only through `services/save-trip.ts`, so storage holds only the canonical form. An arriving whole trip lands through `placeTrip` (by `trip.id`); replacing the slot's own trip keeps its `trip.id` and backs it up first (the backup ring is the only undo). Whatever swaps the active YAML clears `settingsDraft.yaml`. Anything keyed by trip uses the `profileId` an import reports, never one captured before the call.
4. **What leaves the device.** Drive sync and the Gemini context ship the whole trip. Share links strip per-person progress (`domain/trip-progress.ts`) and carry the recipient's own progress across updates; a new personal field must take a side explicitly. Share payload and key live in the URL fragment, never a query; hop receives only AES-GCM ciphertext, the key is never sent to hop or logged, and a failure to reach hop never clears the hash (the address bar may hold the only copy of the key). The `editToken` may go back to hop and to the owner's Drive `appProperties`, and nowhere else: never printed, never in YAML that is exported, shared or sent to Gemini. hop stays behind an explicit user action and is disclosed in `PrivacyPolicy.svelte`, the README and the share toasts.
5. **Nothing transfers by itself.** No automatic upload or download: a background check reports, the transfer happens on the tap. A comparison against a sync record reads the bytes in storage, never `serializeToYaml(data)`. Drive sync's direction and rebinding are decided only in the pure functions of `services/drive-sync.ts`, whose docs hold the truth table; an absent share-link property means "unknown", never a revoke.
6. **AI edits.** `edit_itinerary` returns targeted edits applied by `domain/itinerary-edits.ts`, never a document. A field rendered through `RichText` must also be added to rule 8 in `buildSystemInstruction` (`infra/http/gemini.ts`).

## Data model

The authored shape is one valibot schema, `domain/trip-schema.ts`; types, the runtime gate and the editor's JSON schema derive from it. Saving is canonicalization: unknown keys drop, key order becomes schema order, and `serializeToYaml(validateYaml(x))` is a fixpoint that a derived or defaulted field must keep, or every reload reads as an edit. A new field also gets a case in `trip.test.ts`.

## UI

- Built for a phone in hand while traveling; keep mobile ergonomics. No visual redesigns inside functional changes.
- `$effect` only when nothing else fits; keep state local unless it is shared for a reason.
- `app.css`'s `standalone` variant and `App.svelte`'s `h-dvh standalone:h-screen` fix a bug only the installed iOS PWA shows; no browser tab or Playwright run reproduces it, so a passing suite says nothing about removing them.

## Code style

Comments explain why, never what: a quirk being worked around, an ordering an edit would silently break, a rejected approach, a magic number's source. Doc comments describe what a caller is bound by, not the implementation. A comment ages with its code.

## Commands and tests

- `pnpm run check` is the gate, and it **repairs**: a clean run edits files, unrelated ones included. CI runs the non-writing counterparts, one step each (`.github/workflows/`). `pnpm run ci` is used by the Cloudflare Pages build outside this repo; it is not dead.
- `pnpm dev` (8045) and `vite preview` (8046) use fixed ports because localStorage is per origin. On `EADDRINUSE`, stop the stale server of this repo rather than passing `--port`.
- A user-visible flow gets an app test (`src/app-tests/`, happy-dom, driven through the DOM via `harness.ts`); logic gets a sibling `*.test.ts` in `src/lib/`; Playwright keeps only what needs a real browser (layout, CSS and theme, `index.html`'s pre-paint script, WebKit). Testing Library matches names exactly where Playwright matches substrings, and happy-dom has no CSS. A test that needs a "today" pins it with `vi.useFakeTimers({ toFake: ["Date"], now })` (faking timers too stalls Testing Library) or `page.clock.install` before `goto`.
- UI assertions use exact zh-TW strings, fullwidth punctuation included: grep the whole repo before changing user-visible copy.
- Avoid rewriting the lockfile unless dependencies changed.
