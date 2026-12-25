import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState } from "react-native";
import type { RealtimeChannel } from "@supabase/supabase-js";
import type { Enums } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";
import { AVAILABILITY, colors } from "@/theme";
import { PRESENCE_KIND, type PresenceKind } from "@/components/presence-icon";

export type Activity = "call" | "meeting";
type Meta = { online_at?: string; activity?: Activity | null };
type Ctx = { setMyActivity: (a: Activity | null) => void };
const PresenceContext = createContext<Ctx>({ setMyActivity: () => {} });

/** Who is connected and what they're doing. Kept outside React so that only the people who changed are redrawn. */
type Status = "online" | Activity;
let statuses = new Map<string, Status>();
const listeners = new Set<() => void>();
function setStatuses(next: Map<string, Status>) {
  statuses = next;
  for (const l of listeners) l();
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/**
 * Same private presence channel as the website ("org:presence"), so phone and
 * browser users see each other online, in a call, etc. The app leaves the
 * channel in the background and rejoins when opened.
 */
export function PresenceProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  const channelRef = useRef<RealtimeChannel | null>(null);
  const activityRef = useRef<Activity | null>(null);
  const [myActivity, setMyActivityState] = useState<Activity | null>(null);
  const onlineAt = useRef(new Date().toISOString());

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setForeground(s === "active"));
    return () => sub.remove();
  }, []);

  // Stay present during a call even when the screen is off / app is backgrounded.
  const keepAlive = foreground || myActivity !== null;

  useEffect(() => {
    if (!keepAlive) return;
    const channel = supabase.channel("org:presence", { config: { private: true, presence: { key: userId } } });
    channelRef.current = channel;
    channel
      .on("presence", { event: "sync" }, () => {
        const state = channel.presenceState<Meta>();
        const next = new Map<string, Status>();
        for (const [uid, metas] of Object.entries(state)) {
          const all = metas.map((m) => m.activity).filter(Boolean) as Activity[];
          if (all.includes("meeting")) next.set(uid, "meeting");
          else next.set(uid, all.includes("call") ? "call" : "online");
        }
        setStatuses(next);
      })
      .subscribe(async (status) => {
        if (status === "SUBSCRIBED") await channel.track({ online_at: onlineAt.current, activity: activityRef.current });
      });
    return () => {
      channelRef.current = null;
      void supabase.removeChannel(channel);
    };
  }, [keepAlive, userId]);

  // Signed out: nobody is shown as online to the next person.
  useEffect(() => () => setStatuses(new Map()), []);

  const setMyActivity = useCallback((a: Activity | null) => {
    activityRef.current = a;
    setMyActivityState(a);
    void channelRef.current?.track({ online_at: onlineAt.current, activity: a });
  }, []);

  const value = useMemo(() => ({ setMyActivity }), [setMyActivity]);
  return <PresenceContext.Provider value={value}>{children}</PresenceContext.Provider>;
}

export function usePresence() {
  return useContext(PresenceContext);
}

/** Label and dot colour for a person, combining their chosen availability with whether they're connected. */
export function usePresenceState(
  userId: string | undefined,
  availability: Enums<"availability"> | undefined,
): { label: string; color: string; online: boolean; kind: PresenceKind } {
  const status = useSyncExternalStore(
    subscribe,
    () => (userId ? statuses.get(userId) : undefined),
    () => undefined,
  );
  if (!userId || !availability || availability === "offline" || !status) {
    return { label: "Offline", color: colors.ink300, online: false, kind: "offline" };
  }
  if (status !== "online" && availability !== "do_not_disturb") {
    return { label: status === "meeting" ? "In a meeting" : "In a call", color: colors.danger600, online: true, kind: "call" };
  }
  return { label: AVAILABILITY[availability].label, color: AVAILABILITY[availability].color, online: true, kind: PRESENCE_KIND[availability] };
}
