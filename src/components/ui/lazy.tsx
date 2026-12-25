"use client";

import { useState, type ReactNode } from "react";

/**
 * Renders a dialog only from the first time it is opened (its code is loaded
 * on demand), and keeps it mounted afterwards so closing behaves as before.
 */
export function WhenOpened({ open, children }: { open: boolean; children: ReactNode }) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened || open ? children : null;
}

const started = new Set<() => Promise<unknown>>();

/** Loads code that will probably be needed soon, once the browser has nothing better to do. */
export function loadWhenIdle(loaders: (() => Promise<unknown>)[]) {
  const run = () => {
    for (const load of loaders) {
      if (started.has(load)) continue;
      started.add(load);
      load().catch(() => started.delete(load));
    }
  };
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(run, { timeout: 8000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 3000);
  return () => window.clearTimeout(id);
}
