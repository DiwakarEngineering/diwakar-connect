"use client";

import { ClipboardList } from "lucide-react";
import type { ChannelForm } from "./use-channel-forms";

/** The channel's forms, one tap away above the messages (e.g. "Daily generation form"). */
export function FormsBar({ forms, onOpen }: { forms: ChannelForm[]; onOpen: (form: ChannelForm) => void }) {
  if (forms.length === 0) return null;
  return (
    <div className="flex items-center gap-2 overflow-x-auto border-b border-line bg-brand-50/60 px-4 py-2" role="toolbar" aria-label="Forms">
      <ClipboardList className="h-4 w-4 shrink-0 text-brand-700" aria-hidden="true" />
      <span className="hidden shrink-0 text-xs font-semibold uppercase tracking-wide text-brand-700 sm:inline">Forms</span>
      {forms.map((f) => (
        <button
          key={f.id}
          type="button"
          onClick={() => onOpen(f)}
          title={f.description ?? undefined}
          className="shrink-0 rounded-full border border-brand-200 bg-white px-3 py-1 text-sm font-medium text-brand-800 shadow-card hover:border-brand-300 hover:bg-brand-50"
        >
          Fill {f.name}
        </button>
      ))}
    </div>
  );
}
