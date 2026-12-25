import { useEffect, useState } from "react";
import { onSessionCacheCleared, readCache, writeCache } from "./session-cache";
import { supabase } from "./supabase";

type Bucket = "attachments" | "avatars";
type Entry = { url: string; expiresAt: number };
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<string | null>>();

/** Profile pictures keep the same address for a working day, so the phone doesn't ask again and again. */
export const AVATAR_TTL = 8 * 3600;
const MARGIN_MS = 15_000;
const STORED = "avatar-urls";
onSessionCacheCleared(() => {
  cache.clear();
  inflight.clear();
});

function cached(key: string): string | null {
  const hit = cache.get(key) ?? readCache<Record<string, Entry>>(STORED)?.[key];
  return hit && hit.expiresAt > Date.now() + MARGIN_MS ? hit.url : null;
}

// Pictures and files that appear together are signed with one request, not one each.
type Waiting = { path: string; resolve: (url: string | null) => void };
const queues = new Map<string, Waiting[]>();
const MAX_PER_REQUEST = 100;

async function sign(bucket: Bucket, ttl: number, items: Waiting[]) {
  try {
    const { data } = await supabase.storage.from(bucket).createSignedUrls(items.map((i) => i.path), ttl);
    const urls = new Map((data ?? []).map((d) => [d.path, d.error ? null : d.signedUrl]));
    const expiresAt = Date.now() + ttl * 1000;
    const fresh: Record<string, Entry> = {};
    for (const i of items) {
      const url = urls.get(i.path) ?? null;
      if (url) {
        fresh[`${bucket}/${i.path}`] = { url, expiresAt };
        cache.set(`${bucket}/${i.path}`, { url, expiresAt });
      }
      i.resolve(url);
    }
    if (bucket === "avatars") {
      const kept = Object.entries(readCache<Record<string, Entry>>(STORED) ?? {}).filter(([, e]) => e.expiresAt > Date.now());
      writeCache(STORED, { ...Object.fromEntries(kept), ...fresh });
    }
  } catch {
    for (const i of items) i.resolve(null);
  }
}

function enqueue(bucket: Bucket, path: string, ttl: number) {
  return new Promise<string | null>((resolve) => {
    const id = `${bucket}:${ttl}`;
    const waiting = queues.get(id);
    if (waiting) {
      waiting.push({ path, resolve });
      return;
    }
    const items: Waiting[] = [{ path, resolve }];
    queues.set(id, items);
    setTimeout(() => {
      queues.delete(id);
      for (let i = 0; i < items.length; i += MAX_PER_REQUEST) void sign(bucket, ttl, items.slice(i, i + MAX_PER_REQUEST));
    }, 10);
  });
}

/** Short-lived signed URL for a private file (attachments: 5 min, avatars: a working day), cached until near expiry. */
export async function signedUrl(bucket: Bucket, path: string, ttl: number): Promise<string | null> {
  const key = `${bucket}/${path}`;
  const hit = cached(key);
  if (hit) return hit;
  const existing = inflight.get(key);
  if (existing) return existing;
  const p = enqueue(bucket, path, ttl).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export function useSignedUrl(bucket: Bucket, path: string | null | undefined, ttl: number) {
  const key = path ? `${bucket}/${path}` : "";
  // A known address shows the picture straight away, without the initials flashing first.
  const [state, setState] = useState<{ key: string; url: string | null }>(() => ({ key, url: key ? cached(key) : null }));
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    void signedUrl(bucket, path, ttl).then((url) => {
      if (!cancelled) setState((s) => (s.key === `${bucket}/${path}` && s.url === url ? s : { key: `${bucket}/${path}`, url }));
    });
    return () => {
      cancelled = true;
    };
  }, [bucket, path, ttl]);
  return path && state.key === key ? state.url : null;
}

/**
 * Image source for a signed URL. The address changes each time it is signed but
 * the file doesn't, so the phone keeps the picture under its path and never
 * downloads it twice.
 */
export function imageSource(bucket: Bucket, path: string | null | undefined, url: string) {
  return { uri: url, cacheKey: path ? `${bucket}/${path}` : undefined };
}

/** Same rule as the website: keep letters, digits, dot, dash, underscore, space. */
export function safeFileName(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[^\w.\- ]+/g, "")
    .replace(/\s+/g, "-")
    .slice(-120);
  return cleaned || "file";
}

/** RFC 4122 v4 id for new messages and file paths. */
export function newId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
