// Supabase Edge Function: send-push-notification
// Sends Web Push notifications to registered CRM devices even when the browser/PWA is closed.
// Deploy: supabase functions deploy send-push-notification --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-webhook-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';
const VAPID_PUBLIC_KEY = Deno.env.get('VAPID_PUBLIC_KEY') || '';
const VAPID_PRIVATE_KEY = Deno.env.get('VAPID_PRIVATE_KEY') || '';
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') || 'mailto:admin@fhrcar.xyz';
const PUSH_WEBHOOK_SECRET = Deno.env.get('PUSH_WEBHOOK_SECRET') || '';

interface PushPayload {
  title: string;
  body: string;
  url: string;
  page?: string;
  tag: string;
  requireInteraction?: boolean;
  excludeUserId?: string | null;
  onlyEndpoint?: string | null;
}

function buildWebhookPayload(body: any): PushPayload | null {
  const type = String(body?.type || '').toUpperCase();
  const table = String(body?.table || '').toLowerCase();
  const record = body?.record;
  const oldRecord = body?.old_record;

  if (!record || !table) return null;

  if (table === 'orders' && type === 'INSERT') {
    if (record.status && record.status !== 'pending') return null;
    const customer = record.customer_name || 'Pelanggan';
    const vehicle = [record.car_brand, record.car_model, record.license_plate].filter(Boolean).join(' ').trim();
    const service = record.service_type || 'Servis';
    const isEmergency = Boolean(record.is_emergency);
    return {
      title: isEmergency ? `DARURAT: Booking ${customer}` : `Booking Baru: ${customer}`,
      body: [service, vehicle, record.service_date].filter(Boolean).join(' — '),
      url: '/crm/booking',
      page: 'crm-booking',
      tag: `booking-${record.id || Date.now()}`,
      requireInteraction: isEmergency,
    };
  }

  if (table === 'discussions' && type === 'INSERT') {
    const sender = record.sender_name || 'Tim';
    return {
      title: `Diskusi: ${sender}`,
      body: String(record.message || 'Pesan baru di Diskusi Tim').slice(0, 160),
      url: '/crm/diskusi',
      page: 'crm-discussion',
      tag: 'fhrcar-discussion',
      excludeUserId: record.sender_id || null,
    };
  }

  if (table === 'inventory' && type === 'UPDATE') {
    if (record.type !== 'sparepart' || record.is_active === false) return null;
    const min = Number(record.min_stock || 0);
    const stock = Number(record.stock ?? 0);
    const prevStock = oldRecord ? Number(oldRecord.stock ?? stock) : stock + 1;
    if (min <= 0 || stock > min || prevStock <= min) return null;
    return {
      title: stock <= 0 ? `Stok Habis: ${record.name}` : `Stok Menipis: ${record.name}`,
      body: `Sisa ${stock} ${record.unit || 'pcs'} (batas minimum ${min}).`,
      url: '/crm/inventory',
      page: 'crm-inventory',
      tag: `stock-${record.id || Date.now()}`,
      requireInteraction: stock <= 0,
    };
  }

  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    return new Response(
      JSON.stringify({ error: 'Missing required Supabase or VAPID environment secrets.' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
  let payload: PushPayload | null = null;

  // Path A: Direct authenticated test request from the CRM app
  if (body?.action === 'test') {
    const authHeader = req.headers.get('Authorization') || '';
    if (!authHeader || !SUPABASE_ANON_KEY) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user) {
      return new Response(JSON.stringify({ error: 'Invalid session' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    payload = {
      title: String(body.title || 'Tes Push — FHRCAR Service'),
      body: String(body.body || 'Push notification server berfungsi!'),
      url: String(body.url || '/crm/booking'),
      page: body.page ? String(body.page) : 'crm-booking',
      tag: 'fhrcar-test-push',
      onlyEndpoint: typeof body.endpoint === 'string' ? body.endpoint : null,
    };
  } else {
    // Path B: Supabase Database Webhook event
    if (PUSH_WEBHOOK_SECRET) {
      const provided = req.headers.get('x-webhook-secret') || '';
      if (provided !== PUSH_WEBHOOK_SECRET) {
        return new Response(JSON.stringify({ error: 'Invalid webhook secret' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }
    payload = buildWebhookPayload(body);
  }

  if (!payload) {
    return new Response(JSON.stringify({ ok: true, sent: 0, skipped: true }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  let query = admin
    .from('push_subscriptions')
    .select('id, user_id, endpoint, p256dh, auth')
    .eq('enabled', true);

  if (payload.onlyEndpoint) {
    query = query.eq('endpoint', payload.onlyEndpoint);
  }

  const { data: subs, error: fetchError } = await query;
  if (fetchError) {
    return new Response(JSON.stringify({ error: fetchError.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const targets = (subs || []).filter((sub) => {
    if (payload!.excludeUserId && sub.user_id === payload!.excludeUserId) return false;
    return true;
  });

  const message = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url,
    page: payload.page,
    tag: payload.tag,
    requireInteraction: Boolean(payload.requireInteraction),
  });

  let sent = 0;
  let failed = 0;
  const expiredIds: string[] = [];

  await Promise.allSettled(
    targets.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          message
        );
        sent += 1;
      } catch (err: any) {
        failed += 1;
        const statusCode = err?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          expiredIds.push(sub.id);
        }
      }
    })
  );

  if (expiredIds.length > 0) {
    await admin.from('push_subscriptions').delete().in('id', expiredIds);
  }

  return new Response(
    JSON.stringify({ ok: true, sent, failed, cleaned: expiredIds.length }),
    { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
  );
});
