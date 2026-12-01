-- EloRank | Phase 1 | Run once in a new Supabase project.
begin;

create table public.players (
    id          uuid primary key default gen_random_uuid(),
    name        text not null check (btrim(name) <> ''),
    nationality text not null,
    position    text not null,
    team        text not null,
    image_url   text,
    is_legend   boolean not null default false,
    current_elo integer not null default 1200,
    total_votes integer not null default 0,
    wins        integer not null default 0 check (wins >= 0),
    losses      integer not null default 0 check (losses >= 0),
    constraint players_vote_totals check (total_votes = wins::bigint + losses),
    constraint players_legend_portrait check (image_url is null or is_legend)
);

comment on column public.players.image_url is
    'Approved abstract AI portrait for a legendary player. NULL for a data card.';

create index players_leaderboard_idx on public.players (current_elo desc, id);

-- The public table keeps the requested shape. Internal slots are always 1..N.
create schema elorank_private;
create table elorank_private.roster (
    singleton boolean primary key check (singleton),
    size      integer not null check (size >= 0)
);
insert into elorank_private.roster values (true, 0);

create table elorank_private.matchup_slots (
    slot      integer primary key check (slot > 0),
    player_id uuid not null unique references public.players (id)
              on update cascade deferrable initially deferred
);

create function elorank_private.sync_slots()
returns trigger
language plpgsql security definer
set search_path = ''
as $sync$
declare
    added_count integer;
    last_slot   integer;
    freed_slot  integer;
begin
    if tg_op = 'INSERT' then
        -- inserted_players is the trigger's transition table for this batch.
        select count(*) into added_count from inserted_players;
        if added_count = 0 then return null; end if;

        update elorank_private.roster set size = size + added_count
        where singleton returning size - added_count into strict last_slot;

        insert into elorank_private.matchup_slots (slot, player_id)
        select last_slot + (row_number() over ())::integer, i.id
        from inserted_players as i;

    elsif tg_op = 'DELETE' then
        update elorank_private.roster set size = size - 1
        where singleton returning size + 1 into strict last_slot;

        delete from elorank_private.matchup_slots where player_id = old.id
        returning slot into strict freed_slot;

        -- If the deleted player was last, this update matches zero rows.
        update elorank_private.matchup_slots set slot = freed_slot
        where slot = last_slot;

    elsif tg_op = 'TRUNCATE' then
        -- The foreign key requires matchup_slots to be truncated with players.
        update elorank_private.roster set size = 0 where singleton;
    end if;
    return null;
end;
$sync$;

create trigger players_slots_insert after insert on public.players
referencing new table as inserted_players
for each statement execute function elorank_private.sync_slots();

create trigger players_slots_delete after delete on public.players
for each row execute function elorank_private.sync_slots();

create trigger players_slots_truncate after truncate on public.players
for each statement execute function elorank_private.sync_slots();

create function public.get_random_matchup()
returns setof public.players
language sql volatile security invoker
rows 2
set search_path = ''
as $matchup$
    with draw as materialized (
        select 1 + floor(random() * size)::integer as first_slot,
               1 + floor(random() * (size - 1))::integer as other_slot
        from elorank_private.roster
        where singleton and size >= 2
    )
    select p.*
    from draw as d
    cross join lateral (values
        (1, d.first_slot),
        (2, d.other_slot + case when d.other_slot >= d.first_slot then 1 else 0 end)
    ) as pick(side, slot)
    join elorank_private.matchup_slots as s on s.slot = pick.slot
    join public.players as p on p.id = s.player_id
    order by pick.side;
$matchup$;

alter table public.players enable row level security;
create policy players_public_read on public.players
for select to anon, authenticated using (true);

grant usage on schema public to anon, authenticated, service_role;
revoke all on public.players from public, anon, authenticated;
grant select on public.players to anon, authenticated;
grant select, insert, update, delete on public.players to service_role;

revoke all on schema elorank_private from public, anon, authenticated;
grant usage on schema elorank_private to anon, authenticated, service_role;
revoke all on all tables in schema elorank_private from public, anon, authenticated;
grant select on all tables in schema elorank_private to anon, authenticated, service_role;
revoke all on function elorank_private.sync_slots() from public, anon, authenticated, service_role;
revoke all on function public.get_random_matchup() from public, anon, authenticated;
grant execute on function public.get_random_matchup() to anon, authenticated, service_role;

-- Check the actual RPC, including deletion from the middle of the slot range.
-- The savepoint removes all fixtures before the migration commits.
savepoint matchup_check;
do $check$
declare
    removed_id uuid;
begin
    if exists (select 1 from public.get_random_matchup()) then
        raise exception 'Expected zero rows for an empty roster';
    end if;

    insert into public.players (name, nationality, position, team)
    values ('Fixture A', 'Test', 'GK', 'Test');
    if exists (select 1 from public.get_random_matchup()) then
        raise exception 'Expected zero rows for a one-player roster';
    end if;

    insert into public.players (name, nationality, position, team)
    values ('Fixture B', 'Test', 'DF', 'Test'),
           ('Fixture C', 'Test', 'FW', 'Test');
    select player_id into strict removed_id
    from elorank_private.matchup_slots where slot = 2;
    delete from public.players where id = removed_id;

    if not (select count(*) = 2 and count(distinct id) = 2
            from public.get_random_matchup()) then
        raise exception 'Expected two distinct players after a deletion';
    end if;
end;
$check$;
set constraints all immediate;
rollback to savepoint matchup_check;
commit;
