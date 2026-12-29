-- Private games: database for the poker site.
-- Run once in the Supabase SQL editor. Safe to run again: it replaces the functions and keeps your data.
--
-- The tables live in a private schema ("poker") that the public API can't reach.
-- The site only talks to the four functions at the bottom, which check each person's
-- link before doing anything: players can only add to their own stack; the host can do everything.

create schema if not exists poker;
revoke all on schema poker from public, anon, authenticated;

create table if not exists poker.config (
  id int primary key default 1 check (id = 1),
  name text not null default 'Private games',
  buy_in numeric(12,2) not null default 20,
  rate numeric(12,4) not null default 1,
  mode text not null default 'min',
  banker text not null default '',
  admin_key text not null default replace(gen_random_uuid()::text, '-', ''),
  rev bigint not null default 0
);
insert into poker.config default values on conflict (id) do nothing;

create table if not exists poker.players (
  id text primary key default 'p' || replace(gen_random_uuid()::text, '-', ''),
  name text not null,
  key text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created timestamptz not null default clock_timestamp()
);
create unique index if not exists players_name on poker.players (lower(name));

create table if not exists poker.nights (
  id text primary key default 'n' || replace(gen_random_uuid()::text, '-', ''),
  date date not null,
  status text not null check (status in ('live', 'done')),
  rate numeric(12,4) not null,
  buy_in numeric(12,2) not null,
  mode text not null default 'min',
  banker text not null default '',
  created timestamptz not null default clock_timestamp(),
  closed timestamptz
);
alter table poker.nights add column if not exists locked boolean not null default false;   -- fed by the poker table: chips only change there
alter table poker.nights add column if not exists report jsonb;                            -- highlights sent over by the poker table
create unique index if not exists one_live_game on poker.nights ((true)) where status = 'live';

create table if not exists poker.entries (
  id text primary key default 'e' || replace(gen_random_uuid()::text, '-', ''),
  night_id text not null references poker.nights(id) on delete cascade,
  pid text,
  name text not null,
  buys numeric(12,2)[] not null default '{}',
  out numeric(12,2),
  ord double precision not null default extract(epoch from clock_timestamp())
);
create index if not exists entries_night on poker.entries (night_id);

create table if not exists poker.payments (
  night_id text not null references poker.nights(id) on delete cascade,
  idx int not null,
  from_name text not null,
  to_name text not null,
  amt int not null,
  paid boolean not null default false,
  primary key (night_id, idx)
);

create table if not exists poker.log (
  id bigserial primary key,
  night_id text not null references poker.nights(id) on delete cascade,
  t timestamptz not null default clock_timestamp(),
  text text not null
);
create index if not exists log_night on poker.log (night_id, id);

alter table poker.config enable row level security;
alter table poker.players enable row level security;
alter table poker.nights enable row level security;
alter table poker.entries enable row level security;
alter table poker.payments enable row level security;
alter table poker.log enable row level security;
revoke all on all tables in schema poker from public, anon, authenticated;
revoke all on all sequences in schema poker from public, anon, authenticated;

