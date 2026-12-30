"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import clsx from "clsx";
import { Archive, ArchiveRestore, Bell, BellOff, Briefcase, Building2, CalendarDays, ChevronRight, FolderOpen, Globe2, Hash, Lock, Mail, MapPin, Phone, Pin, PinOff, Search, Settings2, Star, StarOff, Users } from "lucide-react";
import { usePeopleById, type Person } from "@/components/providers/people-provider";
import { loadDirectory, type Directory } from "@/components/profile-card";
import { Avatar, usePresenceState } from "@/components/ui/avatar";
import { relativeTime } from "@/lib/format";
import { MemberRow } from "./members-panel";
import { SidePanel } from "./side-panel";
import type { ConversationMeta } from "./types";

type Props = {
  meta: ConversationMeta;
  people: Map<string, Person>;
  me: string;
  onOpen: (panel: "members" | "files" | "pinned" | "search") => void;
  onTogglePref: (kind: "pin" | "mute" | "favorite") => void;
  onToggleArchive: () => void;
  onClose: () => void;
};

const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" });

function Fact({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 shrink-0 text-ink-400">{icon}</span>
      <div className="min-w-0">
        <dt className="text-xs text-ink-500">{label}</dt>
        <dd className="break-words text-sm text-ink-900">{children}</dd>
      </div>
    </div>
  );
}

