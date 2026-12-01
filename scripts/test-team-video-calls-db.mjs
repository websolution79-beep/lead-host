import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const { btree_gist } = await import(process.env.PGLITE_BTREE_GIST || "@electric-sql/pglite/contrib/btree_gist");
const db = new PGlite({ extensions: { btree_gist } });
const id = n => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
try {
  await db.exec(`create schema extensions;
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.team_members(id uuid primary key);
    create table public.owner_requests(id uuid primary key);
    create table public.profiles(id uuid primary key);
    insert into public.team_members values ('${id(1)}'), ('${id(2)}');
    insert into public.owner_requests values ('${id(3)}'), ('${id(4)}'), ('${id(5)}');`);
  const migration = await readFile(new URL("../supabase/migrations/202612010001_team_video_calls.sql", import.meta.url), "utf8");
  await db.exec("begin;\n" + migration + "\ncommit;");
  const insert = (call, member, owner, start) => db.query(
    "insert into public.team_video_calls(id, member_id, owner_request_id, guest_email, starts_at, status, operation_id) values ($1,$2,$3,'demo@example.invalid',$4,'creating',$1)",
    [id(call), id(member), id(owner), start],
  );
  await insert(10, 1, 3, "2026-12-01T10:00:00Z");
  await assert.rejects(insert(11, 1, 4, "2026-12-01T10:15:00Z"), { code: "23P01" });
  await assert.rejects(insert(11, 2, 3, "2026-12-01T10:15:00Z"), { code: "23P01" });
  await insert(12, 2, 4, "2026-12-01T10:00:00Z");
  await insert(13, 1, 5, "2026-12-01T10:30:00Z");
  await db.query("update public.team_video_calls set status='moving', next_starts_at='2026-12-01T11:00:00Z' where id=$1", [id(10)]);
  await assert.rejects(insert(11, 1, 4, "2026-12-01T11:15:00Z"), { code: "23P01" });
  await assert.rejects(insert(11, 1, 4, "2026-12-01T10:15:00Z"), { code: "23P01" });
  await db.query("update public.team_video_calls set status='confirmed', starts_at=next_starts_at, next_starts_at=null where id=$1", [id(10)]);
  await insert(11, 1, 4, "2026-12-01T10:00:00Z").then(
    () => assert.fail("Guest lead must still be reserved across members"), e => assert.equal(e.code, "23P01"),
  );
  await db.query("update public.team_video_calls set status='cancelled' where id=$1", [id(12)]);
  await insert(11, 1, 4, "2026-12-01T10:00:00Z");
  const history = await db.query("select status from public.team_video_call_history where call_id=$1 order by id", [id(10)]);
  assert.deepEqual(history.rows.map(row => row.status), ["creating", "moving", "confirmed"]);
  await db.query("delete from public.owner_requests where id=$1", [id(3)]);
  assert.equal((await db.query("select owner_request_id from public.team_video_calls where id=$1", [id(10)])).rows[0].owner_request_id, null);
  await db.exec("set role authenticated");
  await assert.rejects(db.query("select * from public.team_video_hosts"), { code: "42501" });
  await assert.rejects(db.query("select * from public.team_video_calls"), { code: "42501" });
  await assert.rejects(db.query("select * from public.team_video_call_history"), { code: "42501" });
  console.log("Video calls: migration, overlap constraints, reservations, audit and isolation passed.");
} finally {
  await db.close();
}
