-- Team owner controls.
--
-- 1. A team's owners (its creator, and anyone they make an owner) can delete
--    the team, not only company admins.
-- 2. A team's main channel is named after the team instead of "General", and
--    follows the team when it is renamed.

-- 1. Delete -----------------------------------------------------------------
drop policy if exists "Admins delete teams" on public.teams;

create policy "Team owners and admins delete teams"
  on public.teams for delete to authenticated
  using (public.can_manage_team(id));

-- 2. Main channel named after the team ---------------------------------------
create or replace function public.after_team_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.created_by is not null then
    insert into public.team_members (team_id, user_id, role, added_by)
    values (new.id, new.created_by, 'owner', new.created_by)
    on conflict do nothing;
  end if;

  -- Channel names allow 50 characters; team names allow 80.
  insert into public.channels (team_id, name, description, visibility, is_general, created_by)
  values (new.id, left(btrim(new.name), 50), 'Team-wide announcements and discussion', 'standard', true, new.created_by);
  return null;
end;
$$;

create or replace function public.sync_main_channel_name()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.name is distinct from old.name then
    begin
      update public.channels
         set name = left(btrim(new.name), 50)
       where team_id = new.id and is_general;
    exception when unique_violation then
      -- Another channel in this team already uses that name: keep the old one.
      null;
    end;
  end if;
  return null;
end;
$$;

drop trigger if exists teams_after_rename on public.teams;
create trigger teams_after_rename
  after update of name on public.teams
  for each row execute function public.sync_main_channel_name();

-- Existing teams: rename their "General" channel, unless another channel in
-- the same team already has the team's name.
update public.channels c
   set name = left(btrim(t.name), 50)
  from public.teams t
 where c.team_id = t.id
   and c.is_general
   and c.name = 'General'
   and not exists (
     select 1 from public.channels o
      where o.team_id = t.id and o.id <> c.id and lower(o.name) = lower(left(btrim(t.name), 50))
   );
