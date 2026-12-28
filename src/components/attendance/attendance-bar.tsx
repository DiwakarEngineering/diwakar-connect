"use client";

import { useState } from "react";
import clsx from "clsx";
import { CalendarCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AttendanceView } from "@/lib/attendance";

/** Above the messages in the attendance channel: my day, and one button to mark it. */
export function AttendanceBar({ view, canPost, onMark, onOpenNotice, onOpenRegister }: { view: AttendanceView; canPost: boolean; onMark: (action: "in" | "out") => Promise<unknown>; onOpenNotice?: () => void; onOpenRegister?: () => void }) {
  const [busy, setBusy] = useState(false);
  const action = canPost ? view.action : null;
  async function mark() {
    if (!action || busy) return;
    setBusy(true);
    try {
      await onMark(action);
    } finally {
      // The button goes away once the mark is back from the server; until then it can't be pressed twice.
      setTimeout(() => setBusy(false), 1500);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-brand-50/60 px-4 py-2" role="region" aria-label="Attendance">
      <CalendarCheck className="h-4 w-4 shrink-0 text-brand-700" aria-hidden="true" />
      <span
        role="status"
        className={clsx("min-w-0 flex-1 text-sm font-medium", view.tone === "good" ? "text-success-700" : view.tone === "warn" ? "text-warning-700" : "text-ink-700")}
      >
        {view.text}
      </span>
      {action ? (
        <Button size="sm" variant="primary" loading={busy} onClick={() => void mark()}>
          {action === "in" ? "Mark attendance" : "Check out"}
        </Button>
      ) : null}
      {onOpenNotice && canPost ? (
        <Button size="sm" onClick={onOpenNotice}>
          Late, early or leave
        </Button>
      ) : null}
      {onOpenRegister ? (
        <Button size="sm" onClick={onOpenRegister}>
          Register
        </Button>
      ) : null}
    </div>
  );
}
