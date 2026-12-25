import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Tables } from "@/lib/database.types";
import { readCache, reuseRows, writeCache } from "@/lib/session-cache";
import { supabase } from "@/lib/supabase";

export type Person = Pick<
  Tables<"profiles">,
  "id" | "display_name" | "avatar_path" | "title" | "availability" | "status_message" | "employment_status" | "department_id" | "last_seen_at"
>;

const COLUMNS = "id, display_name, avatar_path, title, availability, status_message, employment_status, department_id, last_seen_at";

const SAVED = "people";
const pick = (p: Person): Person => ({
  id: p.id,
  display_name: p.display_name,
  avatar_path: p.avatar_path,
  title: p.title,
  availability: p.availability,
  status_message: p.status_message,
  employment_status: p.employment_status,
  department_id: p.department_id,
  last_seen_at: p.last_seen_at,
});

/** The same map when nothing visible changed ("last seen" alone doesn't redraw every list). */
function withPeople(map: Map<string, Person>, rows: Person[]) {
  let next = map;
  for (const p of rows) {
    const before = map.get(p.id);
    if (before && reuseRows([before], [{ ...p, last_seen_at: before.last_seen_at }], (x) => x.id)[0] === before) {
      before.last_seen_at = p.last_seen_at;
      continue;
    }
    if (next === map) next = new Map(map);
    next.set(p.id, p);
  }
  return next;
}

type Ctx = { people: Map<string, Person>; ensure: (ids: (string | null | undefined)[]) => void };
const PeopleContext = createContext<Ctx | null>(null);

/** Cache of colleagues' public profiles, kept fresh by Realtime (availability and status changes). */
export function PeopleProvider({ children }: { children: ReactNode }) {
  const [people, setPeople] = useState<Map<string, Person>>(() => new Map((readCache<Person[]>(SAVED) ?? []).map((p) => [p.id, p])));
  const requested = useRef(new Set<string>());
  const queue = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    timer.current = null;
    const ids = Array.from(queue.current);
    queue.current.clear();
    if (ids.length === 0) return;
    const { data, error } = await supabase.from("profiles").select(COLUMNS).in("id", ids);
    // Offline: ask again next time they're needed.
    if (error) for (const id of ids) requested.current.delete(id);
    if (!data?.length) return;
    setPeople((m) => withPeople(m, data));
  }, []);

  const ensure = useCallback(
    (ids: (string | null | undefined)[]) => {
      let added = false;
      for (const id of ids) {
        if (id && !requested.current.has(id)) {
          requested.current.add(id);
          queue.current.add(id);
          added = true;
        }
      }
      if (added && !timer.current) timer.current = setTimeout(() => void flush(), 30);
    },
    [flush],
  );

  useEffect(() => {
    const channel = supabase
      .channel("people-cache")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles" }, (payload) => {
        const p = payload.new as Person;
        setPeople((m) => (m.has(p.id) ? withPeople(m, [pick({ ...m.get(p.id)!, ...p })]) : m));
      })
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, []);

  useEffect(() => {
    if (people.size) writeCache(SAVED, Array.from(people.values()));
  }, [people]);

  const value = useMemo(() => ({ people, ensure }), [people, ensure]);
  return <PeopleContext.Provider value={value}>{children}</PeopleContext.Provider>;
}

export function usePeopleById(ids: (string | null | undefined)[]) {
  const ctx = useContext(PeopleContext);
  if (!ctx) throw new Error("usePeopleById must be used inside PeopleProvider");
  const key = Array.from(new Set(ids.filter(Boolean))).join(",");
  const { ensure, people } = ctx;
  useEffect(() => {
    ensure(key ? key.split(",") : []);
  }, [ensure, key]);
  return people;
}
