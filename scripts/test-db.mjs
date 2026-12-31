// Applies supabase/migrations to an in-process Postgres (PGlite) with minimal
// stand-ins for Supabase's auth, storage and realtime schemas, then exercises
// the Row Level Security rules as different employees.
//
//   npm run test:db
//
// This never connects to a real Supabase project.

import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = join(root, "supabase", "migrations");

const SUPABASE_STUBS = readFileSync(join(root, "supabase", "demo", "stubs.sql"), "utf8");

let passed = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${error instanceof Error ? error.message : String(error)}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectError(promise, pattern) {
  try {
    await promise;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (pattern && !pattern.test(message)) {
      throw new Error(`Expected error matching ${pattern}, got: ${message}`);
    }
    return;
  }
  throw new Error(`Expected an error${pattern ? ` matching ${pattern}` : ""}, but the statement succeeded`);
}

const db = new PGlite();

/** Run statements as an API user (role authenticated + JWT sub). */
async function as(userId, fn, extra = {}) {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId ?? ""]);
    if (extra.topic) await tx.query("select set_config('realtime.topic', $1, true)", [extra.topic]);
    await tx.exec(`set local role ${extra.role ?? "authenticated"}`);
    return fn({
      q: async (sql, params) => (await tx.query(sql, params)).rows,
      one: async (sql, params) => (await tx.query(sql, params)).rows[0],
    });
  });
}

const service = (fn) => as(null, fn, { role: "service_role" });
const rows = async (sql, params) => (await db.query(sql, params)).rows;

// By default the person was invited by an admin (Supabase sets invited_at).
// { invited: false } models someone who signed up on their own.
async function createAuthUser(email, displayName, { invited = true } = {}) {
  const id = randomUUID();
  await db.query("insert into auth.users (id, email, raw_user_meta_data, invited_at) values ($1, $2, $3, $4)", [
    id,
    email,
    JSON.stringify({ display_name: displayName }),
    invited ? new Date().toISOString() : null,
  ]);
  return id;
}

