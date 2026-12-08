---
name: itinerary-yaml-builder
description: Turn freeform trip notes (scattered Traditional Chinese text, jotted plans, day-by-day descriptions) into a valid ShowMeWay itinerary YAML. MUST be used whenever the user wants to draft, build, organize, convert, or update their trip into the app's YAML format, or asks to add/edit days, hotels, todos, or packing items in the itinerary.
---

# Itinerary YAML Builder

The field reference is `schema/showmeway-schema.json` (generated from `src/lib/domain/trip-schema.ts`): every field's type, whether it is required, and a `description` written for authors, including which fields take Markdown and how late-night times are written. Read it before writing. `pnpm run trip:validate <file>` is the check: it loads the file the way the app does, names every key the app would drop, and flags what would render wrong (bare URLs, `56*36*23`, Markdown in plain fields, links no chip opens, stops with no map button). Fix everything it prints.

## Workflow

1. **Output path.** Suggest `public/itinerary.local.yaml`. If that is a symlink, `pnpm run trip:sync checkout` made it: it is the working copy of the trip checked out there, so use it only to edit that trip, write to its target in place, and draft a new trip at another path.
2. **Merge or replace.** If the target exists, read it and settle with the user whether you merge into it or replace it; never silently drop existing days or hotels. When merging, keep `trip.id`, `status` and `city` as they are.
3. **Extract, then ask only for what is required and cannot be inferred.** Don't over-ask; infer optional fields.
4. **Write**, keeping line 1 the schema modeline the file already uses (default `# yaml-language-server: $schema=https://raw.githubusercontent.com/hsin19/show-me-way/main/schema/showmeway-schema.json`).
5. **Validate** with `pnpm run trip:validate <file>`, then show the user a short summary of what was added or changed and every placeholder left for them.

## Judgment the schema can't make

- **Event type:** flights, tickets, reservations → `booked`; the day's headline sight → `must-go`; routine moves and meals → `standard`; tentative or backup ideas → `option`.
- **No emoji** in titles or bullets.
- **Copy in Traditional Chinese.** Local-language names go in `localName`, not in `title`.
- **Be honest about gaps.** A missing time becomes `time: '待確認'`; an unknown flight number, address or price is left out, never invented.
- **Booking references** go in `bullets[]` (``確認碼 `ABC123`：入住時出示護照``); there is no dedicated field.
- **Links inside the sentence:** `只認 [官方售票](https://…)，常提前售罄`, not a URL appended at the end. A phone number goes in `links[]` as `tel:`.
- **Places visited in order** are `stops` (each with `localName`); a backup choice is `alternatives`; a reference page is `links`. Don't repeat a stop in the event-level `localName`.
