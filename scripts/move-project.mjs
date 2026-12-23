// Moves Diwakar Connect from one Supabase project to another (for example from
// Tokyo to a new project in Mumbai): the database structure, all data, sign-in
// accounts (same passwords) and stored files. The old project is only read.
//
// Steps, in order (see docs/MOVE-TO-MUMBAI.md):
//   node scripts/move-project.mjs check     both databases reachable, what will be copied
//   node scripts/move-project.mjs schema    apply supabase/migrations to the NEW project
//   node scripts/move-project.mjs data      copy all rows (NEW must be empty: it is overwritten)
//   node scripts/move-project.mjs storage   copy stored files (can be run again; skips copied files)
//   node scripts/move-project.mjs verify    compare row and file counts
//
// Settings come from environment variables, or a file named .env.move in the
// repository folder (KEY=value lines):
//   OLD_DB_URL        old project's database connection string (Session pooler)
//   NEW_DB_URL        new project's database connection string (Session pooler)
//   NEW_PROJECT_REF   new project's ID: a safety check, the data step only writes there
//   OLD_SUPABASE_URL, OLD_SECRET_KEY   old project URL and secret (service_role) key
//   NEW_SUPABASE_URL, NEW_SECRET_KEY   new project URL and secret (service_role) key

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const root = process.cwd();
const step = process.argv[2];
const FORCE = process.argv.includes("--force");
const BATCH = 500;

// Sign-in accounts. Sessions, refresh tokens and logs are left behind: everyone
// signs in again once on the new project, with the same password.
const AUTH_TABLES = ["auth.users", "auth.identities", "auth.mfa_factors"];

loadEnvFile(join(root, ".env.move"));

function loadEnvFile(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}

function need(name) {
  const value = process.env[name];
  if (!value) fail(`Set ${name} (in .env.move or the environment). See docs/MOVE-TO-MUMBAI.md.`);
  return value;
}

function client(url) {
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url) || url.includes("host=/");
  return new pg.Client({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false } });
}

/** Refuse to write anywhere but the new project. */
function guard() {
  const oldUrl = need("OLD_DB_URL");
  const newUrl = need("NEW_DB_URL");
  const ref = need("NEW_PROJECT_REF");
  if (!newUrl.includes(ref)) fail(`Safety check: NEW_DB_URL does not contain NEW_PROJECT_REF (${ref}).`);
  if (oldUrl.includes(ref)) fail("Safety check: OLD_DB_URL points at the new project. Check the two URLs.");
  if (oldUrl === newUrl) fail("Safety check: OLD_DB_URL and NEW_DB_URL are the same.");
  return { oldUrl, newUrl };
}

const q = (ident) => ident.split(".").map((p) => `"${p.replace(/"/g, '""')}"`).join(".");

async function publicTables(db) {
  const { rows } = await db.query(
    "select schemaname || '.' || tablename as t from pg_tables where schemaname = 'public' order by tablename",
  );
  return rows.map((r) => r.t);
}

async function existingTables(db, names) {
  const { rows } = await db.query("select t from unnest($1::text[]) t where to_regclass(t) is not null", [names]);
  return rows.map((r) => r.t);
}

/** Columns a row can be inserted into (not generated). */
async function columns(db, table) {
  const { rows } = await db.query(
    `select attname from pg_attribute
     where attrelid = $1::regclass and attnum > 0 and not attisdropped and attgenerated = ''
     order by attnum`,
    [table],
  );
  return rows.map((r) => r.attname);
}

async function count(db, table) {
  const { rows } = await db.query(`select count(*)::bigint as n from ${q(table)}`);
  return Number(rows[0].n);
}

// ---------------------------------------------------------------------------

