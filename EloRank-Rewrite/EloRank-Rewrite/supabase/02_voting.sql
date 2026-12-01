begin;
create view public.rankings with (security_invoker=true) as
select id,current_elo,wins,losses,total_votes,rank() over(order by current_elo desc) as rank from public.players;
grant select on public.rankings to service_role;
create table elorank_private.receipts (
 ticket uuid primary key, actor text not null, network text not null, created timestamptz not null default clock_timestamp(),receipt jsonb not null
);
create table elorank_private.pair_votes(actor text,first_id uuid,second_id uuid,last_vote timestamptz not null,primary key(actor,first_id,second_id));
grant select,insert,update on elorank_private.pair_votes to service_role;
create index on elorank_private.receipts(actor,created);
create index on elorank_private.receipts(network,created);
grant select,insert on elorank_private.receipts to service_role;
create function public.record_vote(p_ticket uuid,p_winner uuid,p_loser uuid,p_actor text,p_network text,p_expires timestamptz)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r jsonb; w int; l int; d int; k numeric; s numeric; oldrank bigint; newrank bigint;
begin
 if p_winner=p_loser then raise exception 'invalid pair'; end if;
 perform pg_advisory_xact_lock(hashtextextended('ticket:'||p_ticket::text,0));
 select receipt into r from elorank_private.receipts where ticket=p_ticket;
 if found then
   if r->>'winner'<>p_winner::text then raise exception 'used' using errcode='ER409'; end if;
   return r;
 end if;
 if clock_timestamp()>p_expires then raise exception 'expired' using errcode='ER410'; end if;
 perform pg_advisory_xact_lock(hashtextextended('actor:'||p_actor,0));
 if exists(select 1 from elorank_private.pair_votes where actor=p_actor and first_id=least(p_winner,p_loser) and second_id=greatest(p_winner,p_loser) and last_vote>now()-interval '24 hours')
 then raise exception 'pair already voted' using errcode='ER409'; end if;
 if p_network<>'' then perform pg_advisory_xact_lock(hashtextextended('net:'||p_network,0)); end if;
 if (select count(*) from elorank_private.receipts where actor=p_actor and created>now()-interval '1 minute')>=30
 or (p_network<>'' and (select count(*) from elorank_private.receipts where network=p_network and created>now()-interval '1 minute')>=120)
 then raise exception 'slow down' using errcode='ER429'; end if;
 perform id from public.players where id in(p_winner,p_loser) order by id for update;
 select current_elo into strict w from public.players where id=p_winner;
 select current_elo into strict l from public.players where id=p_loser;
 select 1+count(*) into oldrank from public.players where current_elo>w;
 s:=least(1,greatest(0,(abs(w-l)-50)/350.0));
 k:=20+case when w<l then 20 else -10 end*s;
 d:=greatest(1,round(k*(1-1/(1+power(10::numeric,greatest(-100,least(100,(l-w)/400.0)))))));
 update public.players set current_elo=w+d,total_votes=total_votes+1,wins=wins+1 where id=p_winner;
 update public.players set current_elo=l-d,total_votes=total_votes+1,losses=losses+1 where id=p_loser;
 select 1+count(*) into newrank from public.players where current_elo>w+d;
 r:=jsonb_build_object('winner',p_winner,'loser',p_loser,'delta',d,'winnerElo',w+d,'loserElo',l-d,'previousRank',oldrank,'rank',newrank);
 insert into elorank_private.pair_votes values(p_actor,least(p_winner,p_loser),greatest(p_winner,p_loser),now())
 on conflict(actor,first_id,second_id) do update set last_vote=excluded.last_vote;
 insert into elorank_private.receipts(ticket,actor,network,receipt) values(p_ticket,p_actor,p_network,r);
 return r;
end $$;
revoke all on function public.record_vote(uuid,uuid,uuid,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.record_vote(uuid,uuid,uuid,text,text,timestamptz) to service_role;
commit;
