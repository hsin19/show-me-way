// The YAML editor is a page, not a modal, so leaving the tab unmounts it and
// takes any unsaved edit with it. This rune lives outside the component so the
// draft survives. `null` means no draft — the editor falls back to the persisted
// YAML. `TripStore.data` drops it when another trip or version takes the screen.
export const settingsDraft = $state<{ yaml: string | null; }>({ yaml: null });