async function check() {
  const { oldUrl, newUrl } = guard();
  const oldDb = client(oldUrl);
  const newDb = client(newUrl);
  await oldDb.connect().catch((e) => fail(`Can't connect to the OLD database: ${e.message}`));
  await newDb.connect().catch((e) => fail(`Can't connect to the NEW database: ${e.message}`));
  const tables = await publicTables(oldDb);
  let rowsTotal = 0;
  for (const t of tables) rowsTotal += await count(oldDb, t);
  const users = await count(oldDb, "auth.users");
  const files = (await existingTables(oldDb, ["storage.objects"])).length ? await count(oldDb, "storage.objects") : 0;
  const newUsers = (await existingTables(newDb, ["auth.users"])).length ? await count(newDb, "auth.users") : 0;
  const newTables = await publicTables(newDb);
  console.log(`OLD: ${tables.length} tables, ${rowsTotal} rows, ${users} sign-in accounts, ${files} stored files`);
  console.log(`NEW: ${newTables.length} tables, ${newUsers} sign-in accounts`);
  if (newUsers > 0) console.log("! The NEW project already has accounts. The data step overwrites the NEW project.");
  if (newTables.length === 0) console.log("Next: node scripts/move-project.mjs schema");
  else console.log("Next: node scripts/move-project.mjs data");
  await oldDb.end();
  await newDb.end();
}

async function schema() {
  const { newUrl } = guard();
  const db = client(newUrl);
  await db.connect().catch((e) => fail(`Can't connect to the NEW database: ${e.message}`));
  await db.query(`
    create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);
  `);
  const applied = new Set((await db.query("select version from supabase_migrations.schema_migrations")).rows.map((r) => r.version));
  const dir = join(root, "supabase", "migrations");
  for (const file of readdirSync(dir).filter((f) => /^\d+_.+\.sql$/.test(f)).sort()) {
    const [version, ...rest] = file.replace(/\.sql$/, "").split("_");
    if (applied.has(version)) {
      console.log(`  skip   ${file}`);
      continue;
    }
    const sql = readFileSync(join(dir, file), "utf8");
    try {
      await db.query("begin");
      await db.query(sql);
      await db.query("insert into supabase_migrations.schema_migrations (version, statements, name) values ($1, $2, $3)", [
        version,
        [sql],
        rest.join("_"),
      ]);
      await db.query("commit");
      console.log(`  apply  ${file}`);
    } catch (error) {
      await db.query("rollback");
      fail(`${file} failed and was rolled back: ${error.message}`);
    }
  }
  console.log("Structure is ready. Next: node scripts/move-project.mjs data");
  await db.end();
}

