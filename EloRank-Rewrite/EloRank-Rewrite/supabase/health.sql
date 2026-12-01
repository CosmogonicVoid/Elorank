select count(*) as players, sum(total_votes)/2 as recorded_votes,
       count(*) filter(where wins+losses<>total_votes) as inconsistent_totals,
       sum(current_elo)-1200::bigint*count(*) as net_elo_drift
from public.players;
select count(*) as votes_last_hour,count(distinct actor) as active_sessions
from elorank_private.receipts where created>now()-interval '1 hour';
