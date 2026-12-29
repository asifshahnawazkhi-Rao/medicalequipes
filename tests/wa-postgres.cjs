// Run with NODE_PATH pointing at a temporary pg install and PostgreSQL binaries
// on PATH. Never connects to a configured database. Only connects to its own random loopback port.
const { Client } = require("pg");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const assert = require("node:assert/strict");
const dir = mkdtempSync("/tmp/medical-wa-");
const clients = [];
const { randomInt, randomUUID } = require("node:crypto");
const port = randomInt(20000, 49000),
  password = randomUUID();
require("node:fs").writeFileSync(dir + "/password", password, { mode: 0o600 });
async function connect() {
  const c = new Client({
    host: "127.0.0.1",
    port,
    password,
    ssl: false,
    database: "postgres",
    user: "postgres",
  });
  await c.connect();
  clients.push(c);
  return c;
}
async function main() {
  const cluster = ["-D", dir + "/data"];
  execFileSync("initdb", [
    ...cluster,
    "-U",
    "postgres",
    "-A",
    "scram-sha-256",
    "--pwfile=" + dir + "/password",
    "--no-locale",
    "--encoding=UTF8",
  ]);
  execFileSync("pg_ctl", [
    ...cluster,
    "-l",
    dir + "/log",
    "-o",
    "-k '' -h 127.0.0.1 -p " + port,
    "-w",
    "start",
  ]);
  try {
    const a = await connect(),
      b = await connect();
    const sql = (s, params = []) => a.query(s, params);
    await sql(`create role anon;create role authenticated;create role service_role bypassrls;
 create schema auth;create function auth.uid() returns uuid language sql as 'select null::uuid';
 create table profiles(id uuid,role text);create schema storage;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(bucket_id text);alter table storage.objects enable row level security;
 create policy broad_access on storage.objects for all using(true) with check(true);
 grant usage on schema storage to anon, authenticated;
 grant select,insert on storage.objects to anon,authenticated;
 insert into storage.objects values('wa-private'),('other');`);
    for (const f of ["messages", "phase2", "phase2"])
      await sql(readFileSync("supabase/whatsapp-" + f + ".sql", "utf8"));
    const { rows } =
      await sql(`insert into whatsapp_messages(message_id,sender_phone,message_type,is_authorized_sender,raw_event)
 select i::text,'1','text',i<3,'{}' from generate_series(1,3) as i returning id,message_id`);
    const [first, second, bad] = rows
      .sort((a, b) => a.message_id.localeCompare(b.message_id))
      .map((x) => x.id);
    for (const role of ["anon", "authenticated"]) {
      await sql("set role " + role);
      assert.deepEqual((await sql("select * from storage.objects")).rows, [
        { bucket_id: "other" },
      ]);
      await assert.rejects(
        sql("insert into storage.objects values ('wa-private')"),
        /row-level security/,
      );
      for (const q of [
        "select * from wa_jobs",
        "select wa_enqueue('{}','analyze')",
        "select wa_take(null,false)",
        "select * from whatsapp_messages",
      ])
        await assert.rejects(sql(q), /permission denied/);
      await sql("reset role");
    }
    console.log(
      "PASS migration replay, anonymous and authenticated storage isolation under permissive policy, job ACLs",
    );
    await sql("set role service_role");
    await b.query("set role service_role");
    const enqueue = async (c, ids, kind = "analyze") =>
      (await c.query("select public.wa_enqueue($1,$2) t", [ids, kind])).rows[0]
        .t;
    const take = async (c, ticket, cancel = false) =>
      (await c.query("select * from public.wa_take($1,$2)", [ticket, cancel]))
        .rows;
    await assert.rejects(enqueue(a, [bad]), /Invalid sources/);
    await assert.rejects(enqueue(a, [first, first]), /Invalid sources/);
    const tokens = await Promise.all([
      enqueue(a, [first, second]),
      enqueue(b, [second, first]),
    ]);
    assert.equal(tokens.filter(Boolean).length, 1);
    assert.equal(await enqueue(a, [first], "download"), null);
    const t = tokens.find(Boolean);
    const claimed = (await Promise.all([take(a, t), take(b, t)])).flat();
    assert.equal(claimed.length, 1);
    assert.equal((await take(a, t, true)).length, 0);
    await sql("update wa_jobs set state='failed'");
    const retry = await enqueue(b, [second, first]);
    assert.ok(retry && retry !== t);
    console.log(
      "PASS service_role, unauthorized rejection, simultaneous reversed enqueue, overlap, claim replay, failure retry",
    );
    await sql(
      "reset role;alter table wa_jobs disable trigger wa_revision;update wa_jobs set updated_at=now()-interval '18 minutes';alter table wa_jobs enable trigger wa_revision;set role service_role",
    );
    assert.equal((await take(a, retry)).length, 0);
    const next = await enqueue(a, [first, second]);
    assert.ok(next && next !== retry);
    assert.equal((await take(a, retry)).length, 0);
    const [fresh] = await take(a, next);
    const finish = (c, v) =>
      c.query("update wa_jobs set state='ready' where revision=$1", [v]);
    assert.equal((await finish(a, claimed[0].revision)).rowCount, 0);
    assert.equal((await finish(a, fresh.revision)).rowCount, 1);
    assert.equal(await enqueue(a, [first, second]), null);
    assert.equal(
      (
        await sql(
          "select count(*) n from whatsapp_messages where processing_status='processed'",
        )
      ).rows[0].n,
      "2",
    );
    const v = (await sql("select revision from wa_jobs")).rows[0].revision;
    const edits = await Promise.all([finish(a, v), finish(b, v)]);
    assert.equal(edits[0].rowCount + edits[1].rowCount, 1);
    console.log(
      "PASS expired ticket, stale recovery, superseded worker rejection, status trigger, completed deduplication, concurrent edits",
    );
  } finally {
    await Promise.all(clients.map((c) => c.end()));
    execFileSync("pg_ctl", [...cluster, "-m", "fast", "-w", "stop"]);
    rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