async function data() {
  const { oldUrl, newUrl } = guard();
  const oldDb = client(oldUrl);
  const newDb = client(newUrl);
  await oldDb.connect().catch((e) => fail(`Can't connect to the OLD database: ${e.message}`));
  await newDb.connect().catch((e) => fail(`Can't connect to the NEW database: ${e.message}`));

  const tables = await publicTables(oldDb);
  const newTables = new Set(await publicTables(newDb));
  const missing = tables.filter((t) => !newTables.has(t));
  if (missing.length) fail(`The NEW project is missing tables: ${missing.join(", ")}. Run the schema step first.`);
  if (newTables.size === 0) fail("The NEW project has no tables. Run the schema step first.");
  const newUsers = await count(newDb, "auth.users");
  if (newUsers > 0 && !FORCE) {
    fail(`The NEW project already has ${newUsers} sign-in accounts. To overwrite it anyway, add --force.`);
  }
  const authTables = await existingTables(oldDb, AUTH_TABLES);
  const authInNew = new Set(await existingTables(newDb, authTables));

  // Read everything from one consistent snapshot of the old database.
  await oldDb.query("begin transaction isolation level repeatable read read only");
  // Write everything in one transaction: if anything fails, the new project is unchanged.
  await newDb.query("begin");
  try {
    // Skip triggers and foreign-key checks while copying (rows arrive in table order).
    await newDb.query("set local session_replication_role = replica");
    if (newUsers > 0) for (const t of [...authInNew].reverse()) await newDb.query(`delete from ${q(t)}`);
    await newDb.query(`truncate table ${tables.map(q).join(", ")} restart identity cascade`);

    const order = [...authTables.filter((t) => authInNew.has(t)), ...tables];
    let total = 0;
    for (const table of order) {
      const oldCols = new Set(await columns(oldDb, table));
      const cols = (await columns(newDb, table)).filter((c) => oldCols.has(c));
      const list = cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(", ");
      const cursor = `c_${table.replace(/\W/g, "_")}`;
      // Rows travel as JSON made by Postgres itself, so timestamps keep their
      // microseconds and numbers keep full precision.
      await oldDb.query(
        `declare ${cursor} no scroll cursor for select row_to_json(x)::text as j from (select ${list} from ${q(table)}) x`,
      );
      let copied = 0;
      for (;;) {
        const { rows } = await oldDb.query(`fetch ${BATCH} from ${cursor}`);
        if (rows.length === 0) break;
        await newDb.query(
          `insert into ${q(table)} (${list}) overriding system value
           select ${list} from json_populate_recordset(null::${q(table)}, $1::json)`,
          [`[${rows.map((r) => r.j).join(",")}]`],
        );
        copied += rows.length;
      }
      await oldDb.query(`close ${cursor}`);
      total += copied;
      console.log(`  ${String(copied).padStart(8)}  ${table}`);
    }

    // Serial / identity columns continue after the copied rows.
    const { rows: seqs } = await newDb.query(`
      select s.oid::regclass::text as seq, t.oid::regclass::text as tbl, a.attname as col
      from pg_class s
      join pg_depend d on d.objid = s.oid and d.deptype in ('a', 'i')
      join pg_class t on t.oid = d.refobjid
      join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
      join pg_namespace n on n.oid = t.relnamespace
      where s.relkind = 'S' and n.nspname = 'public'`);
    for (const s of seqs) {
      await newDb.query(
        `select setval($1::regclass, coalesce((select max("${s.col}") from ${s.tbl}), 1), (select count(*) > 0 from ${s.tbl}))`,
        [s.seq],
      );
    }

    await newDb.query("commit");
    await oldDb.query("commit");
    console.log(`Copied ${total} rows. Next: node scripts/move-project.mjs storage`);
  } catch (error) {
    await newDb.query("rollback").catch(() => undefined);
    await oldDb.query("rollback").catch(() => undefined);
    fail(`Copy failed; the NEW project was left unchanged.\n  ${error.message}`);
  } finally {
    await oldDb.end();
    await newDb.end();
  }
}