/* ---------- helpers ---------- */
create or replace function poker.num(j jsonb) returns numeric language sql immutable set search_path = '' as $$
  select case
    when jsonb_typeof(j) = 'number' then (j #>> '{}')::numeric
    when jsonb_typeof(j) = 'string' and btrim(j #>> '{}') ~ '^-?[0-9]+(\.[0-9]+)?$' then btrim(j #>> '{}')::numeric
    else null end
$$;
create or replace function poker.money(j jsonb) returns numeric language sql immutable set search_path = '' as $$
  select round(poker.num(j), 2)
$$;
create or replace function poker.chips(x numeric) returns text language sql immutable set search_path = '' as $$
  select '£' || case when x = trunc(x) then to_char(x, 'FM999,999,999,990') else to_char(x, 'FM999,999,999,990.00') end
$$;
create or replace function poker.clean(s text, len int default 30) returns text language sql immutable set search_path = '' as $$
  select left(btrim(regexp_replace(regexp_replace(coalesce(s, ''), '[[:cntrl:]]', '', 'g'), '\s+', ' ', 'g')), len)
$$;
create or replace function poker.newkey() returns text language sql volatile set search_path = '' as $$
  select replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)
$$;

create or replace function poker.who(k text) returns jsonb language sql stable security definer set search_path = '' as $$
  select case
    when k is null or length(k) < 20 then null
    when exists (select 1 from poker.config where admin_key = k) then jsonb_build_object('role', 'admin')
    else (select jsonb_build_object('role', 'player', 'pid', p.id, 'name', p.name) from poker.players p where p.key = k)
  end
$$;

create or replace function poker.view(me jsonb) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'rev', c.rev,
    'me', me,
    'config', jsonb_build_object('name', c.name, 'buyIn', c.buy_in, 'rate', c.rate, 'mode', c.mode, 'banker', c.banker),
    'adminKey', case when me->>'role' = 'admin' then c.admin_key end,
    'players', coalesce((
      select jsonb_agg(case when me->>'role' = 'admin'
               then jsonb_build_object('id', p.id, 'name', p.name, 'key', p.key)
               else jsonb_build_object('id', p.id, 'name', p.name) end order by p.created)
      from poker.players p), '[]'::jsonb),
    'nights', coalesce((
      select jsonb_object_agg(n.id, jsonb_build_object(
        'id', n.id, 'date', n.date, 'status', n.status, 'locked', n.locked, 'rate', n.rate, 'buyIn', n.buy_in, 'mode', n.mode, 'banker', n.banker, 'report', n.report,
        'created', (extract(epoch from n.created) * 1000)::bigint,
        'closed', (extract(epoch from n.closed) * 1000)::bigint,
        'players', coalesce((
          select jsonb_agg(jsonb_build_object('id', e.id, 'pid', e.pid, 'name', e.name, 'buys', to_jsonb(e.buys), 'out', e.out) order by e.ord)
          from poker.entries e where e.night_id = n.id), '[]'::jsonb),
        'payments', (
          select jsonb_agg(jsonb_build_object('from', x.from_name, 'to', x.to_name, 'amt', x.amt, 'paid', x.paid) order by x.idx)
          from poker.payments x where x.night_id = n.id),
        'log', case when n.status = 'live' then coalesce((
          select jsonb_agg(jsonb_build_object('t', (extract(epoch from l.t) * 1000)::bigint, 'text', l.text) order by l.id)
          from (select * from poker.log where night_id = n.id order by id desc limit 30) l), '[]'::jsonb) else '[]'::jsonb end
      )) from poker.nights n), '{}'::jsonb)
  ) from poker.config c
$$;

/* ---------- what the site calls ---------- */
create or replace function public.pg_ping() returns int language sql security definer set search_path = '' as $$
  select count(*)::int from poker.config
$$;

create or replace function public.pg_rev(k text) returns bigint language plpgsql stable security definer set search_path = '' as $$
begin
  if poker.who(k) is null then raise exception 'Open your personal link to sign in.' using errcode = '28000'; end if;
  return (select rev from poker.config);
end $$;

create or replace function public.pg_state(k text) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me jsonb := poker.who(k);
begin
  if me is null then raise exception 'Open your personal link to sign in.' using errcode = '28000'; end if;
  return poker.view(me);
end $$;

create or replace function public.pg_act(k text, a jsonb) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me jsonb := poker.who(k);
  t text := a->>'type';
  c poker.config;
  n poker.nights;
  e poker.entries;
  p poker.players;
  amt numeric;
  v numeric;
  nm text;
  i int;
  cnt int;
  ids text[];
  undo jsonb := null;
  pay jsonb;
