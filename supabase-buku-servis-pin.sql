-- Install the Buku Servis PIN RPC in the shared FHRCAR Supabase project.
-- The public Buku Servis login currently uses the last four digits of the
-- customer's WhatsApp number, so this function returns that same PIN to CRM.
-- Only authenticated CRM users can call this RPC.

begin;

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

commit;
