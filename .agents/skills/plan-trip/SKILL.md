---
name: plan-trip
description: Plan or edit a ShowMeWay trip ("排行程", "改行程", "加景點", "整理筆記成行程") — turn notes into itinerary YAML, or change days, events, hotels, todos or packing in an existing trip. Use whenever the user asks for itinerary changes.
---

# Editing a trip

The loop: you edit the trip, the user previews it in `pnpm dev` (http://localhost:8045, which reloads on save), then tells you to push. Trips live on Google Drive; this machine holds working copies.

1. **Find the working copy.** `pnpm run trip:sync status` shows which trip is checked out; `checkout <name>` switches. `public/itinerary.local.yaml` is a symlink to that working copy: edit its target in place, never delete or replace the link. A brand-new trip is drafted at another path until the user says where it goes.
2. **Edit.** The field reference is `schema/showmeway-schema.json`; each field's `description` is written for authors. Keep `trip.id`, `status` and existing `attachments` as they are.
3. **Validate** with `pnpm run trip:validate public/itinerary.local.yaml` and fix everything it prints, notes included.
4. **Hand over for preview**: a short summary of what changed and every placeholder left for the user.
5. **Push only when told**: `pnpm run trip:sync push`. It also updates the trip's share link, so recipients see this version; `--no-share` holds the link back. A file goes up with `trip:sync attach <file> --date <YYYY-MM-DD>`, which prints the entry to paste: a ticket under its outbound flight, a booking confirmation under its hotel.

## Judgment the schema can't make

- Don't invent facts. An unknown time is `time: '待確認'`; an address, price or flight number nobody gave is left out.
- Event type: flights, tickets, reservations → `booked`; the day's headline sight → `must-go`; routine moves and meals → `standard`; tentative ideas → `option`.
- Booking references go in `bullets[]`. Places visited in order are `stops`, each with `localName`; a backup choice is `alternatives`; a reference page is `links`; a phone number is a `links[]` entry with `tel:`.
- Copy in Traditional Chinese; the local-language name goes in `localName`, not in the title.
