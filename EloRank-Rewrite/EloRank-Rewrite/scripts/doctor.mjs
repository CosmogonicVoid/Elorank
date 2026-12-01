import { existsSync } from "node:fs";
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const mode =
  process.env.ELORANK_MODE ||
  (process.env.NODE_ENV === "production" ? "supabase" : "local");
if (mode === "supabase") {
  const problems = [];
  for (const key of [
    "SUPABASE_URL",
    "SUPABASE_SECRET_KEY",
    "MATCHUP_SIGNING_SECRET",
  ]) {
    if (!process.env[key]?.trim()) problems.push(key + " is missing");
  }
  if (process.env.SUPABASE_URL && !URL.canParse(process.env.SUPABASE_URL))
    problems.push("SUPABASE_URL is invalid");
  if (
    process.env.MATCHUP_SIGNING_SECRET &&
    Buffer.byteLength(process.env.MATCHUP_SIGNING_SECRET.trim()) < 32
  )
    problems.push("MATCHUP_SIGNING_SECRET must contain at least 32 bytes");
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
}
const { handle } = await import("../src/lib/api.ts");
const res = await handle(
  new Request("http://localhost/api/battle?action=board"),
);
const b = await res.json();
if (!res.ok) {
  console.error("Setup check:", b.error);
  process.exitCode = 1;
} else {
  console.log(
    b.local ? "Mode: local SQLite" : "Mode: Supabase",
    b.count + " eligible players",
  );
  const { roster } = await import("../src/lib/roster.ts");
  if (b.count !== roster.length) {
    console.error(
      "Roster count differs. Check database configuration and roster SQL.",
    );
    process.exitCode = 1;
  }
  const match = await handle(new Request("http://localhost/api/battle"));
  const data = await match.json();
  if (!match.ok || data.cards?.length !== 2) {
    console.error(data.error || "Matchup validation failed");
    process.exitCode = 1;
  } else console.log("Matchup OK:", data.cards.map((p) => p.name).join(" / "));
}
