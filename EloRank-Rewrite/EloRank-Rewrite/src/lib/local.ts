import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomInt } from "node:crypto";
import { ApiError, calculateElo } from "./model.ts";
import type { Standing, Store, Vote, Receipt } from "./model.ts";
import { roster } from "./roster.ts";

export function openLocal(path: string): Store {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS players(id TEXT PRIMARY KEY,current_elo INTEGER DEFAULT 1200,wins INTEGER DEFAULT 0,losses INTEGER DEFAULT 0,total_votes INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS rating ON players(current_elo DESC,id);
    CREATE TABLE IF NOT EXISTS receipts(ticket TEXT PRIMARY KEY, actor TEXT,network TEXT,created INTEGER,receipt TEXT);
    CREATE TABLE IF NOT EXISTS pair_votes(actor TEXT,pair TEXT,last_vote INTEGER,PRIMARY KEY(actor,pair));
    CREATE INDEX IF NOT EXISTS actor_time ON receipts(actor,created);
    CREATE INDEX IF NOT EXISTS network_time ON receipts(network,created);`);
  const seed = db.prepare("INSERT OR IGNORE INTO players(id) VALUES(?)");
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const p of roster) seed.run(p.id);
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  const rank = db.prepare(
    "SELECT 1+count(*) AS rank FROM players WHERE current_elo>?",
  );
  function rankOf(elo: number) {
    return Number(rank.get(elo)?.rank);
  }
  return {
    async standings(ids) {
      if (ids && !ids.length) return [];
      const sql = ids
        ? "SELECT * FROM players WHERE id IN (" +
          ids.map(() => "?").join(",") +
          ")"
        : "SELECT *,rank() OVER(ORDER BY current_elo DESC) AS rank FROM players ORDER BY current_elo DESC,id";
      return db.prepare(sql).all(...(ids ?? [])) as unknown as Standing[];
    },
    async randomPair() {
      if (roster.length < 2) return [];
      const a = randomInt(roster.length),
        b = randomInt(roster.length - 1);
      return [roster[a].id, roster[b >= a ? b + 1 : b].id];
    },
    async vote(v: Vote) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const prior = db
          .prepare("SELECT receipt FROM receipts WHERE ticket=?")
          .get(v.ticket);
        if (prior) {
          const receipt = JSON.parse(String(prior.receipt)) as Receipt;
          if (receipt.winner !== v.winner)
            throw new ApiError(409, "This pair already has a result.");
          db.exec("COMMIT");
          return receipt;
        }
        if (Date.now() > v.expires)
          throw new ApiError(410, "Round expired. Draw another pair.");
        const pair = [v.winner, v.loser].sort().join(".");
        const last = db
          .prepare("SELECT last_vote FROM pair_votes WHERE actor=? AND pair=?")
          .get(v.actor, pair);
        if (last && Number(last.last_vote) > Date.now() - 86400000)
          throw new ApiError(
            409,
            "You voted on this pair in the last 24 hours. Draw another pair.",
          );
        const since = Date.now() - 60000;
        const count = (sql: string, key: string) =>
          Number(db.prepare(sql).get(key, since)?.n);
        if (
          count(
            "SELECT count(*) n FROM receipts WHERE actor=? AND created>?",
            v.actor,
          ) >= 30 ||
          (v.network &&
            count(
              "SELECT count(*) n FROM receipts WHERE network=? AND created>?",
              v.network,
            ) >= 120)
        )
          throw new ApiError(
            429,
            "Voting limit reached. Try again in one minute.",
          );
        const get = db.prepare("SELECT current_elo FROM players WHERE id=?");
        const w = Number(get.get(v.winner)?.current_elo),
          l = Number(get.get(v.loser)?.current_elo);
        if (!Number.isFinite(w + l))
          throw new ApiError(410, "Player unavailable.");
        const delta = calculateElo(w, l),
          previousRank = rankOf(w);
        db.prepare(
          "UPDATE players SET current_elo=?,wins=wins+1,total_votes=total_votes+1 WHERE id=?",
        ).run(w + delta, v.winner);
        db.prepare(
          "UPDATE players SET current_elo=?,losses=losses+1,total_votes=total_votes+1 WHERE id=?",
        ).run(l - delta, v.loser);
        const receipt = {
          winner: v.winner,
          loser: v.loser,
          delta,
          winnerElo: w + delta,
          loserElo: l - delta,
          previousRank,
          rank: rankOf(w + delta),
        };
        db.prepare("INSERT OR REPLACE INTO pair_votes VALUES(?,?,?)").run(
          v.actor,
          pair,
          Date.now(),
        );
        db.prepare("INSERT INTO receipts VALUES(?,?,?,?,?)").run(
          v.ticket,
          v.actor,
          v.network,
          Date.now(),
          JSON.stringify(receipt),
        );
        db.exec("COMMIT");
        return receipt;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
