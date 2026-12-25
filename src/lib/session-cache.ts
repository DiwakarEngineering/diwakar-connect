"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * What this tab has already loaded, so going back to a chat or page shows it at
 * once while the latest version is fetched. Memory only (gone when the tab
 * closes), for one signed-in person, and emptied on sign-out.
 */
const MAX_ENTRIES = 400;
const entries = new Map<string, unknown>();
let owner: string | null = null;
const cleaners = new Set<() => void>();

/** Runs when the cache is emptied (for modules that remember more than plain values). */
export function onSessionCacheCleared(fn: () => void) {
  cleaners.add(fn);
}

export function clearSessionCache() {
  entries.clear();
  owner = null;
  for (const fn of cleaners) fn();
}

/** Called when the app starts for a person: anything remembered for someone else is dropped. */
export function claimSessionCache(userId: string) {
  if (typeof window === "undefined" || owner === userId) return;
  if (owner !== null) clearSessionCache();
  owner = userId;
}

export function readCache<T>(key: string): T | undefined {
  return entries.get(key) as T | undefined;
}

export function writeCache(key: string, value: unknown) {
  // Never on the server, where memory is shared between people.
  if (typeof window === "undefined" || owner === null) return;
  // Re-insert so the oldest used entry is dropped first.
  entries.delete(key);
  entries.set(key, value);
  if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
}

/**
 * useState that starts from the last value this tab had for `key`.
 * The key must not change while mounted (give the component a React `key`).
 * Pass keep = false while the value shouldn't be remembered (e.g. a filtered list).
 */
export function useCachedState<T>(key: string, initial: T, keep = true) {
  const [value, setValue] = useState<T>(() => readCache<T>(key) ?? initial);
  const set = useCallback((next: T | ((prev: T) => T)) => setValue(next), []);
  useEffect(() => {
    if (!keep) return;
    // Back to the initial value counts too, once something else was remembered.
    if (value !== initial || entries.has(key)) writeCache(key, value);
    // `initial` is a constant for the caller, not a reason to write again;
    // `keep` neither: the value on screen may still be the filtered one when it turns true.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, value]);
  return [value, set] as const;
}

/** Keeps the previous row objects where nothing changed, so rows on screen aren't redrawn. */
export function reuseRows<T extends object>(prev: T[] | null, next: T[], id: (row: T) => string): T[] {
  if (!prev) return next;
  const old = new Map(prev.map((r) => [id(r), r]));
  let same = prev.length === next.length;
  const rows = next.map((row, i) => {
    const before = old.get(id(row));
    const kept = before && (Object.keys(row) as (keyof T)[]).every((k) => Object.is(before[k], row[k])) ? before : row;
    if (kept !== prev[i]) same = false;
    return kept;
  });
  return same ? prev : rows;
}
