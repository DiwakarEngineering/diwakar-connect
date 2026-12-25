import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";
import { clearSaved, readSaved, writeSaved } from "./saved";

/**
 * What the app has already loaded, so opening a chat or tab shows it at once
 * while the latest version is fetched. Kept for one signed-in person and
 * emptied on sign-out (same idea as the website's session cache).
 *
 * Everything stays in memory; only the lists in KEPT_ON_PHONE are also saved,
 * so the app opens straight to them. Whole conversations are never saved.
 */
const MAX_ENTRIES = 300;
const KEPT_ON_PHONE = ["session", "chats", "channels", "channel-prefs", "managed-teams", "people", "directory", "meetings", "avatar-urls"];
const SAVE_AFTER_MS = 4000;
/** Not opened for this long: start from an empty screen rather than old lists. */
const TOO_OLD_MS = 7 * 24 * 60 * 60_000;

type Saved = { v: 1; userId: string; at: number; entries: Record<string, unknown> };

const entries = new Map<string, unknown>();
let owner: string | null = null;
let restored = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const cleaners = new Set<() => void>();

function save() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (!owner) return;
  const kept: Record<string, unknown> = {};
  for (const key of KEPT_ON_PHONE) if (entries.has(key)) kept[key] = entries.get(key);
  // Without my profile the app can't open from it.
  if (kept.session) writeSaved(JSON.stringify({ v: 1, userId: owner, at: Date.now(), entries: kept } satisfies Saved));
}
AppState.addEventListener("change", (s) => {
  if (s !== "active" && saveTimer) save();
});

/** Reads what was saved when the app was last used. Returns whose it is, if there is any. */
export function restoreSessionCache(): string | null {
  if (restored) return owner;
  restored = true;
  try {
    const saved = JSON.parse(readSaved() ?? "null") as Saved | null;
    if (!saved || saved.v !== 1 || !saved.userId || Date.now() - saved.at > TOO_OLD_MS) return null;
    owner = saved.userId;
    for (const [key, value] of Object.entries(saved.entries)) entries.set(key, value);
  } catch {
    // unreadable: load everything again
    entries.clear();
    owner = null;
  }
  return owner;
}

/** Runs when the cache is emptied (for modules that remember more than plain values). */
export function onSessionCacheCleared(fn: () => void) {
  cleaners.add(fn);
}

export function clearSessionCache() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  entries.clear();
  owner = null;
  clearSaved();
  for (const fn of cleaners) fn();
}

/** Called when the app starts for a person: anything remembered for someone else is dropped. */
export function claimSessionCache(userId: string) {
  if (owner === userId) return;
  if (owner !== null) clearSessionCache();
  owner = userId;
}

export function readCache<T>(key: string): T | undefined {
  return entries.get(key) as T | undefined;
}

export function writeCache(key: string, value: unknown) {
  if (owner === null || entries.get(key) === value) return;
  // Re-insert so the oldest used entry is dropped first.
  entries.delete(key);
  entries.set(key, value);
  if (KEPT_ON_PHONE.includes(key)) saveTimer ??= setTimeout(save, SAVE_AFTER_MS);
  if (entries.size > MAX_ENTRIES) {
    for (const old of entries.keys()) {
      if (KEPT_ON_PHONE.includes(old)) continue;
      entries.delete(old);
      break;
    }
  }
}

export function dropCache(key: string) {
  entries.delete(key);
}

/**
 * useState that starts from the last value the app had for `key`.
 * The key must not change while mounted (give the component a React `key`).
 */
export function useCachedState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => readCache<T>(key) ?? initial);
  const set = useCallback((next: T | ((prev: T) => T)) => setValue(next), []);
  useEffect(() => {
    // Back to the initial value counts too, once something else was remembered.
    if (value !== initial || entries.has(key)) writeCache(key, value);
    // `initial` is a constant for the caller, not a reason to write again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, value]);
  return [value, set] as const;
}

const sameValue = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) || (typeof a === "object" && typeof b === "object" && a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));

/** Keeps the previous row objects where nothing changed, so rows on screen aren't redrawn. */
export function reuseRows<T extends object>(prev: T[] | null | undefined, next: T[], id: (row: T) => string): T[] {
  if (!prev) return next;
  const old = new Map(prev.map((r) => [id(r), r]));
  let same = prev.length === next.length;
  const rows = next.map((row, i) => {
    const before = old.get(id(row));
    const kept = before && (Object.keys(row) as (keyof T)[]).every((k) => sameValue(before[k], row[k])) ? before : row;
    if (kept !== prev[i]) same = false;
    return kept;
  });
  return same ? prev : rows;
}
