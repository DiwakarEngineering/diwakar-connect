import { useEffect, useSyncExternalStore } from "react";
import { onSessionCacheCleared } from "./session-cache";
import { friendlyError, supabase } from "./supabase";

/** Reporting messages and people, and blocking someone in one-to-one chats. The database enforces both. */

export type ReportReason = "harassment" | "inappropriate" | "spam" | "other";
export const REPORT_REASONS: { reason: ReportReason; label: string }[] = [
  { reason: "harassment", label: "Bullying or harassment" },
  { reason: "inappropriate", label: "Sexual, violent or hateful content" },
  { reason: "spam", label: "Spam or scam" },
  { reason: "other", label: "Something else" },
];
export type ReportTarget = { kind: "message"; id: string } | { kind: "person"; id: string; name: string };

export async function sendReport(target: ReportTarget, reason: ReportReason) {
  const { error } = await supabase.rpc("report_content", {
    p_reason: reason,
    p_message_id: target.kind === "message" ? target.id : null,
    p_user_id: target.kind === "person" ? target.id : null,
  });
  if (error) throw new Error(friendlyError(error));
}

/** The people I blocked; null until known, or when the database doesn't have this yet (then nothing is offered). */
let blocked: string[] | null = null;
let asked = false;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
onSessionCacheCleared(() => {
  blocked = null;
  asked = false;
  tell();
});

async function load() {
  asked = true;
  const { data, error } = await supabase.rpc("list_blocked_users");
  if (error) {
    // No connection: ask again next time. Function missing: leave it.
    if (error.code !== "PGRST202") asked = false;
    return;
  }
  blocked = data ?? [];
  tell();
}

export function useBlockedPeople() {
  const list = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => blocked,
  );
  useEffect(() => {
    if (!asked) void load();
  }, [list]);
  return list;
}

export async function setPersonBlocked(userId: string, on: boolean) {
  const { error } = await supabase.rpc(on ? "block_user" : "unblock_user", { p_user_id: userId });
  if (error) throw new Error(friendlyError(error));
  blocked = on ? [...(blocked ?? []).filter((x) => x !== userId), userId] : (blocked ?? []).filter((x) => x !== userId);
  tell();
}