begin
  if me is null then raise exception 'Open your personal link to sign in.' using errcode = '28000'; end if;
  select * into c from poker.config where id = 1 for update;      -- one change at a time
  select * into n from poker.nights where status = 'live';

  if t = 'buyin' then                                             -- a player adds chips to their own stack
    if me->>'role' <> 'player' then raise exception 'Use the buttons on a player''s row.'; end if;
    if n.id is null then raise exception 'No game is running.'; end if;
    if a->'amount' is null or jsonb_typeof(a->'amount') = 'null' then amt := n.buy_in;
    else amt := poker.money(a->'amount');
      if amt is null or amt <= 0 or amt > 10000 then raise exception 'Enter an amount above zero.'; end if;
    end if;
    select * into p from poker.players where id = me->>'pid';
    select * into e from poker.entries where night_id = n.id and pid = p.id;
    if e.id is null then
      insert into poker.entries (night_id, pid, name, buys) values (n.id, p.id, p.name, array[amt]);
      insert into poker.log (night_id, text) values (n.id, p.name || ' joined the game');
    else
      update poker.entries set buys = buys || amt where id = e.id;
    end if;
    insert into poker.log (night_id, text) values (n.id, p.name || ' added ' || poker.chips(amt));

  elsif me->>'role' <> 'admin' then
    raise exception 'Only the host can do that.';

  elsif t = 'config' then
    if a ? 'name' then update poker.config set name = coalesce(nullif(poker.clean(a->>'name', 40), ''), 'Private games') where true; end if;
    if a ? 'buyIn' then amt := poker.money(a->'buyIn');
      if amt is null or amt <= 0 or amt > 100000 then raise exception 'Enter a buy-in above zero.'; end if;
      update poker.config set buy_in = amt where true; end if;
    if a ? 'rate' then v := poker.num(a->'rate');
      if v is null or v <= 0 or v > 1000 then raise exception 'The rate must be above zero.'; end if;
      update poker.config set rate = round(v, 4) where true; end if;
    if a ? 'mode' then update poker.config set mode = case when a->>'mode' = 'bank' then 'bank' else 'min' end where true; end if;
    if a ? 'banker' then update poker.config set banker = coalesce((select name from poker.players where name = a->>'banker'), '') where true; end if;

  elsif t = 'player.add' then
    nm := poker.clean(a->>'name');
    if nm = '' then raise exception 'Type a name.'; end if;
    if exists (select 1 from poker.players where lower(name) = lower(nm)) then raise exception '% is already a player.', nm; end if;
    insert into poker.players (name, key) values (nm, poker.newkey());

  elsif t = 'player.rename' then
    select * into p from poker.players where id = a->>'id';
    if p.id is null then raise exception 'Player not found.'; end if;
    nm := poker.clean(a->>'name');
    if nm = '' then raise exception 'Type a name.'; end if;
    if exists (select 1 from poker.players where id <> p.id and lower(name) = lower(nm)) then raise exception '% is already a player.', nm; end if;
    if n.id is not null then update poker.entries set name = nm where night_id = n.id and pid = p.id; end if;
    if c.banker = p.name then update poker.config set banker = nm where true; end if;
    update poker.players set name = nm where id = p.id;

  elsif t = 'player.remove' then
    select * into p from poker.players where id = a->>'id';
    if p.id is null then raise exception 'Player not found.'; end if;
    delete from poker.players where id = p.id;
    if c.banker = p.name then update poker.config set banker = '' where true; end if;

  elsif t = 'player.link' then
    update poker.players set key = poker.newkey() where id = a->>'id';
    if not found then raise exception 'Player not found.'; end if;

  elsif t = 'game.start' then
    if n.id is not null then raise exception 'A game is already running.'; end if;
    ids := array(select jsonb_array_elements_text(coalesce(a->'pids', '[]'::jsonb)));
    select count(*) into cnt from poker.players where id = any(ids);
    if cnt < 2 then raise exception 'Pick at least two players.'; end if;
    if a->'buyIn' is null or jsonb_typeof(a->'buyIn') = 'null' then amt := c.buy_in;
    else amt := poker.money(a->'buyIn');
      if amt is null or amt <= 0 or amt > 100000 then raise exception 'Enter a buy-in above zero.'; end if;
    end if;
    insert into poker.nights (date, status, rate, buy_in, mode, banker)
      values (case when a->>'date' ~ '^\d{4}-\d{2}-\d{2}$' then (a->>'date')::date else current_date end,
              'live', c.rate, amt, c.mode,
              coalesce((select name from poker.players where id = any(ids) and name = c.banker), ''))
      returning * into n;
    insert into poker.entries (night_id, pid, name, buys)
      select n.id, pl.id, pl.name, array[amt] from poker.players pl where pl.id = any(ids) order by pl.created;
    insert into poker.log (night_id, text) values (n.id, 'Game started with ' || cnt || ' players');
    if amt <> c.buy_in then update poker.config set buy_in = amt where true; end if;

  elsif t = 'game.addPlayer' then
    if n.id is null then raise exception 'No game is running.'; end if;
    select * into p from poker.players where id = a->>'pid';
    if p.id is null then
      nm := poker.clean(a->>'name');
      if nm = '' then raise exception 'Type a name.'; end if;
      select * into p from poker.players where lower(name) = lower(nm);
      if p.id is null then insert into poker.players (name, key) values (nm, poker.newkey()) returning * into p; end if;
    end if;
    if exists (select 1 from poker.entries where night_id = n.id and pid = p.id) then raise exception '% is already in the game.', p.name; end if;
    insert into poker.entries (night_id, pid, name, buys) values (n.id, p.id, p.name, array[n.buy_in]);
    insert into poker.log (night_id, text) values (n.id, 'Host added ' || p.name || ' to the game');

  elsif t = 'game.removePlayer' then
    if n.id is null then raise exception 'No game is running.'; end if;
    select * into e from poker.entries where night_id = n.id and id = a->>'eid';
    if e.id is null then raise exception 'That player isn''t in tonight''s game.'; end if;
    delete from poker.entries where id = e.id;
    insert into poker.log (night_id, text) values (n.id, 'Host took ' || e.name || ' out of the game');
    undo := jsonb_build_object('type', 'game.restoreEntry', 'entry',
      jsonb_build_object('id', e.id, 'pid', e.pid, 'name', e.name, 'buys', to_jsonb(e.buys), 'out', e.out, 'ord', e.ord));

  elsif t = 'game.restoreEntry' then
    if n.id is null then raise exception 'No game is running.'; end if;
    pay := a->'entry';
    nm := poker.clean(pay->>'name');
    if nm = '' then raise exception 'Bad player.'; end if;
    if exists (select 1 from poker.entries where night_id = n.id and (id = pay->>'id' or pid = pay->>'pid')) then
      raise exception 'That player is already back in.'; end if;
    insert into poker.entries (id, night_id, pid, name, buys, out, ord) values (
      coalesce(nullif(pay->>'id', ''), 'e' || replace(gen_random_uuid()::text, '-', '')), n.id,
      (select id from poker.players where id = pay->>'pid'), nm,
      coalesce(array(select poker.money(x) from jsonb_array_elements(coalesce(pay->'buys', '[]'::jsonb)) x where poker.money(x) > 0), '{}'),
      poker.money(pay->'out'),
      coalesce(poker.num(pay->'ord')::double precision, extract(epoch from clock_timestamp())));
    insert into poker.log (night_id, text) values (n.id, 'Host put ' || nm || ' back in');

  elsif t = 'game.buyin' then
    if n.id is null then raise exception 'No game is running.'; end if;
    select * into e from poker.entries where night_id = n.id and id = a->>'eid';
    if e.id is null then raise exception 'That player isn''t in tonight''s game.'; end if;
    if a->'amount' is null or jsonb_typeof(a->'amount') = 'null' then amt := n.buy_in;
    else amt := poker.money(a->'amount');
      if amt is null or amt <= 0 or amt > 100000 then raise exception 'Enter an amount above zero.'; end if;
    end if;
    if a ? 'index' then
      i := greatest(0, least(cardinality(e.buys), (poker.num(a->'index'))::int));
      update poker.entries set buys = e.buys[1:i] || amt || e.buys[i + 1:] where id = e.id;
    else
      update poker.entries set buys = buys || amt where id = e.id;
    end if;
    insert into poker.log (night_id, text) values (n.id, 'Host added ' || poker.chips(amt) || ' for ' || e.name);

  elsif t = 'game.removeBuyin' then
    if n.id is null then raise exception 'No game is running.'; end if;
    select * into e from poker.entries where night_id = n.id and id = a->>'eid';
    if e.id is null then raise exception 'That player isn''t in tonight''s game.'; end if;
    i := (poker.num(a->'index'))::int;
    if i is null or i < 0 or i >= cardinality(e.buys) then raise exception 'That buy-in is gone already.'; end if;
    amt := e.buys[i + 1];
    update poker.entries set buys = e.buys[1:i] || e.buys[i + 2:] where id = e.id;
    insert into poker.log (night_id, text) values (n.id, 'Host removed a ' || poker.chips(amt) || ' buy-in from ' || e.name);
    undo := jsonb_build_object('type', 'game.buyin', 'eid', e.id, 'amount', amt, 'index', i);

  elsif t = 'game.cashout' then
    if n.id is null then raise exception 'No game is running.'; end if;
    select * into e from poker.entries where night_id = n.id and id = a->>'eid';
    if e.id is null then raise exception 'That player isn''t in tonight''s game.'; end if;
    if a->'out' is null or jsonb_typeof(a->'out') = 'null' or a->>'out' = '' then
      update poker.entries set out = null where id = e.id;
    else
      v := poker.money(a->'out');
      if v is null or abs(v) > 10000000 then raise exception 'Enter a cash-out amount.'; end if;
      update poker.entries set out = v where id = e.id;
    end if;

  elsif t = 'game.mode' then
    if n.id is null then raise exception 'No game is running.'; end if;
    update poker.nights set mode = case when a->>'mode' = 'bank' then 'bank' else 'min' end,
      banker = coalesce((select name from poker.entries where night_id = n.id and name = coalesce(a->>'banker', n.banker) limit 1), '')
      where id = n.id returning * into n;
    if n.mode = 'bank' and n.banker = '' then
      update poker.nights set banker = coalesce(
        (select name from poker.entries where night_id = n.id and name = c.banker limit 1),
        (select name from poker.entries where night_id = n.id order by ord limit 1), '')
        where id = n.id;
    end if;

  elsif t = 'game.save' then
    if n.id is null then raise exception 'No game is running.'; end if;
    if (select coalesce(sum(round(coalesce(x.out, 0) * 100)), 0)
              - coalesce(sum((select coalesce(sum(round(b * 100)), 0) from unnest(x.buys) b)), 0)
        from poker.entries x where x.night_id = n.id) <> 0 then
      raise exception 'The cash-outs don''t add up to the buy-ins yet.';
    end if;
    -- payments come from the host's screen; check they settle every player's result exactly
    if jsonb_typeof(a->'payments') <> 'array' then raise exception 'Missing payments.'; end if;
    if exists (
      with nets as (
        select x.name, round(coalesce(x.out, 0) * n.rate * 100) - round((select coalesce(sum(b), 0) from unnest(x.buys) b) * n.rate * 100) as p
        from poker.entries x where x.night_id = n.id),
      flows as (
        select y->>'to' as name, (y->>'amt')::numeric as f from jsonb_array_elements(a->'payments') y
        union all select y->>'from', -(y->>'amt')::numeric from jsonb_array_elements(a->'payments') y),
      tot as (select name, sum(f) f from flows group by name)
      select 1 from nets full join tot using (name) where abs(coalesce(nets.p, 999999999) - coalesce(tot.f, 0)) > case when n.rate = round(n.rate) then 0 else 2 end   -- other rates leave stray pennies to share out
    ) then raise exception 'The payments don''t match the results. Reload and try again.'; end if;
    delete from poker.payments where night_id = n.id;
    insert into poker.payments (night_id, idx, from_name, to_name, amt)
      select n.id, (ord - 1)::int, y->>'from', y->>'to', (y->>'amt')::int
      from jsonb_array_elements(a->'payments') with ordinality as q(y, ord)
      where (y->>'amt')::int > 0;
    update poker.nights set status = 'done', closed = clock_timestamp() where id = n.id;
    insert into poker.log (night_id, text) values (n.id, 'Game saved');

  elsif t = 'game.discard' then
    if n.id is null then raise exception 'No game is running.'; end if;
    delete from poker.nights where id = n.id;

  elsif t = 'night.paid' then
    update poker.payments set paid = coalesce((a->>'paid')::boolean, false)
      where night_id = a->>'nid' and idx = (poker.num(a->'k'))::int;
    if not found then raise exception 'Payment not found.'; end if;

  elsif t = 'night.reopen' then
    if n.id is not null then raise exception 'Finish or discard the game that''s running first.'; end if;
    update poker.nights set status = 'live', closed = null where id = a->>'nid' and status = 'done' returning * into n;
    if n.id is null then raise exception 'Game not found.'; end if;
    delete from poker.payments where night_id = n.id;
    insert into poker.log (night_id, text) values (n.id, 'Host reopened the game');

  elsif t = 'night.delete' then
    delete from poker.nights where id = a->>'nid' and status = 'done';
    if not found then raise exception 'Game not found.'; end if;

  else
    raise exception 'Unknown action.';
  end if;

  update poker.config set rev = rev + 1 where id = 1;
  return jsonb_build_object('ok', true, 'undo', undo, 'state', poker.view(poker.who(k)));
end $$;

/* ---------- who may call what ---------- */
revoke all on all functions in schema poker from public, anon, authenticated;
revoke all on function public.pg_ping(), public.pg_rev(text), public.pg_state(text), public.pg_act(text, jsonb) from public;
grant execute on function public.pg_ping(), public.pg_rev(text), public.pg_state(text), public.pg_act(text, jsonb) to anon, authenticated;
