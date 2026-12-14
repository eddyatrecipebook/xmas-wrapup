-- Pickup links: a private link for every tree so a donor can change the
-- address, leave a note for the drivers or cancel, without signing in.
-- Also lets pickups that were booked somewhere else (Square this year) be
-- loaded from a cleaned-up spreadsheet.

-- Where a registration came from. 'site' is this website's own checkout.
alter table public.registrations
  add column source text not null default 'site'
    check (source in ('site', 'import')),
  -- The order number in the other system, so a re-import updates the same row.
  add column external_ref text;

create unique index registrations_external_ref_idx
  on public.registrations (external_ref)
  where external_ref is not null;

-- Imported pickups don't always come with a donation amount, so the $15
-- minimum only applies to registrations taken on this site.
alter table public.registrations
  drop constraint registrations_amount_per_tree_cents_check,
  drop constraint registrations_total_cents_check,
  add constraint registrations_amount_per_tree_cents_check
    check (amount_per_tree_cents >= case when source = 'site' then 1500 else 0 end),
  add constraint registrations_total_cents_check
    check (total_cents >= case when source = 'site' then 1500 else 0 end);

alter table public.trees
  -- The secret part of the donor's link. Long and random, so it can't be guessed.
  add column token text not null
    default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  -- Set whenever the donor changes something through their link.
  add column donor_updated_at timestamptz,
  add column cancelled_at timestamptz,
  add column reminder_sent_at timestamptz;

create unique index trees_token_idx on public.trees (token);

-- Every change a donor makes through their link, newest last. `handled_at`
-- is ticked off in /admin/changes once the change has been made in Dispatch.
create table public.tree_changes (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  tree_id uuid not null references public.trees (id) on delete cascade,
  kind text not null check (kind in ('address', 'note', 'cancel', 'restore')),
  before jsonb not null default '{}'::jsonb,
  after jsonb not null default '{}'::jsonb,
  handled_at timestamptz
);
create index tree_changes_tree_idx on public.tree_changes (tree_id);
create index tree_changes_created_idx on public.tree_changes (created_at desc);

alter table public.tree_changes enable row level security;

