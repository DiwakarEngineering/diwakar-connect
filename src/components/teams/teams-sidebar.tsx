"use client";

import { useState } from "react";
import type { Tables } from "@/lib/database.types";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { friendlyError } from "@/lib/errors";
import { Menu } from "@/components/ui/menu";
import { useToast } from "@/components/ui/toast";
import Link from "next/link";
import { usePathname } from "next/navigation";
import clsx from "clsx";
import { Archive, ArchiveRestore, Bell, BellOff, CalendarCheck, ChevronDown, ClipboardList, Compass, Eye, EyeOff, Hash, Link2, Lock, MoreHorizontal, Pencil, Pin, PinOff, Plug, Plus, Settings, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { CountBadge } from "@/components/ui/badge";
import { EmptyState, ErrorState, SkeletonRows } from "@/components/ui/states";
import { useSession } from "@/components/providers/session-provider";
import { canCreateTeams } from "@/lib/session";
import { groupByTeam, useMyChannels, type ChannelRow } from "./use-teams";
import { useOpenConversation } from "@/components/conversation/use-open-conversation";
import { ChannelDialog, TeamDialog } from "./team-dialogs";
import { WebhooksDialog } from "./webhooks-dialog";
import { ChannelFormsDialog } from "@/components/forms/channel-forms-dialog";
import { AttendanceDialog } from "@/components/attendance/attendance-dialog";

export function TeamsSidebar() {
  const pathname = usePathname();
  const { session } = useSession();
  const router = useRouter();
  const { push } = useToast();
  const { rows, manageable, canArchive, error, reload } = useMyChannels();
  const openLink = useOpenConversation();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [showHidden, setShowHidden] = useState<Set<string>>(new Set());
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [renaming, setRenaming] = useState<Tables<"channels"> | null>(null);
  const [webhooksFor, setWebhooksFor] = useState<ChannelRow | null>(null);
  const [formsFor, setFormsFor] = useState<ChannelRow | null>(null);
  const [attendanceFor, setAttendanceFor] = useState<ChannelRow | null>(null);
  const supabase = getSupabaseBrowserClient();

  async function setPref(c: ChannelRow, patch: { p_is_muted?: boolean; p_is_pinned?: boolean }) {
    const { error: e } = await supabase.rpc("set_conversation_preferences", { p_conversation_id: c.conversation_id, ...patch });
    if (e) return push({ tone: "error", title: "Couldn't update the channel", description: friendlyError(e) });
    push({ tone: "success", title: patch.p_is_muted !== undefined ? (patch.p_is_muted ? "Channel muted" : "Channel notifications on") : patch.p_is_pinned ? "Channel pinned" : "Channel unpinned" });
    void reload();
  }

  async function hide(c: ChannelRow, hidden: boolean) {
    const { error: e } = await supabase.rpc("hide_conversation", { p_conversation_id: c.conversation_id, p_hidden: hidden });
    if (e)
      return push({
        tone: "error",
        title: hidden ? "Couldn't hide the channel" : "Couldn't show the channel",
        description: /function .* does not exist|PGRST202|Only chats/i.test(`${e.message} ${e.code ?? ""}`) ? "This option needs the latest database update." : friendlyError(e),
      });
    push({ tone: "success", title: hidden ? `#${c.channel_name} hidden` : `#${c.channel_name} shown`, description: hidden ? "Find it under \"Hidden channels\" in this team." : undefined });
    void reload();
  }

  /** In my own list only: one channel, or a team with all its channels. */
  async function archive(channels: ChannelRow[], name: string, on: boolean, isTeam: boolean) {
    const { error: e } = await supabase.rpc("archive_conversations", { p_conversation_ids: channels.map((c) => c.conversation_id), p_archived: on });
    if (e) return push({ tone: "error", title: on ? `Couldn't archive ${name}` : `Couldn't unarchive ${name}`, description: friendlyError(e) });
    push({
      tone: "success",
      title: on ? `${name} archived` : `${name} is back in your list`,
      description: on ? (isTeam ? "Only in your list. Find it under Archived teams." : "Only in your list. Find it under Archived channels in this team.") : undefined,
      action: on ? { label: "Undo", onClick: () => void archive(channels, name, false, isTeam) } : undefined,
    });
    void reload();
  }

  function copyLink(c: ChannelRow) {
    void navigator.clipboard
      .writeText(`${window.location.origin}/teams/${c.team_id}/${c.channel_id}`)
      .then(() => push({ tone: "success", title: "Link copied", description: "Only people who can see this channel can open it." }))
      .catch(() => push({ tone: "error", title: "Couldn't copy the link" }));
  }

  async function openRename(c: ChannelRow) {
    const { data } = await supabase.from("channels").select("*").eq("id", c.channel_id).maybeSingle();
    if (data) setRenaming(data);
  }

  const channelMenu = (c: ChannelRow) => {
    const canManage = manageable.has(c.team_id);
    return [
      c.is_muted
        ? { label: "Turn on notifications", icon: <Bell className="h-4 w-4" aria-hidden="true" />, onSelect: () => void setPref(c, { p_is_muted: false }) }
        : { label: "Mute notifications", icon: <BellOff className="h-4 w-4" aria-hidden="true" />, onSelect: () => void setPref(c, { p_is_muted: true }) },
      c.is_pinned
        ? { label: "Unpin", icon: <PinOff className="h-4 w-4" aria-hidden="true" />, onSelect: () => void setPref(c, { p_is_pinned: false }) }
        : { label: "Pin", icon: <Pin className="h-4 w-4" aria-hidden="true" />, onSelect: () => void setPref(c, { p_is_pinned: true }) },
      ...(c.is_general
        ? []
        : [
            c.hidden
              ? { label: "Show", icon: <Eye className="h-4 w-4" aria-hidden="true" />, onSelect: () => void hide(c, false) }
              : { label: "Hide", icon: <EyeOff className="h-4 w-4" aria-hidden="true" />, onSelect: () => void hide(c, true) },
          ]),
      ...(canArchive
        ? [
            c.mine_archived
              ? { label: "Unarchive", icon: <ArchiveRestore className="h-4 w-4" aria-hidden="true" />, onSelect: () => void archive([c], `#${c.channel_name}`, false, false) }
              : { label: "Archive", icon: <Archive className="h-4 w-4" aria-hidden="true" />, onSelect: () => void archive([c], `#${c.channel_name}`, true, false) },
          ]
        : []),
      { type: "separator" as const },
      ...(canManage ? [{ label: "Manage channel", icon: <Settings className="h-4 w-4" aria-hidden="true" />, onSelect: () => router.push(`/teams/${c.team_id}`) }] : []),
      { label: "Get link to channel", icon: <Link2 className="h-4 w-4" aria-hidden="true" />, onSelect: () => copyLink(c) },
      ...(canManage ? [{ label: "Forms", icon: <ClipboardList className="h-4 w-4" aria-hidden="true" />, onSelect: () => setFormsFor(c) }] : []),
      ...(canManage ? [{ label: "Attendance", icon: <CalendarCheck className="h-4 w-4" aria-hidden="true" />, onSelect: () => setAttendanceFor(c) }] : []),
      ...(canManage ? [{ label: "Incoming webhooks", icon: <Plug className="h-4 w-4" aria-hidden="true" />, onSelect: () => setWebhooksFor(c) }] : []),
      ...(canManage && !c.is_general ? [{ label: "Rename channel", icon: <Pencil className="h-4 w-4" aria-hidden="true" />, onSelect: () => void openRename(c) }] : []),
    ];
  };
  const mayCreate = canCreateTeams(session);

  const teams = rows ? groupByTeam(rows) : [];
  type Team = (typeof teams)[number];
  // A team is in "Archived teams" when all its channels are archived; a new channel brings it back.
  const isPutAway = (t: Team) => t.channels.every((c) => c.mine_archived);
  const mine = teams.filter((t) => !isPutAway(t));
  const putAway = teams.filter(isPutAway);
  const showPutAway = archivedOpen || putAway.some((t) => pathname.startsWith(`/teams/${t.teamId}`));
  const putAwayUnread = putAway.some((t) => t.channels.some((c) => c.unread_count > 0 && !c.is_muted));

  const renderTeam = (team: Team) => {
    const isCollapsed = collapsed.has(team.teamId);
    const away = isPutAway(team);
    const outOfSight = team.channels.filter((c) => c.hidden || (c.mine_archived && !away));
    const outLabel = outOfSight.every((c) => c.hidden && !c.mine_archived) ? "Hidden channels" : outOfSight.every((c) => !c.hidden) ? "Archived channels" : "Hidden and archived channels";
    const teamUnread = team.channels.reduce((n, c) => n + c.unread_count, 0);
    return (
      <div key={team.teamId} className="px-2 pb-1">
        <div className="group/team flex items-center">
          <button
            type="button"
            onClick={() =>
              setCollapsed((s) => {
                const next = new Set(s);
                if (next.has(team.teamId)) next.delete(team.teamId);
                else next.add(team.teamId);
                return next;
              })
            }
            aria-expanded={!isCollapsed}
            aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${team.teamName}`}
            className="flex h-8 w-7 items-center justify-center rounded text-ink-400 hover:text-ink-700"
          >
            <ChevronDown className={clsx("h-4 w-4 transition-transform", isCollapsed && "-rotate-90")} aria-hidden="true" />
          </button>
          <Link
            href={`/teams/${team.teamId}`}
            className={clsx(
              "flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-semibold",
              pathname === `/teams/${team.teamId}` ? "bg-brand-50 text-brand-700" : "text-ink-800 hover:bg-canvas",
            )}
          >
            <span className="truncate">{team.teamName}</span>
            {team.archived ? <Archive className="h-3.5 w-3.5 shrink-0 text-ink-400" aria-label="Archived" /> : null}
            {isCollapsed && teamUnread > 0 ? <span className="ml-auto h-2 w-2 rounded-full bg-brand-500" aria-label="Unread" /> : null}
          </Link>
          {canArchive ? (
            <Menu
              label={`Options for team ${team.teamName}`}
              trigger={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
              triggerClassName="mr-1 flex h-7 w-7 items-center justify-center rounded-md text-ink-500 opacity-100 hover:bg-ink-100 focus-visible:opacity-100 aria-expanded:opacity-100 md:opacity-0 md:group-hover/team:opacity-100"
              items={[
                { label: "Team details", icon: <Users className="h-4 w-4" aria-hidden="true" />, onSelect: () => router.push(`/teams/${team.teamId}`) },
                away
                  ? { label: "Unarchive", icon: <ArchiveRestore className="h-4 w-4" aria-hidden="true" />, onSelect: () => void archive(team.channels, team.teamName, false, true) }
                  : { label: "Archive", icon: <Archive className="h-4 w-4" aria-hidden="true" />, onSelect: () => void archive(team.channels, team.teamName, true, true) },
              ]}
            />
          ) : null}
        </div>
        {!isCollapsed ? (
          <ul className="ml-7 mt-0.5 space-y-0.5">
            {[...team.channels]
              .filter((c) => !(c.hidden || (c.mine_archived && !away)) || showHidden.has(team.teamId) || pathname === `/teams/${c.team_id}/${c.channel_id}`)
              .sort((a, b) => Number(!!b.is_pinned) - Number(!!a.is_pinned))
              .map((c) => {
              const href = `/teams/${c.team_id}/${c.channel_id}`;
              const active = pathname === href;
              const unread = c.unread_count > 0;
              return (
                <li key={c.channel_id} className="group relative">
                  <Link
                    href={href}
                    prefetch={false}
                    {...openLink(href, c.conversation_id)}
                    aria-current={active ? "page" : undefined}
                    className={clsx(
                      "flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm",
                      active ? "bg-brand-50 font-medium text-brand-700" : unread ? "font-semibold text-ink-900 hover:bg-canvas" : "text-ink-600 hover:bg-canvas",
                      c.channel_archived && "opacity-60",
                    )}
                  >
                    {c.channel_visibility === "private" ? (
                      <Lock className="h-3.5 w-3.5 shrink-0" aria-label="Private channel" />
                    ) : (
                      <Hash className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{c.channel_name}</span>
                    {c.is_pinned ? <Pin className="h-3 w-3 shrink-0 text-ink-400" aria-label="Pinned" /> : null}
                    {c.is_muted ? <BellOff className="h-3 w-3 shrink-0 text-ink-400" aria-label="Muted" /> : null}
                    {c.hidden ? <EyeOff className="h-3 w-3 shrink-0 text-ink-400" aria-label="Hidden" /> : null}
{c.mine_archived && !away ? <Archive className="h-3 w-3 shrink-0 text-ink-400" aria-label="Archived" /> : null}
                    {unread && !c.is_muted ? <CountBadge count={c.unread_count} /> : null}
                    <span className="w-6 shrink-0" aria-hidden="true" />
                  </Link>
                  <div className="absolute right-1 top-1/2 -translate-y-1/2 opacity-100 md:opacity-0 md:focus-within:opacity-100 md:group-hover:opacity-100">
                    <Menu
                      label={`Options for ${c.channel_name}`}
                      trigger={<MoreHorizontal className="h-4 w-4" aria-hidden="true" />}
                      triggerClassName="flex h-7 w-7 items-center justify-center rounded-md text-ink-500 hover:bg-ink-100"
                      items={channelMenu(c)}
                    />
                  </div>
                </li>
              );
            })}
            {outOfSight.length ? (
              <li>
                <button
                  type="button"
                  onClick={() =>
                    setShowHidden((s) => {
                      const next = new Set(s);
                      if (next.has(team.teamId)) next.delete(team.teamId);
                      else next.add(team.teamId);
                      return next;
                    })
                  }
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-xs text-ink-500 hover:bg-canvas hover:text-ink-800"
                >
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  {showHidden.has(team.teamId) ? `Hide ${outLabel.toLowerCase()}` : `${outLabel} (${outOfSight.length})`}
                </button>
              </li>
            ) : null}
          </ul>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="flex items-center justify-between gap-2 px-4 pb-3 pt-4">
        <h1 className="hidden text-lg font-semibold text-ink-900 md:block">Teams</h1>
        <div className="flex gap-2 md:ml-auto">
          <Link
            href="/teams"
            className={clsx(
              "inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium",
              pathname === "/teams" ? "border-brand-200 bg-brand-50 text-brand-700" : "border-line text-ink-700 hover:bg-canvas",
            )}
          >
            <Compass className="h-4 w-4" aria-hidden="true" />
            Browse
          </Link>
          {mayCreate ? (
            <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Create
            </Button>
          ) : null}
        </div>
      </div>

      <nav aria-label="Your teams" className="scrollbar-thin min-h-0 flex-1 overflow-y-auto border-t border-line py-2">
        {error ? (
          <ErrorState message={error} onRetry={() => void reload()} />
        ) : rows === null ? (
          <SkeletonRows rows={5} />
        ) : teams.length === 0 ? (
          <EmptyState
            title="You're not in any teams yet"
            description="Browse public teams to join one, or ask a team owner to add you."
            action={
              <Link href="/teams" className="text-sm font-medium text-brand-700 hover:underline">
                Browse teams
              </Link>
            }
          />
        ) : (
          <>
            {mine.map(renderTeam)}
            {putAway.length ? (
              <div className="mt-1 border-t border-line px-2 pt-1">
                <button
                  type="button"
                  aria-expanded={showPutAway}
                  onClick={() => setArchivedOpen(!showPutAway)}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm font-medium text-ink-600 hover:bg-canvas"
                >
                  <Archive className="h-4 w-4 shrink-0 text-ink-500" aria-hidden="true" />
                  <span className="flex-1">Archived teams ({putAway.length})</span>
                  {!showPutAway && putAwayUnread ? <span className="h-2 w-2 rounded-full bg-brand-500" aria-label="Unread" /> : null}
                  <ChevronDown className={clsx("h-4 w-4 text-ink-400 transition-transform", !showPutAway && "-rotate-90")} aria-hidden="true" />
                </button>
              </div>
            ) : null}
            {showPutAway ? putAway.map(renderTeam) : null}
          </>
        )}
      </nav>
      {webhooksFor ? <WebhooksDialog open onClose={() => setWebhooksFor(null)} conversationId={webhooksFor.conversation_id} channelName={webhooksFor.channel_name} /> : null}
      {formsFor ? <ChannelFormsDialog open onClose={() => setFormsFor(null)} conversationId={formsFor.conversation_id} channelName={formsFor.channel_name} /> : null}
      {attendanceFor ? <AttendanceDialog open onClose={() => setAttendanceFor(null)} conversationId={attendanceFor.conversation_id} channelName={attendanceFor.channel_name} /> : null}
      <TeamDialog open={createOpen} onClose={() => setCreateOpen(false)} onSaved={() => void reload()} />
      {renaming ? (
        <ChannelDialog
          open
          onClose={() => setRenaming(null)}
          teamId={renaming.team_id}
          channel={renaming}
          onSaved={() => {
            setRenaming(null);
            void reload();
          }}
        />
      ) : null}
    </div>
  );
}
