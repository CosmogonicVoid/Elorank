import { readFileSync, writeFileSync } from "node:fs";
const players = JSON.parse(
  readFileSync(new URL("../data/players.json", import.meta.url), "utf8"),
);
const quote = (x) => "'" + x.replaceAll("'", "''") + "'";
if (
  new Set(players.map((p) => p.id)).size !== players.length ||
  players.filter((p) => p.is_legend).length !== 100
)
  throw Error("Roster integrity check failed");
const values = players.map(
  (p) =>
    "(" +
    [p.id, p.name, p.nationality, p.position, p.team]
      .map(quote)
      .concat([String(p.is_legend), p.image_url ? quote(p.image_url) : "null"])
      .join(",") +
    ")",
);
writeFileSync(
  new URL("../supabase/03_roster.sql", import.meta.url),
  "begin;\nalter table public.players drop constraint if exists players_legend_portrait;\ninsert into public.players(id,name,nationality,position,team,is_legend,image_url) values\n" +
    values.join(",\n") +
    "\non conflict(id) do update set name=excluded.name,nationality=excluded.nationality,position=excluded.position,team=excluded.team,is_legend=excluded.is_legend,image_url=excluded.image_url;\ncommit;\n",
);
console.log(players.length + " curated players. SQL ready.");