-- Applies one change from the donor's link and records it, in one step.
-- Returns the tree as it now stands, or null if the link is not valid.
-- Raises NOT_OPEN if the pickup is in a state the change does not apply to.
create or replace function public.apply_tree_change(
  p_token text,
  p_kind text,
  p_data jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tree public.trees%rowtype;
  v_before jsonb;
  v_after jsonb;
begin
  select t.* into v_tree
  from public.trees t
  join public.registrations r on r.id = t.registration_id
  where t.token = p_token and r.status = 'paid'
  for update of t;

  if not found then
    return null;
  end if;

  if p_kind = 'address' then
    if v_tree.status <> 'scheduled' then
      raise exception 'NOT_OPEN';
    end if;
    v_before := jsonb_build_object(
      'address', v_tree.address, 'unit', v_tree.unit, 'city', v_tree.city,
      'postal_code', v_tree.postal_code);
    update public.trees set
      address = p_data ->> 'address',
      unit = nullif(p_data ->> 'unit', ''),
      city = nullif(p_data ->> 'city', ''),
      postal_code = nullif(p_data ->> 'postal_code', ''),
      lat = (p_data ->> 'lat')::double precision,
      lng = (p_data ->> 'lng')::double precision,
      place_id = nullif(p_data ->> 'place_id', ''),
      address_verified = coalesce((p_data ->> 'address_verified')::boolean, false),
      donor_updated_at = now()
    where id = v_tree.id
    returning * into v_tree;
    v_after := jsonb_build_object(
      'address', v_tree.address, 'unit', v_tree.unit, 'city', v_tree.city,
      'postal_code', v_tree.postal_code);

  elsif p_kind = 'note' then
    if v_tree.status <> 'scheduled' then
      raise exception 'NOT_OPEN';
    end if;
    v_before := jsonb_build_object('note', v_tree.note);
    update public.trees set
      note = nullif(p_data ->> 'note', ''),
      donor_updated_at = now()
    where id = v_tree.id
    returning * into v_tree;
    v_after := jsonb_build_object('note', v_tree.note);

  elsif p_kind = 'cancel' then
    if v_tree.status <> 'scheduled' then
      raise exception 'NOT_OPEN';
    end if;
    v_before := jsonb_build_object('status', v_tree.status);
    update public.trees set
      status = 'cancelled', cancelled_at = now(), donor_updated_at = now()
    where id = v_tree.id
    returning * into v_tree;
    v_after := jsonb_build_object('status', v_tree.status);

  elsif p_kind = 'restore' then
    if v_tree.status <> 'cancelled' then
      raise exception 'NOT_OPEN';
    end if;
    v_before := jsonb_build_object('status', v_tree.status);
    update public.trees set
      status = 'scheduled', cancelled_at = null, donor_updated_at = now()
    where id = v_tree.id
    returning * into v_tree;
    v_after := jsonb_build_object('status', v_tree.status);

  else
    raise exception 'UNKNOWN_KIND';
  end if;

  -- Saving without changing anything is not worth a line in the log.
  if v_before is distinct from v_after then
    insert into public.tree_changes (tree_id, kind, before, after)
    values (v_tree.id, p_kind, v_before, v_after);
  end if;

  return to_jsonb(v_tree);
end;
$$;

-- Loads pickups from a cleaned-up list. Each item needs `ref` (the order
-- number) and `address`; a second item with the same ref is a second tree on
-- that order. Safe to run again with a corrected list: rows are matched on
-- ref, and anything a donor has since changed through their link is left alone.
create or replace function public.import_pickups(payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_ref text;
  v_reg_id uuid;
  v_tree public.trees%rowtype;
  v_position integer;
  v_cents integer;
  v_seen jsonb := '{}'::jsonb;
  v_added integer := 0;
  v_updated integer := 0;
  v_kept integer := 0;
begin
  for v_row in select * from jsonb_array_elements(payload) loop
    v_ref := nullif(btrim(v_row ->> 'ref'), '');
    if v_ref is null or nullif(btrim(v_row ->> 'address'), '') is null then
      raise exception 'MISSING_FIELDS';
    end if;
    v_cents := greatest(coalesce((v_row ->> 'amount_cents')::integer, 0), 0);
    v_position := coalesce((v_seen ->> v_ref)::integer, 0) + 1;
    v_seen := v_seen || jsonb_build_object(v_ref, v_position);

    select id into v_reg_id from public.registrations where external_ref = v_ref;

    if v_reg_id is null then
      insert into public.registrations (
        status, source, external_ref, first_name, last_name, email, phone,
        amount_per_tree_cents, tree_count, total_cents, hold_expires_at, paid_at
      ) values (
        'paid', 'import', v_ref,
        coalesce(v_row ->> 'first_name', ''),
        coalesce(v_row ->> 'last_name', ''),
        lower(coalesce(v_row ->> 'email', '')),
        coalesce(v_row ->> 'phone', ''),
        v_cents, 1, v_cents, now(), now()
      )
      returning id into v_reg_id;
    elsif v_position = 1 then
      update public.registrations set
        first_name = coalesce(v_row ->> 'first_name', first_name),
        last_name = coalesce(v_row ->> 'last_name', last_name),
        email = lower(coalesce(v_row ->> 'email', email)),
        phone = coalesce(v_row ->> 'phone', phone)
      where id = v_reg_id and source = 'import';
      if not found then
        -- The order number belongs to a registration taken on this site.
        raise exception 'REF_IN_USE';
      end if;
    end if;

    select * into v_tree from public.trees
    where registration_id = v_reg_id and position = v_position;

    if not found then
      insert into public.trees (
        registration_id, position, address, unit, city, postal_code, note,
        lat, lng, address_verified
      ) values (
        v_reg_id, v_position,
        btrim(v_row ->> 'address'),
        nullif(btrim(v_row ->> 'unit'), ''),
        nullif(btrim(v_row ->> 'city'), ''),
        nullif(btrim(v_row ->> 'postal_code'), ''),
        nullif(btrim(v_row ->> 'note'), ''),
        (v_row ->> 'lat')::double precision,
        (v_row ->> 'lng')::double precision,
        (v_row ->> 'lat') is not null and (v_row ->> 'lng') is not null
      );
      v_added := v_added + 1;
    elsif v_tree.donor_updated_at is not null then
      v_kept := v_kept + 1;
    else
      update public.trees set
        address = btrim(v_row ->> 'address'),
        unit = nullif(btrim(v_row ->> 'unit'), ''),
        city = nullif(btrim(v_row ->> 'city'), ''),
        postal_code = nullif(btrim(v_row ->> 'postal_code'), ''),
        note = nullif(btrim(v_row ->> 'note'), ''),
        lat = (v_row ->> 'lat')::double precision,
        lng = (v_row ->> 'lng')::double precision,
        address_verified = (v_row ->> 'lat') is not null and (v_row ->> 'lng') is not null
      where id = v_tree.id;
      v_updated := v_updated + 1;
    end if;

    update public.registrations set
      tree_count = greatest(tree_count, v_position),
      total_cents = amount_per_tree_cents * greatest(tree_count, v_position)
    where id = v_reg_id and v_position > 1;
  end loop;

  return jsonb_build_object('added', v_added, 'updated', v_updated, 'kept', v_kept);
end;
$$;

revoke all on function public.apply_tree_change(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.import_pickups(jsonb) from public, anon, authenticated;
grant execute on function public.apply_tree_change(text, text, jsonb) to service_role;
grant execute on function public.import_pickups(jsonb) to service_role;
