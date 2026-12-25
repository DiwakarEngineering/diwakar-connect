"use client";

import { usePathname } from "next/navigation";
import clsx from "clsx";
import { ChannelView } from "@/components/teams/channel-view";
import { TeamsSidebar } from "@/components/teams/teams-sidebar";
import { isUuid } from "@/lib/ids";

/** The open channel follows the address and is shown here, so switching channels never waits for the web server. */
export default function TeamsLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // On mobile the sidebar *is* the index; deeper pages replace it.
  const atIndex = pathname === "/teams";
  const [, , teamId = "", channelId = "", rest] = pathname.split("/");
  const channel = rest === undefined && isUuid(teamId) && isUuid(channelId);
  return (
    <div className="flex h-full min-h-0">
      <div className="hidden h-full w-[300px] shrink-0 border-r border-line md:block lg:w-[320px]">
        <TeamsSidebar />
      </div>
      <div className={clsx("h-full min-w-0 flex-1 overflow-y-auto", atIndex && "bg-canvas")}>
        {channel ? <ChannelView key={channelId} teamId={teamId} channelId={channelId} /> : children}
      </div>
    </div>
  );
}
