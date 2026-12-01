import { ApiError } from "./model.ts";
import type { Receipt, Standing, Store } from "./model.ts";

export function openCloud(url: string, key: string): Store {
  async function call<T>(path: string, body?: object): Promise<T> {
    const headers: Record<string, string> = {
      apikey: key,
      "Content-Type": "application/json",
    };
    if (key.startsWith("eyJ")) headers.Authorization = "Bearer " + key;
    const res = await fetch(new URL("/rest/v1/" + path, url), {
      method: body ? "POST" : "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const e = await res.json().catch(() => ({}));
      const errors: Record<string, [number, string]> = {
        ER429: [429, "Voting limit reached. Try again in one minute."],
        ER410: [410, "Round expired. Draw another pair."],
        ER409: [409, "This pair already has a result."],
      };
      if (errors[e.code]) throw new ApiError(...errors[e.code]);
      console.error("Supabase request failed", res.status, e.code);
      throw new ApiError(
        503,
        "Database unavailable. Check the project URL, server key and schema installation.",
      );
    }
    return res.json() as Promise<T>;
  }
  return {
    async standings(ids) {
      if (ids && !ids.length) return [];
      const fields = "id,current_elo,wins,losses,total_votes";
      if (ids)
        return call<Standing[]>(
          "players?select=" + fields + "&id=in.(" + ids.join(",") + ")",
        );
      const rows: Standing[] = [];
      for (let offset = 0; ; offset += 500) {
        const page = await call<Standing[]>(
          "rankings?select=" +
            fields +
            ",rank&order=current_elo.desc,id.asc&limit=500&offset=" +
            offset,
        );
        rows.push(...page);
        if (page.length < 500) return rows;
      }
    },
    async randomPair() {
      return (await call<{ id: string }[]>("rpc/get_random_matchup", {})).map(
        (p) => p.id,
      );
    },
    vote(v) {
      return call<Receipt>("rpc/record_vote", {
        p_ticket: v.ticket,
        p_winner: v.winner,
        p_loser: v.loser,
        p_actor: v.actor,
        p_network: v.network,
        p_expires: new Date(v.expires).toISOString(),
      });
    },
  };
}
