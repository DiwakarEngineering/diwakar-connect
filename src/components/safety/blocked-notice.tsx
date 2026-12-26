"use client";

import { useEffect, useState } from "react";
import { useToast } from "@/components/ui/toast";
import { friendlyError } from "@/lib/errors";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/** In a one-to-one chat I can't write in: says why, and lets me undo my own block. */
export function BlockedNotice({ userId, name, onUnblocked }: { userId: string; name: string; onUnblocked: () => void }) {
  const { push } = useToast();
  const [mine, setMine] = useState(false);
  useEffect(() => {
    let gone = false;
    void getSupabaseBrowserClient()
      .rpc("list_blocked_users")
      .then(({ data }) => {
        if (!gone) setMine(!!data?.includes(userId));
      });
    return () => {
      gone = true;
    };
  }, [userId]);
  async function unblock() {
    const { error } = await getSupabaseBrowserClient().rpc("unblock_user", { p_user_id: userId });
    if (error) return push({ tone: "error", title: "Couldn't unblock", description: friendlyError(error) });
    onUnblocked();
  }
  if (!mine) return <>You can&apos;t send messages in this chat right now.</>;
  return (
    <>
      You blocked {name}.{" "}
      <button type="button" onClick={() => void unblock()} className="font-semibold text-brand-700 underline underline-offset-2">
        Unblock
      </button>
    </>
  );
}
