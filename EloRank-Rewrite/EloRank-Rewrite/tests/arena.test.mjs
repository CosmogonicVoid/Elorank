import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { calculateElo } from "../src/lib/model.ts";
import { roster } from "../src/lib/roster.ts";
import { openLocal } from "../src/lib/local.ts";
import { handle } from "../src/lib/api.ts";

process.env.ELORANK_MODE = "local";
process.env.ELORANK_LOCAL_DIR = mkdtempSync(join(tmpdir(), "elorank-test-"));
const url = "http://localhost/api/battle";
test("editorial roster, sourced entries and assets", () => {
  assert.equal(roster.length, 130);
  assert.equal(new Set(roster.map((p) => p.id)).size, 130);
  assert.equal(roster.filter((p) => p.is_legend).length, 100);
  for (const p of roster) {
    assert.ok(p.source.startsWith("https://"));
    assert.ok(p.detail && p.years.length);
    assert.ok(p.source_id.startsWith("P-") || p.source_id.startsWith("UEFA-"));
    assert.ok(p.image_url && existsSync("public" + p.image_url));
  }
});
test("symmetric near-even and dramatic upset", () => {
  for (const gap of [0, 1, -1])
    assert.equal(calculateElo(1200 + gap, 1200), 10);
  assert.equal(calculateElo(1600, 1000), 1);
  assert.equal(calculateElo(1000, 1600), 39);
});
test("atomic receipt, daily duplicate protection, expiry, restart persistence and rate limit", async () => {
  const file = join(process.env.ELORANK_LOCAL_DIR, "store.sqlite"),
    store = openLocal(file);
  const winner = roster[0].id,
    actor = randomUUID();
  const v = {
    winner,
    loser: roster[1].id,
    ticket: randomUUID(),
    expires: Date.now() + 60000,
    actor,
    network: "",
  };
  const [a, b] = await Promise.all([store.vote(v), store.vote(v)]);
  assert.deepEqual(a, b);
  assert.equal(a.delta, 10);
  await assert.rejects(store.vote({ ...v, winner: v.loser, loser: winner }), {
    status: 409,
  });
  await assert.rejects(store.vote({ ...v, ticket: randomUUID() }), {
    status: 409,
  });
  await assert.rejects(store.vote({ ...v, ticket: randomUUID(), expires: 0 }), {
    status: 410,
  });
  const reopened = openLocal(file),
    [standing] = await reopened.standings([winner]);
  assert.equal(standing.total_votes, 1);
  for (let i = 2; i <= 30; i++)
    await store.vote({ ...v, ticket: randomUUID(), loser: roster[i].id });
  await assert.rejects(
    store.vote({ ...v, ticket: randomUUID(), loser: roster[32].id }),
    { status: 429 },
  );
  const all = await store.standings();
  assert.equal(
    all.reduce((n, p) => n + p.current_elo, 0),
    1200 * all.length,
  );
});
test("API gives two players, binds tickets to sessions, updates searchable ranks and profiles", async () => {
  const get = (q) => handle(new Request(url + "?" + q));
  const res = await get("daily=1");
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie").split(";")[0],
    round = await res.json();
  assert.equal(new Set(round.cards.map((p) => p.id)).size, 2);
  const [w, l] = round.cards;
  const post = (ticket, winner, c = cookie) =>
    handle(
      new Request(url, {
        method: "POST",
        headers: { cookie: c, "content-type": "application/json" },
        body: JSON.stringify({ ticket, winner }),
      }),
    );
  assert.equal((await post(round.ticket, w.id, "")).status, 403);
  assert.equal((await post(round.ticket + "x", w.id)).status, 400);
  assert.equal((await post(round.ticket, "other")).status, 403);
  const valid = await post(round.ticket, w.id);
  assert.equal(valid.status, 200);
  assert.deepEqual(
    await valid.json(),
    await (await post(round.ticket, w.id)).json(),
  );
  const player = (await (await get("action=profile&id=" + w.id)).json()).player;
  assert.equal(player.wins, 1);
  assert.equal(player.rank, 1);
  const board = await (
    await get("action=board&q=" + encodeURIComponent(w.name))
  ).json();
  assert.ok(board.players.some((p) => p.id === w.id));
  const pair = await (await get("pair=" + w.id + "." + l.id)).json();
  assert.deepEqual(pair.cards.map((p) => p.id).sort(), [w.id, l.id].sort());
  assert.equal((await get("pair=" + w.id + "." + w.id)).status, 400);
  const next = await (await get("recent=" + [w.id, l.id].join(","))).json();
  assert.ok(next.cards.every((p) => p.id !== w.id && p.id !== l.id));
});
