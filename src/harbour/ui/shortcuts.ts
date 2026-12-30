export const SHORTCUTS_KEY = "harbour.character-shortcuts.v1";
let unsaved: { storage: Storage | undefined; enabled: boolean } | null = null;
export function readShortcuts(): boolean {
  let storage: Storage | undefined;
  try {
    storage = localStorage;
    if (unsaved && storage === unsaved.storage) return unsaved.enabled;
    return storage.getItem(SHORTCUTS_KEY) !== "false";
  } catch { return unsaved?.enabled ?? true; }
}
export function saveShortcuts(enabled: boolean): void {
  let storage: Storage | undefined;
  try {
    storage = localStorage;
    storage.setItem(SHORTCUTS_KEY, String(enabled));
    unsaved = null;
  } catch { unsaved = { storage, enabled }; }
}
