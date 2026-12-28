-- Install the Buku Servis RPCs and public-data policies in the shared FHRCAR
-- Supabase project. Run this once in Supabase SQL Editor.

begin;

create or replace function public.book_service_normalize_phone(phone_value text)
returns text
language plpgsql
immutable
set search_path = pg_catalog
as $$
declare
  v_digits text := regexp_replace(coalesce(phone_value, ''), '[^0-9]', '', 'g');
begin
  if left(v_digits, 1) = '0' then
    return '62' || substr(v_digits, 2);
  elsif left(v_digits, 2) = '62' then
    return v_digits;
  elsif left(v_digits, 1) = '8' then
    return '62' || v_digits;
  end if;
  return v_digits;
end;
$$;

revoke all on function public.book_service_normalize_phone(text) from public, anon, authenticated;

create or replace function public.book_admin_pin(member_id text, renew boolean default false)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_phone text;
begin
  if auth.uid() is null then
    raise exception 'CRM authentication required' using errcode = '42501';
  end if;

  select regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g')
    into v_phone
    from public.customers as c
   where c.id = member_id;

  if not found then
    raise exception 'Customer not found' using errcode = 'P0002';
  end if;

  if length(coalesce(v_phone, '')) < 10 then
    raise exception 'Customer WhatsApp number must contain at least 10 digits' using errcode = '22023';
  end if;

  -- `renew` remains in the signature for compatibility with the CRM call.
  -- Buku Servis currently accepts the last four digits of WhatsApp as its PIN.
  return right(v_phone, 4);
end;
$$;

revoke all on function public.book_admin_pin(text, boolean) from public, anon;
grant execute on function public.book_admin_pin(text, boolean) to authenticated;

comment on function public.book_admin_pin(text, boolean) is
  'Returns the last four WhatsApp digits for an authenticated CRM user; this matches the current Buku Servis login PIN.';

create or replace function public.book_service_login(phone_input text, pin_input text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_phone text := public.book_service_normalize_phone(phone_input);
  v_customer public.customers%rowtype;
  v_latest_order public.orders%rowtype;
  v_has_customer boolean := false;
  v_customer_json jsonb;
  v_orders jsonb;
begin
  if length(v_phone) < 10 then
    raise exception 'Invalid WhatsApp number' using errcode = '22023';
  end if;

  if coalesce(pin_input, '') <> right(v_phone, 4) then
    raise exception 'Invalid phone or PIN' using errcode = '28000';
  end if;

  select c.*
    into v_customer
    from public.customers as c
   where public.book_service_normalize_phone(c.phone) = v_phone
   order by c.created_at desc
   limit 1;
  v_has_customer := found;

  if v_has_customer then
    v_customer_json := to_jsonb(v_customer);
  else
    select o.*
      into v_latest_order
      from public.orders as o
     where public.book_service_normalize_phone(o.phone) = v_phone
     order by o.created_at desc
     limit 1;

    if not found then
      raise exception 'Member not found' using errcode = 'P0002';
    end if;

    v_customer_json := jsonb_build_object(
      'id', coalesce(v_latest_order.customer_id, v_latest_order.id),
      'name', v_latest_order.customer_name,
      'phone', v_latest_order.phone,
      'address', v_latest_order.location_address,
      'car_brand', v_latest_order.car_brand,
      'car_model', v_latest_order.car_model,
      'car_year', v_latest_order.car_year,
      'customer_type', v_latest_order.customer_type,
      'created_at', v_latest_order.created_at
    );
  end if;

  select coalesce(jsonb_agg(to_jsonb(o) order by o.created_at desc), '[]'::jsonb)
    into v_orders
    from public.orders as o
   where public.book_service_normalize_phone(o.phone) = v_phone
      or (v_has_customer and o.customer_id = v_customer.id);

  return jsonb_build_object('customer', v_customer_json, 'orders', v_orders);
end;
$$;

revoke all on function public.book_service_login(text, text) from public;
grant execute on function public.book_service_login(text, text) to anon, authenticated;

comment on function public.book_service_login(text, text) is
  'Verifies the current Buku Servis PIN and returns only the matching customer and their service orders.';

-- Remove the old website schema policies that exposed CRM tables to every
-- anonymous visitor. Keep public bookings and published articles available.
do $$
declare
  t text;
begin
  foreach t in array array[
    'orders', 'customers', 'employees', 'inventory', 'purchase_orders',
    'activity_plans', 'discussions', 'articles', 'lpa', 'journal_entries'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('drop policy if exists %I on public.%I', 'Anon full access ' || t, t);
    end if;
  end loop;
end;
$$;

drop policy if exists orders_public_booking_insert on public.orders;
create policy orders_public_booking_insert on public.orders
  for insert to anon with check (status = 'pending');

drop policy if exists articles_public_published_read on public.articles;
create policy articles_public_published_read on public.articles
  for select to anon using (status = 'published');

commit;
