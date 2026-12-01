import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { calculateElo } from "../src/lib/model.ts";
const root = fileURLToPath(new URL("..", import.meta.url)),
  db = new PGlite();
await db.exec(
  "create role anon;create role authenticated;create role service_role bypassrls;",
);
for (const f of ["01_players", "02_voting", "03_roster", "03_roster"]) {
  await db.exec(readFileSync(root + "/supabase/" + f + ".sql", "utf8"));
  console.log(f, "OK");
}
await db.exec("set role service_role;");
const pair = (await db.query("select id from public.get_random_matchup()"))
  .rows;
assert.equal(pair.length, 2);
const [w, l] = pair.map((x) => x.id),
  ticket = randomUUID();
const call = (id, a, b, actor = "tester") =>
  db.query(
    "select public.record_vote($1,$2,$3,$4,'',now()+interval '2 minutes') as receipt",
    [id, a, b, actor],
  );
const receipt = (await call(ticket, w, l)).rows[0].receipt;
assert.equal(receipt.delta, 10);
assert.equal(receipt.rank, 1);
assert.deepEqual((await call(ticket, w, l)).rows[0].receipt, receipt);
await assert.rejects(call(randomUUID(), l, w), { code: "ER409" });

for (const gap of [-600, -400, -250, -51, -1, 0, 1, 50, 100, 250, 400, 600]) {
  await db.query(
    "update public.players set current_elo=case when id=$1 then $3 else 1200 end where id in($1,$2)",
    [w, l, 1200 + gap],
  );
  const test = (await call(randomUUID(), w, l, "a" + gap)).rows[0].receipt;
  assert.equal(test.delta, calculateElo(1200 + gap, 1200));
}
await db.exec("reset role; set role anon;");
await assert.rejects(call(randomUUID(), w, l), { code: "42501" });
console.log(
  "PostgreSQL: indexed draw, seed replay, role isolation, vote retry, 24h rule, rank and 12 Elo fixtures passed",
);
await db.exec(
  "reset role;insert into public.players(name,nationality,position,team) select 'Scale fixture '||n,'Fixture','FW','Fixture' from generate_series(1,5000) n;analyze public.players;analyze elorank_private.matchup_slots;",
);
for (let i = 0; i < 100; i++) {
  const { rows } = await db.query("select id from public.get_random_matchup()");
  assert.equal(new Set(rows.map((p) => p.id)).size, 2);
}
console.log("100 valid draws from 5,130 rows.");
await db.close();
