"use client";

import { usePathname } from "next/navigation";
import clsx from "clsx";
import { ConversationList } from "@/components/chat/conversation-list";
import { ConversationView } from "@/components/conversation/conversation-view";
import { isUuid } from "@/lib/ids";

/**
 * List + conversation split view; one pane at a time on mobile.
 * The open conversation follows the address and is shown here, not by its page,
 * so switching chats never waits for the web server (see useOpenConversation).
 */
export default function ChatLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const inConversation = pathname !== "/chat";
  const [, , id = "", rest] = pathname.split("/");
  const conversationId = rest === undefined && isUuid(id) ? id : null;
  return (
    <div className="flex h-full min-h-0">
      <div
        className={clsx(
          "h-full w-full shrink-0 border-r border-line md:block md:w-[320px] lg:w-[360px]",
          inConversation && "hidden",
        )}
      >
        <ConversationList />
      </div>
      <div className={clsx("h-full min-w-0 flex-1", !inConversation && "hidden md:block")}>
        {conversationId ? <ConversationView conversationId={conversationId} backHref="/chat" /> : children}
      </div>
    </div>
  );
}
