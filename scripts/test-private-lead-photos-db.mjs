// Isolated PostgreSQL fixture; does not contact the live project.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db = await PGlite.create();
try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (bucket_id text, name text);
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated, service_role;
    grant select, insert on storage.objects to anon, authenticated, service_role;
    create policy existing_open_bucket_access on storage.objects for all to anon, authenticated using (true) with check (true);
    create table public.owner_requests (id uuid primary key);
    create table public.profiles (id uuid primary key);
  `);
  await db.exec(await readFile(new URL("../supabase/migrations/202612090001_private_owner_request_photos.sql", import.meta.url), "utf8"));
  const [ownerId, otherOwner, actor] = Array.from({ length: 3 }, () => randomUUID());
  await db.query("insert into owner_requests values ($1), ($2)", [ownerId, otherOwner]);
  await db.query("insert into profiles values ($1)", [actor]);
  await db.exec("insert into storage.objects values ('lead-property-photos','private.webp'), ('public-fixture','public.png')");
  const [bucket] = (await db.query("select public, file_size_limit, allowed_mime_types from storage.buckets")).rows;
  assert.equal(bucket.public, false);
  assert.equal(Number(bucket.file_size_limit), 2 * 1024 * 1024);
  assert.deepEqual(bucket.allowed_mime_types, ["image/webp"]);

  const attach = (lead = ownerId) =>
    db.query("select attach_owner_request_photo($1,$2,$3)", [lead, randomUUID(), actor]);
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role}`);
    try {
      const { rows } = await db.query("select name from storage.objects");
      assert.deepEqual(rows, [{ name: "public.png" }]);
      await assert.rejects(db.exec("insert into storage.objects values ('lead-property-photos','new.webp')"), /row-level security/);
      await assert.rejects(db.exec("select * from owner_request_photos"), /permission denied/);
      await assert.rejects(attach(), /permission denied/);
    } finally { await db.exec("reset role"); }
  }
  await db.exec("set role service_role");
  assert.equal((await db.query("select * from storage.objects")).rows.length, 2);
  for (let i = 0; i < 20; i++) await attach();
  await assert.rejects(attach(), /lead_photo_limit/);
  await attach(otherOwner);
  assert.equal((await db.query("select id from owner_request_photos where owner_request_id=$1", [ownerId])).rows.length, 20);
  assert.equal((await db.query("select id from owner_request_photos where owner_request_id=$1", [otherOwner])).rows.length, 1);
  console.log("Private photo bucket, access isolation and per-lead limit verified.");
} finally {
  await db.close();
}
