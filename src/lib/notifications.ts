import type { User } from '@supabase/supabase-js';
import { supabase } from './supabase';
import type { CRMOrder, InventoryItem, PageType } from '../types';

export type NotificationCategory = 'booking' | 'stock' | 'discussion';

export interface AppNotification {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  createdAt: string;
  targetPage: PageType;
  targetUrl: string;
  urgent?: boolean;
  read: boolean;
}

export interface DiscussionRowLike {
  id: string | number;
  senderId?: string;
  senderName?: string;
  userId?: string;
  userName?: string;
  message: string;
  createdAt: string;
}

export type PushSupportState =
  | 'supported'
  | 'insecure'
  | 'ios-needs-install'
  | 'unsupported';

export interface PushStatusInfo {
  support: PushSupportState;
  permission: NotificationPermission | 'unsupported';
  vapidConfigured: boolean;
  subscribed: boolean;
  endpoint: string | null;
}

const VAPID_PUBLIC_KEY = (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim() || '';
const READ_STORAGE_PREFIX = 'fhrcar.notifications.read.v1.';
const NOTIFIED_STORAGE_KEY = 'fhrcar.notifications.sent.v1';
const MAX_STORED_IDS = 250;

export const isVapidConfigured = () => Boolean(VAPID_PUBLIC_KEY);

export function getPushSupportState(): PushSupportState {
  if (typeof window === 'undefined') return 'unsupported';
  if (!window.isSecureContext) return 'insecure';

  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;

  if (isIOS && !isStandalone) return 'ios-needs-install';
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
  return 'supported';
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

function readIdSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter(Boolean).map(String)) : new Set();
  } catch {
    return new Set();
  }
}

