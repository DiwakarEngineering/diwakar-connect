"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Archive, ArchiveRestore, ArrowLeft, BellOff, Eraser, FolderOpen, Hash, Lock, MoreVertical, Phone, Pin, PinOff, Search, Star, StarOff, UserPlus, Users, Video, Bell, Info, Pencil, Settings2 } from "lucide-react";
import type { Person } from "@/components/providers/people-provider";
import { Avatar, usePresenceState } from "@/components/ui/avatar";
import { Menu, type MenuItem } from "@/components/ui/menu";
import type { ConversationMeta } from "./types";

type Props = {
  meta: ConversationMeta;
  other: Person | undefined;
  backHref: string;
  activePanel: string | null;
  callsAvailable: boolean;
  activeCall: boolean;
  onTogglePanel: (panel: "details" | "members" | "search" | "files" | "pinned") => void;
  onTogglePin: () => void;
  onToggleFavorite: () => void;
  onAddPeople?: () => void;
  onToggleMute: () => void;
  onToggleArchive: () => void;
  onRename: () => void;
  onClearHistory: () => void;
};

export function ConversationHeader({
  meta,
  other,
  backHref,
  activePanel,
  callsAvailable,
  activeCall,
  onTogglePanel,
  onTogglePin,
  onToggleFavorite,
  onAddPeople,
  onToggleMute,
  onToggleArchive,
  onRename,
  onClearHistory,
}: Props) {
  const presence = usePresenceState(other?.id, other?.availability);
  const router = useRouter();

  let subtitle: string;
  if (meta.kind === "direct") {
    subtitle = other?.status_message ? `${presence.label} · ${other.status_message}` : presence.label;
  } else if (meta.kind === "group") {
    subtitle = `${meta.memberIds.length} members`;
  } else {
    subtitle = [meta.team?.name, meta.channel?.description].filter(Boolean).join(" · ");
  }

  const menu: MenuItem[] = [
    { label: "Details", icon: <Info className="h-4 w-4" />, onSelect: () => onTogglePanel("details") },
    meta.isFavorite
      ? { label: "Remove from favorites", icon: <StarOff className="h-4 w-4" />, onSelect: onToggleFavorite }
      : { label: "Add to favorites", icon: <Star className="h-4 w-4" />, onSelect: onToggleFavorite },
    meta.isPinned
      ? { label: "Unpin", icon: <PinOff className="h-4 w-4" />, onSelect: onTogglePin }
      : { label: "Pin to top", icon: <Pin className="h-4 w-4" />, onSelect: onTogglePin },
    meta.isMuted
      ? { label: "Unmute", icon: <Bell className="h-4 w-4" />, onSelect: onToggleMute }
      : { label: "Mute", icon: <BellOff className="h-4 w-4" />, onSelect: onToggleMute },
  ];
  if (meta.isArchived !== undefined)
    menu.push(
      meta.isArchived
        ? { label: "Unarchive", icon: <ArchiveRestore className="h-4 w-4" />, onSelect: onToggleArchive }
        : { label: "Archive", icon: <Archive className="h-4 w-4" />, onSelect: onToggleArchive },
    );
  if (onAddPeople) menu.push({ label: "Add people", icon: <UserPlus className="h-4 w-4" />, onSelect: onAddPeople });
  menu.push({ label: "Pinned messages", icon: <Pin className="h-4 w-4" />, onSelect: () => onTogglePanel("pinned") });
  menu.push({ label: "Shared files", icon: <FolderOpen className="h-4 w-4" />, onSelect: () => onTogglePanel("files") });
  if (meta.kind !== "direct") menu.push({ label: "Members", icon: <Users className="h-4 w-4" />, onSelect: () => onTogglePanel("members") });
  if (meta.kind === "group") menu.push({ label: "Rename group", icon: <Pencil className="h-4 w-4" />, onSelect: onRename });
  if (meta.kind === "channel" && meta.team && meta.canManage) {
    const teamId = meta.team.id;
    menu.push({ label: "Manage team & channels", icon: <Settings2 className="h-4 w-4" />, onSelect: () => router.push(`/teams/${teamId}`) });
  }
  menu.push({ label: "Clear chat history", icon: <Eraser className="h-4 w-4" />, onSelect: onClearHistory });

  // With a panel open there is less room: the name comes first, the other panels are in Details and the menu.
  const panelButton = (panel: "files" | "search" | "members") =>
    clsx(iconBtn, activePanel === panel ? "bg-brand-50 text-brand-700" : activePanel && "md:hidden 2xl:flex");
  const callHref = (media: "audio" | "video") => `/call/${meta.id}?media=${media}`;
  const callDisabled = !meta.canPost || !callsAvailable;
  const iconBtn = "flex h-9 w-9 items-center justify-center rounded-lg text-ink-600 hover:bg-ink-100 hover:text-ink-900";

  return (
    <header className="flex h-16 shrink-0 items-center gap-3 border-b border-line bg-white px-3 md:px-5">
      {backHref ? (
        <Link href={backHref} className={clsx(iconBtn, "md:hidden")} aria-label="Back">
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </Link>
      ) : null}
      <h1 className="min-w-0 flex-1">
        <button
          type="button"
          onClick={() => onTogglePanel("details")}
          aria-expanded={activePanel === "details"}
          title="Show details"
          className={clsx("-ml-1.5 flex max-w-full items-center gap-3 rounded-xl py-1 pl-1.5 pr-3 text-left hover:bg-canvas", activePanel === "details" && "bg-canvas")}
        >
          {meta.kind === "direct" && other ? (
            <Avatar name={other.display_name} path={other.avatar_path} userId={other.id} availability={other.availability} showPresence size="md" />
          ) : (
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-700">
              {meta.kind === "channel" ? (
                meta.channel?.visibility === "private" ? <Lock className="h-4 w-4" aria-hidden="true" /> : <Hash className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Users className="h-4 w-4" aria-hidden="true" />
              )}
            </span>
          )}
          <span className="block min-w-0">
            <span className="flex items-center gap-1.5 text-[15px] font-semibold text-ink-900">
              <span className="truncate">{meta.title}</span>
              {meta.isFavorite ? <Star className="h-3.5 w-3.5 shrink-0 fill-brand-500 text-brand-500" aria-label="Favorite" /> : null}
              {meta.isArchived ? <Archive className="h-3.5 w-3.5 shrink-0 text-ink-400" aria-label="Archived" /> : null}
            </span>
            {subtitle ? <span className="block truncate text-xs font-normal text-ink-500">{subtitle}</span> : null}
          </span>
        </button>
      </h1>

      <div className="flex items-center gap-0.5">
        {activeCall ? (
          <Link
            href={callHref("video")}
            className="mr-1 inline-flex h-9 items-center gap-1.5 rounded-lg bg-success-600 px-3 text-sm font-semibold text-white hover:bg-success-700"
          >
            <Video className="h-4 w-4" aria-hidden="true" />
            Join call
          </Link>
        ) : callDisabled ? (
          <>
            <span className={clsx(iconBtn, "cursor-not-allowed opacity-40")} title={callsAvailable ? "You can't call here" : "Calling isn't set up yet"}>
              <Phone className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only">Audio call unavailable</span>
            </span>
            <span className={clsx(iconBtn, "cursor-not-allowed opacity-40")} title={callsAvailable ? "You can't call here" : "Calling isn't set up yet"}>
              <Video className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only">Video call unavailable</span>
            </span>
          </>
        ) : (
          <>
            <Link href={callHref("audio")} className={iconBtn} aria-label="Start audio call">
              <Phone className="h-4 w-4" aria-hidden="true" />
            </Link>
            <Link href={callHref("video")} className={iconBtn} aria-label="Start video call">
              <Video className="h-4 w-4" aria-hidden="true" />
            </Link>
          </>
        )}
        {onAddPeople ? (
          <button type="button" onClick={onAddPeople} className={clsx(iconBtn, "max-sm:hidden", activePanel && "md:hidden 2xl:flex")} aria-label="Add people" title="Add people">
            <UserPlus className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => onTogglePanel("files")}
          className={clsx(panelButton("files"), "max-sm:hidden")}
          aria-label="Shared files"
          title="Shared files"
          aria-pressed={activePanel === "files"}
        >
          <FolderOpen className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => onTogglePanel("search")}
          className={panelButton("search")}
          aria-label="Search in conversation"
          aria-pressed={activePanel === "search"}
        >
          <Search className="h-4 w-4" aria-hidden="true" />
        </button>
        {meta.kind !== "direct" ? (
          <button
            type="button"
            onClick={() => onTogglePanel("members")}
            className={panelButton("members")}
            aria-label="Show members"
            aria-pressed={activePanel === "members"}
          >
            <Users className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
        <Menu label="Conversation options" items={menu} trigger={<MoreVertical className="h-4 w-4" aria-hidden="true" />} triggerClassName={iconBtn} />
      </div>
    </header>
  );
}
