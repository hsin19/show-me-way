# ShowMeWay, `下面一way`

[![codecov](https://codecov.io/gh/hsin19/show-me-way/branch/main/graph/badge.svg)](https://codecov.io/gh/hsin19/show-me-way)

A YAML-driven travel itinerary PWA to carry along. Write the trip as one YAML file, and your phone has a timeline for each day, a checklist to pack by and a taxi helper, offline too. The app itself is in Traditional Chinese.

## Features

- **Itinerary timeline**: switch between the days of the trip. Events are booked, must-go, standard or optional, and a tap opens or copies a NAVER Map search.
- **Editing in the app**: on a day's title card or the overview card, press ⋯ → `編輯行程`, and the text on screen turns into inputs: events, hotels, each day's title and the trip's settings (start and end dates included) can be changed right there, and events can be inserted, deleted, moved up or down, or moved to another day. The ✓ at the top right saves everything at once, and you can undo it afterwards; ✕ drops it all.
- **Preparation**: todo and packing lists. Ticks are saved on the device automatically.
- **Taxi helper**: shows the hotel's address in the local language, enlarged to full screen for the driver, with a title in the local language chosen by `trip.lang`.
- **Countdown to departure**: counts down to the flight, and changes by itself during and after the trip.
- **Cloud sync and backup**: optionally connect Google Drive to back up trips and sync them between devices with one tap. The whole trip is synced, and it is stored in your own Drive. Neither uploads nor downloads happen by themselves: after an edit the app reminds you to sync, and when it finds a newer version in the cloud or behind a share link on opening, it only asks. Nothing is transferred until you tap.
- **Attachments**: files such as e-tickets, booking confirmations and proof of insurance are in the same Drive folder as the trip (`ShowMeWay/YYYYMM <trip name>`, which you can rename once it exists). A tap on the event card or the overview opens them in Google Drive, and only your own account can see them. Upload them with `上傳附件` in edit mode (connect Google Drive first), or with `pnpm run trip:sync attach`.
- **Works offline**: install it to the home screen as a PWA; trips are stored in the device's localStorage. Trip data leaves the device only when you act: syncing with a connected Google Drive, using the AI assistant (the whole trip goes along each time), or making a share link (the browser encrypts the trip first, only the ciphertext is uploaded to the short-link service, and the key stays in the link's `#` fragment). Only two lookups happen by themselves: the weather from Open-Meteo when the trip names a city (only the city's name and coordinates are sent), and whether there is a newer version, when Google Drive is connected or a share link was imported (it only asks, and uploads nothing). See the [privacy policy](https://trip.hsin19.com/privacy).
- **Share links that can be updated**: each trip has one encrypted short link, and publishing leaves out your own ticks and check-ins. Sharing again updates the ciphertext behind the same link with the same key, so even a printed QR code never goes out of date. The `同步與分享` card in `行程管理` shows the state of both Google Drive and the share link, and can revoke the link at any time. The link itself (its short code, key, update credential and the fingerprint of the last version published) syncs to the properties of the file in your own Drive, so another device of yours also knows whether the link is behind, and updates the same one; none of that goes into the trip, so the people you share with cannot see it. When you receive a trip, its short code and key stay on your device (and if you sync it to your own Google Drive, in your own file's properties too, so they carry over to your other devices). When the sender updates it, the app asks you, and applying the update keeps your ticks and check-ins. You can also check for updates or stop tracking by hand in `行程管理`.

## Tech

Svelte 5 (runes), TypeScript, [Vite+](https://viteplus.dev), Tailwind CSS v4, `vite-plugin-pwa`, `js-yaml`.

## Development

```bash
pnpm install
pnpm dev         # start the dev server
pnpm build       # bundle to dist/
pnpm preview     # preview the bundle
pnpm fix         # repair what can be repaired (schema, unused exports, lint, format, shared checks)
pnpm check:slim  # after every change: format, lint, types, unit tests, build, shared checks; changes no files
pnpm check       # before a pull request: adds e2e, which makes it everything CI runs
```

`vite.shared.ts` (formatting) and `eslint.shared.js` (lint rules for Svelte projects) are the same in all my TypeScript projects. The originals are in [hsin19/repolint](https://github.com/hsin19/repolint), which compares the copies here with them, and checks the workflows and documents too. `pnpm run lint:repo` runs it, and needs [uv](https://docs.astral.sh/uv/).

## Set up your trip

Where the trip comes from, first match first:

1. The YAML edited in the app, or pasted and saved under `工具` → `行程管理` (stored in localStorage).
2. `public/itinerary.local.yaml` (for your own use; it is in `.gitignore` and never committed).
3. `public/itinerary.yaml` (the project's default template).

The top of the file points at [`showmeway-schema.json`](./schema/showmeway-schema.json), so VS Code (with the YAML extension) completes and validates the fields as you edit. All fields are defined in that schema.

A minimal example:

```yaml
trip:
  name: "我的探索之旅"
  hotels:
    - title: "極簡設計精選飯店"
      address: "東京都新宿區西新宿 1-1-1" # in the local language, for the driver
      start: "2026-10-01" # check-in
      end: "2026-10-03" # checkout

days:
  - date: "2026-10-01" # YYYY-MM-DD
    title: "經典商圈漫步"
    pace: "輕鬆漫遊"
    timeline:
      - time: "08:00"
        title: "前往目的地"
        type: "booked" # booked | must-go | standard | option
        desc: "出發！"
  - date: "2026-10-03" # dates skipped in between become free days automatically
    title: "返程"
    timeline: []
```

The number of days, the trip's start and end dates and the countdown are all worked out from `days[].date` and the first event of the first day, so leave them out; if you write them by hand, saving drops them. The other sections, such as `todo` and `packing`, are optional; see the schema.

## Deploy it yourself

The Google OAuth client ID for cloud sync is read from `VITE_GOOGLE_CLIENT_ID`; [`.env.example`](./.env.example) says how to set it.

**A fork or another domain has to get its own ID**: without one the app falls back to the ID built into the code, which is tied to this project's authorized JavaScript origins. Signing in from any other origin then simply fails, and the error message does not say why.

`BASE_PATH` (the sub-path of a GitHub Pages project site) and `VITE_GIT_SHA` (the version shown under `關於 App`) are read by `vite.config.ts` from the shell, not from `.env`, so pass them on the build command, as `.github/workflows/deploy.yml` does.
