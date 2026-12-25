"use client";

import { useCallback, useEffect, useRef, type MouseEvent } from "react";
import { usePathname, useRouter } from "next/navigation";
import { prepareConversation } from "./conversation-cache";

/** Pointer resting this long on a chat means it is probably about to be opened. */
const HOVER_MS = 80;

const section = (path: string) => path.split("/")[1] ?? "";

/**
 * Link handlers that open a conversation without waiting for the web server:
 * the chat and teams layouts show the conversation named in the address, so
 * switching within a section only changes the address. Its messages start
 * loading as the pointer reaches the link. Use with prefetch={false}.
 */
export function useOpenConversation() {
  const router = useRouter();
  const pathname = usePathname();
  const live = useRef(pathname);
  useEffect(() => {
    live.current = pathname;
  }, [pathname]);
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (hover.current && clearTimeout(hover.current)), []);

  const prepare = useCallback(
    (href: string, conversationId: string) => {
      prepareConversation(conversationId);
      if (section(live.current) !== section(href)) router.prefetch(href);
    },
    [router],
  );

  return useCallback(
    (href: string, conversationId: string) => ({
      onPointerEnter: () => {
        if (hover.current) clearTimeout(hover.current);
        hover.current = setTimeout(() => prepare(href, conversationId), HOVER_MS);
      },
      onPointerLeave: () => {
        if (hover.current) clearTimeout(hover.current);
      },
      onPointerDown: () => prepare(href, conversationId),
      onClick: (e: MouseEvent<HTMLAnchorElement>) => {
        // Leave new tabs/windows and links between sections to the browser and Next.js.
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if (section(live.current) !== section(href)) return;
        e.preventDefault();
        if (live.current !== href) window.history.pushState(null, "", href);
      },
    }),
    [prepare],
  );
}