async function storage() {
  const { oldUrl, newUrl } = guard();
  const ref = need("NEW_PROJECT_REF");
  const oldApi = need("OLD_SUPABASE_URL").replace(/\/$/, "");
  const newApi = need("NEW_SUPABASE_URL").replace(/\/$/, "");
  if (!newApi.includes(ref)) fail(`Safety check: NEW_SUPABASE_URL does not contain NEW_PROJECT_REF (${ref}).`);
  const oldKey = need("OLD_SECRET_KEY");
  const newKey = need("NEW_SECRET_KEY");
  const { createClient } = await import("@supabase/supabase-js");
  const from = createClient(oldApi, oldKey, { auth: { persistSession: false } });
  const to = createClient(newApi, newKey, { auth: { persistSession: false } });

  const oldDb = client(oldUrl);
  const newDb = client(newUrl);
  await oldDb.connect().catch((e) => fail(`Can't connect to the OLD database: ${e.message}`));
  await newDb.connect().catch((e) => fail(`Can't connect to the NEW database: ${e.message}`));

  const { rows: buckets } = await oldDb.query("select id, public, file_size_limit, allowed_mime_types from storage.buckets");
  const { rows: haveBuckets } = await newDb.query("select id from storage.buckets");
  const have = new Set(haveBuckets.map((b) => b.id));
  for (const b of buckets) {
    if (have.has(b.id)) continue;
    const { error } = await to.storage.createBucket(b.id, {
      public: b.public,
      fileSizeLimit: b.file_size_limit ?? undefined,
      allowedMimeTypes: b.allowed_mime_types ?? undefined,
    });
    if (error) fail(`Couldn't create bucket ${b.id} in the NEW project: ${error.message}`);
    console.log(`  created bucket ${b.id}`);
  }

  const { rows: files } = await oldDb.query(
    "select bucket_id, name, metadata->>'mimetype' as type from storage.objects where name not like '%.emptyFolderPlaceholder' order by bucket_id, name",
  );
  const { rows: done } = await newDb.query("select bucket_id || '/' || name as k from storage.objects");
  const copied = new Set(done.map((r) => r.k));
  const todo = files.filter((f) => !copied.has(`${f.bucket_id}/${f.name}`));
  console.log(`${files.length} files in the OLD project, ${files.length - todo.length} already copied, ${todo.length} to copy`);
  await oldDb.end();
  await newDb.end();

  let ok = 0;
  const failed = [];
  const worker = async () => {
    for (;;) {
      const f = todo.shift();
      if (!f) return;
      const { data: blob, error } = await from.storage.from(f.bucket_id).download(f.name);
      if (error || !blob) {
        failed.push(`${f.bucket_id}/${f.name}: download: ${error?.message}`);
        continue;
      }
      const up = await to.storage.from(f.bucket_id).upload(f.name, blob, { upsert: true, contentType: f.type ?? undefined });
      if (up.error) failed.push(`${f.bucket_id}/${f.name}: upload: ${up.error.message}`);
      else if (++ok % 50 === 0) console.log(`  ${ok} copied`);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  console.log(`Copied ${ok} files.`);
  if (failed.length) {
    console.log(`${failed.length} failed (run this step again to retry them):`);
    for (const f of failed.slice(0, 20)) console.log(`  ${f}`);
    process.exitCode = 1;
  } else {
    console.log("Next: node scripts/move-project.mjs verify");
  }
}

async function verify() {
  const { oldUrl, newUrl } = guard();
  const oldDb = client(oldUrl);
  const newDb = client(newUrl);
  await oldDb.connect().catch((e) => fail(`Can't connect to the OLD database: ${e.message}`));
  await newDb.connect().catch((e) => fail(`Can't connect to the NEW database: ${e.message}`));
  const tables = [...(await existingTables(oldDb, AUTH_TABLES)), ...(await publicTables(oldDb))];
  let bad = 0;
  for (const t of tables) {
    const a = await count(oldDb, t);
    const b = (await existingTables(newDb, [t])).length ? await count(newDb, t) : -1;
    if (a !== b) bad++;
    console.log(`  ${a === b ? "ok  " : "DIFF"}  ${t.padEnd(40)} old ${a}  new ${b}`);
  }
  if ((await existingTables(oldDb, ["storage.objects"])).length) {
    const sql = "select bucket_id, count(*)::int n from storage.objects where name not like '%.emptyFolderPlaceholder' group by 1";
    const a = new Map((await oldDb.query(sql)).rows.map((r) => [r.bucket_id, r.n]));
    const b = new Map((await newDb.query(sql)).rows.map((r) => [r.bucket_id, r.n]));
    for (const [bucket, n] of a) {
      const m = b.get(bucket) ?? 0;
      if (n !== m) bad++;
      console.log(`  ${n === m ? "ok  " : "DIFF"}  ${("files: " + bucket).padEnd(40)} old ${n}  new ${m}`);
    }
  }
  console.log(bad ? `\n${bad} difference(s). Re-run the data or storage step, or ask for help.` : "\nEverything matches.");
  if (bad) process.exitCode = 1;
  await oldDb.end();
  await newDb.end();
}

const steps = { check, schema, data, storage, verify };
if (!steps[step]) {
  console.log("Usage: node scripts/move-project.mjs check|schema|data|storage|verify   (see docs/MOVE-TO-MUMBAI.md)");
  process.exit(step ? 1 : 0);
}
await steps[step]();