async function main() {
  console.log("Applying Supabase stubs and migrations...");
  await db.exec(SUPABASE_STUBS);
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    try {
      await db.exec(readFileSync(join(migrationsDir, file), "utf8"));
      console.log(`  applied ${file}`);
    } catch (error) {
      console.error(`Migration ${file} failed: ${error.message}`);
      process.exit(1);
    }
  }

  // ----- People -----
  const owner = await createAuthUser("owner@diwakar.test", "Olivia Owner");
  const admin = await createAuthUser("admin@diwakar.test", "Arun Admin");
  const manager = await createAuthUser("manager@diwakar.test", "Meera Manager");
  const alice = await createAuthUser("alice@diwakar.test", "Alice Example");
  const bob = await createAuthUser("bob@diwakar.test", "Bob Example");
  const mallory = await createAuthUser("mallory@diwakar.test", "Mallory Outsider");
  const carl = await createAuthUser("carl@diwakar.test", "Carl Invited");
  const sue = await createAuthUser("sue@diwakar.test", "Sue Suspended");

  console.log("\nProvisioning and lifecycle");

  await check("new auth users get an invited profile, details, role and preferences", async () => {
    const [p] = await rows("select employment_status from public.profiles where id = $1", [alice]);
    assert(p.employment_status === "invited", `status was ${p.employment_status}`);
    const [d] = await rows("select email from public.profile_details where user_id = $1", [alice]);
    assert(d.email === "alice@diwakar.test", "email not copied");
    const [r] = await rows("select role from public.user_roles where user_id = $1", [alice]);
    assert(r.role === "employee", "default role should be employee");
  });

  await check("bootstrap_owner promotes the first owner and cannot run twice", async () => {
    await db.query("select public.bootstrap_owner('owner@diwakar.test')");
    const [r] = await rows("select role from public.user_roles where user_id = $1", [owner]);
    assert(r.role === "owner", "owner not set");
    await expectError(db.query("select public.bootstrap_owner('admin@diwakar.test')"), /owner already exists/);
  });

  await check("bootstrap_owner is not callable through the API", async () => {
    await expectError(as(alice, ({ q }) => q("select public.bootstrap_owner('alice@diwakar.test')")), /permission denied/);
  });

  // Server-side admin actions (service role) activate people and assign roles.
  await service(async ({ q }) => {
    await q(
      "update public.profiles set employment_status = 'active' where id = any($1::uuid[])",
      [[admin, manager, alice, bob, mallory, sue]],
    );
    await q("update public.user_roles set role = 'admin' where user_id = $1", [admin]);
    await q("update public.user_roles set role = 'manager' where user_id = $1", [manager]);
  });

  await check("invited person activates their own account", async () => {
    const r = await as(carl, ({ one }) => one("select public.activate_my_account() as s"));
    assert(r.s === "active", `got ${r.s}`);
  });

  await check("self-registered (never invited) person cannot activate themselves", async () => {
    const stranger = await createAuthUser("stranger@example.test", "Self Signup", { invited: false });
    const r = await as(stranger, ({ one }) => one("select public.activate_my_account() as s"));
    assert(r.s === "invited", `got ${r.s}`);
    const seen = await as(stranger, ({ q }) => q("select id from public.profiles"));
    assert(seen.length === 1, `stranger could see ${seen.length} profiles`);
  });

  await service(({ q }) => q("update public.profiles set employment_status = 'suspended' where id = $1", [sue]));

  await check("suspended person cannot re-activate themselves", async () => {
    const r = await as(sue, ({ one }) => one("select public.activate_my_account() as s"));
    assert(r.s === "suspended", `got ${r.s}`);
  });

  await check("suspended person sees only their own profile", async () => {
    const r = await as(sue, ({ q }) => q("select id from public.profiles"));
    assert(r.length === 1 && r[0].id === sue, `saw ${r.length} profiles`);
  });

  await check("anonymous role cannot read profiles", async () => {
    await expectError(as(null, ({ q }) => q("select * from public.profiles"), { role: "anon" }), /permission denied/);
  });

  await check("email domain allowlist blocks other domains in the database", async () => {
    await db.query("update public.organization_settings set allowed_email_domains = '{diwakar.test}'");
    await expectError(createAuthUser("stranger@gmail.com", "Stranger"), /not allowed/);
    await createAuthUser("dave@diwakar.test", "Dave Allowed");
    await db.query("update public.organization_settings set allowed_email_domains = '{}'");
  });

  console.log("\nProfiles and roles");

  await check("employees cannot change their own employment status", async () => {
    await expectError(
      as(alice, ({ q }) => q("update public.profiles set employment_status = 'deactivated' where id = $1", [alice])),
      /admin console/,
    );
  });

  await check("employees cannot change their own title", async () => {
    await expectError(
      as(alice, ({ q }) => q("update public.profiles set title = 'CEO' where id = $1", [alice])),
      /Only administrators/,
    );
  });

  await check("employees can update their own status message", async () => {
    await as(alice, ({ q }) =>
      q("update public.profiles set status_message = 'On site today', availability = 'busy' where id = $1", [alice]),
    );
    const [p] = await rows("select status_message from public.profiles where id = $1", [alice]);
    assert(p.status_message === "On site today", "not updated");
  });

  await check("employees cannot edit someone else's profile", async () => {
    const r = await as(mallory, ({ q }) =>
      q("update public.profiles set display_name = 'Hacked' where id = $1 returning id", [alice]),
    );
    assert(r.length === 0, "update should match no rows");
  });

  await check("admins can set another person's title but not their status message", async () => {
    await as(admin, ({ q }) => q("update public.profiles set title = 'Site Engineer' where id = $1", [alice]));
    await expectError(
      as(admin, ({ q }) => q("update public.profiles set status_message = 'x' where id = $1", [alice])),
      /Administrators can only edit/,
    );
  });

  await check("employees cannot write roles", async () => {
    const r = await as(alice, ({ q }) =>
      q("update public.user_roles set role = 'owner' where user_id = $1 returning user_id", [alice]),
    );
    assert(r.length === 0, "role update should be denied");
  });

  await check("contact details are private but the directory applies settings", async () => {
    await as(alice, ({ q }) => q("update public.profile_details set phone = '+91 98765 43210' where user_id = $1", [alice]));
    const direct = await as(bob, ({ q }) => q("select * from public.profile_details where user_id = $1", [alice]));
    assert(direct.length === 0, "bob should not read alice's details row");
    const [entry] = await as(bob, ({ q }) => q("select email, phone from public.search_directory('alice')"));
    assert(entry.email === "alice@diwakar.test", "email should be visible by default");
    assert(entry.phone === null, "phone should be hidden by default");
    const [adminView] = await as(admin, ({ q }) => q("select phone from public.search_directory('alice')"));
    assert(adminView.phone === "+91 98765 43210", "admin should see phone");
  });

  await check("directory hides suspended people from employees", async () => {
    const r = await as(bob, ({ q }) => q("select id from public.search_directory('sue')"));
    assert(r.length === 0, "sue should be hidden");
  });

  await check("admin_list_users requires admin", async () => {
    await expectError(as(alice, ({ q }) => q("select * from public.admin_list_users()")), /Administrator access/);
    const r = await as(admin, ({ q }) => q("select id, total_count from public.admin_list_users()"));
    assert(r.length >= 8, `admin saw ${r.length} users`);
  });

  console.log("\nDirect and group conversations");

  const dm = (await as(alice, ({ one }) => one("select public.get_or_create_direct_conversation($1) as id", [bob]))).id;

  await check("direct conversation is unique per pair", async () => {
    const again = await as(bob, ({ one }) => one("select public.get_or_create_direct_conversation($1) as id", [alice]));
    assert(again.id === dm, "a second DM was created");
  });

  await check("cannot start a chat with a suspended person", async () => {
    await expectError(
      as(alice, ({ q }) => q("select public.get_or_create_direct_conversation($1)", [sue])),
      /not available/,
    );
  });

  const msg1 = (
    await as(alice, ({ one }) =>
      one("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'Hello Bob') returning id", [
        dm,
        alice,
      ]),
    )
  ).id;

  await check("members read messages; outsiders do not", async () => {
    const forBob = await as(bob, ({ q }) => q("select id from public.messages where conversation_id = $1", [dm]));
    assert(forBob.length === 1, `bob saw ${forBob.length}`);
    const forMallory = await as(mallory, ({ q }) => q("select id from public.messages where conversation_id = $1", [dm]));
    assert(forMallory.length === 0, "mallory should see nothing");
  });

  await check("outsiders cannot post into a conversation", async () => {
    await expectError(
      as(mallory, ({ q }) =>
        q("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'hi')", [dm, mallory]),
      ),
      /row-level security/,
    );
  });

  await check("members cannot impersonate another sender", async () => {
    await expectError(
      as(bob, ({ q }) =>
        q("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'fake')", [dm, alice]),
      ),
      /row-level security/,
    );
  });

  await check("members cannot insert system messages", async () => {
    await expectError(
      as(bob, ({ q }) =>
        q("insert into public.messages (conversation_id, sender_id, kind, body) values ($1, $2, 'system', 'x')", [
          dm,
          bob,
        ]),
      ),
      /row-level security/,
    );
  });

  await check("unread counts reflect messages from others", async () => {
    const [c] = await as(bob, ({ q }) =>
      q("select unread_count, title from public.list_my_conversations() where conversation_id = $1", [dm]),
    );
    assert(c.unread_count === 1, `unread was ${c.unread_count}`);
    assert(c.title === "Alice Example", `title was ${c.title}`);
    await as(bob, ({ q }) => q("select public.mark_conversation_read($1)", [dm]));
    const [after] = await as(bob, ({ q }) =>
      q("select unread_count from public.list_my_conversations() where conversation_id = $1", [dm]),
    );
    assert(after.unread_count === 0, "still unread after marking read");
  });

  await check("read receipts show other members' read markers only to members", async () => {
    const forAlice = await as(alice, ({ q }) => q("select user_id from public.get_read_receipts($1)", [dm]));
    assert(forAlice.length === 1 && forAlice[0].user_id === bob, `got ${JSON.stringify(forAlice)}`);
    const forMallory = await as(mallory, ({ q }) => q("select user_id from public.get_read_receipts($1)", [dm]));
    assert(forMallory.length === 0, "outsider sees receipts");
  });

  await check("mentions and replies create notifications", async () => {
    await as(bob, ({ q }) =>
      q(
        "insert into public.messages (conversation_id, sender_id, body, mentions, reply_to_id) values ($1, $2, '@Alice Example sure', $3, $4)",
        [dm, bob, [alice], msg1],
      ),
    );
    const n = await as(alice, ({ q }) => q("select kind, title from public.notifications"));
    assert(n.length === 1 && n[0].kind === "mention", `got ${JSON.stringify(n)}`);
    const peek = await as(mallory, ({ q }) => q("select * from public.notifications"));
    assert(peek.length === 0, "mallory sees others' notifications");
  });

  await check("mentioning an outsider does not notify them", async () => {
    await as(alice, ({ q }) =>
      q("insert into public.messages (conversation_id, sender_id, body, mentions) values ($1, $2, 'cc', $3)", [
        dm,
        alice,
        [mallory],
      ]),
    );
    const n = await as(mallory, ({ q }) => q("select * from public.notifications"));
    assert(n.length === 0, "outsider was notified");
  });

  await check("replies must stay in the same conversation", async () => {
    const other = (await as(alice, ({ one }) => one("select public.get_or_create_direct_conversation($1) as id", [mallory]))).id;
    await expectError(
      as(alice, ({ q }) =>
        q("insert into public.messages (conversation_id, sender_id, body, reply_to_id) values ($1, $2, 'x', $3)", [
          other,
          alice,
          msg1,
        ]),
      ),
      /same conversation/,
    );
  });

  await check("senders edit their own messages and edited_at is set", async () => {
    await as(alice, ({ q }) => q("update public.messages set body = 'Hello Bob!' where id = $1", [msg1]));
    const [m] = await rows("select body, edited_at from public.messages where id = $1", [msg1]);
    assert(m.body === "Hello Bob!" && m.edited_at !== null, "edit not applied");
  });

  await check("members cannot edit other people's messages", async () => {
    const r = await as(bob, ({ q }) => q("update public.messages set body = 'changed' where id = $1 returning id", [msg1]));
    assert(r.length === 0, "bob edited alice's message");
  });

  await check("edit window is enforced", async () => {
    await db.query("update public.organization_settings set message_edit_window_minutes = 5");
    await db.query("update public.messages set created_at = now() - interval '1 hour' where id = $1", [msg1]);
    await expectError(
      as(alice, ({ q }) => q("update public.messages set body = 'late edit' where id = $1", [msg1])),
      /only be edited for 5 minutes/,
    );
    await db.query("update public.organization_settings set message_edit_window_minutes = null");
  });

  await check("reactions: members react, outsiders cannot", async () => {
    await as(bob, ({ q }) => q("insert into public.message_reactions (message_id, user_id, emoji) values ($1, $2, 'ðŸ‘')", [msg1, bob]));
    await expectError(
      as(mallory, ({ q }) =>
        q("insert into public.message_reactions (message_id, user_id, emoji) values ($1, $2, 'ðŸ‘Ž')", [msg1, mallory]),
      ),
      /row-level security/,
    );
  });

  await check("admins moderate (soft-delete) and it is audited", async () => {
    // The admin must be able to see the conversation to moderate it.
    const group = (
      await as(alice, ({ one }) => one("select public.create_group_conversation($1, 'Site crew') as id", [[bob, admin]]))
    ).id;
    const m = await as(bob, ({ one }) =>
      one("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'oops') returning id", [group, bob]),
    );
    await as(admin, ({ q }) => q("update public.messages set deleted_at = now() where id = $1", [m.id]));
    const [after] = await rows("select body, deleted_by from public.messages where id = $1", [m.id]);
    assert(after.body === "" && after.deleted_by === admin, "not soft-deleted");
    const audit = await rows("select * from public.audit_logs where action = 'message.moderated_delete'");
    assert(audit.length === 1, "moderation not audited");
  });

  await check("group membership changes go through RPCs", async () => {
    const group = (
      await as(alice, ({ one }) => one("select public.create_group_conversation($1) as id", [[bob]]))
    ).id;
    await expectError(
      as(mallory, ({ q }) => q("select public.add_conversation_members($1, $2)", [group, [mallory]])),
      /group chats you belong to/,
    );
    await expectError(
      as(mallory, ({ q }) =>
        q("insert into public.conversation_members (conversation_id, user_id) values ($1, $2)", [group, mallory]),
      ),
      /row-level security/,
    );
    const added = await as(bob, ({ one }) => one("select public.add_conversation_members($1, $2) as n", [group, [carl]]));
    assert(added.n === 1, "bob could not add carl");
    await expectError(
      as(bob, ({ q }) => q("select public.remove_conversation_member($1, $2)", [group, alice])),
      /Only the group owner/,
    );
    await as(alice, ({ q }) => q("select public.remove_conversation_member($1, $2)", [group, carl]));
    const carlSees = await as(carl, ({ q }) => q("select id from public.messages where conversation_id = $1", [group]));
    assert(carlSees.length === 0, "removed member still reads messages");
  });

  console.log("\nTeams and channels");

  await check("employees cannot create teams under the default policy", async () => {
    await expectError(
      as(alice, ({ q }) => q("insert into public.teams (name, created_by) values ('Rogue', $1)", [alice])),
      /row-level security/,
    );
  });

  // The app generates ids client-side and inserts without RETURNING.
  const team = randomUUID();
  await as(manager, ({ q }) =>
    q("insert into public.teams (id, name, description, created_by) values ($1, 'O&M Rajasthan', 'Plant ops', $2)", [
      team,
      manager,
    ]),
  );

  await check("new team gets its creator as owner and a main channel", async () => {
    const m = await rows("select role from public.team_members where team_id = $1 and user_id = $2", [team, manager]);
    assert(m[0]?.role === "owner", "creator is not owner");
    const ch = await rows("select name, is_general from public.channels where team_id = $1", [team]);
    assert(ch.length === 1 && ch[0].is_general, "no General channel");
  });

  const general = (await rows("select c.id from public.conversations c join public.channels ch on ch.id = c.channel_id where ch.team_id = $1", [team]))[0].id;

  await check("anyone can join a public team and then read its channels", async () => {
    await as(alice, ({ q }) => q("insert into public.team_members (team_id, user_id) values ($1, $2)", [team, alice]));
    await as(manager, ({ q }) =>
      q("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'Welcome')", [general, manager]),
    );
    const r = await as(alice, ({ q }) => q("select body from public.messages where conversation_id = $1", [general]));
    assert(r.some((x) => x.body === "Welcome"), "alice cannot read General");
    const out = await as(mallory, ({ q }) => q("select body from public.messages where conversation_id = $1", [general]));
    assert(out.length === 0, "non-member read channel");
  });

  await check("self-join cannot grant ownership", async () => {
    await expectError(
      as(bob, ({ q }) =>
        q("insert into public.team_members (team_id, user_id, role) values ($1, $2, 'owner')", [team, bob]),
      ),
      /row-level security/,
    );
  });

  await check("members cannot add other people; owners can, with a notification", async () => {
    await expectError(
      as(alice, ({ q }) => q("insert into public.team_members (team_id, user_id) values ($1, $2)", [team, mallory])),
      /row-level security/,
    );
    await as(manager, ({ q }) => q("insert into public.team_members (team_id, user_id) values ($1, $2)", [team, bob]));
    const n = await as(bob, ({ q }) => q("select kind from public.notifications where kind = 'team_invite'"));
    assert(n.length === 1, "no team invite notification");
  });

  await check("private channels are limited to their members", async () => {
    const ch = await as(manager, ({ one }) =>
      one("insert into public.channels (team_id, name, visibility) values ($1, 'Leads', 'private') returning id", [team]),
    );
    const conv = (await rows("select id from public.conversations where channel_id = $1", [ch.id]))[0].id;
    await as(manager, ({ q }) =>
      q("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'leads only')", [conv, manager]),
    );
    const aliceSees = await as(alice, ({ q }) => q("select id from public.channels where id = $1", [ch.id]));
    assert(aliceSees.length === 0, "alice sees the private channel");
    await as(manager, ({ q }) => q("insert into public.channel_members (channel_id, user_id) values ($1, $2)", [ch.id, alice]));
    const now = await as(alice, ({ q }) => q("select body from public.messages where conversation_id = $1", [conv]));
    assert(now.length === 1, "alice still cannot read after being added");
    await expectError(
      as(manager, ({ q }) => q("insert into public.channel_members (channel_id, user_id) values ($1, $2)", [ch.id, mallory])),
      /Add the person to the team/,
    );
  });

  await check("members cannot create channels or post General copies", async () => {
    await expectError(
      as(alice, ({ q }) => q("insert into public.channels (team_id, name) values ($1, 'random')", [team])),
      /row-level security/,
    );
  });

  await check("the last team owner cannot leave", async () => {
    await expectError(
      as(manager, ({ q }) => q("delete from public.team_members where team_id = $1 and user_id = $2", [team, manager])),
      /at least one owner/,
    );
  });

  await check("archived teams are read-only", async () => {
    await as(manager, ({ q }) => q("update public.teams set archived_at = now() where id = $1", [team]));
    await expectError(
      as(alice, ({ q }) =>
        q("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'late')", [general, alice]),
      ),
      /row-level security/,
    );
    await as(manager, ({ q }) => q("update public.teams set archived_at = null where id = $1", [team]));
  });

  await check("list_my_channels returns the team's channels for members", async () => {
    const r = await as(alice, ({ q }) => q("select channel_name from public.list_my_channels()"));
    assert(r.length === 2, `got ${r.length}`);
    const m = await as(mallory, ({ q }) => q("select channel_name from public.list_my_channels()"));
    assert(m.length === 0, "mallory sees channels");
  });

  await check("incoming webhooks: owners create them, the secret is checked, members see the card", async () => {
    await expectError(as(alice, ({ q }) => q("select * from public.create_incoming_webhook($1, 'Suite')", [general])), /Only team owners/);
    const hook = await as(manager, ({ one }) => one("select webhook_id, secret from public.create_incoming_webhook($1, 'Diwakar Suite')", [general]));
    assert(hook.secret.length >= 48, "secret too short");
    const stored = await rows("select secret_hash from public.incoming_webhooks where id = $1", [hook.webhook_id]);
    assert(stored[0].secret_hash !== hook.secret, "secret stored in plain text");
    // Nobody reads the table directly; members can't call the poster.
    const direct = await as(manager, ({ q }) => q("select * from public.incoming_webhooks"));
    assert(direct.length === 0, "webhook rows readable directly");
    await expectError(as(manager, ({ q }) => q("select public.post_incoming_webhook($1, $2, 'hi')", [hook.webhook_id, hook.secret])), /permission denied/);
    await expectError(service(({ q }) => q("select public.post_incoming_webhook($1, 'wrong', 'hi')", [hook.webhook_id])), /wrong secret/);
    await expectError(service(({ q }) => q("select public.post_incoming_webhook($1, $2, '', '{\"type\":\"chart\"}'::jsonb)", [hook.webhook_id, hook.secret])), /must be "table"/);
    const card = { type: "table", title: "O&M Team Performance", subtitle: "03 Dec 2026", columns: [{ header: "Technician" }, { header: "Total /100", align: "right" }], rows: [["Test Ravi", "82"]] };
    const msgId = (await service(({ one }) => one("select public.post_incoming_webhook($1, $2, '', $3::jsonb) as id", [hook.webhook_id, hook.secret, JSON.stringify(card)]))).id;
    const msg = await as(alice, ({ one }) => one("select sender_id, body from public.messages where id = $1", [msgId]));
    assert(msg.sender_id === null && msg.body === "O&M Team Performance · 03 Dec 2026", `message wrong: ${JSON.stringify(msg)}`);
    const seen = await as(alice, ({ q }) => q("select source, payload from public.message_cards where message_id = $1", [msgId]));
    assert(seen.length === 1 && seen[0].source === "Diwakar Suite" && seen[0].payload.rows[0][0] === "Test Ravi", "member can't read the card");
    const out = await as(mallory, ({ q }) => q("select * from public.message_cards where message_id = $1", [msgId]));
    assert(out.length === 0, "outsider read the card");
    const list = await as(manager, ({ q }) => q("select name, post_count from public.list_incoming_webhooks($1)", [general]));
    assert(list.length === 1 && list[0].post_count === 1, "list wrong");
    await expectError(as(alice, ({ q }) => q("select * from public.list_incoming_webhooks($1)", [general])), /Only team owners/);
    // App posts: a member can't delete them (directly or via the RPC); the team owner can.
    await expectError(as(alice, ({ q }) => q("select public.delete_app_message($1)", [msgId])), /Only team owners/);
    await as(alice, ({ q }) => q("update public.messages set deleted_at = now() where id = $1", [msgId])).catch(() => null);
    const still = await rows("select deleted_at from public.messages where id = $1", [msgId]);
    assert(still[0].deleted_at === null, "member deleted an app post");
    const own = await as(alice, ({ one }) => one("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'mine') returning id", [general, alice]));
    await expectError(as(manager, ({ q }) => q("select public.delete_app_message($1)", [own.id])), /Only posts made by other apps/);
    await as(manager, ({ q }) => q("select public.delete_app_message($1)", [msgId]));
    const gone = await rows("select deleted_at, deleted_by, body from public.messages where id = $1", [msgId]);
    assert(gone[0].deleted_at !== null && gone[0].deleted_by === manager && gone[0].body === "", "owner couldn't delete the app post");
    const cardLeft = await rows("select 1 from public.message_cards where message_id = $1", [msgId]);
    assert(cardLeft.length === 0, "card kept after delete");
    // Revoked: posting stops.
    await as(manager, ({ q }) => q("select public.revoke_incoming_webhook($1)", [hook.webhook_id]));
    await expectError(service(({ q }) => q("select public.post_incoming_webhook($1, $2, 'hi')", [hook.webhook_id, hook.secret])), /wrong secret/);
  });

  await check("incoming webhooks: a card with a key is updated in place, a deleted one is posted again", async () => {
    const hook = await as(manager, ({ one }) => one("select webhook_id, secret from public.create_incoming_webhook($1, 'Daily report')", [general]));
    const card = (pending) => ({ type: "table", title: "Daily generation", subtitle: "09 Dec 2026", columns: [{ header: "Site" }, { header: "kWh" }], rows: [["Bassi", pending ? "Pending" : "15680"]] });
    const post = (c, key) =>
      service(({ one }) => one("select public.post_incoming_webhook($1, $2, '', $3::jsonb, $4) as id", [hook.webhook_id, hook.secret, JSON.stringify(c), key])).then((r) => r.id);
    const first = await post(card(true), "daily-2026-12-09");
    const second = await post(card(false), "daily-2026-12-09");
    assert(first === second, "same key posted a second message");
    const seen = await as(alice, ({ one }) => one("select payload from public.message_cards where message_id = $1", [first]));
    assert(seen.payload.rows[0][1] === "15680", "card not updated");
    const msg = await rows("select edited_at from public.messages where id = $1", [first]);
    assert(msg[0].edited_at !== null, "update not marked as edited");
    const other = await post(card(true), "daily-2026-12-10");
    assert(other !== first, "a different key updated the old card");
    await expectError(service(({ q }) => q("select public.post_incoming_webhook($1, $2, 'hi', null, 'k1')", [hook.webhook_id, hook.secret])), /only used with a card/);
    await expectError(post(card(true), "bad key!"), /key: use up to 120/);
    await as(manager, ({ q }) => q("select public.delete_app_message($1)", [first]));
    const again = await post(card(false), "daily-2026-12-09");
    assert(again !== first, "a deleted post was updated instead of posting again");
    await as(manager, ({ q }) => q("select public.revoke_incoming_webhook($1)", [hook.webhook_id]));
  });

  await check("incoming webhooks: a file is posted once per key, members can open it", async () => {
    const hook = await as(manager, ({ one }) => one("select webhook_id, secret from public.create_incoming_webhook($1, 'Google Drive')", [general]));
    const target = (key, secret = hook.secret) => service(({ one }) => one("select * from public.webhook_file_target($1, $2, $3)", [hook.webhook_id, secret, key]));
    const post = (key, path, size = 54000) =>
      service(({ one }) => one("select * from public.post_webhook_file($1, $2, $3, 'Sites Daily Performance Report', $4, 'Solar-Performance-Dec-30-26.pdf', 'application/pdf', $5)", [hook.webhook_id, hook.secret, key, path, size]));
    await expectError(target("f1", "wrong"), /wrong secret/);
    await expectError(as(manager, ({ q }) => q("select * from public.webhook_file_target($1, $2, 'f1')", [hook.webhook_id, hook.secret])), /permission denied/);
    await expectError(as(manager, ({ q }) => q("select * from public.post_webhook_file($1, $2, 'f1', 'x', 'p', 'n', 'application/pdf', 1)", [hook.webhook_id, hook.secret])), /permission denied/);
    const t = await target("f1");
    assert(t.conversation_id === general && t.already_posted === false, JSON.stringify(t));
    await expectError(post("f1", `${dm}/app/a.pdf`), /path does not match/);
    await expectError(post("f1", `${general}/app/a.pdf`, 40 * 1024 * 1024), /smaller than/);
    assert((await target("f1")).already_posted === false, "a failed post used up the key");
    const first = await post("f1", `${general}/app/a.pdf`);
    assert(first.posted === true, JSON.stringify(first));
    const file = await as(alice, ({ q }) => q("select file_name, uploader_id from public.attachments where message_id = $1", [first.message_id]));
    assert(file.length === 1 && file[0].uploader_id === null, JSON.stringify(file));
    assert((await as(mallory, ({ q }) => q("select 1 from public.attachments where message_id = $1", [first.message_id]))).length === 0, "outsider sees the file");
    const again = await post("f1", `${general}/app/b.pdf`);
    assert(again.posted === false && again.message_id === first.message_id, JSON.stringify(again));
    await as(manager, ({ q }) => q("select public.delete_app_message($1)", [first.message_id]));
    assert((await target("f1")).already_posted === true, "a deleted report would be posted again");
    await expectError(as(manager, ({ q }) => q("select 1 from public.webhook_files")), /permission denied/);
    // A member's own path rule is as before.
    const own = await as(alice, ({ one }) => one("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'mine') returning id", [general, alice]));
    await expectError(as(alice, ({ q }) => q("insert into public.attachments (message_id, conversation_id, uploader_id, object_path, file_name, mime_type, size_bytes) values ($1, $2, $3, $4, 'x.pdf', 'application/pdf', 10)", [own.id, general, alice, `${general}/app/x.pdf`])), /path does not match/);
    await as(manager, ({ q }) => q("select public.revoke_incoming_webhook($1)", [hook.webhook_id]));
    await expectError(target("f2"), /wrong secret/);
  });

  await check("channel forms: owners add them, members open them, the reply is posted as the member", async () => {
    const url = "https://suite.diwakarsolar.test/api/connect/forms/daily-generation";
    await expectError(as(alice, ({ q }) => q("select * from public.create_app_form($1, 'Daily generation', null, $2)", [general, url])), /Only team owners/);
    await expectError(as(manager, ({ q }) => q("select * from public.create_app_form($1, 'Daily generation', null, 'http://suite.test/form')", [general])), /must start with https/);
    const form = await as(manager, ({ one }) => one("select form_id, secret from public.create_app_form($1, 'Daily generation', 'One entry per site per day', $2)", [general, url]));
    assert(form.secret.length >= 48, "secret too short");
    // Nobody reads the table directly.
    const direct = await as(manager, ({ q }) => q("select * from public.app_forms"));
    assert(direct.length === 0, "form rows readable directly");
    // Members see the form but not its address; owners see the address.
    const forMember = await as(alice, ({ q }) => q("select name, description, endpoint_url from public.list_app_forms($1)", [general]));
    assert(forMember.length === 1 && forMember[0].endpoint_url === null && forMember[0].description === "One entry per site per day", `member list wrong: ${JSON.stringify(forMember)}`);
    const forOwner = await as(manager, ({ q }) => q("select endpoint_url from public.list_app_forms($1)", [general]));
    assert(forOwner[0].endpoint_url === url, "owner can't see the address");
    await expectError(as(mallory, ({ q }) => q("select * from public.list_app_forms($1)", [general])), /not found/);
    // Only the server (service key) gets the secret, and only for a member.
    await expectError(as(alice, ({ q }) => q("select * from public.app_form_target($1, $2)", [form.form_id, alice])), /permission denied/);
    await expectError(service(({ q }) => q("select * from public.app_form_target($1, $2)", [form.form_id, mallory])), /Form not found/);
    const target = await service(({ one }) => one("select * from public.app_form_target($1, $2)", [form.form_id, alice]));
    assert(target.signing_secret === form.secret && target.endpoint_url === url && target.channel_name && target.team_name === "O&M Rajasthan", `target wrong: ${JSON.stringify(target)}`);
    // The reply is posted as Alice, with the card; only channel members are mentioned.
    await expectError(as(alice, ({ q }) => q("select public.post_app_form_submission($1, $2, 'x')", [form.form_id, alice])), /permission denied/);
    await expectError(service(({ q }) => q("select public.post_app_form_submission($1, $2, 'x')", [form.form_id, mallory])), /Form not found/);
    const card = { type: "table", title: "Bassi · 09 Dec 2026", columns: [{ header: "Inverter" }, { header: "Status" }], rows: [["INV-01", "OK"], ["INV-02", "Need to Check"]], tones: { OK: "good", "Need to Check": "bad" } };
    const msgId = (
      await service(({ one }) =>
        one("select public.post_app_form_submission($1, $2, 'Bassi: 15,680 kWh, 1 inverter to check', $3::jsonb, $4) as id", [
          form.form_id,
          alice,
          JSON.stringify(card),
          ["MANAGER@diwakar.test", "mallory@diwakar.test", "alice@diwakar.test"],
        ]),
      )
    ).id;
    const msg = await as(manager, ({ one }) => one("select sender_id, body, mentions from public.messages where id = $1", [msgId]));
    assert(msg.sender_id === alice && msg.body.startsWith("Bassi:"), `message wrong: ${JSON.stringify(msg)}`);
    assert(msg.mentions.length === 1 && msg.mentions[0] === manager, `mentions wrong: ${JSON.stringify(msg.mentions)}`);
    const note = await rows("select title from public.notifications where user_id = $1 and message_id = $2", [manager, msgId]);
    assert(note.length === 1 && note[0].title.startsWith("Alice Example mentioned you"), "mentioned person not notified");
    const seen = await as(manager, ({ one }) => one("select source, payload from public.message_cards where message_id = $1", [msgId]));
    assert(seen.source === "Daily generation" && seen.payload.rows.length === 2, "card not attached");
    // No text and no card: a plain note is posted. A bad card is refused.
    const plain = (await service(({ one }) => one("select public.post_app_form_submission($1, $2, '') as id", [form.form_id, alice]))).id;
    const plainMsg = await rows("select body from public.messages where id = $1", [plain]);
    assert(plainMsg[0].body === "Filled the Daily generation form", `default text was ${plainMsg[0].body}`);
    await expectError(service(({ q }) => q("select public.post_app_form_submission($1, $2, 'x', '{\"type\":\"chart\"}'::jsonb)", [form.form_id, alice])), /must be "table"/);
    const counted = await as(manager, ({ one }) => one("select submit_count from public.list_app_forms($1)", [general]));
    assert(counted.submit_count === 2, `submit_count was ${counted.submit_count}`);
    // Turned off: it disappears for members and the server can't use it.
    await expectError(as(alice, ({ q }) => q("select public.revoke_app_form($1)", [form.form_id])), /Form not found/);
    await as(manager, ({ q }) => q("select public.revoke_app_form($1)", [form.form_id]));
    const after = await as(alice, ({ q }) => q("select * from public.list_app_forms($1)", [general]));
    assert(after.length === 0, "revoked form still listed");
    await expectError(service(({ q }) => q("select * from public.app_form_target($1, $2)", [form.form_id, alice])), /Form not found/);
  });

  await check("channel forms: an entry is corrected in Connect by its sender or a team owner, in place", async () => {
    const url = "https://suite.diwakarsolar.test/api/connect/forms/daily-generation";
    const form = await as(manager, ({ one }) => one("select form_id from public.create_app_form($1, 'Daily generation', null, $2)", [general, url]));
    await rows("insert into public.team_members (team_id, user_id) values ($1, $2) on conflict do nothing", [team, bob]);
    const card = (kwh, status) => JSON.stringify({ type: "table", title: "Bassi · 09 Dec 2026", columns: [{ header: "Inverter" }, { header: "kWh" }, { header: "Status" }], rows: [["INV-04", kwh, status]] });
    const answers = (kwh) => JSON.stringify({ date: "2026-12-09", site: "bassi", inv_04: kwh });
    const msgId = (
      await service(({ one }) =>
        one("select public.post_app_form_submission($1, $2, 'Bassi: INV-04 needs checking', $3::jsonb, '{}', $4::jsonb) as id", [form.form_id, alice, card("1067", "Need to Check"), answers(1067)]),
      )
    ).id;
    // Nobody reads the answers directly; the sender and the team owner can, other members and outsiders can't.
    const direct = await as(alice, ({ q }) => q("select * from public.app_form_entries")).catch(() => []);
    assert(direct.length === 0, "entries readable directly");
    const mine = await as(alice, ({ one }) => one("select answers, submitted_by from public.get_app_form_entry($1)", [msgId]));
    assert(mine.answers.inv_04 === 1067 && mine.submitted_by === alice, `entry wrong: ${JSON.stringify(mine)}`);
    const ownerSees = await as(manager, ({ q }) => q("select message_id from public.list_app_form_entries($1)", [general]));
    assert(ownerSees.some((e) => e.message_id === msgId), "team owner can't see the entry to edit");
    const bobSees = await as(bob, ({ q }) => q("select message_id from public.list_app_form_entries($1)", [general]));
    assert(!bobSees.some((e) => e.message_id === msgId), "another member can edit someone else's entry");
    await expectError(as(bob, ({ q }) => q("select * from public.get_app_form_entry($1)", [msgId])), /can't change it/);
    await expectError(as(mallory, ({ q }) => q("select * from public.list_app_form_entries($1)", [general])), /not found/);
    // Only the server corrects entries, and only for people allowed to.
    await expectError(as(alice, ({ q }) => q("select public.update_app_form_submission($1, $2, 'x')", [msgId, alice])), /permission denied/);
    await expectError(service(({ q }) => q("select public.update_app_form_submission($1, $2, 'x')", [msgId, bob])), /can't change it/);
    // The team owner (e.g. the O&M head) fixes INV-04: same post, new card, marked edited, history kept.
    const same = (
      await service(({ one }) =>
        one("select public.update_app_form_submission($1, $2, 'Bassi: all inverters OK', $3::jsonb, $4, $5::jsonb) as id", [msgId, manager, card("1367", "OK"), ["bob@diwakar.test"], answers(1367)]),
      )
    ).id;
    assert(same === msgId, "correction posted a new message");
    const msg = await as(bob, ({ one }) => one("select sender_id, body, edited_at, mentions from public.messages where id = $1", [msgId]));
    assert(msg.sender_id === alice && msg.body === "Bassi: all inverters OK" && msg.edited_at !== null, `post not updated: ${JSON.stringify(msg)}`);
    assert(msg.mentions.length === 1 && msg.mentions[0] === bob, "new mention missing");
    const told = await rows("select actor_id from public.notifications where user_id = $1 and message_id = $2", [bob, msgId]);
    assert(told.length === 1 && told[0].actor_id === manager, "newly mentioned person not notified");
    const seen = await as(bob, ({ one }) => one("select payload from public.message_cards where message_id = $1", [msgId]));
    assert(seen.payload.rows[0][1] === "1367", "card not updated");
    const entry = await as(alice, ({ one }) => one("select answers, edit_count, updated_by from public.get_app_form_entry($1)", [msgId]));
    assert(entry.answers.inv_04 === 1367 && entry.edit_count === 1 && entry.updated_by === manager, `entry not updated: ${JSON.stringify(entry)}`);
    const history = await rows("select changed_by, previous_answers, new_answers from public.app_form_entry_changes where message_id = $1", [msgId]);
    assert(history.length === 1 && history[0].changed_by === manager && history[0].previous_answers.inv_04 === 1067 && history[0].new_answers.inv_04 === 1367, "change not recorded");
    // The sender can correct it too; a deleted post or a turned-off form can't be edited.
    await service(({ q }) => q("select public.update_app_form_submission($1, $2, 'Bassi: fixed again', null, '{}', $3::jsonb)", [msgId, alice, answers(1368)]));
    const noCard = await rows("select 1 from public.message_cards where message_id = $1", [msgId]);
    assert(noCard.length === 0, "card kept when the correction has none");
    await as(manager, ({ q }) => q("select public.revoke_app_form($1)", [form.form_id]));
    await expectError(as(alice, ({ q }) => q("select * from public.get_app_form_entry($1)", [msgId])), /can't change it/);
    await expectError(service(({ q }) => q("select public.update_app_form_submission($1, $2, 'x')", [msgId, alice])), /can't change it/);
  });

  console.log("\nAttachments and storage");

  await check("attachment uploads are scoped to conversation and uploader", async () => {
    await as(alice, ({ q }) =>
      q("insert into storage.objects (bucket_id, name) values ('attachments', $1)", [`${dm}/${alice}/x-report.pdf`]),
    );
    await expectError(
      as(mallory, ({ q }) =>
        q("insert into storage.objects (bucket_id, name) values ('attachments', $1)", [`${dm}/${mallory}/evil.pdf`]),
      ),
      /row-level security/,
    );
    await expectError(
      as(bob, ({ q }) =>
        q("insert into storage.objects (bucket_id, name) values ('attachments', $1)", [`${dm}/${alice}/spoof.pdf`]),
      ),
      /row-level security/,
    );
  });

  await check("attachment files become readable only when linked to a message", async () => {
    const path = `${dm}/${alice}/x-report.pdf`;
    let visible = await as(bob, ({ q }) => q("select name from storage.objects where name = $1", [path]));
    assert(visible.length === 0, "unlinked file visible");
    const m = await as(alice, ({ one }) =>
      one("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, '') returning id", [dm, alice]),
    );
    await as(alice, ({ q }) =>
      q(
        "insert into public.attachments (message_id, conversation_id, uploader_id, object_path, file_name, mime_type, size_bytes) values ($1, $2, $3, $4, 'report.pdf', 'application/pdf', 1024)",
        [m.id, dm, alice, path],
      ),
    );
    visible = await as(bob, ({ q }) => q("select name from storage.objects where name = $1", [path]));
    assert(visible.length === 1, "linked file not visible to member");
    const outsider = await as(mallory, ({ q }) => q("select name from storage.objects where name = $1", [path]));
    assert(outsider.length === 0, "outsider can see file");
    await as(alice, ({ q }) => q("update public.messages set deleted_at = now() where id = $1", [m.id]));
    visible = await as(bob, ({ q }) => q("select name from storage.objects where name = $1", [path]));
    assert(visible.length === 0, "file still visible after message deletion");
  });

  await check("attachments respect the configured size limit", async () => {
    const m = await as(alice, ({ one }) =>
      one("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'big') returning id", [dm, alice]),
    );
    await expectError(
      as(alice, ({ q }) =>
        q(
          "insert into public.attachments (message_id, conversation_id, uploader_id, object_path, file_name, mime_type, size_bytes) values ($1, $2, $3, $4, 'big.zip', 'application/zip', 40000000)",
          [m.id, dm, alice, `${dm}/${alice}/big.zip`],
        ),
      ),
      /smaller than 25 MB/,
    );
  });

  console.log("\nRealtime topics");

  await check("conversation topics are limited to members", async () => {
    await as(bob, ({ q }) => q("insert into realtime.messages (topic, extension) values ($1, 'broadcast')", [`conversation:${dm}`]), {
      topic: `conversation:${dm}`,
    });
    await expectError(
      as(
        mallory,
        ({ q }) => q("insert into realtime.messages (topic, extension) values ($1, 'broadcast')", [`conversation:${dm}`]),
        { topic: `conversation:${dm}` },
      ),
      /row-level security/,
    );
  });

  console.log("\nCalls (server-written)");

  await check("members cannot create call rows directly", async () => {
    await expectError(
      as(alice, ({ q }) =>
        q("insert into public.calls (conversation_id, started_by, room_name) values ($1, $2, 'r1')", [dm, alice]),
      ),
      /row-level security/,
    );
  });

  await check("server-created calls notify members and post system messages", async () => {
    const call = await service(({ one }) =>
      one("insert into public.calls (conversation_id, started_by, room_name, media) values ($1, $2, 'room-1', 'audio') returning id", [
        dm,
        alice,
      ]),
    );
    const n = await as(bob, ({ q }) => q("select title from public.notifications where kind = 'call'"));
    assert(n.length === 1, "bob not notified of call");
    await service(({ q }) =>
      q("update public.calls set status = 'ended', ended_at = now(), ended_by = $2 where id = $1", [call.id, alice]),
    );
    const sys = await rows("select body from public.messages where conversation_id = $1 and kind = 'system' order by created_at", [dm]);
    assert(sys.some((m) => m.body.startsWith("started an audio call")), "no start message");
    assert(sys.some((m) => m.body.startsWith("Call ended")), "no end message");
    const visible = await as(bob, ({ q }) => q("select id from public.calls"));
    assert(visible.length === 1, "bob cannot see call history");
    const hidden = await as(mallory, ({ q }) => q("select id from public.calls where conversation_id = $1", [dm]));
    assert(hidden.length === 0, "mallory sees call");
  });

  console.log("\nCall ringing");

  await check("a new direct call rings the other member only", async () => {
    const call = await service(({ one }) =>
      one("insert into public.calls (conversation_id, started_by, room_name, media) values ($1, $2, 'ring-1', 'video') returning id", [dm, alice]),
    );
    const forBob = await as(bob, ({ q }) => q("select status from public.call_invites where call_id = $1 and user_id = $2", [call.id, bob]));
    assert(forBob.length === 1 && forBob[0].status === "ringing", "bob is not ringing");
    const forAlice = await as(alice, ({ q }) => q("select user_id from public.call_invites where call_id = $1", [call.id]));
    assert(forAlice.length === 1 && forAlice[0].user_id === bob, "caller can't see who is ringing, or rang herself");
    const forMallory = await as(mallory, ({ q }) => q("select 1 from public.call_invites where call_id = $1", [call.id]));
    assert(forMallory.length === 0, "outsider sees the ring");
    // Bob declines; the caller sees it.
    const res = await as(bob, ({ one }) => one("select public.respond_to_call($1, 'declined') as s", [call.id]));
    assert(res.s === "declined", `respond returned ${res.s}`);
    const seen = await as(alice, ({ one }) => one("select status from public.call_invites where call_id = $1", [call.id]));
    assert(seen.status === "declined", "caller doesn't see the decline");
    // No update policy: a direct write affects no rows.
    await as(bob, ({ q }) => q("update public.call_invites set status = 'accepted' where call_id = $1", [call.id]));
    const still = await rows("select status from public.call_invites where call_id = $1", [call.id]);
    assert(still[0].status === "declined", "direct update changed the ring");
    await service(({ q }) => q("update public.calls set status = 'ended', ended_at = now(), ended_by = $2 where id = $1", [call.id, alice]));
  });

  await check("joining answers the ring; unanswered rings become missed calls with a notification", async () => {
    const g = (await as(alice, ({ one }) => one("select public.create_group_conversation($1, 'Ring test') as id", [[bob, manager]]))).id;
    const call = await service(({ one }) =>
      one("insert into public.calls (conversation_id, started_by, room_name, media) values ($1, $2, 'ring-2', 'audio') returning id", [g, alice]),
    );
    await service(({ q }) => q("insert into public.call_participants (call_id, user_id) values ($1, $2)", [call.id, bob]));
    await service(({ q }) => q("update public.calls set status = 'ended', ended_at = now(), ended_by = $2 where id = $1", [call.id, alice]));
    const r = await rows("select user_id, status from public.call_invites where call_id = $1 order by user_id", [call.id]);
    const byUser = Object.fromEntries(r.map((x) => [x.user_id, x.status]));
    assert(byUser[bob] === "accepted", `bob: ${byUser[bob]}`);
    assert(byUser[manager] === "missed", `manager: ${byUser[manager]}`);
    const n = await as(manager, ({ q }) => q("select title from public.notifications where call_id = $1 and kind = 'system'", [call.id]));
    assert(n.length === 1 && /^Missed audio call from Alice/.test(n[0].title), `missed notification: ${JSON.stringify(n)}`);
    const nb = await as(bob, ({ q }) => q("select 1 from public.notifications where call_id = $1 and kind = 'system'", [call.id]));
    assert(nb.length === 0, "bob joined but got a missed-call notice");
  });

  await check("ring timeout records a missed call; respond_to_call validates input", async () => {
    const call = await service(({ one }) =>
      one("insert into public.calls (conversation_id, started_by, room_name, media) values ($1, $2, 'ring-3', 'video') returning id", [dm, bob]),
    );
    const res = await as(alice, ({ one }) => one("select public.respond_to_call($1, 'missed') as s", [call.id]));
    assert(res.s === "missed", `got ${res.s}`);
    const n = await as(alice, ({ q }) => q("select 1 from public.notifications where call_id = $1 and kind = 'system'", [call.id]));
    assert(n.length === 1, "no missed notification on timeout");
    await expectError(as(alice, ({ q }) => q("select public.respond_to_call($1, 'accepted')", [call.id])), /declined or missed/);
    await expectError(as(alice, ({ q }) => q("select public.notify_missed_call($1, $2)", [call.id, alice])), /permission denied/);
    await service(({ q }) => q("update public.calls set status = 'ended', ended_at = now(), ended_by = $2 where id = $1", [call.id, bob]));
    const again = await as(alice, ({ q }) => q("select 1 from public.notifications where call_id = $1 and kind = 'system'", [call.id]));
    assert(again.length === 1, "duplicate missed notification after the call ended");
  });

  console.log("\nMeetings");

  const soon = new Date(Date.now() + 10 * 60_000).toISOString();
  const later = new Date(Date.now() + 70 * 60_000).toISOString();
  const mt = (await as(alice, ({ one }) =>
    one("select public.create_meeting('Plant review', $1, $2, $3, 'Agenda', null, false) as id", [soon, later, [bob]]),
  )).id;
  const mrow = await rows("select * from public.meetings where id = $1", [mt]);

  await check("scheduling creates the meeting, its chat and invitations", async () => {
    assert(mrow[0].code.length === 10 && /^[A-Z0-9]{6}$/.test(mrow[0].passcode), "code/passcode format");
    const members = await rows("select user_id from public.conversation_members where conversation_id = $1 and left_at is null", [mrow[0].conversation_id]);
    assert(members.length === 2, `members ${members.length}`);
    const n = await as(bob, ({ q }) => q("select title from public.notifications where meeting_id = $1", [mt]));
    assert(n.length === 1 && n[0].title.includes("invited you to Plant review"), "bob not invited");
    const list = await as(bob, ({ q }) => q("select title, my_response from public.list_my_meetings(now() - interval '1 day', now() + interval '1 day')"));
    assert(list.some((r) => r.title === "Plant review" && r.my_response === "pending"), "not in bob's calendar");
  });

  await check("outsiders can't see a meeting; the link reveals nothing to them but the title", async () => {
    const seen = await as(mallory, ({ q }) => q("select id from public.meetings where id = $1", [mt]));
    assert(seen.length === 0, "mallory sees the meeting");
    const link = await as(mallory, ({ one }) => one("select is_member, conversation_id from public.meeting_by_code($1)", [mrow[0].code]));
    assert(link.is_member === false && link.conversation_id === null, "link leaked the conversation");
  });

  await check("invitees respond; only the organizer (or admin) can change or cancel", async () => {
    await as(bob, ({ q }) => q("select public.respond_to_meeting($1, 'tentative')", [mt]));
    const r = await rows("select response from public.meeting_invitees where meeting_id = $1 and user_id = $2", [mt, bob]);
    assert(r[0].response === "tentative", "response not saved");
    await expectError(as(bob, ({ q }) => q("select public.cancel_meeting($1)", [mt])), /organizer or an administrator/);
    await as(alice, ({ q }) => q("select public.update_meeting($1, 'Plant review v2', $2, $3, null, false, $4)", [mt, soon, later, [manager]]));
    const inv = await rows("select user_id from public.meeting_invitees where meeting_id = $1", [mt]);
    assert(inv.length === 3, `invitees ${inv.length}`);
    const conv = await as(manager, ({ q }) => q("select 1 from public.conversation_members where conversation_id = $1 and user_id = $2", [mrow[0].conversation_id, manager]));
    assert(conv.length === 1, "added invitee not in the meeting chat");
  });

  await check("uninvited employees wait in the lobby until the organizer admits them", async () => {
    await expectError(as(mallory, ({ q }) => q("select public.request_meeting_access($1, 'WRONG1')", [mrow[0].code])), /incorrect/);
    const lobby = (await as(mallory, ({ one }) => one("select public.request_meeting_access($1, $2) as id", [mrow[0].code, mrow[0].passcode]))).id;
    assert(lobby, "no lobby row");
    await expectError(as(bob, ({ q }) => q("select public.decide_lobby($1, true)", [lobby])), /organizer or an administrator/);
    const st = await as(alice, ({ one }) => one("select public.decide_lobby($1, true) as s", [lobby]));
    assert(st.s === "admitted", `status ${st.s}`);
    const now = await as(mallory, ({ q }) => q("select id from public.meetings where id = $1", [mt]));
    assert(now.length === 1, "admitted person still can't see the meeting");
  });

  await check("meeting calls don't ring; attendance comes from the call records", async () => {
    const call = await service(({ one }) =>
      one("insert into public.calls (conversation_id, started_by, room_name) values ($1, $2, 'meet-1') returning id", [mrow[0].conversation_id, alice]),
    );
    const rings = await rows("select 1 from public.call_invites where call_id = $1", [call.id]);
    assert(rings.length === 0, "a scheduled meeting rang people");
    await service(({ q }) => q("insert into public.call_participants (call_id, user_id) values ($1, $2), ($1, $3)", [call.id, alice, bob]));
    const att = await as(alice, ({ q }) => q("select user_id from public.meeting_attendance($1) where user_id is not null", [mt]));
    assert(att.length === 2, `attendance rows ${att.length}`);
    const none = await as(sue, ({ q }) => q("select * from public.meeting_attendance($1)", [mt]));
    assert(none.length === 0, "non-viewer saw attendance");
    await service(({ q }) => q("update public.calls set status = 'ended', ended_at = now() where id = $1", [call.id]));
  });

  await check("reminders go out once, 15 minutes before; cancelling notifies invitees", async () => {
    const sent = await service(({ one }) => one("select public.send_meeting_reminders() as n"));
    assert(sent.n >= 1, "no reminder sent");
    const again = await service(({ one }) => one("select public.send_meeting_reminders() as n"));
    assert(again.n === 0, "reminder sent twice");
    await expectError(as(alice, ({ q }) => q("select public.send_meeting_reminders()")), /permission denied/);
    const rem = await as(bob, ({ q }) => q("select 1 from public.notifications where meeting_id = $1 and title like 'Starting soon%'", [mt]));
    assert(rem.length === 1, "bob got no reminder");
    await as(alice, ({ q }) => q("select public.cancel_meeting($1)", [mt]));
    const c = await as(bob, ({ q }) => q("select 1 from public.notifications where meeting_id = $1 and title like 'Meeting cancelled%'", [mt]));
    assert(c.length === 1, "bob not told about the cancellation");
  });

  await check("guest meetings need the organization setting; channel meetings need channel members", async () => {
    await expectError(
      as(alice, ({ q }) => q("select public.create_meeting('Guests', $1, $2, '{}', null, null, true)", [soon, later])),
      /Guest access to meetings is turned off/,
    );
    const ch = (await rows("select ch.id from public.channels ch join public.teams t on t.id = ch.team_id where t.name = 'O&M Rajasthan' and ch.is_general"))[0];
    await expectError(
      as(manager, ({ q }) => q("select public.create_meeting('Ops sync', $1, $2, $3, null, $4, false)", [soon, later, [mallory], ch.id])),
      /not members of that channel/,
    );
  });

  await check("signed-out (anon) callers can't use any meeting, ringing or chat-workspace function", async () => {
    const calls = [
      "select public.list_my_meetings(now(), now())",
      "select public.meeting_by_code('1234567890')",
      "select public.request_meeting_access('1234567890', 'AAAAAA')",
      "select public.create_meeting('x', now(), now() + interval '1 hour')",
      "select public.respond_to_call(gen_random_uuid(), 'declined')",
      "select public.pin_message(gen_random_uuid(), true)",
      "select public.find_group_conversation('{}')",
    ];
    for (const sql of calls) {
      await expectError(as(null, ({ q }) => q(sql), { role: "anon" }), /permission denied/);
    }
    const leaked = await as(null, ({ q }) => q("select count(*)::int as n from public.meetings"), { role: "anon" }).catch(() => [{ n: 0 }]);
    assert(leaked[0].n === 0, "anon can read meetings");
  });

  console.log("\nAdministration");

  await check("only admins change organization settings", async () => {
    const r = await as(alice, ({ q }) =>
      q("update public.organization_settings set calls_enabled = false returning id"),
    );
    assert(r.length === 0, "employee changed settings");
    await as(admin, ({ q }) => q("update public.organization_settings set directory_show_phone = true"));
    const audit = await rows(
      "select metadata from public.audit_logs where action = 'organization_settings.updated' and actor_id = $1",
      [admin],
    );
    assert(audit.length === 1 && audit[0].metadata.changed.includes("directory_show_phone"), "settings change not audited");
  });

  await check("departments are admin-managed and audited", async () => {
    await expectError(
      as(alice, ({ q }) => q("insert into public.departments (name) values ('Shadow IT')")),
      /row-level security/,
    );
    await as(admin, ({ q }) => q("insert into public.departments (name) values ('O&M / Service')"));
    const audit = await rows("select * from public.audit_logs where action = 'department.created'");
    assert(audit.length === 1, "department not audited");
  });

  await check("audit log is admin-readable and append-only", async () => {
    const forAlice = await as(alice, ({ q }) => q("select id from public.audit_logs"));
    assert(forAlice.length === 0, "employee can read audit");
    const forAdmin = await as(admin, ({ q }) => q("select id from public.audit_logs"));
    assert(forAdmin.length > 0, "admin cannot read audit");
    await expectError(as(alice, ({ q }) => q("insert into public.audit_logs (action) values ('fake')")), /row-level security|permission denied/);
    await expectError(db.query("update public.audit_logs set action = 'x'"), /append-only/);
    await expectError(db.query("delete from public.audit_logs"), /append-only/);
  });

  await check("usage summary is admin-only", async () => {
    await expectError(as(bob, ({ q }) => q("select * from public.admin_usage_summary()")), /Administrator access/);
    const [s] = await as(owner, ({ q }) => q("select * from public.admin_usage_summary()"));
    assert(Number(s.messages_7d) > 0, "no messages counted");
  });

  await check("teams policy 'everyone' lets employees create teams", async () => {
    await db.query("update public.organization_settings set team_creation = 'everyone'");
    await as(bob, ({ q }) => q("insert into public.teams (name, created_by) values ('Finance', $1)", [bob]));
    await db.query("update public.organization_settings set team_creation = 'managers'");
  });

  await check("private teams are hidden from non-members", async () => {
    const t = { id: randomUUID() };
    await as(manager, ({ q }) =>
      q("insert into public.teams (id, name, visibility, created_by) values ($1, 'Board', 'private', $2)", [t.id, manager]),
    );
    const r = await as(alice, ({ q }) => q("select team_id from public.list_teams() where team_id = $1", [t.id]));
    assert(r.length === 0, "private team visible");
    await expectError(
      as(alice, ({ q }) => q("insert into public.team_members (team_id, user_id) values ($1, $2)", [t.id, alice])),
      /row-level security/,
    );
  });

  await check("a team's main channel is named after the team", async () => {
    const ch = await rows("select name from public.channels where team_id = $1 and is_general", [team]);
    assert(ch[0]?.name === "O&M Rajasthan", `main channel is "${ch[0]?.name}"`);
  });

  await check("renaming a team renames its main channel", async () => {
    await as(manager, ({ q }) => q("update public.teams set name = 'O&M Rajasthan West' where id = $1", [team]));
    const ch = await rows("select name from public.channels where team_id = $1 and is_general", [team]);
    assert(ch[0]?.name === "O&M Rajasthan West", `main channel is "${ch[0]?.name}"`);
  });

  await check("a team's owner can switch it between public and private", async () => {
    await as(manager, ({ q }) => q("update public.teams set visibility = 'private' where id = $1", [team]));
    await as(manager, ({ q }) => q("update public.teams set visibility = 'public' where id = $1", [team]));
    const [t] = await rows("select visibility from public.teams where id = $1", [team]);
    assert(t.visibility === "public", `visibility is ${t.visibility}`);
  });

  await check("a team's owner can delete it; other members cannot", async () => {
    const t = randomUUID();
    await as(manager, ({ q }) => q("insert into public.teams (id, name, created_by) values ($1, 'Short-lived', $2)", [t, manager]));
    await as(alice, ({ q }) => q("insert into public.team_members (team_id, user_id) values ($1, $2)", [t, alice]));
    await as(alice, ({ q }) => q("delete from public.teams where id = $1", [t]));
    assert((await rows("select id from public.teams where id = $1", [t])).length === 1, "a plain member deleted the team");
    await as(manager, ({ q }) => q("delete from public.teams where id = $1", [t]));
    assert((await rows("select id from public.teams where id = $1", [t])).length === 0, "the owner could not delete the team");
    assert((await rows("select id from public.channels where team_id = $1", [t])).length === 0, "channels were left behind");
  });

  console.log("\nChat workspace (favourites, receipts, pins, forwards, stickers)");

  await check("favourites are per person", async () => {
    await as(alice, ({ q }) => q("select public.set_conversation_preferences($1, p_is_favorite => true)", [dm]));
    const a = await as(alice, ({ one }) => one("select is_favorite from public.list_my_conversations() where conversation_id = $1", [dm]));
    const b = await as(bob, ({ one }) => one("select is_favorite from public.list_my_conversations() where conversation_id = $1", [dm]));
    assert(a?.is_favorite === true, "alice's favourite not saved");
    assert(b?.is_favorite === false, "favourite leaked to bob");
  });

  await check("chat options: mark as unread, hide and delete are per person", async () => {
    const row = (who) => as(who, ({ one }) => one("select unread_count, is_marked_unread from public.list_my_conversations() where conversation_id = $1", [dm]));
    // Mark as unread -> counts as unread for alice only; reading clears it.
    await as(alice, ({ q }) => q("select public.mark_conversation_read($1)", [dm]));
    await as(alice, ({ q }) => q("select public.mark_conversation_unread($1)", [dm]));
    let a = await row(alice);
    assert(a?.is_marked_unread === true && a.unread_count >= 1, "mark as unread not reflected");
    assert((await row(bob))?.is_marked_unread === false, "unread flag leaked to bob");
    await as(alice, ({ q }) => q("select public.mark_conversation_read($1)", [dm]));
    a = await row(alice);
    assert(a?.is_marked_unread === false, "reading did not clear the unread flag");
    // Hide -> gone from alice's list (but searchable); a new message brings it back.
    await as(alice, ({ q }) => q("select public.hide_conversation($1, true)", [dm]));
    assert(!(await row(alice)), "hidden chat still listed");
    assert(!!(await row(bob)), "hiding removed the chat for bob");
    const found = await as(alice, ({ q }) => q("select 1 from public.list_my_conversations(p_search => 'Bob') where conversation_id = $1", [dm]));
    assert(found.length === 1, "hidden chat not found by search");
    await new Promise((r) => setTimeout(r, 5));
    await as(bob, ({ q }) => q("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'back again')", [dm, bob]));
    assert(!!(await row(alice)), "new message did not bring the hidden chat back");
    // Delete for me -> hidden and history cleared for alice; bob keeps everything.
    await as(alice, ({ q }) => q("select public.delete_conversation_for_me($1)", [dm]));
    assert(!(await row(alice)), "deleted chat still listed");
    const st = await as(alice, ({ one }) => one("select cleared_at, hidden_at from public.conversation_user_state where conversation_id = $1 and user_id = auth.uid()", [dm]));
    assert(st?.cleared_at && st?.hidden_at, "delete did not clear and hide");
    assert(!!(await row(bob)), "delete removed the chat for bob");
    await as(alice, ({ q }) => q("select public.hide_conversation($1, false)", [dm]));
    // Outsiders can't use any of these.
    await expectError(as(mallory, ({ q }) => q("select public.mark_conversation_unread($1)", [dm])), /not found/);
    await expectError(as(mallory, ({ q }) => q("select public.hide_conversation($1, true)", [dm])), /not found/);
    await expectError(as(mallory, ({ q }) => q("select public.delete_conversation_for_me($1)", [dm])), /not found/);
  });

  await check("archive: only in my own list, stays when a message arrives, search and unread still work", async () => {
    const list = (user, search = null) => as(user, ({ q }) => q("select * from public.list_my_conversations(false, $1, 300)", [search]));
    const row = async (user, search) => (await list(user, search)).find((r) => r.conversation_id === dm);
    const archive = (user, ids, on = true) => as(user, ({ q }) => q("select public.archive_conversations($1::uuid[], $2)", [ids, on]));
    assert((await row(alice)).is_archived === false, "archived before");
    await archive(alice, [dm, general]);
    assert((await row(alice)).is_archived === true && (await row(bob)).is_archived === false, "not only for alice");
    assert((await list(alice)).find((r) => r.conversation_id === general).is_archived === true, "a channel");
    const before = (await row(alice)).unread_count;
    await as(bob, ({ q }) => q("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'still there?')", [dm, bob]));
    const r = await row(alice);
    assert(r.is_archived === true && r.unread_count === before + 1 && r.last_message_preview === "still there?", JSON.stringify(r));
    const seen = async (user) => (await as(user, ({ q }) => q("select public.get_conversation_overview($1) as o", [dm])))[0].o.is_archived;
    assert((await seen(alice)) === true && (await seen(bob)) === false, "overview");
    await archive(alice, [dm, dm, general], false);
    assert((await row(alice)).is_archived === false, "unarchived");
    await expectError(archive(mallory, [dm]), /not found/);
    await expectError(archive(alice, [dm, "00000000-0000-4000-8000-00000000dead"]), /not found/);
    await expectError(archive(alice, []), /Choose what/);
    assert((await row(alice)).is_archived === false, "a refused request changed something");
  });

  await check("approvals: only picked chat members decide; decisions are final; outsiders see nothing", async () => {
    const send = (body) => as(alice, ({ one }) => one("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, $3) returning id", [dm, alice, body]));
    const m1 = (await send("Approval request: Cement purchase")).id;
    const req = (await as(alice, ({ one }) => one(
      "select public.create_approval_request($1, 'bill', 'Cement purchase', array[$2]::uuid[], p_amount => 48500, p_tax_amount => 8730, p_vendor => 'Shree Cement') as id",
      [m1, bob],
    ))).id;
    assert(req, "request not created");
    // Bob is notified and sees it waiting for him; Mallory (not in the chat) sees nothing.
    const note = await as(bob, ({ q }) => q("select title from public.notifications where user_id = $1 and message_id = $2", [bob, m1]));
    assert(note.length === 1 && /needs your approval/.test(note[0].title), "approver not notified");
    const waiting = await as(bob, ({ q }) => q("select id from public.list_my_approvals('waiting') where id = $1", [req]));
    assert(waiting.length === 1, "not in bob's waiting list");
    const outsider = await as(mallory, ({ q }) => q("select id from public.approval_requests where id = $1", [req]));
    assert(outsider.length === 0, "outsider can see the request");
    await expectError(as(mallory, ({ q }) => q("select public.decide_approval($1, 'approved')", [req])), /not found/i);
    // The requester can't decide their own request; nobody can write the tables directly.
    await expectError(as(alice, ({ q }) => q("select public.decide_approval($1, 'approved')", [req])), /aren't an approver/);
    await expectError(as(alice, ({ q }) => q("update public.approval_requests set status = 'approved' where id = $1", [req])).then((r) => {
      if (Array.isArray(r) && r.length === 0) throw new Error("row-level security: no rows updated");
    }), /row-level security|permission denied|no rows/);
    // Bob approves -> approved, Alice notified, and the decision is final.
    const status = (await as(bob, ({ one }) => one("select public.decide_approval($1, 'approved', 'OK, pay by Friday') as s", [req]))).s;
    assert(status === "approved", "status not approved");
    const told = await as(alice, ({ q }) => q("select title from public.notifications where user_id = $1 and message_id = $2", [alice, m1]));
    assert(told.some((n) => /approved/.test(n.title)), "requester not told");
    await expectError(as(bob, ({ q }) => q("select public.decide_approval($1, 'rejected')", [req])), /already been decided/);
    // Validation: general needs an approver; no self-approval; approvers must be in the chat.
    const m2 = (await send("Approval request: Leave")).id;
    await expectError(as(alice, ({ q }) => q("select public.create_approval_request($1, 'general', 'Leave')", [m2])), /Choose who should approve/);
    await expectError(as(alice, ({ q }) => q("select public.create_approval_request($1, 'general', 'Leave', array[$2]::uuid[])", [m2, alice])), /own request/);
    await expectError(as(alice, ({ q }) => q("select public.create_approval_request($1, 'general', 'Leave', array[$2]::uuid[])", [m2, mallory])), /members of this chat/);
    // A bill can be shared without approval; a waiting request can be withdrawn only by its requester.
    const shared = (await as(alice, ({ one }) => one("select public.create_approval_request($1, 'bill', 'Diesel bill') as id", [m2]))).id;
    const st = await as(bob, ({ one }) => one("select status, needs_approval from public.approval_requests where id = $1", [shared]));
    assert(st.status === "shared" && st.needs_approval === false, "shared bill state wrong");
    const m3 = (await send("Approval request: Travel")).id;
    const r3 = (await as(alice, ({ one }) => one("select public.create_approval_request($1, 'general', 'Travel', array[$2]::uuid[]) as id", [m3, bob]))).id;
    await expectError(as(bob, ({ q }) => q("select public.cancel_approval($1)", [r3])), /Only the person who asked/);
    await as(alice, ({ q }) => q("select public.cancel_approval($1)", [r3]));
    const c = await as(alice, ({ one }) => one("select status from public.approval_requests where id = $1", [r3]));
    assert(c.status === "cancelled", "not cancelled");
  });

  await check("call history: each person deletes only from their own history; live calls stay", async () => {
    const ended = await service(({ one }) => one("insert into public.calls (conversation_id, started_by, room_name, media, status, ended_at) values ($1, $2, 'hist-1', 'audio', 'ended', now()) returning id", [dm, alice]));
    const live = await service(({ one }) => one("insert into public.calls (conversation_id, started_by, room_name, media) values ($1, $2, 'hist-2', 'video') returning id", [dm, alice]));
    const n = (await as(alice, ({ one }) => one("select public.delete_call_history(array[$1, $2]::uuid[]) as n", [ended.id, live.id]))).n;
    assert(n === 1, `expected 1 deleted (live call kept), got ${n}`);
    const mine = await as(alice, ({ q }) => q("select call_id from public.call_history_hidden"));
    assert(mine.length === 1 && mine[0].call_id === ended.id, "alice's deleted list wrong");
    const bobs = await as(bob, ({ q }) => q("select call_id from public.call_history_hidden"));
    assert(bobs.length === 0, "deletion leaked to bob");
    const n2 = (await as(mallory, ({ one }) => one("select public.delete_call_history(array[$1]::uuid[]) as n", [ended.id]))).n;
    assert(n2 === 0, "outsider could touch a call they can't see");
    await service(({ q }) => q("update public.calls set status = 'ended', ended_at = now() where id = $1", [live.id]));
    const n3 = (await as(bob, ({ one }) => one("select public.clear_call_history() as n"))).n;
    assert(n3 >= 2, "clear all didn't cover bob's calls");
  });

  await check("polls: members vote (single / multiple), anonymous hides voters, closing stops votes", async () => {
    const send = (body) => as(alice, ({ one }) => one("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, $3) returning id", [dm, alice, body]));
    const m1 = (await send("Poll: Lunch?")).id;
    await expectError(as(alice, ({ q }) => q("select public.create_poll($1, 'Lunch?', array['Pizza']::text[])", [m1])), /2 to 10 options/);
    const poll = (await as(alice, ({ one }) => one("select public.create_poll($1, 'Lunch?', array['Pizza','Thali','Salad']::text[]) as id", [m1]))).id;
    const opts = await as(bob, ({ q }) => q("select id, label from public.poll_options where poll_id = $1 order by position", [poll]));
    assert(opts.length === 3, "options not visible to members");
    await expectError(as(bob, ({ q }) => q("select public.vote_poll($1, array[$2, $3]::uuid[])", [poll, opts[0].id, opts[1].id])), /Choose one option/);
    await as(bob, ({ q }) => q("select public.vote_poll($1, array[$2]::uuid[])", [poll, opts[1].id]));
    await as(alice, ({ q }) => q("select public.vote_poll($1, array[$2]::uuid[])", [poll, opts[1].id]));
    let r = await as(alice, ({ q }) => q("select option_id, votes, mine, voter_ids from public.poll_results(array[$1]::uuid[])", [poll]));
    const thali = r.find((x) => x.option_id === opts[1].id);
    assert(thali.votes === 2 && thali.mine === true && thali.voter_ids.includes(bob), "results wrong");
    // Changing a vote replaces it.
    await as(bob, ({ q }) => q("select public.vote_poll($1, array[$2]::uuid[])", [poll, opts[0].id]));
    r = await as(bob, ({ q }) => q("select option_id, votes from public.poll_results(array[$1]::uuid[])", [poll]));
    assert(r.find((x) => x.option_id === opts[1].id).votes === 1 && r.find((x) => x.option_id === opts[0].id).votes === 1, "vote not replaced");
    // Outsiders see nothing and can't vote.
    const out = await as(mallory, ({ q }) => q("select * from public.poll_results(array[$1]::uuid[])", [poll]));
    assert(out.length === 0, "outsider saw results");
    await expectError(as(mallory, ({ q }) => q("select public.vote_poll($1, array[$2]::uuid[])", [poll, opts[0].id])), /not found/);
    // Anonymous: counts only.
    const m2 = (await send("Poll: Anonymous")).id;
    const anon = (await as(alice, ({ one }) => one("select public.create_poll($1, 'Rate the training', array['Good','OK','Poor']::text[], true, true) as id", [m2]))).id;
    const aOpts = await as(bob, ({ q }) => q("select id from public.poll_options where poll_id = $1 order by position", [anon]));
    await as(bob, ({ q }) => q("select public.vote_poll($1, array[$2, $3]::uuid[])", [anon, aOpts[0].id, aOpts[1].id]));
    const ar = await as(alice, ({ q }) => q("select votes, voter_ids from public.poll_results(array[$1]::uuid[])", [anon]));
    assert(ar.every((x) => x.voter_ids === null) && ar.reduce((n, x) => n + x.votes, 0) === 2, "anonymous poll exposed voters");
    // Only the creator closes; then no more votes.
    await expectError(as(bob, ({ q }) => q("select public.close_poll($1)", [poll])), /Only the person who created/);
    await as(alice, ({ q }) => q("select public.close_poll($1)", [poll]));
    await expectError(as(bob, ({ q }) => q("select public.vote_poll($1, array[$2]::uuid[])", [poll, opts[2].id])), /closed/);
  });

  await check("delivered receipts are recorded and visible only to members", async () => {
    await as(bob, ({ q }) => q("select public.mark_conversations_delivered()"));
    const r = await as(alice, ({ q }) => q("select user_id, last_delivered_at from public.get_message_receipts($1)", [dm]));
    assert(r.length === 1 && r[0].user_id === bob && r[0].last_delivered_at, "bob's delivery not visible to alice");
    const out = await as(mallory, ({ q }) => q("select * from public.get_message_receipts($1)", [dm]));
    assert(out.length === 0, "outsider saw receipts");
  });

  await check("members pin and unpin messages; outsiders and direct updates cannot", async () => {
    await as(bob, ({ q }) => q("select public.pin_message($1, true)", [msg1]));
    let m = await as(alice, ({ one }) => one("select pinned_at, pinned_by from public.messages where id = $1", [msg1]));
    assert(m.pinned_at && m.pinned_by === bob, "pin not recorded");
    await expectError(as(mallory, ({ q }) => q("select public.pin_message($1, false)", [msg1])), /not found/);
    await expectError(
      as(alice, ({ q }) => q("update public.messages set pinned_at = null where id = $1", [msg1])),
      /pin_message/,
    );
    await as(alice, ({ q }) => q("select public.pin_message($1, false)", [msg1]));
    m = await as(alice, ({ one }) => one("select pinned_at from public.messages where id = $1", [msg1]));
    assert(m.pinned_at === null, "unpin failed");
  });

  await check("forwards must point at a message the sender can see", async () => {
    const self = (await as(alice, ({ one }) => one("select public.get_or_create_direct_conversation($1) as id", [admin]))).id;
    await as(alice, ({ q }) =>
      q("insert into public.messages (conversation_id, sender_id, body, forwarded_from_id) values ($1, $2, 'Hello Bob', $3)", [
        self,
        alice,
        msg1,
      ]),
    );
    const mal = (await as(mallory, ({ one }) => one("select public.get_or_create_direct_conversation($1) as id", [admin]))).id;
    await expectError(
      as(mallory, ({ q }) =>
        q("insert into public.messages (conversation_id, sender_id, body, forwarded_from_id) values ($1, $2, 'stolen', $3)", [
          mal,
          mallory,
          msg1,
        ]),
      ),
      /only forward messages you can see/,
    );
  });

  await check("stickers are validated and cannot be swapped by editing", async () => {
    const s = await as(alice, ({ one }) =>
      one("insert into public.messages (conversation_id, sender_id, body, sticker) values ($1, $2, '', 'thumbs-up') returning id", [
        dm,
        alice,
      ]),
    );
    await expectError(
      as(alice, ({ q }) => q("insert into public.messages (conversation_id, sender_id, body, sticker) values ($1, $2, '', 'Bad Sticker!')", [dm, alice])),
      /messages_sticker_format/,
    );
    await expectError(
      as(alice, ({ q }) => q("update public.messages set sticker = 'party' where id = $1", [s.id])),
      /Only the message text/,
    );
    const row = await as(bob, ({ one }) => one("select last_message_preview from public.list_my_conversations() where conversation_id = $1", [dm]));
    assert(row.last_message_preview === "Sent a sticker", `preview was ${row.last_message_preview}`);
  });

  await check("existing group chats are found instead of duplicated", async () => {
    const g = (await as(alice, ({ one }) => one("select public.create_group_conversation($1, 'Dedup') as id", [[bob, manager]]))).id;
    const same = await as(bob, ({ one }) => one("select public.find_group_conversation($1) as id", [[alice, manager]]));
    assert(same.id === g, "existing group not found for the same member set");
    const different = await as(bob, ({ one }) => one("select public.find_group_conversation($1) as id", [[alice]]));
    assert(different.id !== g, "returned a group with different members");
    const outsider = await as(mallory, ({ one }) => one("select public.find_group_conversation($1) as id", [[alice, bob]]));
    assert(outsider.id !== g, "outsider found someone else's group");
  });

  await check("chat list includes my team channels but not other teams' channels", async () => {
    const t = randomUUID();
    await as(manager, ({ q }) => q("insert into public.teams (id, name, created_by) values ($1, 'Procurement', $2)", [t, manager]));
    await as(manager, ({ q }) => q("insert into public.team_members (team_id, user_id) values ($1, $2)", [t, alice]));
    const conv = (await rows("select c.id from public.conversations c join public.channels ch on ch.id = c.channel_id where ch.team_id = $1", [t]))[0].id;
    await as(manager, ({ q }) => q("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'PO approved')", [conv, manager]));
    const a = await as(alice, ({ one }) =>
      one("select kind, title, team_name, unread_count from public.list_my_conversations(p_search => 'procurement') where conversation_id = $1", [conv]),
    );
    assert(a?.kind === "channel" && a.team_name === "Procurement" && a.unread_count === 1, `alice row: ${JSON.stringify(a)}`);
    const m = await as(mallory, ({ q }) => q("select 1 from public.list_my_conversations() where conversation_id = $1", [conv]));
    assert(m.length === 0, "channel listed for a non-member");
  });

  console.log("\nSpeed (one-request chat details, capped unread counts)");

  await check("get_conversation_overview returns a chat's details to members only, through the same rules", async () => {
    const t = randomUUID();
    await as(manager, ({ q }) => q("insert into public.teams (id, name, created_by) values ($1, 'Site Ops', $2)", [t, manager]));
    await as(manager, ({ q }) => q("insert into public.team_members (team_id, user_id) values ($1, $2)", [t, alice]));
    const conv = (await rows("select c.id from public.conversations c join public.channels ch on ch.id = c.channel_id where ch.team_id = $1", [t]))[0].id;
    const a = await as(alice, ({ one }) => one("select public.get_conversation_overview($1) as o", [conv]));
    assert(a.o?.conversation?.id === conv && a.o.team?.name === "Site Ops" && a.o.channel?.team_id === t, `alice: ${JSON.stringify(a.o)}`);
    assert(a.o.can_post === true && a.o.can_manage_team === false, "alice can post but not manage");
    const ids = a.o.members.map((m) => m.user_id);
    assert(ids.includes(alice) && ids.includes(manager), `members: ${ids}`);
    const mgr = await as(manager, ({ one }) => one("select public.get_conversation_overview($1) as o", [conv]));
    assert(mgr.o.can_manage_team === true, "team owner should manage");
    const m = await as(mallory, ({ one }) => one("select public.get_conversation_overview($1) as o", [conv]));
    assert(m.o === null, `outsider got ${JSON.stringify(m.o)}`);
    const d = await as(alice, ({ one }) => one("select public.get_conversation_overview($1) as o", [dm]));
    const dIds = d.o.members.map((x) => x.user_id).sort();
    assert(d.o.conversation.kind === "direct" && dIds.includes(alice) && dIds.includes(bob), `dm: ${JSON.stringify(d.o)}`);
    const md = await as(mallory, ({ one }) => one("select public.get_conversation_overview($1) as o", [dm]));
    assert(md.o === null, "outsider saw a direct chat");
    await expectError(as(null, ({ q }) => q("select public.get_conversation_overview($1)", [dm]), { role: "anon" }), /permission denied/);
  });

  await check("unread counts stop at 100 in the chat and channel lists", async () => {
    const t = randomUUID();
    await as(manager, ({ q }) => q("insert into public.teams (id, name, created_by) values ($1, 'Busy Team', $2)", [t, manager]));
    await as(manager, ({ q }) => q("insert into public.team_members (team_id, user_id) values ($1, $2)", [t, alice]));
    const conv = (await rows("select c.id from public.conversations c join public.channels ch on ch.id = c.channel_id where ch.team_id = $1", [t]))[0].id;
    await as(manager, ({ q }) =>
      q("insert into public.messages (conversation_id, sender_id, body) select $1, $2, 'update ' || g from generate_series(1, 120) g", [conv, manager]),
    );
    const c = await as(alice, ({ one }) => one("select unread_count from public.list_my_conversations() where conversation_id = $1", [conv]));
    const ch = await as(alice, ({ one }) => one("select unread_count from public.list_my_channels() where conversation_id = $1", [conv]));
    assert(c.unread_count === 100 && ch.unread_count === 100, `got ${c.unread_count} / ${ch.unread_count}`);
  });

  console.log("\nAttendance from chat");
  {
    const t = randomUUID();
    await as(manager, ({ q }) => q("insert into public.teams (id, name, created_by) values ($1, 'Head Office', $2)", [t, manager]));
    await as(manager, ({ q }) => q("insert into public.team_members (team_id, user_id) values ($1, $2), ($1, $3)", [t, alice, bob]));
    const conv = (await rows("select c.id from public.conversations c join public.channels ch on ch.id = c.channel_id where ch.team_id = $1", [t]))[0].id;
    const post = (user, body = "Good morning, reached office") =>
      as(user, ({ one }) => one("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, $3) returning id", [conv, user, body]));
    // Settings: check-out 17:30 to 20:00, Monday to Saturday. Check-in is 9:00 to 11:00, whatever is sent.
    const save = async (user, over = {}) => {
      const v = { on: true, from: "09:00", present: "10:15", late: "11:00", out: true, outFrom: "17:30", outUntil: "20:00", days: [1, 2, 3, 4, 5, 6], holidays: ["2026-12-25"], ...over };
      // Other tests open the check-in for the whole day; it isn't one of the rules that are saved.
      await db.query("update public.attendance_settings set checkin_from = '09:00', present_until = '11:00', late_until = '11:00' where conversation_id = $1", [conv]);
      return as(user, ({ q }) =>
        q("select public.save_attendance_settings($1, $2, $3, $4, $5, $6, $7, $8, $9::smallint[], $10::date[])", [conv, v.on, v.from, v.present, v.late, v.out, v.outFrom, v.outUntil, v.days, v.holidays]),
      );
    };
    // The same step the message trigger runs, at a chosen India time.
    const mark = async (user, at, msg = null) =>
      (await rows("select public.record_attendance($1, $2, $3, ($4::timestamp at time zone 'Asia/Kolkata')) as r", [conv, user, msg, at]))[0].r;
    const record = async (user, day) => (await rows("select * from public.attendance_records where user_id = $1 and day = $2", [user, day]))[0];
    const told = async (user) => (await rows("select count(*)::int as n from public.notifications where user_id = $1 and conversation_id = $2 and kind = 'system'", [user, conv]))[0].n;

    await check("only an administrator turns attendance on; the team's owner then changes the rules, members can't", async () => {
      await expectError(save(manager), /administrator can turn attendance on/);
      await expectError(save(alice), /owners and administrators/);
      await expectError(save(mallory), /owners and administrators/);
      await save(admin);
      await save(manager, { from: "08:00", present: "09:00", late: "10:45" });
      await save(manager);
      const times = (await rows("select checkin_from::text || present_until::text || late_until::text as t from public.attendance_settings where conversation_id = $1", [conv]))[0].t;
      assert(times === "09:00:0011:00:0011:00:00", `check-in times: ${times}`);
      await expectError(save(manager, { outFrom: "10:30" }), /Check-out must start/);
      await expectError(save(manager, { days: [] }), /working day/);
      assert((await as(manager, ({ q }) => q("select * from public.get_attendance_settings($1)", [conv]))).length === 1, "owner reads the settings");
      await expectError(as(alice, ({ q }) => q("select * from public.get_attendance_settings($1)", [conv])), /owners and administrators/);
    });

    await check("the time decides: present from 9:00 to 11:00, never late, one check-in a day", async () => {
      assert((await mark(alice, "2026-12-07 09:42:10")) === "present", "9:42 is present");
      assert((await mark(alice, "2026-12-07 10:40:00")) === "already", "second message counts for nothing");
      assert((await mark(bob, "2026-12-07 10:15:59")) === "present", "10:15 still counts as present");
      assert((await mark(bob, "2026-12-08 10:46:00")) === "present", "10:46 is present");
      assert((await mark(alice, "2026-12-08 09:00:00")) === "present", "opens at 9:00");
      assert((await mark(alice, "2026-12-09 11:00:30")) === "present", "11:00 still counts");
      const r = await record(alice, "2026-12-07");
      assert(r.status === "present" && new Date(r.check_in_at).toISOString() === "2026-12-07T04:12:10.000Z", `stored ${JSON.stringify(r)}`);
    });

    await check("outside the window nothing is marked and only that person is told, once", async () => {
      const before = [await told(alice), await told(bob)];
      assert((await mark(alice, "2026-12-10 08:59:59")) === "too_early", "8:59 is too early");
      assert((await mark(alice, "2026-12-10 08:59:59")) === "too_early", "again");
      assert((await mark(alice, "2026-12-10 11:01:00")) === "too_late", "11:01 is too late");
      assert(!(await record(alice, "2026-12-10")), "no record");
      assert((await told(alice)) - before[0] <= 3 && (await told(alice)) - before[0] >= 2 && (await told(bob)) === before[1], "told only alice");
      const n = (await rows("select body from public.notifications where user_id = $1 and conversation_id = $2 and body like 'Check-in opens%' limit 1", [alice, conv]))[0];
      assert(n.body === "Check-in opens at 9:00 AM. Please write again between 9:00 AM and 11:00 AM.", n.body);
      assert((await mark(alice, "2026-12-10 09:30:00")) === "present", "writing again inside the window works");
    });

    await check("weekly offs and holidays are skipped", async () => {
      assert((await mark(alice, "2026-12-13 09:30:00")) === "day_off", "Sunday");
      assert((await mark(alice, "2026-12-25 09:30:00")) === "day_off", "holiday");
    });

    await check("check-out: the first message in its window, only after a check-in", async () => {
      assert((await mark(alice, "2026-12-07 17:29:00")) === "already", "before the window");
      assert((await mark(alice, "2026-12-07 18:15:10")) === "checked_out", "6:15 PM");
      assert((await mark(alice, "2026-12-07 19:30:00")) === "already", "not moved later");
      const r = await record(alice, "2026-12-07");
      assert(new Date(r.check_out_at) - new Date(r.check_in_at) === (8 * 60 + 33) * 60_000, "8 h 33 min");
      assert((await mark(bob, "2026-12-11 18:00:00")) === "too_late", "no check-in that day");
      await save(manager, { out: false });
      assert((await mark(bob, "2026-12-07 18:00:00")) === "already", "check-out switched off");
      await save(manager);
    });

    await check("a real message marks the sender; editing or deleting it changes nothing; other channels don't count", async () => {
      // Make "now" fall inside the window whatever time the tests run, every day of the week.
      await db.query("update public.attendance_settings set checkin_from = '00:00', present_until = '23:59', late_until = '23:59', checkout_enabled = false, work_days = '{1,2,3,4,5,6,7}', holidays = '{}' where conversation_id = $1", [conv]);
      const m = await post(alice);
      const day = (await rows("select (now() at time zone 'Asia/Kolkata')::date::text as d"))[0].d;
      let r = await record(alice, day);
      assert(r?.status === "present" && r.check_in_message_id === m.id, `record: ${JSON.stringify(r)}`);
      await as(alice, ({ q }) => q("update public.messages set body = 'changed' where id = $1", [m.id]));
      await as(alice, ({ q }) => q("update public.messages set deleted_at = now() where id = $1", [m.id]));
      r = await record(alice, day);
      assert(r?.status === "present" && r.check_in_at, "record changed with the message");
      await as(bob, ({ q }) => q("insert into public.messages (conversation_id, sender_id, body) values ($1, $2, 'Present')", [dm, bob]));
      assert(!(await record(bob, day)), "a direct chat marked attendance");
      const seen = await as(alice, ({ one }) => one("select public.get_channel_attendance($1) as a", [conv]));
      assert(seen.a.mine.status === "present" && seen.a.can_manage === false && seen.a.marks.some((x) => x.message_id === m.id && x.mark === "present"), JSON.stringify(seen.a));
      const other = await as(alice, ({ one }) => one("select public.get_channel_attendance($1) as a", [dm]));
      assert(other.a === null, "a chat without attendance answered");
      const out = await as(mallory, ({ one }) => one("select public.get_channel_attendance($1) as a", [conv]));
      assert(out.a === null, "outsider saw attendance");
    });

    await check("a fault in attendance never stops a message", async () => {
      await db.query("alter table public.attendance_records add constraint attendance_test_fault check (status <> 'present') not valid");
      const m = await post(bob);
      assert(m.id, "message was not sent");
      await db.query("alter table public.attendance_records drop constraint attendance_test_fault");
    });

    await check("nobody can write or read the records directly, or call the marking step", async () => {
      await expectError(as(alice, ({ q }) => q("select * from public.attendance_records")), /permission denied/);
      await expectError(as(alice, ({ q }) => q("insert into public.attendance_records (user_id, day, status) values ($1, '2026-12-12', 'present')", [alice])), /permission denied/);
      await expectError(as(alice, ({ q }) => q("update public.attendance_settings set late_until = '23:00'")), /permission denied/);
      await expectError(as(alice, ({ q }) => q("select public.record_attendance($1, $2, null, now())", [conv, alice])), /permission denied/);
      await expectError(as(null, ({ q }) => q("select public.get_channel_attendance($1)", [conv]), { role: "anon" }), /permission denied/);
    });

    await check("the register and corrections are for the team's owners; corrections are logged and the person is told", async () => {
      await db.query("update public.attendance_settings set work_days = '{1,2,3,4,5,6}', holidays = '{2026-12-25}' where conversation_id = $1", [conv]);
      const register = async (user) => (await as(user, ({ one }) => one("select public.attendance_register($1, '2026-12-07', '2026-12-13') as r", [conv]))).r;
      // Attendance started here on Tuesday 8 December; bob joined the company on Wednesday the 9th.
      await db.query("update public.attendance_settings set created_at = '2026-12-08 08:00+05:30' where conversation_id = $1", [conv]);
      await db.exec("alter table public.profiles disable trigger user");
      const joined = await rows("select id, created_at from public.profiles");
      await db.query("update public.profiles set created_at = case when id = $1 then '2026-12-09 12:00+05:30'::timestamptz else '2026-01-01'::timestamptz end", [bob]);
      await expectError(register(alice), /owners and administrators/);
      await expectError(register(mallory), /owners and administrators/);
      const all = await register(manager);
      assert(!all.some((r) => r.user_id === mallory), "outsider in the register");
      for (const x of joined) await db.query("update public.profiles set created_at = $2 where id = $1", [x.id, x.created_at]);
      await db.exec("alter table public.profiles enable trigger user");
      const today = (await rows("select (now() at time zone 'Asia/Kolkata')::date::text as d"))[0].d;
      if (today >= "2026-12-13") {
        const off = (user) => all.filter((r) => r.user_id === user && r.day_off).map((r) => r.day.slice(8)).join();
        assert(all.filter((r) => r.user_id === alice).length === 7, "one row per day");
        assert(off(alice) === "07,13", `alice: ${off(alice)}`); // before the start, and Sunday
        assert(off(bob) === "07,08,13", `bob: ${off(bob)}`);
      }
      const fix = (user, person, status, note = "Was at a site visit", day = "2026-12-11") =>
        as(user, ({ q }) => q("select public.correct_attendance($1, $2, $3, $4, $5)", [conv, person, day, status, note]));
      await expectError(fix(alice, alice, "present"), /owners and administrators/);
      await expectError(fix(manager, mallory, "present"), /isn't in the attendance channel/);
      await expectError(fix(manager, bob, "present", " "), /reason/);
      await expectError(fix(manager, bob, "present", "x", "2999-01-01"), /earlier day/);
      const n = await told(bob);
      await fix(manager, bob, "present");
      const r = await record(bob, "2026-12-11");
      assert(r.status === "present" && r.corrected_by === manager && r.check_in_at === null, JSON.stringify(r));
      assert((await told(bob)) === n + 1, "bob was not told");
      const log = (await rows("select metadata from public.audit_logs where action = 'attendance.corrected' and target_id = $1", [bob]))[0];
      assert(log.metadata.from === "not marked" && log.metadata.to === "present", JSON.stringify(log));
      // The mark on the message stays what it was when HR changes the day.
      await fix(manager, bob, "leave", "Approved leave", "2026-12-08");
      const b = await record(bob, "2026-12-08");
      assert(b.status === "leave" && b.check_in_status === "present", JSON.stringify(b));
    });

    const read = async (text, today = "2026-12-28") => (await rows("select public.parse_attendance_notice($1, $2) as n", [text, today]))[0].n;
    await check("notice messages: the app's own and the same thing typed by hand; other messages are left alone", async () => {
      const is = async (text, want, today) => {
        const n = await read(text, today);
        const got = n === null ? null : n.error ? "error" : [n.kind, n.day, n.day_to === n.day ? "" : n.day_to, n.at?.slice(0, 5) ?? "", n.half ?? "", n.reason ?? ""].join("|").replace(/\|+$/, "");
        assert(got === want, `${text}: ${got} instead of ${want} ${n?.error ?? ""}`);
      };
      await is("Coming late on 29 Dec 2026. I will reach the office at 12:00 PM. Reason: Doctor visit at 9", "late_in|2026-12-29||12:00||Doctor visit at 9");
      await is("Leaving early on 2 Jan 2027. I will leave the office at 5:30 PM.", "early_out|2027-01-02||17:30");
      await is("Half day on 29 Dec 2026, first half off. Reason: Bank work", "half_day|2026-12-29|||first|Bank work");
      await is("Half day on 29 Dec 2026, second half off.", "half_day|2026-12-29|||second");
      await is("Leave on 29 Dec 2026. Reason: Family function", "leave|2026-12-29||||Family function");
      await is("Leave from 29 Dec 2026 to 31 Dec 2026.", "leave|2026-12-29|2026-12-31");
      await is("i will come to office at 12", "late_in|2026-12-28||12:00");
      await is("I will leave early at 5", "early_out|2026-12-28||17:00");
      await is("Good morning sir, I will come late tomorrow at 11.30", "late_in|2026-12-29||11:30");
      await is("Tomorrow I will be on leave\nReason - fever", "leave|2026-12-29||||fever");
      await is("I’ll be leaving early today at 5:15 pm", "early_out|2026-12-28||17:15");
      await is("on leave from 29th to 31st december", "leave|2026-12-29|2026-12-31");
      const days = async (text, want) => { const n = await read(text); const got = n.error ?? [n.day, n.day_to, (n.days ?? []).map((d) => d.slice(8)).join()].join(" "); assert(got === want, `${text}: ${got}`); };
      await days("Leave on 28 and 29 Dec 2026. Reason: Family function on 3 and 4 Jan", "2026-12-28 2026-12-29 28,29");
      await days("Leave on 28 to 31 Dec 2026.", "2026-12-28 2026-12-31 ");
      await days("Leave on 31 Dec 2026 and 1 Jan 2027.", "2026-12-31 2027-01-01 31,01");
      await days("Leave on 30 Dec 2026 to 2 Jan 2027.", "2026-12-30 2027-01-02 ");
      await days("I need to take leave on 28th, 29th and 31st december", "2026-12-28 2026-12-31 28,29,31");
      await days("i want leave today and tomorrow", "2026-12-28 2026-12-29 28,29");
      await days("Leave from 28 Dec, 2026 to 30 Dec, 2026", "2026-12-28 2026-12-30 ");
      await is("Leave on 2 Jan", "leave|2027-01-02");
      await is("Leave from 30/12/2026 to 02-01-27", "leave|2026-12-30|2027-01-02");
      for (const text of ["I am coming late due to traffic", "Half day today", "Leave from 31 Feb 2027 to 2 Mar 2027", "on leave for 3 days from 29 Dec", "Leave on 29", "leave on 28 and 29", "Half day on 29 and 30 Dec, first half off", "Coming late at 45"]) await is(text, "error");
      for (const text of ["Present", "Good morning, reached office", "Leaving for the day", "Leave the file on my desk", "Leave policy for 2027 is attached", "I left early yesterday", "Going to Bhojusar site", "Reached at 10", "He is on leave today", "Is the office open at 12?", ""]) await is(text, null);
    });

    // A notice sent at a chosen India time, the way the message trigger records it.
    const notice = async (user, at, text) => {
      const m = randomUUID();
      await db.query("alter table public.messages disable trigger messages_mark_attendance");
      await db.query("insert into public.messages (id, conversation_id, sender_id, body) values ($1, $2, $3, $4)", [m, conv, user, text]);
      await db.query("alter table public.messages enable trigger messages_mark_attendance");
      return (await rows("select public.record_attendance_notice($1, $2, $3, $4, ($5::timestamp at time zone 'Asia/Kolkata')) as r", [conv, user, m, text, at]))[0].r;
    };
    const lastTold = async (user) => (await rows("select body from public.notifications where user_id = $1 and conversation_id = $2 and kind = 'system' order by created_at desc, id limit 1", [user, conv]))[0].body;
    const active = async (user, day) => (await rows("select kind, at_time::text as at, half, reason from public.attendance_notices where user_id = $1 and day = $2 and cancelled_at is null order by kind", [user, day]));
    const clear = async () => { await db.query("delete from public.attendance_notices"); await db.query("delete from public.attendance_records"); await db.query("delete from public.notifications where conversation_id = $1", [conv]); };

    await check("coming late: the notice isn't a check-in, and arriving by the time given is Present", async () => {
      await clear();
      await save(manager);
      assert((await notice(alice, "2027-02-01 09:30", "I will come to office at 12")) === "late_in", "recorded");
      assert(!(await record(alice, "2027-02-01")), "the notice marked attendance");
      assert((await mark(alice, "2027-02-01 10:30:00")) === "too_early", "a message from the way counted");
      assert((await mark(alice, "2027-02-01 12:15:30")) === "present", "15 minutes of grace");
      assert((await notice(alice, "2027-02-01 12:20", "Coming late today at 12 PM")) === "refused", "already at work");
      assert((await notice(bob, "2027-02-01 09:30", "Coming late today at 11 AM")) === "late_in", "bob");
      assert((await mark(bob, "2027-02-01 11:16:00")) === "too_late", "after the grace it is closed");
      assert((await notice(bob, "2027-02-03 09:30", "Coming late today at 10:30 AM")) === "late_in" && (await mark(bob, "2027-02-03 10:58:00")) === "present", "a notice never shortens the day's window");
      assert((await mark(bob, "2027-02-02 11:16:00")) === "too_late", "only on that day");
    });

    await check("leaving early: check-out opens at that time; a notice sent while leaving is the check-out", async () => {
      await mark(alice, "2027-02-02 10:00:00");
      assert((await notice(alice, "2027-02-02 15:00", "I will leave early at 5")) === "early_out", "recorded");
      assert((await mark(alice, "2027-02-02 16:40:00")) === "already", "too soon");
      assert((await mark(alice, "2027-02-02 17:02:00")) === "checked_out", "5:02 PM");
      await mark(bob, "2027-02-03 10:00:00");
      assert((await notice(bob, "2027-02-03 17:05", "I am leaving early at 5 pm")) === "early_out", "recorded");
      assert((await record(bob, "2027-02-03")).check_out_at, "not checked out");
    });

    await check("late and early together: 4 a month, 2 hours each; what doesn't count is told to the sender only", async () => {
      await clear();
      const before = await told(bob);
      const refused = async (at, text, why) => {
        assert((await notice(alice, at, text)) === "refused", `${text} was counted`);
        assert(why.test(await lastTold(alice)), `${text}: ${await lastTold(alice)}`);
      };
      await refused("2027-02-01 09:00", "Coming late today at 12:30 PM", /up to 12:00 PM/);
      await refused("2027-02-01 09:00", "Leaving early today at 4 PM", /from 5:00 PM/);
      await refused("2027-02-01 09:00", "Coming late today at 10 AM", /isn't late/);
      await refused("2027-02-01 13:00", "Coming late today at 12 PM", /has passed/);
      await refused("2027-02-02 09:00", "Coming late on 1 Feb 2027 at 12 PM", /day is over/);
      await refused("2027-02-01 09:00", "Coming late on 7 Feb 2027 at 12 PM", /closed on that day/);
      assert((await notice(alice, "2027-02-01 09:00", "I will leave at 7")) === null, "7 PM is the end of the day");
      assert((await notice(alice, "2027-02-01 09:00", "Coming late on 1 Feb 2027 at 11 AM")) === "late_in", "1");
      assert((await notice(alice, "2027-02-01 09:05", "Coming late on 1 Feb 2027 at 12 PM")) === "late_in", "a new time replaces the old one");
      assert((await notice(alice, "2027-02-01 09:10", "Leaving early on 1 Feb 2027 at 5 PM")) === "early_out", "2");
      assert((await active(alice, "2027-02-01")).map((n) => n.kind + n.at).join() === "early_out17:00:00,late_in12:00:00", JSON.stringify(await active(alice, "2027-02-01")));
      assert((await notice(alice, "2027-02-01 09:10", "Coming late on 3 Feb 2027 at 12 PM")) === "late_in", "3");
      assert((await notice(alice, "2027-02-01 09:10", "Leaving early on 4 Feb 2027 at 5 PM")) === "early_out", "4");
      await refused("2027-02-01 09:10", "Coming late on 5 Feb 2027 at 12 PM", /all 4 late or early times in February/);
      assert((await notice(alice, "2027-02-01 09:10", "Coming late on 4 Feb 2027 at 11 AM")) === "refused", "a fifth on a day with one");
      assert((await notice(alice, "2027-02-01 09:10", "Coming late on 1 Mar 2027 at 11 AM")) === "late_in", "a new month starts again");
      assert((await told(bob)) === before, "someone else was told");
    });

    await check("half day and leave mark the register at once; leave skips days off", async () => {
      await clear();
      assert((await notice(alice, "2027-02-03 09:00", "Half day today, first half off. Reason: Bank")) === "half_day", "half day");
      assert((await record(alice, "2027-02-03")).status === "half_day", "not in the register");
      assert((await mark(alice, "2027-02-03 10:00:00")) === "too_early", "the first half is off");
      assert((await mark(alice, "2027-02-03 14:10:00")) === "present", "arrived at 2:10 PM");
      const r = await record(alice, "2027-02-03");
      assert(r.status === "half_day" && r.check_in_at, JSON.stringify(r));
      await mark(bob, "2027-02-03 10:00:00");
      assert((await notice(bob, "2027-02-03 11:00", "Half day today, second half off")) === "half_day", "bob");
      assert((await record(bob, "2027-02-03")).status === "half_day" && (await mark(bob, "2027-02-03 14:01:00")) === "checked_out", "bob leaves at 2:01 PM");
      // Friday to Tuesday, with a Sunday between
      assert((await notice(alice, "2027-02-03 15:00", "Leave from 5 Feb 2027 to 9 Feb 2027. Reason: Wedding")) === "leave", "leave");
      const days = (await rows("select day::text as d from public.attendance_records where user_id = $1 and status = 'leave' order by day", [alice])).map((x) => x.d.slice(8)).join();
      assert(days === "05,06,08,09", days);
      assert((await mark(alice, "2027-02-05 10:00:00")) === "already", "a message on leave marked attendance");
      assert((await notice(alice, "2027-02-03 15:01", "Leave on 15 and 17 Feb 2027.")) === "leave" && (await record(alice, "2027-02-17")).status === "leave" && !(await record(alice, "2027-02-16")), "only the named days");
      assert((await notice(alice, "2027-02-03 15:05", "Leaving early on 9 Feb 2027 at 5 PM")) === "early_out" && !(await record(alice, "2027-02-09")), "the newest notice counts");
      await as(manager, ({ q }) => q("select public.correct_attendance($1, $2, (now() at time zone 'Asia/Kolkata')::date, 'half_day', 'x')", [conv, bob]));
    });

    await check("after HR sets the day: leaving early still counts for someone at work, nothing else does", async () => {
      await clear();
      const day = (await rows("select (now() at time zone 'Asia/Kolkata')::date::text as d"))[0].d;
      await db.query("update public.attendance_settings set work_days = '{1,2,3,4,5,6,7}', holidays = '{}' where conversation_id = $1", [conv]);
      const fix = (status) => as(manager, ({ q }) => q("select public.correct_attendance($1, $2, $3, $4, 'was at work')", [conv, alice, day, status]));
      assert((await notice(alice, `${day} 09:00`, "I am on leave today")) === "leave", "leave");
      await fix("leave");
      assert((await active(alice, day)).length === 1 && (await notice(alice, `${day} 15:55`, "I will leave early at 5")) === "refused", "early on a leave set by HR");
      await fix("present");
      assert((await active(alice, day)).length === 0, "the leave message still counts");
      assert((await notice(alice, `${day} 15:55`, "Half day today, second half off")) === "refused", "a half day undid HR's correction");
      assert((await notice(alice, `${day} 15:55`, "Leaving early today at 5 PM")) === "early_out", "leaving early");
      assert((await record(alice, day)).status === "present", "HR's status changed");
      await save(manager);
    });

    await check("12 to 8 shift: HR sets it, and check-in, late, early, half day and check-out follow; others stay on 10 to 7", async () => {
      await clear();
      await save(manager);
      const shift = (who, user, second) => as(who, ({ q }) => q("select public.set_attendance_shift($1, $2, $3)", [conv, user, second]));
      await expectError(shift(alice, alice, true), /owners and administrators/);
      await expectError(shift(manager, mallory, true), /isn't in the attendance channel/);
      const before = await told(alice);
      await shift(manager, alice, true);
      await shift(manager, alice, true);
      assert((await told(alice)) === before + 1, "told once");
      const n = (await rows("select title, body from public.notifications where user_id = $1 and title like 'Your shift is now%' order by created_at desc limit 1", [alice]))[0];
      assert(n.title === "Your shift is now 12:00 PM to 8:00 PM" && n.body === "Mark your attendance between 11:00 AM and 1:00 PM.", JSON.stringify(n));

      assert((await mark(alice, "2027-03-01 10:59:00")) === "too_early" && (await mark(alice, "2027-03-01 11:00:00")) === "present", "opens at 11:00");
      assert((await mark(alice, "2027-03-02 13:00:30")) === "present" && (await mark(alice, "2027-03-03 13:01:00")) === "too_late", "closes at 1:00 PM");
      assert((await mark(bob, "2027-03-01 11:01:00")) === "too_late" && (await mark(bob, "2027-03-02 09:05:00")) === "present", "bob is on 10 to 7");
      assert((await mark(alice, "2027-03-01 18:29:00")) === "already" && (await mark(alice, "2027-03-01 18:30:00")) === "checked_out", "check-out from 6:30 PM");
      assert((await mark(alice, "2027-03-02 21:00:00")) === "checked_out", "check-out until 9:00 PM");

      // Four a month together, up to two hours each.
      assert((await notice(alice, "2027-03-04 10:00", "Coming late on 4 Mar 2027. I will reach the office at 12:00 PM.")) === "refused", "12:00 isn't late");
      assert((await notice(alice, "2027-03-04 10:00", "Coming late on 4 Mar 2027. I will reach the office at 2:15 PM.")) === "refused", "more than two hours");
      assert((await notice(alice, "2027-03-04 10:00", "Coming late on 4 Mar 2027. I will reach the office at 2:00 PM.")) === "late_in", "2:00 PM");
      assert((await mark(alice, "2027-03-04 12:59:00")) === "too_early" && (await mark(alice, "2027-03-04 14:10:00")) === "present", "present at 2:10 PM");
      assert((await notice(alice, "2027-03-05 11:00", "Leaving early on 5 Mar 2027. I will leave the office at 5:45 PM.")) === "refused", "early by more than two hours");
      assert((await notice(alice, "2027-03-05 11:00", "I will leave at 7 today")) === "early_out", "7 PM is early on this shift");
      assert((await notice(bob, "2027-03-05 10:00", "I will leave at 7 today")) === null, "and the end of the day on the other");
      for (const d of [8, 9]) assert((await notice(alice, "2027-03-05 11:00", `Leaving early on ${d} Mar 2027. I will leave the office at 6:00 PM.`)) === "early_out", `${d} Mar`);
      assert((await notice(alice, "2027-03-05 11:00", "Leaving early on 10 Mar 2027. I will leave the office at 6:00 PM.")) === "refused", "the fifth");

      // Half day at 4:00 PM.
      assert((await notice(alice, "2027-03-05 11:00", "Half day on 11 Mar 2027, first half off.")) === "half_day", "half day");
      assert((await active(alice, "2027-03-11"))[0].at === "16:00:00", "changes over at 4:00 PM");
      assert((await mark(alice, "2027-03-11 14:50:00")) === "too_early" && (await mark(alice, "2027-03-11 16:10:00")) === "present", "arrives at 4:10 PM");

      const see = async (user) => (await as(user, ({ q }) => q("select public.get_channel_attendance($1) as a", [conv])))[0].a;
      const [a, b] = [await see(alice), await see(bob)];
      assert(a.rules.office_start === "12:00" && a.rules.office_end === "20:00" && a.rules.half_day_at === "16:00" && a.checkout_until === "21:00", JSON.stringify(a.rules));
      assert(b.rules.office_start === "10:00" && b.rules.half_day_at === "14:00" && b.late_until === "11:00", JSON.stringify(b.rules));
      const reg = (await as(manager, ({ q }) => q("select public.attendance_register($1, '2027-03-01', '2027-03-01') as r", [conv])))[0].r;
      assert(reg.find((r) => r.user_id === alice).second_shift === true && reg.find((r) => r.user_id === bob).second_shift === false, "register shows the shift");

      await shift(manager, alice, false);
      assert((await active(alice, "2027-03-11"))[0].at === "14:00:00", "a coming half day moves back");
      assert((await mark(alice, "2027-03-12 09:30:00")) === "present", "back on 10 to 7");
      await clear();
    });

    await check("a real notice shows for its sender and in the register, can be cancelled in time, and HR can remove it", async () => {
      await clear();
      await db.query("update public.attendance_settings set checkin_from = '00:00', present_until = '00:01', late_until = '00:02', checkout_enabled = false, work_days = '{1,2,3,4,5,6,7}', holidays = '{}' where conversation_id = $1", [conv]);
      const day = (await rows("select to_char(now() at time zone 'Asia/Kolkata' + interval '1 day', 'FMDD Mon YYYY') as d, ((now() at time zone 'Asia/Kolkata')::date + 1)::text as iso, ((now() at time zone 'Asia/Kolkata')::date + 2)::text as next"))[0];
      const mine = async (user) => (await as(user, ({ one }) => one("select public.get_channel_attendance($1) as a", [conv]))).a;
      const cancel = (user, id) => as(user, ({ q }) => q("select public.cancel_attendance_notice($1)", [id]));
      const m = await post(alice, `Coming late on ${day.d}. I will reach the office at 12:00 PM.`);
      let a = await mine(alice);
      assert(a.my_notices.length === 1 && a.my_notices[0].can_cancel && a.my_notices[0].at === "12:00" && a.rules.short_per_month === 4, JSON.stringify(a));
      assert(a.notice_marks[0].message_id === m.id && a.notice_marks[0].cancelled === false && !a.marks.length, JSON.stringify(a.notice_marks));
      assert((await mine(bob)).my_notices.length === 0, "bob sees alice's notices as his own");
      await expectError(cancel(bob, a.my_notices[0].id), /isn't available/);
      await expectError(cancel(mallory, a.my_notices[0].id), /isn't available/);
      const reg = async () => (await as(manager, ({ one }) => one("select public.attendance_register($1, $2, $2) as r", [conv, day.iso]))).r.find((r) => r.user_id === alice);
      assert((await reg()).notices[0].kind === "late_in" && (await reg()).short_used === 1 && (await reg()).status === null, JSON.stringify(await reg()));
      await cancel(alice, a.my_notices[0].id);
      a = await mine(alice);
      assert(a.my_notices.length === 0 && a.notice_marks[0].cancelled === true && (await reg()).short_used === 0, "not cancelled");
      await post(alice, `Leave from ${day.iso.split("-").reverse().join("/")} to ${day.next.split("-").reverse().join("/")}`);
      a = await mine(alice);
      assert(a.my_notices.length === 2 && (await reg()).status === "leave", JSON.stringify(a.my_notices));
      await cancel(alice, a.my_notices[1].id);
      assert((await mine(alice)).my_notices.length === 1, "the second day was not taken off alone");
      const n = await told(alice);
      await cancel(manager, a.my_notices[0].id);
      assert((await mine(alice)).my_notices.length === 0 && (await reg()).status === null && (await told(alice)) === n + 1, "HR could not remove it");
      await expectError(as(alice, ({ q }) => q("select * from public.attendance_notices")), /permission denied/);
      await expectError(as(alice, ({ q }) => q("select public.record_attendance_notice($1, $2, null, 'on leave', now())", [conv, bob])), /permission denied/);
      await save(manager);
    });

    await check("an owner can switch attendance off but only an administrator switches it on again", async () => {
      await save(manager, { on: false });
      assert((await as(alice, ({ one }) => one("select public.get_channel_attendance($1) as a", [conv]))).a === null, "still on");
      assert((await mark(alice, "2026-12-14 09:30:00")) === null, "still marking");
      await expectError(save(manager), /administrator can turn attendance on/);
      await save(admin);
    });
  }

  console.log("\nReport and block");
  {
    const direct = (await as(alice, ({ one }) => one("select public.get_or_create_direct_conversation($1) as id", [bob]))).id;
    const send = (user, body, extra = "") =>
      as(user, ({ one }) => one(`insert into public.messages (conversation_id, sender_id, body, mentions) values ($1, $2, $3, '{${extra}}') returning id`, [direct, user, body]));
    const canPost = async (user) => (await as(user, ({ one }) => one("select public.can_post_to_conversation($1) as ok", [direct]))).ok;
    const blocked = async (user) => (await as(user, ({ one }) => one("select public.list_blocked_users() as l"))).l;

    await check("a block stops both sides in their one-to-one chat, silently, and can be undone", async () => {
      await send(bob, "before the block");
      await as(alice, ({ q }) => q("select public.block_user($1)", [bob]));
      await as(alice, ({ q }) => q("select public.block_user($1)", [bob]));
      assert(!(await canPost(bob)) && !(await canPost(alice)), "can still write");
      await expectError(send(bob, "hello?"));
      await expectError(send(alice, "hello?"));
      assert((await blocked(alice)).join() === bob && (await blocked(bob)).length === 0, "wrong list, or bob can see it");
      await expectError(as(bob, ({ q }) => q("select * from public.user_blocks")));
      await expectError(as(alice, ({ q }) => q("select public.block_user($1)", [alice])), /yourself/);
      // Bob can't lift it; alice can.
      await as(bob, ({ q }) => q("select public.unblock_user($1)", [alice]));
      assert(!(await canPost(bob)), "bob lifted the block");
      await as(alice, ({ q }) => q("select public.unblock_user($1)", [bob]));
      assert((await canPost(bob)) && (await canPost(alice)), "still blocked");
      await send(bob, "after the block");
    });

    await check("group chats go on during a block, but the blocked person's mentions don't notify", async () => {
      const group = (await as(manager, ({ one }) => one("select public.create_group_conversation($1, 'Site group') as id", [[alice, bob]]))).id;
      const mention = () => as(bob, ({ q }) => q("insert into public.messages (conversation_id, sender_id, body, mentions) values ($1, $2, 'hi', $3)", [group, bob, [alice]]));
      const told = async () => (await rows("select count(*)::int as n from public.notifications where user_id = $1 and conversation_id = $2 and kind = 'mention'", [alice, group]))[0].n;
      await mention();
      const before = await told();
      assert(before === 1, `mention normally notifies: ${before}`);
      await as(alice, ({ q }) => q("select public.block_user($1)", [bob]));
      await mention();
      assert((await told()) === before, "blocked person still notifies");
      await as(alice, ({ q }) => q("select public.unblock_user($1)", [bob]));
    });

    await check("a reported message reaches administrators with its text, and can be removed", async () => {
      const bad = (await send(bob, "something rude")).id;
      const report = (user, args) => as(user, ({ q }) => q("select public.report_content($1, $2, $3, $4)", args));
      await expectError(report(mallory, ["spam", bad, null, null]), /available/);
      await expectError(report(alice, ["boring", bad, null, null]), /reason/);
      await expectError(report(bob, ["spam", bad, null, null]), /yourself/);
      await report(alice, ["harassment", bad, null, "Please look"]);
      await report(alice, ["harassment", bad, null, null]); // twice: still one
      await report(alice, ["other", null, bob, null]); // the person
      await expectError(as(alice, ({ q }) => q("select * from public.list_reports()")), /administrators/);
      await expectError(as(manager, ({ q }) => q("select * from public.list_reports()")), /administrators/);
      await expectError(as(alice, ({ q }) => q("select * from public.content_reports")));
      const list = await as(admin, ({ q }) => q("select * from public.list_reports()"));
      assert(list.length === 2, `reports: ${list.length}`);
      const one = list.find((r) => r.message_id === bad);
      assert(one.message_text === "something rude" && one.details === "Please look" && one.reported_user_id === bob, JSON.stringify(one));
      assert((await rows("select 1 from public.notifications where user_id = $1 and title = 'New report to review'", [admin])).length === 2, "admin not told");
      await expectError(as(alice, ({ q }) => q("select public.resolve_report($1, 'dismissed')", [one.id])), /administrators/);
      await as(admin, ({ q }) => q("select public.resolve_report($1, 'action_taken', 'Spoke to them', true)", [one.id]));
      const m = (await rows("select body, deleted_at, deleted_by from public.messages where id = $1", [bad]))[0];
      assert(m.deleted_at && m.deleted_by === admin && m.body === "", JSON.stringify(m));
      await expectError(as(admin, ({ q }) => q("select public.resolve_report($1, 'dismissed')", [one.id])), /already handled/);
      const done = (await as(admin, ({ q }) => q("select * from public.list_reports(false)"))).find((r) => r.id === one.id);
      assert(done.status === "action_taken" && done.message_text === "something rude" && done.message_deleted, JSON.stringify(done));
      assert((await rows("select 1 from public.notifications where user_id = $1 and title = 'Your report was reviewed'", [alice])).length === 1, "alice not told");
      assert((await rows("select 1 from public.audit_logs where action = 'report.handled' and target_id = $1", [bob])).length === 1, "not logged");
    });

    await check("an administrator doesn't see or handle a report about themselves", async () => {
      await as(alice, ({ q }) => q("select public.report_content('other', null, $1)", [admin]));
      const id = (await rows("select id from public.content_reports where reported_user_id = $1", [admin]))[0].id;
      assert(!(await as(admin, ({ q }) => q("select * from public.list_reports()"))).some((r) => r.id === id), "visible");
      await expectError(as(admin, ({ q }) => q("select public.resolve_report($1, 'dismissed')", [id])), /available/);
    });
  }

  // --- All-sites daily report ----------------------------------------------
  {
    const card = (n) => JSON.stringify({ type: "table", title: "Report", columns: [{ header: "Plant" }], rows: [[String(n)]] });
    const day = "2026-12-25";
    const entry = async () => (await rows("insert into public.messages (conversation_id, sender_id, kind, body) values ($1, $2, 'user', 'entry') returning id", [general, alice]))[0].id;
    const save = (msg, d, reading, sun = []) =>
      service(({ q }) => q("select d::text from public.save_site_reading($1, $2, $3::jsonb, $4::jsonb) d", [msg, d, reading && JSON.stringify(reading), JSON.stringify(sun)])).then((r) => r.map((x) => x.d).sort());
    const read = (d = day) => service(({ one }) => one("select public.site_report_data($1) as v", [d])).then((r) => r?.v ?? null);
    const post = (n, d = day) => service(({ one }) => one("select public.post_site_report($1, 'Report', $2::jsonb) as id", [d, card(n)])).then((r) => r.id);

    await check("sites daily report: members can't read or post it directly; no channel, no post", async () => {
      for (const t of ["site_day_readings", "site_day_insolation", "site_report_channel"]) await expectError(as(admin, ({ q }) => q(`select * from public.${t}`)), /permission denied/);
      await expectError(as(admin, ({ q }) => q("select public.set_site_report_channel($1)", [general])), /permission denied/);
      await expectError(as(alice, ({ q }) => q("select public.post_site_report('2026-12-25', 'x', '{}'::jsonb)")), /permission denied/);
      assert((await read()) === null && (await post(1)) === null, "worked without a channel");
    });

    await check("sites daily report: one post a day, updated in place, follows corrections and deletions", async () => {
      const hook = (await service(({ one }) => one("select public.set_site_report_channel($1, $2) as id", [general, admin]))).id;
      assert((await service(({ one }) => one("select public.set_site_report_channel($1) as id", [general]))).id === hook, "made twice");
      const [m1, m2] = [await entry(), await entry()];
      assert((await save(m1, day, { site: "sadas", kwh: 100 }, [{ site: "sadas", value: 3.1 }])).join() === day, "day not returned");
      await save(m2, day, { site: "suaap", kwh: 50 });
      let v = await read();
      assert(!v.posted && v.readings.length === 2 && Number(v.insolation.sadas) === 3.1, JSON.stringify(v));
      const id = await post(1);
      assert((await post(2)) === id && (await read()).posted, "not updated in place");
      const c = (await rows("select payload, source from public.message_cards where message_id = $1", [id]))[0];
      assert(c.payload.rows[0][0] === "2" && c.source === "Sites daily report", JSON.stringify(c));
      const stamp = async () => String((await rows("select edited_at from public.messages where id = $1", [id]))[0].edited_at);
      const before = await stamp();
      await post(2);
      assert((await stamp()) === before, "marked as edited without a change");
      // A correction to another day changes both days.
      assert((await save(m2, "2026-12-24", { site: "suaap", kwh: 55 })).join() === `2026-12-24,${day}`, "moved day");
      assert((await read()).readings.length === 1 && (await read("2026-12-24")).readings.length === 1, "not moved");
      // An insolation form with the box emptied takes its reading out.
      const m3 = await entry();
      await save(m3, day, null, [{ site: "bassi", value: 2.8 }]);
      await save(m3, day, null, [{ site: "bassi", value: null }]);
      assert(!("bassi" in (await read()).insolation), "reading kept");
      await rows("update public.messages set deleted_at = now() where id = $1", [m1]);
      assert((await read()).readings.length === 0, "deleted entry counted");
      // Removing the webhook in the channel stops the report.
      await as(manager, ({ q }) => q("select public.revoke_incoming_webhook($1)", [hook]));
      assert((await read()) === null && (await post(3)) === null, "still on");
    });
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
