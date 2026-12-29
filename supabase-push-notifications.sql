-- FHRCAR SERVICE - Web Push subscriptions table
-- Run once in Supabase SQL Editor to enable background push notifications
-- when the browser or PWA is completely closed.

begin;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  user_email text,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists push_subscriptions_user_id_idx
  on public.push_subscriptions (user_id);

create index if not exists push_subscriptions_enabled_idx
  on public.push_subscriptions (enabled)
  where enabled = true;

alter table public.push_subscriptions enable row level security;

drop policy if exists push_subscriptions_select_own on public.push_subscriptions;
create policy push_subscriptions_select_own
  on public.push_subscriptions
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists push_subscriptions_insert_own on public.push_subscriptions;
create policy push_subscriptions_insert_own
  on public.push_subscriptions
  for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists push_subscriptions_update_own on public.push_subscriptions;
create policy push_subscriptions_update_own
  on public.push_subscriptions
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists push_subscriptions_delete_own on public.push_subscriptions;
create policy push_subscriptions_delete_own
  on public.push_subscriptions
  for delete
  to authenticated
  using (auth.uid() = user_id);

commit;

-- Next steps to enable push notifications when PWA is closed:
-- 1. Generate VAPID keys:
--    npx web-push generate-vapid-keys
-- 2. Save secrets in Supabase Edge Functions:
--    supabase secrets set VAPID_PUBLIC_KEY="..." VAPID_PRIVATE_KEY="..." VAPID_SUBJECT="mailto:admin@fhrcar.xyz"
--    (Optional webhook protection): supabase secrets set PUSH_WEBHOOK_SECRET="random-secret"
-- 3. Deploy Edge Function:
--    supabase functions deploy send-push-notification --no-verify-jwt
-- 4. Add VITE_VAPID_PUBLIC_KEY=<same public key> in Vercel / .env and redeploy the frontend.
-- 5. In Supabase Dashboard -> Database -> Webhooks, create webhooks pointing to:
--    https://<PROJECT_REF>.supabase.co/functions/v1/send-push-notification
--    - Header (optional if PUSH_WEBHOOK_SECRET is set): x-webhook-secret: <PUSH_WEBHOOK_SECRET>
--    - Table `orders` on INSERT
--    - Table `discussions` on INSERT
--    - Table `inventory` on UPDATE
