# EloRank

A men's football legacy index. Vote on which of two players had the greater presence on the pitch. The arena, ranking table and player profiles share the same data and interaction code in both runtimes.

## Play on Windows

1. Extract the ZIP. Open the folder containing **Start EloRank.cmd**.
2. With Node.js **22.18 or newer** installed, double-click **Start EloRank.cmd**. A browser opens and the terminal prints the address. Keep that window open while playing.
3. Choose a player, see the Elo transfer and new rank, then open Rankings or draw another matchup.

From a terminal in this folder, `node start.mjs` starts the same app. It listens on the loopback address. If the default port is occupied, it prints another available address. Press Ctrl+C to stop. Local play requires only Node.js. The first launch creates SQLite storage and a random signing key in `.elorank-local`. Votes survive restarts. To back up this mode, stop the app and copy that directory together. A loopback share link works only on the same PC. Hosted links can be sent to other fans.

## Editorial roster

The launch pool is a versioned allowlist of 130 individually selected men's players. It combines historical icons, influential internationals and modern award recipients. Editorial selection is subjective. Every profile links the evidence for its tournament participation or honour. A squad listing establishes selection, not minutes played. Data cards show the represented national side. The year filter covers recorded squad or award years rather than an inferred career span.

116 entries are selected from explicitly labelled men's World Cup squads and 14 have UEFA award or selection evidence. The men's World Cup source snapshot extends through 2022. This is a curated release, not a live feed. All 130 players have individual faceless illustrations. The Legend Series label marks 100 editorial selections. Legend status is independent of community Elo. Tied ratings share a rank. Every player starts at 1200.

To review an addition, check a men's senior tournament, award or equivalent career record, record its source URL and stable ID, and add a reviewed entry to `data/players.json`. Run `node scripts/seed.mjs` to regenerate the upsert SQL. Keep the same ID across metadata revisions. The SQL preserves accumulated votes and ratings. Update roster tests when intentionally changing its scope. The public API only resolves players in the bundled allowlist. Use a separate database per roster edition if retiring ranked entries: the SQL upsert doesn't delete earlier players. Local mode seeds missing records at startup.

## Next.js and shared Supabase rankings

Use a **new Supabase development project** for this rewrite. The first two migrations create new tables and functions. Run the following files in its SQL Editor, once and in order.

1. `supabase/01_players.sql` creates the player table, rating index and indexed random slot draw. It tests zero, one and multiple rows.
2. `supabase/02_voting.sql` installs transactional voting, receipts, limits and ranked reads.
3. `supabase/03_roster.sql` seeds all 130 players. This file can be reapplied.

In the project directory, copy `.env.example` to `.env.local`. Set `ELORANK_MODE=supabase`, the project `SUPABASE_URL`, server-side `SUPABASE_SECRET_KEY`, and `MATCHUP_SIGNING_SECRET`. Generate the latter locally using `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Keep credentials out of source control and browser variables.

In Windows Command Prompt, run:

```bat
npm.cmd ci
npm.cmd run doctor
npm.cmd test
npm.cmd run dev
```

The setup check reports the selected store, eligible player count and a sample draw. Confirm it prints **Mode: Supabase** and **130 eligible players**. If a page fails, the terminal logs the database status and code without logging credentials. In production, configure the same variables on a Node-compatible Next.js host and set APP_ORIGIN to the exact HTTPS origin, without a trailing slash. Set a trusted client IP header only if your hosting edge overwrites that header. Set the build command to `npm run build` and the server command to `npm start`. Local SQLite and hosted Supabase maintain separate rankings.

## Ranking and vote integrity

The normal draw samples up to 14 indexed candidates. It rotates recognizable debates, players close in Elo and underexposed players. Recent participants are excluded where the candidate pool permits. The daily UTC debate and shared pair links deliberately fix the opponents and randomize their sides.

Each vote transfers the same whole number of points between winner and loser. Expected win probability is 1/(1+10^((loser−winner)/400)). Within 50 points the K-factor is 20. From a 50- to 400-point gap it changes linearly toward 10 for the favourite or 40 for an upset. The minimum transfer is one point. A player is provisional for its first nine recorded votes. No time-based decay is applied to this all-time index.

An HMAC binds the players and expiry to a random browser session. The database records both rating updates and the receipt atomically. Retrying the same winning choice retrieves that receipt. The same session may vote on a given pair once per 24 hours and submit up to 30 accepted votes per rolling minute. The optional trusted network identifier has a separate 120-vote limit and is stored as an HMAC. Anonymous sessions can be reset. These limits reduce casual manipulation; they do not establish unique human identity.

## Release checks and recovery

Run `npm run typecheck`, `npm test`, `npm run test:db` and `npm run build`. The PostgreSQL test runs in memory and checks the actual migrations, role permissions, Elo parity and draws from 5,130 rows. On staging, cast one vote, confirm the winner's profile and leaderboard agree, replay the same vote request and check that totals incremented only once. Open a shared link in a different browser session and test a small mobile viewport. The fresh SQL has been exercised on embedded PostgreSQL. A real hosted project also needs the Data API enabled and the server key configured.

Use `supabase/health.sql` as a read-only operations check for roster size, vote consistency and recent traffic. Monitor HTTP 429/503 responses and database latency at your host. Before migrating an existing deployment, take and test a database backup. Keep the previous deployment and its database available until the new staging checks pass. Roll back by pointing traffic at the previous deployment.

## Files

- `src/lib/api.ts` handles requests, session-bound tickets, matchup selection and rankings.
- `src/lib/model.ts`, `local.ts` and `cloud.ts` define Elo and the two storage paths.
- `src/lib/client.ts` renders both runtimes. Next.js mounts it from a React component with Framer Motion. The Windows launcher serves the same client using Node's built-in TypeScript stripping.
- `public/arena.css`, `public/portraits/` and `public/flags/` provide the responsive visual system.
- `tests/arena.test.mjs` covers roster integrity, Elo, vote retries, expiry, session binding, persistence and ranking reads.
- `public/credits.txt` and individual profile links list data and asset attribution.
