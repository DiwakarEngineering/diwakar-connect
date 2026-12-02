"use client";

import { useState } from "react";
import clsx from "clsx";
import { BarChart3, Check, Lock } from "lucide-react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { fullDateTime } from "@/lib/format";
import type { Person } from "@/components/providers/people-provider";
import { useToast } from "@/components/ui/toast";
import type { PollView } from "./polls";

/** A poll as a card in the chat: vote by tapping an option; live results with bars. */
export function PollCard({ poll: p, me, isAdmin, people, onChanged }: { poll: PollView; me: string; isAdmin: boolean; people: Map<string, Person>; onChanged?: () => void }) {
  const { push } = useToast();
  const [busy, setBusy] = useState(false);
  const mine = p.options.filter((o) => o.mine).map((o) => o.id);
  const total = p.options.reduce((n, o) => n + o.votes, 0);
  const voted = mine.length > 0;
  const showResults = voted || p.closed || p.creator_id === me;
  const canClose = !p.closed && (p.creator_id === me || isAdmin);
  const nameOf = (id: string) => (id === me ? "You" : people.get(id)?.display_name ?? "Someone");

  async function vote(optionId: string) {
    if (p.closed || busy) return;
    const next = p.allow_multiple ? (mine.includes(optionId) ? mine.filter((x) => x !== optionId) : [...mine, optionId]) : mine.includes(optionId) ? [] : [optionId];
    setBusy(true);
    const { error } = await getSupabaseBrowserClient().rpc("vote_poll", { p_poll_id: p.id, p_option_ids: next });
    setBusy(false);
    if (error) return push({ tone: "error", title: "Vote not saved", description: friendlyError(error) });
    onChanged?.();
  }

  async function close() {
    if (!window.confirm("Close this poll? Nobody can vote after that.")) return;
    const { error } = await getSupabaseBrowserClient().rpc("close_poll", { p_poll_id: p.id });
    if (error) return push({ tone: "error", title: "Couldn't close the poll", description: friendlyError(error) });
    onChanged?.();
  }

  return (
    <div className="mt-1 max-w-[460px] overflow-hidden rounded-2xl border border-line bg-white shadow-card">
      <div className="flex items-start gap-3 border-b border-line bg-[#F1F5FF] px-3.5 py-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#2B4C9B] text-white">
          <BarChart3 className="h-4 w-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-[#2B4C9B]">
            Poll{p.anonymous ? " · anonymous" : ""}
            {p.allow_multiple ? " · several answers" : ""}
          </div>
          <div className="text-sm font-semibold text-ink-900">{p.question}</div>
        </div>
        {p.closed ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-ink-100 px-2 py-0.5 text-[11px] font-bold text-ink-600">
            <Lock className="h-3 w-3" aria-hidden="true" /> Closed
          </span>
        ) : null}
      </div>
      <ul className="space-y-1.5 p-3" role={p.allow_multiple ? "group" : "radiogroup"} aria-label={p.question}>
        {p.options.map((o) => {
          const pct = total ? Math.round((o.votes / total) * 100) : 0;
          return (
            <li key={o.id}>
              <button
                type="button"
                role={p.allow_multiple ? "checkbox" : "radio"}
                aria-checked={o.mine}
                disabled={p.closed || busy}
                onClick={() => void vote(o.id)}
                className={clsx(
                  "relative w-full overflow-hidden rounded-xl border px-3 py-2 text-left text-sm disabled:cursor-default",
                  o.mine ? "border-[#2B4C9B]/50" : "border-line hover:border-ink-300",
                )}
              >
                {showResults ? <span className={clsx("absolute inset-y-0 left-0", o.mine ? "bg-[#DCE6FF]" : "bg-ink-100")} style={{ width: `${pct}%` }} aria-hidden="true" /> : null}
                <span className="relative flex items-center gap-2">
                  <span className={clsx("flex h-4 w-4 shrink-0 items-center justify-center border", p.allow_multiple ? "rounded" : "rounded-full", o.mine ? "border-[#2B4C9B] bg-[#2B4C9B] text-white" : "border-ink-300 bg-white")}>
                    {o.mine ? <Check className="h-3 w-3" aria-hidden="true" /> : null}
                  </span>
                  <span className="min-w-0 flex-1 font-medium text-ink-900">{o.label}</span>
                  {showResults ? (
                    <span className="shrink-0 text-xs font-semibold tabular-nums text-ink-600">
                      {pct}% · {o.votes}
                    </span>
                  ) : null}
                </span>
                {showResults && o.voterIds?.length ? <span className="relative mt-0.5 block truncate pl-6 text-[11px] text-ink-500">{o.voterIds.map(nameOf).join(", ")}</span> : null}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-2 border-t border-line px-3.5 py-2 text-xs text-ink-500">
        <span className="min-w-0 flex-1">
          {p.vote_count} {p.vote_count === 1 ? "person" : "people"} voted
          {p.closed ? (p.closed_at ? ` · closed ${fullDateTime(p.closed_at)}` : "") : p.closes_at ? ` · closes ${fullDateTime(p.closes_at)}` : ""}
          {!p.closed && !voted ? " · tap an option to vote" : !p.closed && voted ? " · tap again to change" : ""}
        </span>
        {canClose ? (
          <button type="button" onClick={() => void close()} className="shrink-0 rounded-lg px-2 py-1 font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900">
            Close poll
          </button>
        ) : null}
      </div>
    </div>
  );
}
