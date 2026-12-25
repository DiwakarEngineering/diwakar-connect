import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { Image } from "expo-image";
import { isAuthRetryableFetchError, type Session } from "@supabase/supabase-js";
import type { Enums, Tables } from "@/lib/database.types";
import { claimSessionCache, clearSessionCache, readCache, restoreSessionCache, writeCache } from "@/lib/session-cache";
import { supabase } from "@/lib/supabase";

export type Ready = {
  status: "ready";
  userId: string;
  email: string;
  profile: Tables<"profiles">;
  role: Enums<"app_role">;
  settings: Tables<"organization_settings"> | null;
};

type State =
  | { status: "loading" }
  | { status: "signed-out"; reason?: string }
  | { status: "inactive"; reason: string }
  | Ready;

type Ctx = {
  state: State;
  signIn: (email: string, password: string) => Promise<string | null>;
  signOut: () => Promise<void>;
  setProfile: (p: Tables<"profiles">) => void;
};

const SessionContext = createContext<Ctx | null>(null);

const INACTIVE: Record<string, string> = {
  invited: "Your account hasn't been activated yet. Open the invitation email on this phone or a computer to set your password, then sign in.",
  suspended: "Your account is suspended. Contact your administrator.",
  deactivated: "Your account has been deactivated. Contact your administrator.",
};

/** Who used the app last, so it opens straight to their chats; checked with the server right after. */
function lastSession(): State {
  const userId = restoreSessionCache();
  const saved = readCache<Ready>("session");
  return userId && saved?.userId === userId ? saved : { status: "loading" };
}

/** Forgets everything this person had loaded: memory, saved lists and pictures. */
function forgetPerson() {
  clearSessionCache();
  void Image.clearMemoryCache().catch(() => false);
  void Image.clearDiskCache().catch(() => false);
}

/** "Last seen" is updated every few minutes; that alone is no reason to redraw anything. */
function onlyLastSeen<T extends object>(before: T, next: Partial<T>) {
  return (Object.keys(next) as (keyof T)[]).every((k) => k === "last_seen_at" || k === "updated_at" || Object.is(before[k], next[k]));
}

/** Supabase sign-in plus the employee's profile, role and organization settings (same rules as the website). */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>(lastSession);
  /** The server has confirmed the account since the app opened (until then it may show what was saved). */
  const confirmed = useRef(false);

  /** Counts sign-in changes, so an answer that arrives after signing out (or suspension) is ignored. */
  const latest = useRef(0);

  const load = useCallback(async (session: Session | null, reason?: string) => {
    const number = ++latest.current;
    if (!session) {
      confirmed.current = false;
      forgetPerson();
      setState({ status: "signed-out", reason });
      return;
    }
    const uid = session.user.id;
    claimSessionCache(uid);
    // Someone else's saved start: never show it.
    setState((s) => (s.status === "ready" && s.userId !== uid ? { status: "loading" } : s));
    const [profile, role, settings] = await Promise.all([
      supabase.from("profiles").select("*").eq("id", uid).maybeSingle(),
      supabase.from("user_roles").select("role").eq("user_id", uid).maybeSingle(),
      supabase.from("organization_settings").select("*").eq("id", true).maybeSingle(),
    ]);
    if (number !== latest.current) return;
    if (profile.error) {
      // Already on screen (opened without a connection): keep it, and check again when back online.
      setState((s) => (s.status === "ready" ? s : { status: "inactive", reason: "Couldn't load your profile. Check your connection and reopen the app." }));
      return;
    }
    if (!profile.data || profile.data.employment_status !== "active") {
      forgetPerson();
      setState({ status: "inactive", reason: INACTIVE[profile.data?.employment_status ?? "deactivated"] ?? INACTIVE.deactivated! });
      return;
    }
    confirmed.current = true;
    const next: Ready = {
      status: "ready",
      userId: uid,
      email: session.user.email ?? "",
      profile: profile.data,
      role: role.data?.role ?? "employee",
      settings: settings.data ?? null,
    };
    // Same as what's on screen: leave it.
    setState((s) => (s.status === "ready" && JSON.stringify(s) === JSON.stringify(next) ? s : next));
  }, []);

  useEffect(() => {
    if (state.status === "ready") writeCache("session", state);
  }, [state]);

  useEffect(() => {
    const check = () => {
      const number = latest.current;
      void supabase.auth.getSession().then(({ data, error }) => {
        if (number !== latest.current) return; // signed in or out meanwhile
        // No connection to renew the sign-in: keep showing what was saved, and check again later.
        if (!data.session && error && isAuthRetryableFetchError(error)) {
          setState((s) => (s.status === "loading" ? { status: "signed-out" } : s));
          return;
        }
        void load(data.session);
      });
    };
    check();
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        latest.current++;
        confirmed.current = false;
        forgetPerson();
        setState({ status: "signed-out" });
      } else if (event === "SIGNED_IN") void load(session);
      else if (event === "TOKEN_REFRESHED" && session && !confirmed.current) void load(session);
    });
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active" && !confirmed.current) check();
    });
    return () => {
      data.subscription.unsubscribe();
      sub.remove();
    };
  }, [load]);

  // Suspension/deactivation takes effect immediately, as on the website.
  const userId = state.status === "ready" ? state.userId : null;
  useEffect(() => {
    if (!userId) return;
    const channel = supabase
      .channel(`self:${userId}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles", filter: `id=eq.${userId}` }, (payload) => {
        const next = payload.new as Tables<"profiles">;
        if (next.employment_status !== "active") {
          latest.current++;
          forgetPerson();
          setState({ status: "inactive", reason: INACTIVE[next.employment_status] ?? INACTIVE.deactivated! });
          return;
        }
        setState((s) => (s.status === "ready" && !onlyLastSeen(s.profile, next) ? { ...s, profile: { ...s.profile, ...next } } : s));
      })
      .subscribe();
    // Coarse "last seen" for the directory while the app is open.
    const touch = () => void supabase.rpc("touch_last_seen");
    touch();
    const id = setInterval(() => AppState.currentState === "active" && touch(), 4 * 60_000);
    return () => {
      clearInterval(id);
      void supabase.removeChannel(channel);
    };
  }, [userId]);

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (error) return /Invalid login credentials/i.test(error.message) ? "Email or password is incorrect." : error.message;
    return null;
  }, []);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  const setProfile = useCallback((p: Tables<"profiles">) => {
    setState((s) => (s.status === "ready" ? { ...s, profile: p } : s));
  }, []);

  const value = useMemo(() => ({ state, signIn, signOut, setProfile }), [state, signIn, signOut, setProfile]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSessionState() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSessionState must be used inside SessionProvider");
  return ctx;
}

/** For screens inside the signed-in area. */
export function useSession() {
  const { state, signOut, setProfile } = useSessionState();
  if (state.status !== "ready") throw new Error("useSession used outside the signed-in area");
  const isAdmin = state.role === "owner" || state.role === "admin";
  return { ...state, isAdmin, signOut, setProfile };
}
