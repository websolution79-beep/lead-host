// Isolated database; never reads Lead Host credentials.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { PGlite } = await import(process.env.PGLITE_MODULE || "@electric-sql/pglite");
const db = await PGlite.create();
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const save = (fn, request, status = "available") => db.query(
  `select (public.${fn}($1,$2,'Appartamento','Descrizione',$3,$2)).id`, [id(request), id(8), status],
).then((result) => result.rows[0].id);
const claim = (offerId) => db.query("select * from public.claim_marketplace_gold_notification($1)", [offerId]);
const count = async (table) => (await db.query(`select count(*)::int as count from public.${table}`)).rows[0].count;

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.owner_requests (id uuid primary key);
    create table public.properties (id uuid primary key, city text);
    create table public.profiles (id uuid primary key, status text);
    create table public.property_manager_profiles (id uuid primary key, profile_id uuid, verification_status text);
    create table public.notifications (profile_id uuid, property_manager_id uuid, event_type text, title text, body text, metadata jsonb, sent_at timestamptz);
    create table public.marketplace_gold_offers (
      id uuid primary key default gen_random_uuid(), owner_request_id uuid unique not null references public.owner_requests,
      property_id uuid, title text, status text
    );
    create function public.save_marketplace_gold_offer(uuid, uuid, text, text, text, uuid)
    returns public.marketplace_gold_offers language sql as $$
      insert into public.marketplace_gold_offers(owner_request_id, property_id, title, status)
      values ($1, '${id(4)}', $3, $5) on conflict (owner_request_id)
      do update set title = excluded.title, status = excluded.status returning *;
    $$;
    insert into public.owner_requests values ('${id(1)}'), ('${id(2)}'), ('${id(3)}');
    insert into public.properties values ('${id(4)}', 'Milano');
    insert into public.profiles values ('${id(5)}','active'), ('${id(6)}','active'), ('${id(7)}','suspended');
    insert into public.property_manager_profiles values
      ('${id(15)}','${id(5)}','verified'), ('${id(16)}','${id(6)}','suspended'), ('${id(17)}','${id(7)}','verified');
  `);
  const legacy = await save("save_marketplace_gold_offer", 1);
  await db.exec(await readFile(new URL("../supabase/migrations/202612150002_marketplace_gold_notifications.sql", import.meta.url), "utf8"));
  const notifyRpc = "save_marketplace_gold_offer_with_notifications";
  assert.equal(await save(notifyRpc, 1), legacy);
  assert.equal(await count("marketplace_gold_notification_jobs"), 0);
  assert.equal((await claim(legacy)).rows.length, 0);
  await assert.rejects(save(notifyRpc, 99));
  assert.equal(await count("marketplace_gold_notification_jobs"), 0);

  const offer = await save(notifyRpc, 2);
  assert.equal(await save(notifyRpc, 2), offer);
  assert.equal(await count("marketplace_gold_notification_jobs"), 1);
  const [delivery] = (await claim(offer)).rows;
  assert.equal(delivery.city, "Milano");
  assert.equal((await claim(offer)).rows.length, 0);
  const [notice] = (await db.query("select * from public.notifications")).rows;
  assert.equal(notice.profile_id, id(5));
  assert.equal(notice.event_type, "lead.gold_available");
  assert.deepEqual(notice.metadata, { gold_offer_id: offer, href: "/app/marketplace/" + offer });
  await db.query("update public.marketplace_gold_notification_jobs set retry_at = now() where offer_id = $1", [offer]);
  assert.equal((await claim(offer)).rows.length, 1);
  assert.equal(await count("notifications"), 1);

  const closed = await save(notifyRpc, 3);
  await save(notifyRpc, 3, "closed");
  assert.equal((await claim(closed)).rows.length, 0);
  assert.equal(await count("notifications"), 1);
  for (const role of ["anon", "authenticated"]) {
    await db.exec(`set role ${role};`);
    try {
      await assert.rejects(claim(offer), { code: "42501" });
      await assert.rejects(save(notifyRpc, 1), { code: "42501" });
      await assert.rejects(count("marketplace_gold_notification_jobs"), { code: "42501" });
    } finally { await db.exec("reset role"); }
  }
  console.log("GOLD queue: legacy, new publication, retry, closed offer, and permissions passed.");
} finally {
  await db.close();
}
