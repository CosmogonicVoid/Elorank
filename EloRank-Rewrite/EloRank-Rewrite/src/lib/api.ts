import {
  createHmac,
  randomUUID,
  randomInt,
  timingSafeEqual,
  randomBytes,
} from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { roster, byId, fold } from "./roster.ts";
import { ApiError } from "./model.ts";
import type { Store, Card } from "./model.ts";
import { openCloud } from "./cloud.ts";

let context:
  Promise<{ store: Store; secret: string; local: boolean }> | undefined;
async function initialize() {
  const mode =
    process.env.ELORANK_MODE ||
    (process.env.NODE_ENV === "production" ? "supabase" : "local");
  if (mode === "supabase") {
    const {
      SUPABASE_URL: url,
      SUPABASE_SECRET_KEY: key,
      MATCHUP_SIGNING_SECRET: secret,
    } = process.env;
    if (!url || !key || !secret || Buffer.byteLength(secret) < 32)
      throw new ApiError(
        503,
        "Server configuration incomplete. Run npm run doctor in the project folder.",
      );
    return { store: openCloud(url, key), secret, local: false };
  }
  if (mode !== "local")
    throw new ApiError(503, "ELORANK_MODE must be local or supabase.");
  const path = resolve(process.env.ELORANK_LOCAL_DIR || ".elorank-local");
  mkdirSync(path, { recursive: true });
  const keyPath = resolve(path, "signing.key");
  try {
    writeFileSync(keyPath, randomBytes(40).toString("hex"), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const { openLocal } = await import("./local.ts");
  return {
    store: openLocal(resolve(path, "rank.sqlite")),
    secret: readFileSync(keyPath, "utf8"),
    local: true,
  };
}
function signature(data: string, key: string) {
  return createHmac("sha256", key).update(data).digest("base64url");
}
function safeEqual(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const classics = [
  ["Lionel Messi", "Cristiano Ronaldo"],
  ["Xavi", "Andrea Pirlo"],
  ["Ronaldinho", "Neymar"],
  ["Paolo Maldini", "Franz Beckenbauer"],
  ["Thierry Henry", "Ronaldo"],
  ["Manuel Neuer", "Gianluigi Buffon"],
  ["Diego Maradona", "Pelé"],
  ["Luka Modrić", "Andrés Iniesta"],
  ["Mohamed Salah", "Sadio Mané"],
  ["Kylian Mbappé", "Erling Haaland"],
  ["Didier Drogba", "Samuel Eto’o"],
  ["Zinedine Zidane", "Johan Cruyff"],
];
const dailyPairs = classics.map((names) =>
  names.map((n) => roster.find((p) => p.name === n)!.id),
);
async function draw(store: Store, params: URLSearchParams) {
  const recent = new Set((params.get("recent") || "").split(",").slice(-8));
  let ids: string[];
  let label = "Open draw";
  if (params.has("pair")) {
    ids = (params.get("pair") || "").split(".");
    if (
      ids.length !== 2 ||
      ids[0] === ids[1] ||
      ids.some((id) => !byId.has(id))
    )
      throw new ApiError(400, "Unknown matchup link.");
    label = "Shared debate";
  } else if (params.has("daily")) {
    ids = dailyPairs[Math.floor(Date.now() / 86400000) % dailyPairs.length];
    label = "Daily debate";
  } else {
    const mode = randomInt(4);
    if (mode === 0) {
      const eligible = dailyPairs.filter((pair) =>
        pair.every((id) => !recent.has(id)),
      );
      const pool = eligible.length ? eligible : dailyPairs;
      ids = pool[randomInt(pool.length)];
      label = "Classic debate";
    } else {
      ids = await store.randomPair();
      if (ids.length !== 2)
        throw new ApiError(
          503,
          "Roster is empty or incomplete. Apply supabase/03_roster.sql.",
        );
      const sample = new Set(ids);
      while (sample.size < Math.min(14, roster.length))
        sample.add(roster[randomInt(roster.length)].id);
      const ratings = (await store.standings([...sample])).filter((p) =>
        byId.has(p.id),
      );
      const fresh = ratings.filter((p) => !recent.has(p.id));
      const pool = fresh.length >= 2 ? fresh : ratings;
      if (pool.length < 2)
        throw new ApiError(
          503,
          "Database roster differs from this build. Apply the bundled roster SQL.",
        );
      const anchor = pool[randomInt(pool.length)];
      const others = pool.filter((p) => p.id !== anchor.id);
      if (mode === 1) {
        others.sort((a, b) => a.total_votes - b.total_votes);
        label = "Discovery";
      } else {
        others.sort(
          (a, b) =>
            Math.abs(a.current_elo - anchor.current_elo) -
            Math.abs(b.current_elo - anchor.current_elo),
        );
        label = "Rating neighbours";
      }
      ids = [anchor.id, others[0].id];
    }
  }
  if (randomInt(2)) ids = [ids[1], ids[0]];
  const stats = await store.standings(ids);
  if (stats.length !== 2)
    throw new ApiError(
      503,
      "Selected players are missing. Apply the curated roster SQL.",
    );
  const cards = ids.map((id) => ({
    ...byId.get(id)!,
    ...stats.find((p) => p.id === id)!,
  }));
  return { label, cards };
}
interface Ticket {
  id: string;
  actor: string;
  pair: string[];
  expires: number;
}
export async function handle(request: Request): Promise<Response> {
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "Content-Type": "application/json",
    Vary: "Cookie",
  });
  function json(data: unknown, status = 200) {
    return new Response(JSON.stringify(data), { status, headers });
  }
  try {
    const { store, local, secret } = await (context ??= initialize().catch(
      (e) => {
        context = undefined;
        throw e;
      },
    ));
    const url = new URL(request.url),
      p = url.searchParams;
    const old = request.headers
      .get("cookie")
      ?.match(/(?:^|;\s*)er_session=([a-f0-9-]{36})\.([\w-]{43})(?:;|$)/);
    let actor = old?.[1] || "";
    if (!old || !safeEqual(old[2], signature("session:" + actor, secret))) {
      actor = randomUUID();
      headers.set(
        "Set-Cookie",
        "er_session=" +
          actor +
          "." +
          signature("session:" + actor, secret) +
          "; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000" +
          (url.protocol === "https:" ? "; Secure" : ""),
      );
    }
    if (request.method === "POST") {
      const origin = request.headers.get("origin");
      const host = request.headers.get("host") || url.host;
      const expectedOrigin =
        process.env.APP_ORIGIN?.replace(/\/$/, "") ||
        url.protocol + "//" + host;
      if (
        request.headers.get("sec-fetch-site") === "cross-site" ||
        (origin && origin !== expectedOrigin)
      )
        throw new ApiError(403, "Request origin mismatch.");
      if (!request.headers.get("content-type")?.startsWith("application/json"))
        throw new ApiError(415, "Send JSON.");
      if (Number(request.headers.get("content-length")) > 4096)
        throw new ApiError(413, "Request too large.");
      const reader = request.body?.getReader();
      if (!reader) throw new ApiError(400, "Missing vote.");
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      for (;;) {
        const item = await reader.read();
        if (item.done) break;
        bytes += item.value.length;
        if (bytes > 4096) {
          await reader.cancel();
          throw new ApiError(413, "Request too large.");
        }
        chunks.push(item.value);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString());
      } catch {
        throw new ApiError(400, "Invalid JSON.");
      }
      if (
        typeof body?.ticket !== "string" ||
        !/^[-\w]{1,1600}\.[-\w]{43}$/.test(body.ticket)
      )
        throw new ApiError(400, "Invalid ticket.");
      const [payload, mac] = body.ticket.split(".");
      if (!safeEqual(mac, signature("round:" + payload, secret)))
        throw new ApiError(400, "Invalid ticket.");
      const t = JSON.parse(
        Buffer.from(payload, "base64url").toString(),
      ) as Ticket;
      if (t.actor !== actor || !t.pair.includes(body.winner))
        throw new ApiError(403, "This vote does not match the round.");
      const header = process.env.TRUSTED_CLIENT_IP_HEADER;
      const ip = header && request.headers.get(header);
      const result = await store.vote({
        ticket: t.id,
        winner: body.winner,
        loser: t.pair.find((id) => id !== body.winner)!,
        expires: t.expires,
        actor,
        network: ip ? signature("network:" + ip, secret) : "",
      });
      return json(result);
    }
    if (request.method !== "GET")
      throw new ApiError(405, "Unsupported method.");
    const action = p.get("action") || "battle";
    if (action === "battle") {
      const { cards, label } = await draw(store, p);
      const payload = Buffer.from(
        JSON.stringify({
          id: randomUUID(),
          actor,
          pair: cards.map((c) => c.id),
          expires: Date.now() + 900000,
        }),
      ).toString("base64url");
      return json({
        cards,
        label,
        local,
        ticket: payload + "." + signature("round:" + payload, secret),
      });
    }
    if (action !== "board" && action !== "profile")
      throw new ApiError(404, "Unknown action.");
    const stats = await store.standings();
    const all: Card[] = stats
      .filter((s) => byId.has(s.id))
      .map((s) => ({ ...byId.get(s.id)!, ...s }));
    if (action === "profile") {
      const player = all.find((c) => c.id === p.get("id"));
      if (!player) throw new ApiError(404, "Player not found.");
      return json({ player, local });
    }
    const q = fold((p.get("q") || "").trim());
    const matches = all.filter(
      (c) =>
        (!q || fold(c.name).includes(q)) &&
        (!p.get("country") || c.nationality === p.get("country")) &&
        (!p.get("position") || c.position === p.get("position")) &&
        (!p.get("era") ||
          c.years.some(
            (y) => Math.floor(y / 10) * 10 === Number(p.get("era")),
          )),
    );
    const page = Math.min(
      Math.max(1, Math.ceil(matches.length / 25)),
      Math.max(1, parseInt(p.get("page") || "1", 10) || 1),
    );
    return json({
      players: matches.slice((page - 1) * 25, page * 25),
      count: matches.length,
      page,
      countries: [...new Set(all.map((p) => p.nationality))].sort(),
      eras: [
        ...new Set(
          all.flatMap((p) => p.years.map((y) => Math.floor(y / 10) * 10)),
        ),
      ].sort((a, b) => b - a),
      local,
    });
  } catch (e) {
    if (e instanceof ApiError) return json({ error: e.message }, e.status);
    console.error(
      "EloRank request failed",
      e instanceof Error ? e.name : "unknown",
    );
    return json(
      {
        error:
          "Could not complete the request. Check the server terminal and setup check.",
      },
      503,
    );
  }
}
