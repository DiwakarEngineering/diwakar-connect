"use client";

import { useEffect, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { onSessionCacheCleared } from "@/lib/session-cache";

type Bucket = "attachments" | "avatars";
type CacheEntry = { url: string; expiresAt: number };
const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<string | null>>();

/** Profile pictures keep the same address for a working day, so the browser doesn't download them again. */
export const AVATAR_TTL = 8 * 3600;
const MARGIN_MS = 15_000;

// Avatar addresses also survive a reload of this tab (attachments never do).
const STORED = "dc-avatar-urls";
let restored = false;
function restore() {
  if (restored || typeof window === "undefined") return;
  restored = true;
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORED) ?? "[]") as [string, CacheEntry][];
    for (const [key, entry] of saved) if (entry.expiresAt > Date.now() + MARGIN_MS && !entry.url.startsWith("blob:")) cache.set(key, entry);
  } catch {
    // storage unavailable or unreadable: addresses are simply requested again
  }
}
function save() {
  try {
    sessionStorage.setItem(STORED, JSON.stringify(Array.from(cache).filter(([key]) => key.startsWith("avatars/"))));
  } catch {
    // storage unavailable
  }
}
onSessionCacheCleared(() => {
  cache.clear();
  inflight.clear();
  try {
    sessionStorage.removeItem(STORED);
  } catch {
    // storage unavailable
  }
});

function cached(key: string): string | null {
  const hit = cache.get(key);
  return hit && hit.expiresAt > Date.now() + MARGIN_MS ? hit.url : null;
}

// Pictures and files that appear together are signed with one request, not one each.
type Waiting = { path: string; resolve: (url: string | null) => void };
const queues = new Map<string, { bucket: Bucket; ttl: number; items: Waiting[] }>();
const MAX_PER_REQUEST = 100;

async function sign(bucket: Bucket, ttl: number, items: Waiting[]) {
  try {
    const { data } = await getSupabaseBrowserClient()
      .storage.from(bucket)
      .createSignedUrls(items.map((i) => i.path), ttl);
    const urls = new Map((data ?? []).map((d) => [d.path, d.error ? null : d.signedUrl]));
    const expiresAt = Date.now() + ttl * 1000;
    for (const i of items) {
      const url = urls.get(i.path) ?? null;
      if (url) cache.set(`${bucket}/${i.path}`, { url, expiresAt });
      i.resolve(url);
    }
    if (bucket === "avatars") save();
  } catch {
    for (const i of items) i.resolve(null);
  }
}

function enqueue(bucket: Bucket, path: string, ttl: number) {
  return new Promise<string | null>((resolve) => {
    const id = `${bucket}:${ttl}`;
    let queue = queues.get(id);
    if (!queue) {
      queue = { bucket, ttl, items: [] };
      queues.set(id, queue);
      const batch = queue;
      setTimeout(() => {
        queues.delete(id);
        for (let i = 0; i < batch.items.length; i += MAX_PER_REQUEST) void sign(bucket, ttl, batch.items.slice(i, i + MAX_PER_REQUEST));
      }, 5);
    }
    queue.items.push({ path, resolve });
  });
}

/** Short-lived signed URL for a private object. Cached until shortly before it expires. */
export async function getSignedUrl(bucket: Bucket, path: string, ttlSeconds: number) {
  restore();
  const key = `${bucket}/${path}`;
  const hit = cached(key);
  if (hit) return hit;
  const existing = inflight.get(key);
  if (existing) return existing;
  const promise = enqueue(bucket, path, ttlSeconds).finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}

export function useSignedUrl(bucket: Bucket, path: string | null | undefined, ttlSeconds: number) {
  const [url, setUrl] = useState<string | null>(() => (path ? cached(`${bucket}/${path}`) : null));

  useEffect(() => {
    let cancelled = false;
    if (!path) {
      setUrl(null);
      return;
    }
    void getSignedUrl(bucket, path, ttlSeconds).then((u) => {
      if (!cancelled) setUrl(u);
    });
    return () => {
      cancelled = true;
    };
  }, [bucket, path, ttlSeconds]);

  return url;
}

export function safeFileName(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[^\w.\- ]+/g, "")
    .replace(/\s+/g, "-")
    .slice(-120);
  return cleaned || "file";
}