function writeIdSet(key: string, ids: Set<string>): void {
  try {
    const trimmed = Array.from(ids).slice(-MAX_STORED_IDS);
    localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

export function getReadStorageKey(userId?: string | null): string {
  return `${READ_STORAGE_PREFIX}${userId || 'local'}`;
}

export function loadReadIds(userId?: string | null): Set<string> {
  return readIdSet(getReadStorageKey(userId));
}

export function saveReadIds(userId: string | null | undefined, ids: Set<string>): void {
  writeIdSet(getReadStorageKey(userId), ids);
}

export function hasBeenDeviceNotified(id: string): boolean {
  return readIdSet(NOTIFIED_STORAGE_KEY).has(id);
}

export function markDeviceNotified(id: string): void {
  const existing = readIdSet(NOTIFIED_STORAGE_KEY);
  existing.add(id);
  writeIdSet(NOTIFIED_STORAGE_KEY, existing);
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function arrayBufferToBase64(buffer: ArrayBuffer | null): string {
  if (!buffer) return '';
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

async function getReadyServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration('/');
    if (!existing) {
      await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
    }
    return await navigator.serviceWorker.ready;
  } catch (err) {
    console.warn('[Notifications] Service worker not ready:', err);
    return null;
  }
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  const reg = await getReadyServiceWorker();
  if (!reg || !('pushManager' in reg)) return null;
  try {
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function getPushStatus(): Promise<PushStatusInfo> {
  const support = getPushSupportState();
  const permission = getNotificationPermission();
  const vapidConfigured = isVapidConfigured();
  if (support !== 'supported' || permission !== 'granted') {
    return { support, permission, vapidConfigured, subscribed: false, endpoint: null };
  }
  const sub = await getCurrentPushSubscription();
  return {
    support,
    permission,
    vapidConfigured,
    subscribed: Boolean(sub),
    endpoint: sub?.endpoint ?? null,
  };
}

async function upsertSubscriptionToSupabase(sub: PushSubscription, user: User | null): Promise<{ saved: boolean; error?: string }> {
  if (!user) return { saved: false, error: 'Login dengan akun Supabase untuk menyimpan langganan push.' };
  const p256dh = arrayBufferToBase64(sub.getKey('p256dh'));
  const auth = arrayBufferToBase64(sub.getKey('auth'));
  if (!p256dh || !auth) return { saved: false, error: 'Kunci enkripsi push tidak valid.' };

  const { error } = await supabase.from('push_subscriptions').upsert(
    {
      user_id: user.id,
      user_email: user.email ?? null,
      endpoint: sub.endpoint,
      p256dh,
      auth,
      user_agent: navigator.userAgent.slice(0, 280),
      enabled: true,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'endpoint' }
  );

  if (error) {
    return { saved: false, error: error.message };
  }
  return { saved: true };
}

export async function syncExistingPushSubscription(user: User | null): Promise<void> {
  if (!user || getPushSupportState() !== 'supported' || getNotificationPermission() !== 'granted') return;
  const sub = await getCurrentPushSubscription();
  if (sub) {
    await upsertSubscriptionToSupabase(sub, user).catch(() => {});
  }
}

export interface EnablePushResult {
  ok: boolean;
  permission: NotificationPermission | 'unsupported';
  subscribed: boolean;
  savedToServer: boolean;
  message: string;
}

export async function enablePushNotifications(user: User | null): Promise<EnablePushResult> {
  const support = getPushSupportState();
  if (support === 'insecure') {
    return {
      ok: false,
      permission: 'unsupported',
      subscribed: false,
      savedToServer: false,
      message: 'Notifikasi hanya aktif di koneksi aman (HTTPS) atau localhost.',
    };
  }
  if (support === 'ios-needs-install') {
    return {
      ok: false,
      permission: 'unsupported',
      subscribed: false,
      savedToServer: false,
      message: 'Di iPhone/iPad, tambahkan aplikasi ke Layar Utama (Add to Home Screen) terlebih dahulu untuk mengaktifkan notifikasi.',
    };
  }
  if (support !== 'supported') {
    return {
      ok: false,
      permission: 'unsupported',
      subscribed: false,
      savedToServer: false,
      message: 'Browser ini belum mendukung notifikasi push.',
    };
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    permission = await Notification.requestPermission();
  }

  if (permission === 'denied') {
    return {
      ok: false,
      permission,
      subscribed: false,
      savedToServer: false,
      message: 'Izin notifikasi diblokir. Aktifkan kembali di pengaturan situs browser / HP Anda.',
    };
  }

  if (permission !== 'granted') {
    return {
      ok: false,
      permission,
      subscribed: false,
      savedToServer: false,
      message: 'Izin notifikasi belum diberikan.',
    };
  }

  const reg = await getReadyServiceWorker();
  if (!reg) {
    return {
      ok: true,
      permission,
      subscribed: false,
      savedToServer: false,
      message: 'Izin notifikasi aktif di browser ini (service worker belum siap).',
    };
  }

  if (!VAPID_PUBLIC_KEY || !('pushManager' in reg)) {
    return {
      ok: true,
      permission,
      subscribed: false,
      savedToServer: false,
      message: 'Notifikasi aktif saat aplikasi berjalan di latar belakang. Tambahkan VITE_VAPID_PUBLIC_KEY & setup Supabase Edge Function agar tetap masuk saat PWA ditutup penuh.',
    };
  }

  try {
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }
    const saved = await upsertSubscriptionToSupabase(sub, user);
    if (!saved.saved) {
      return {
        ok: true,
        permission,
        subscribed: true,
        savedToServer: false,
        message: `Langganan perangkat dibuat, namun belum tersimpan ke server (${saved.error}). Pastikan tabel push_subscriptions sudah dibuat di Supabase.`,
      };
    }

    return {
      ok: true,
      permission,
      subscribed: true,
      savedToServer: true,
      message: 'Notifikasi Push aktif! Notifikasi akan tetap muncul meskipun browser atau PWA ditutup.',
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Gagal membuat langganan push.';
    return {
      ok: false,
      permission,
      subscribed: false,
      savedToServer: false,
      message: `Gagal mengaktifkan Web Push: ${detail}`,
    };
  }
}

export async function disablePushNotifications(): Promise<{ ok: boolean; message: string }> {
  try {
    const sub = await getCurrentPushSubscription();
    if (sub) {
      await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
      await sub.unsubscribe();
    }
    return { ok: true, message: 'Langganan notifikasi push pada perangkat ini telah dinonaktifkan.' };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Gagal menonaktifkan push.',
    };
  }
}

export interface DeviceNotificationPayload {
  id?: string;
  title: string;
  body: string;
  url?: string;
  page?: PageType;
  tag?: string;
  requireInteraction?: boolean;
  force?: boolean;
}

export async function showDeviceNotification(payload: DeviceNotificationPayload): Promise<boolean> {
  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;
  if (!payload.force && payload.id && hasBeenDeviceNotified(payload.id)) return false;

  const targetUrl = payload.url || '/crm';
  const options: NotificationOptions & { renotify?: boolean; vibrate?: number[] } = {
    body: payload.body,
    icon: '/icons/icon-192x192.png',
    badge: '/icons/icon-96x96.png',
    tag: payload.tag || payload.id || 'fhrcar-crm-notif',
    renotify: true,
    requireInteraction: Boolean(payload.requireInteraction),
    vibrate: payload.requireInteraction ? [250, 120, 250, 120, 250] : [180, 100, 180],
    data: {
      url: targetUrl,
      page: payload.page || null,
      id: payload.id || null,
    },
  };

  try {
    const reg = await getReadyServiceWorker();
    if (reg && 'showNotification' in reg) {
      await reg.showNotification(payload.title, options);
      if (payload.id) markDeviceNotified(payload.id);
      return true;
    }
  } catch (err) {
    console.warn('[Notifications] SW showNotification failed, falling back:', err);
  }

  try {
    const n = new Notification(payload.title, {
      body: options.body,
      icon: options.icon,
      tag: options.tag,
      requireInteraction: options.requireInteraction,
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
    if (payload.id) markDeviceNotified(payload.id);
    return true;
  } catch {
    return false;
  }
}

export async function sendTestNotification(usePushServer = false): Promise<{ ok: boolean; message: string }> {
  if (usePushServer && isVapidConfigured()) {
    try {
      const sub = await getCurrentPushSubscription();
      const { error } = await supabase.functions.invoke('send-push-notification', {
        body: {
          action: 'test',
          endpoint: sub?.endpoint,
          title: 'Tes Push — FHRCAR Service',
          body: 'Push server aktif! Notifikasi ini akan tetap masuk saat PWA ditutup.',
          url: '/crm/booking',
          page: 'crm-booking',
        },
      });
      if (!error) {
        return { ok: true, message: 'Notifikasi tes dikirim lewat Web Push server.' };
      }
      console.warn('[Notifications] Edge function test failed, using local SW:', error);
    } catch (err) {
      console.warn('[Notifications] Edge function invoke error:', err);
    }
  }

  const shown = await showDeviceNotification({
    id: `test-${Date.now()}`,
    title: 'Tes Notifikasi — FHRCAR Service',
    body: 'Notifikasi perangkat berfungsi! Klik untuk membuka Booking Area.',
    url: '/crm/booking',
    page: 'crm-booking',
    tag: 'fhrcar-test-notif',
    force: true,
  });

  if (shown) {
    return { ok: true, message: 'Notifikasi tes ditampilkan di perangkat Anda.' };
  }
  return {
    ok: false,
    message: 'Tidak dapat menampilkan notifikasi. Pastikan izin notifikasi browser/HP sudah diizinkan.',
  };
}

export function buildNotificationsFromData(params: {
  orders: CRMOrder[];
  inventory: InventoryItem[];
  discussions: DiscussionRowLike[];
  readIds: Set<string>;
  defaultMinStock: number;
  currentUserId?: string | null;
}): AppNotification[] {
  const { orders, inventory, discussions, readIds, defaultMinStock, currentUserId } = params;
  const items: AppNotification[] = [];

  // 1. Booking baru / menunggu konfirmasi (termasuk darurat)
  const pendingOrders = orders
    .filter(o => o.status === 'pending' && !o.removedFromBookingArea)
    .slice(0, 20);

  for (const order of pendingOrders) {
    const id = `booking:${order.id}`;
    const vehicle = [order.carBrand, order.carModel, order.licensePlate].filter(Boolean).join(' ').trim();
    const when = [order.serviceDate, order.serviceTime].filter(Boolean).join(' • ');
    items.push({
      id,
      category: 'booking',
      title: order.isEmergency
        ? `DARURAT: ${order.customerName || 'Pelanggan'}`
        : `Booking baru: ${order.customerName || 'Pelanggan'}`,
      body: [order.serviceType || 'Servis', vehicle, when].filter(Boolean).join(' — '),
      createdAt: order.createdAt || new Date().toISOString(),
      targetPage: 'crm-booking',
      targetUrl: '/crm/booking',
      urgent: Boolean(order.isEmergency),
      read: readIds.has(id),
    });
  }

  // 2. Stok sparepart menipis / habis
  const lowStockItems = inventory
    .filter(item => {
      if (item.type !== 'sparepart' || item.isActive === false) return false;
      const min = item.minStock > 0 ? item.minStock : defaultMinStock;
      return min > 0 && item.stock <= min;
    })
    .sort((a, b) => a.stock - b.stock)
    .slice(0, 15);

  for (const part of lowStockItems) {
    const min = part.minStock > 0 ? part.minStock : defaultMinStock;
    const isEmpty = part.stock <= 0;
    const id = `stock:${part.id}:${part.stock}`;
    items.push({
      id,
      category: 'stock',
      title: isEmpty ? `Stok habis: ${part.name}` : `Stok menipis: ${part.name}`,
      body: `Sisa ${part.stock} ${part.unit || 'pcs'} (minimum ${min} ${part.unit || 'pcs'}).`,
      createdAt: part.updatedAt || part.createdAt || new Date().toISOString(),
      targetPage: 'crm-inventory',
      targetUrl: '/crm/inventory',
      urgent: isEmpty,
      read: readIds.has(id),
    });
  }

  // 3. Pesan diskusi tim terbaru dari staf lain
  const recentChats = [...discussions]
    .filter(msg => {
      const senderId = msg.senderId || msg.userId;
      return !currentUserId || !senderId || senderId !== currentUserId;
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 15);

  for (const msg of recentChats) {
    const id = `discussion:${msg.id}`;
    const sender = msg.senderName || msg.userName || 'Tim';
    items.push({
      id,
      category: 'discussion',
      title: `Diskusi dari ${sender}`,
      body: msg.message,
      createdAt: msg.createdAt || new Date().toISOString(),
      targetPage: 'crm-discussion',
      targetUrl: '/crm/diskusi',
      read: readIds.has(id),
    });
  }

  return items.sort((a, b) => {
    if (Boolean(a.urgent) !== Boolean(b.urgent) && !a.read && !b.read) {
      return a.urgent ? -1 : 1;
    }
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}

export function formatRelativeTimeID(iso: string): string {
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return '';
  const diffSec = Math.floor((Date.now() - time) / 1000);
  if (diffSec < 45) return 'Baru saja';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} mnt lalu`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} jam lalu`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} hari lalu`;
  return new Date(time).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
}
