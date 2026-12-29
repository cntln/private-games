-- Private games: backups. Run after setup.sql (and the poker table's table.sql). Safe to run again: it keeps every snapshot.
-- A snapshot is taken by itself whenever a game is saved, and just before anything that can't be undone.

create table if not exists poker.backups (
  id bigint generated always as identity primary key,
  t timestamptz not null default clock_timestamp(),
  why text not null, hash text not null, data jsonb not null
);
alter table poker.backups enable row level security;
revoke all on poker.backups from public, anon, authenticated;

-- Everything worth keeping. Players' links are in here, so a restored ledger works with the links people already have. The host link isn't.
create or replace function poker.dump() returns jsonb language plpgsql stable set search_path = '' as $$
declare st jsonb := '[]';
begin
  if to_regclass('holdem.stats') is not null then select coalesce(jsonb_agg(to_jsonb(s) order by pid), '[]') into st from holdem.stats s where scope = 'all'; end if;
  return jsonb_build_object('v', 1, 'app', 'private-games',
    'config', (select jsonb_build_object('name', name, 'buy_in', buy_in, 'rate', rate, 'mode', mode, 'banker', banker) from poker.config),
    'players', coalesce((select jsonb_agg(to_jsonb(p) order by created, id) from poker.players p), '[]'),
    'nights', coalesce((select jsonb_agg(to_jsonb(n) - 'locked' order by created, id) from poker.nights n), '[]'),
    'entries', coalesce((select jsonb_agg(to_jsonb(e) order by night_id, ord, id) from poker.entries e), '[]'),
    'payments', coalesce((select jsonb_agg(to_jsonb(p) order by night_id, idx) from poker.payments p), '[]'),
    'stats', st);
end $$;

create or replace function poker.snapshot(why text) returns void language plpgsql volatile set search_path = '' as $$
declare d jsonb := poker.dump(); h text := md5(d::text);
begin
  if h = (select hash from poker.backups order by id desc limit 1) then return; end if;     -- nothing has changed since the last one
  insert into poker.backups (why, hash, data) values (snapshot.why, h, d);
  delete from poker.backups where id not in (select id from poker.backups order by id desc limit 40);
end $$;

create or replace function poker.auto_backup() returns trigger language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('poker.restoring', true), '') <> '1' then
    if tg_table_name = 'players' then perform poker.snapshot('Before removing ' || old.name);
    elsif tg_op = 'DELETE' then if old.status = 'done' then perform poker.snapshot('Before deleting ' || to_char(old.date, 'FMDD Mon')); end if;
    elsif tg_when = 'BEFORE' then if old.status = 'done' and new.status = 'live' then perform poker.snapshot('Before reopening ' || to_char(old.date, 'FMDD Mon')); end if;
    elsif old.status = 'live' and new.status = 'done' then perform poker.snapshot('Saved ' || to_char(new.date, 'FMDD Mon')); end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists backup_before on poker.nights;
create trigger backup_before before update of status or delete on poker.nights for each row execute function poker.auto_backup();
drop trigger if exists backup_after on poker.nights;
create trigger backup_after after update of status on poker.nights for each row execute function poker.auto_backup();
drop trigger if exists backup_before on poker.players;
create trigger backup_before before delete on poker.players for each row execute function poker.auto_backup();

-- Puts everything back as it was. Either all of it works or none of it does.
create or replace function poker.restore(d jsonb) returns void language plpgsql volatile set search_path = '' as $$
declare busy boolean := false;
begin
  if d is null or d->>'app' is distinct from 'private-games' or d->>'v' is distinct from '1' or jsonb_typeof(d->'players') is distinct from 'array' or jsonb_typeof(d->'nights') is distinct from 'array'
     or jsonb_typeof(d->'entries') is distinct from 'array' or jsonb_typeof(d->'payments') is distinct from 'array' then raise exception 'That isn''t a backup from this ledger.'; end if;
  if to_regclass('holdem.session') is not null then execute 'select exists (select 1 from holdem.session)' into busy; end if;
  if busy then raise exception 'A game is on at the poker table. Send or clear it first, then restore.'; end if;
  perform poker.snapshot('Before restoring a backup');
  begin
    perform set_config('poker.restoring', '1', true);
    delete from poker.nights where true; delete from poker.players where true;
    insert into poker.players (id, name, key, created) select id, name, key, created from jsonb_populate_recordset(null::poker.players, d->'players');
    insert into poker.nights (id, date, status, rate, buy_in, mode, banker, created, closed, report) select id, date, status, rate, buy_in, mode, banker, created, closed, report from jsonb_populate_recordset(null::poker.nights, d->'nights');
    insert into poker.entries (id, night_id, pid, name, buys, out, ord) select id, night_id, pid, name, buys, out, ord from jsonb_populate_recordset(null::poker.entries, d->'entries');
    insert into poker.payments (night_id, idx, from_name, to_name, amt, paid) select night_id, idx, from_name, to_name, amt, paid from jsonb_populate_recordset(null::poker.payments, d->'payments');
    update poker.config set name = d->'config'->>'name', buy_in = (d->'config'->>'buy_in')::numeric, rate = (d->'config'->>'rate')::numeric, mode = d->'config'->>'mode', banker = d->'config'->>'banker' where true;
    if to_regclass('holdem.stats') is not null and jsonb_typeof(d->'stats') = 'array' then
      delete from holdem.stats where scope = 'all'; insert into holdem.stats select * from jsonb_populate_recordset(null::holdem.stats, d->'stats');
    end if;
    perform set_config('poker.restoring', '', true);
  exception when others then raise exception 'That backup is damaged, so nothing was changed.';
  end;
  update poker.config set rev = rev + 1 where true;
end $$;

-- What the site calls. Host only.
create or replace function public.pg_backup(k text, a jsonb) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare t text := a->>'type'; d jsonb;
begin
  if poker.who(k)->>'role' is distinct from 'admin' then raise exception 'Only the host can do that.' using errcode = case when poker.who(k) is null then '28000' else 'P0001' end; end if;
  if t = 'list' then
    return coalesce((select jsonb_agg(jsonb_build_object('id', id, 't', (extract(epoch from b.t) * 1000)::bigint, 'why', why, 'games', (select count(*) from jsonb_array_elements(data->'nights') n where n->>'status' = 'done'), 'players', jsonb_array_length(data->'players')) order by id desc)
      from (select * from poker.backups order by id desc limit 12) b), '[]');
  elsif t = 'now' then return poker.dump();
  elsif t = 'keep' then perform poker.snapshot('Made by hand'); return jsonb_build_object('ok', true);
  elsif t = 'restore' then
    perform 1 from poker.config for update;
    if a ? 'id' then select data into d from poker.backups where id = (a->>'id')::bigint; if d is null then raise exception 'That backup has gone.'; end if; else d := a->'data'; end if;
    perform poker.restore(d); return jsonb_build_object('ok', true);
  end if;
  raise exception 'Unknown action.';
end $$;
revoke all on function poker.dump(), poker.snapshot(text), poker.auto_backup(), poker.restore(jsonb) from public, anon, authenticated;
revoke all on function public.pg_backup(text, jsonb) from public;
grant execute on function public.pg_backup(text, jsonb) to anon, authenticated;
select poker.snapshot('First backup');