/** Everything about the open chat: who or what it is, my settings for it, and its people, files and pins. */
export function DetailsPanel({ meta, people, me, onOpen, onTogglePref, onToggleArchive, onClose }: Props) {
  const isDirect = meta.kind === "direct";
  const other = meta.otherUserId ? people.get(meta.otherUserId) : undefined;
  const presence = usePresenceState(other?.id, other?.availability);
  const creatorIds = useMemo(() => [meta.createdBy], [meta.createdBy]);
  const creator = usePeopleById(creatorIds).get(meta.createdBy ?? "");
  const [dir, setDir] = useState<Directory | null>(null);
  const otherId = isDirect ? other?.id : undefined;
  const otherName = other?.display_name;
  useEffect(() => {
    if (!otherId || !otherName) return;
    let live = true;
    void loadDirectory(otherId, otherName).then((d) => live && setDir(d));
    return () => {
      live = false;
    };
  }, [otherId, otherName]);

  const members = useMemo(() => [...meta.memberIds].sort((a, b) => (people.get(a)?.display_name ?? "").localeCompare(people.get(b)?.display_name ?? "")), [meta.memberIds, people]);
  const isPrivate = meta.channel?.visibility === "private";
  const about = isDirect
    ? [other?.title, dir?.department_name].filter(Boolean).join(" · ")
    : meta.kind === "group"
      ? `Group chat · ${members.length} members`
      : `${isPrivate ? "Private channel" : "Channel"} · ${members.length} ${members.length === 1 ? "member" : "members"}`;

  const icon = "h-4 w-4";
  const toggles = [
    { on: meta.isMuted, label: meta.isMuted ? "Unmute" : "Mute", icon: meta.isMuted ? <Bell className={icon} /> : <BellOff className={icon} />, act: () => onTogglePref("mute") },
    { on: meta.isPinned, label: meta.isPinned ? "Unpin" : "Pin", icon: meta.isPinned ? <PinOff className={icon} /> : <Pin className={icon} />, act: () => onTogglePref("pin") },
    { on: meta.isFavorite, label: meta.isFavorite ? "Unfavorite" : "Favorite", icon: meta.isFavorite ? <StarOff className={icon} /> : <Star className={icon} />, act: () => onTogglePref("favorite") },
    ...(meta.isArchived === undefined
      ? []
      : [{ on: meta.isArchived, label: meta.isArchived ? "Unarchive" : "Archive", icon: meta.isArchived ? <ArchiveRestore className={icon} /> : <Archive className={icon} />, act: onToggleArchive }]),
  ];
  const links = [
    { label: "Shared files", icon: <FolderOpen className={icon} />, open: "files" as const },
    { label: "Pinned messages", icon: <Pin className={icon} />, open: "pinned" as const },
    { label: "Search in this chat", icon: <Search className={icon} />, open: "search" as const },
  ];

  return (
    <SidePanel title="Details" onClose={onClose}>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col items-center gap-1 px-4 pb-4 pt-5 text-center">
          {isDirect && other ? (
            <Avatar name={other.display_name} path={other.avatar_path} userId={other.id} availability={other.availability} showPresence size="xl" />
          ) : (
            <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-50 text-brand-700">
              {meta.kind === "channel" ? isPrivate ? <Lock className="h-7 w-7" aria-hidden="true" /> : <Hash className="h-7 w-7" aria-hidden="true" /> : <Users className="h-7 w-7" aria-hidden="true" />}
            </span>
          )}
          <h3 className="mt-2 max-w-full break-words text-lg font-semibold text-ink-900">{meta.title}</h3>
          {about ? <p className="text-sm text-ink-600">{about}</p> : null}
          {isDirect && other ? (
            <p className="text-xs text-ink-500">
              {presence.label}
              {!presence.online && other.last_seen_at ? ` · last seen ${relativeTime(other.last_seen_at)}` : ""}
            </p>
          ) : null}
          {isDirect && other?.status_message ? <p className="mt-1 text-sm italic text-ink-600">&ldquo;{other.status_message}&rdquo;</p> : null}
        </div>

        <div className="flex justify-center gap-1 border-b border-line px-3 pb-4">
          {toggles.map((t) => (
            <button
              key={t.label}
              type="button"
              onClick={t.act}
              className={clsx("flex w-20 flex-col items-center gap-1 rounded-lg py-2 text-xs font-medium hover:bg-ink-100", t.on ? "text-brand-700" : "text-ink-700")}
            >
              <span aria-hidden="true">{t.icon}</span>
              {t.label}
            </button>
          ))}
        </div>

        <dl className="space-y-3 border-b border-line px-4 py-4">
          {meta.kind === "channel" ? (
            <>
              <Fact icon={<Hash className={icon} aria-hidden="true" />} label="About">
                {meta.channel?.description || <span className="text-ink-500">No description</span>}
              </Fact>
              {meta.team ? (
                <Fact icon={<Users className={icon} aria-hidden="true" />} label="Team">
                  <Link href={`/teams/${meta.team.id}`} className="font-medium text-brand-700 hover:underline">
                    {meta.team.name}
                  </Link>
                </Fact>
              ) : null}
              <Fact icon={isPrivate ? <Lock className={icon} aria-hidden="true" /> : <Globe2 className={icon} aria-hidden="true" />} label="Who can see it">
                {isPrivate ? "Only the people added to this channel" : "Everyone in the team"}
              </Fact>
            </>
          ) : null}
          {isDirect ? (
            <>
              {dir?.email ? (
                <Fact icon={<Mail className={icon} aria-hidden="true" />} label="Email">
                  <a href={`mailto:${dir.email}`} className="text-brand-700 hover:underline">
                    {dir.email}
                  </a>
                </Fact>
              ) : null}
              {dir?.phone ? (
                <Fact icon={<Phone className={icon} aria-hidden="true" />} label="Phone">
                  <a href={`tel:${dir.phone.replace(/[^\d+]/g, "")}`} className="text-brand-700 hover:underline">
                    {dir.phone}
                  </a>
                </Fact>
              ) : null}
              {dir?.department_name ? (
                <Fact icon={<Building2 className={icon} aria-hidden="true" />} label="Department">
                  {dir.department_name}
                </Fact>
              ) : null}
              {dir?.work_location ? (
                <Fact icon={<MapPin className={icon} aria-hidden="true" />} label="Location">
                  {dir.work_location}
                </Fact>
              ) : null}
              {dir?.role && dir.role !== "employee" ? (
                <Fact icon={<Briefcase className={icon} aria-hidden="true" />} label="Role">
                  <span className="capitalize">{dir.role}</span>
                </Fact>
              ) : null}
            </>
          ) : null}
          {meta.createdAt ? (
            <Fact icon={<CalendarDays className={icon} aria-hidden="true" />} label={isDirect ? "Chat started" : "Created"}>
              {longDate(meta.createdAt)}
              {!isDirect && creator ? ` by ${creator.display_name}` : ""}
            </Fact>
          ) : null}
        </dl>

        <ul className="border-b border-line py-2">
          {links.map((l) => (
            <li key={l.open}>
              <button type="button" onClick={() => onOpen(l.open)} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-ink-800 hover:bg-canvas">
                <span className="text-ink-500" aria-hidden="true">
                  {l.icon}
                </span>
                <span className="flex-1">{l.label}</span>
                <ChevronRight className="h-4 w-4 text-ink-400" aria-hidden="true" />
              </button>
            </li>
          ))}
          {meta.kind === "channel" && meta.team && meta.canManage ? (
            <li>
              <Link href={`/teams/${meta.team.id}`} className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-ink-800 hover:bg-canvas">
                <Settings2 className="h-4 w-4 text-ink-500" aria-hidden="true" />
                <span className="flex-1">Manage team and channels</span>
                <ChevronRight className="h-4 w-4 text-ink-400" aria-hidden="true" />
              </Link>
            </li>
          ) : null}
        </ul>

        {!isDirect ? (
          <section aria-label="Members" className="pb-4 pt-3">
            <div className="flex items-center justify-between px-4 pb-1">
              <h4 className="text-sm font-semibold text-ink-900">Members ({members.length})</h4>
              {meta.kind === "group" ? (
                <button type="button" onClick={() => onOpen("members")} className="text-sm font-medium text-brand-700 hover:underline">
                  Add or remove
                </button>
              ) : null}
            </div>
            <ul>
              {members.map((id) => (
                <MemberRow key={id} person={people.get(id)} me={me} />
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </SidePanel>
  );
}
