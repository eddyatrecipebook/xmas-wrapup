-- Widget sheet sync: the private tables behind the sheet-sync Edge Function
-- and the schedule that runs it every five minutes.
--
-- Like every other table here, these have row level security on with no
-- policies, so only the server key can read or write them.

-- Settings: sheet_id, sync_key, function_url, season_start, location_id.
create table public.sheet_sync_config (
  key text primary key,
  value text not null
);

-- What the sync keeps about past seasons, as one document: salted hashes of
-- emails, Square customers and addresses, and last season's amounts and
-- times. Built by scripts/sheet-sync/build-donor-index.mjs.
create table public.sheet_sync_donors (
  id boolean primary key default true check (id),
  body jsonb not null,
  loaded_at timestamptz not null default now()
);

-- One line per sync, kept for a week: whether it worked and, if not, why.
create table public.sheet_sync_runs (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  ok boolean not null,
  note text not null default '',
  orders integer,
  raised numeric,
  writer text
);
create index sheet_sync_runs_at_idx on public.sheet_sync_runs (at desc);

alter table public.sheet_sync_config enable row level security;
alter table public.sheet_sync_donors enable row level security;
alter table public.sheet_sync_runs enable row level security;
revoke all on public.sheet_sync_config, public.sheet_sync_donors, public.sheet_sync_runs from anon, authenticated;

-- The key the scheduler shows the function. It is made here and never leaves
-- the database.
insert into public.sheet_sync_config (key, value)
values ('sync_key', encode(extensions.gen_random_bytes(32), 'hex'));

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Asks the function for one sync. Does nothing until function_url is set.
create function public.sheet_sync_now() returns bigint
language sql security definer set search_path = '' as $$
  select net.http_post(
    url := (select value from public.sheet_sync_config where key = 'function_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sync-key', (select value from public.sheet_sync_config where key = 'sync_key')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  where exists (select 1 from public.sheet_sync_config where key = 'function_url');
$$;
revoke all on function public.sheet_sync_now() from public, anon, authenticated;

select cron.schedule('sheet-sync', '*/5 * * * *', 'select public.sheet_sync_now()');
select cron.schedule('sheet-sync-tidy', '17 8 * * *', $$
  delete from public.sheet_sync_runs where at < now() - interval '7 days';
  delete from cron.job_run_details where end_time < now() - interval '3 days';
$$);
