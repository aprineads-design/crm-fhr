import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import {
  Bell,
  BellOff,
  BellRing,
  CalendarClock,
  CheckCheck,
  MessageSquare,
  Package,
  Send,
  AlertTriangle,
  Info,
  X,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import type { CRMOrder, InventoryItem, PageType } from '../../types';
import {
  buildNotificationsFromData,
  disablePushNotifications,
  enablePushNotifications,
  formatRelativeTimeID,
  getPushStatus,
  loadReadIds,
  saveReadIds,
  sendTestNotification,
  showDeviceNotification,
  syncExistingPushSubscription,
  type AppNotification,
  type DiscussionRowLike,
  type NotificationCategory,
  type PushStatusInfo,
} from '../../lib/notifications';

interface NotificationBellProps {
  user: User | null;
  orders: CRMOrder[];
  inventory: InventoryItem[];
  defaultMinStock: number;
  activePage: PageType;
  onNavigate: (page: PageType) => void;
  onUnreadDiscussionChange?: (count: number) => void;
}

type FilterTab = 'all' | NotificationCategory;

export function NotificationBell({
  user,
  orders,
  inventory,
  defaultMinStock,
  activePage,
  onNavigate,
  onUnreadDiscussionChange,
}: NotificationBellProps) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [discussions, setDiscussions] = useState<DiscussionRowLike[]>([]);
  const [readIds, setReadIds] = useState<Set<string>>(() => loadReadIds(user?.id));
  const [pushStatus, setPushStatus] = useState<PushStatusInfo>({
    support: 'supported',
    permission: 'default',
    vapidConfigured: false,
    subscribed: false,
    endpoint: null,
  });
  const [busyPush, setBusyPush] = useState(false);
  const [busyTest, setBusyTest] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const knownLowStockRef = useRef<Set<string> | null>(null);
  const activePageRef = useRef<PageType>(activePage);
  activePageRef.current = activePage;

  // Reload read state when signed-in account changes
  useEffect(() => {
    setReadIds(loadReadIds(user?.id));
  }, [user?.id]);

  // Refresh push status & silently keep subscription synced in Supabase
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const status = await getPushStatus();
      if (active) setPushStatus(status);
      if (user) {
        await syncExistingPushSubscription(user);
      }
    };
    refresh();

    const handleSWMessage = (event: MessageEvent) => {
      if (event.data?.type === 'FHRCAR_PUSH_SUBSCRIPTION_CHANGED' && user) {
        enablePushNotifications(user).then(async () => {
          const updated = await getPushStatus();
          if (active) setPushStatus(updated);
        });
      }
    };

    navigator.serviceWorker?.addEventListener('message', handleSWMessage);
    return () => {
      active = false;
      navigator.serviceWorker?.removeEventListener('message', handleSWMessage);
    };
  }, [user]);

  // Load recent discussions and listen for live INSERT events on orders & discussions
  useEffect(() => {
    if (!user) return;
    let active = true;

    const loadRecentDiscussions = async () => {
      try {
        const { data, error } = await supabase
          .from('discussions')
          .select('id, sender_id, sender_name, message, created_at')
          .order('created_at', { ascending: false })
          .limit(20);
        if (error || !data || !active) return;
        setDiscussions(
          data.map((d) => ({
            id: d.id,
            senderId: d.sender_id,
            senderName: d.sender_name,
            message: d.message,
            createdAt: d.created_at,
          }))
        );
      } catch {
        // Ignore transient fetch errors
      }
    };

    loadRecentDiscussions();

    const channel = supabase
      .channel(`crm-notif-rt-${user.id}-${Date.now()}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'orders' },
        (payload) => {
          const row = payload.new as Record<string, any>;
          if (!row?.id || row.status !== 'pending') return;
          const customer = row.customer_name || 'Pelanggan';
          const vehicle = [row.car_brand, row.car_model, row.license_plate].filter(Boolean).join(' ').trim();
          const service = row.service_type || 'Servis';
          const isEmergency = Boolean(row.is_emergency);

          showDeviceNotification({
            id: `booking:${row.id}`,
            title: isEmergency ? `DARURAT: Booking ${customer}` : `Booking Baru: ${customer}`,
            body: [service, vehicle, row.service_date].filter(Boolean).join(' — '),
            url: '/crm/booking',
            page: 'crm-booking',
            tag: `booking-${row.id}`,
            requireInteraction: isEmergency,
          });
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'discussions' },
        (payload) => {
          const row = payload.new as Record<string, any>;
          if (!row?.id) return;
          const mapped: DiscussionRowLike = {
            id: row.id,
            senderId: row.sender_id,
            senderName: row.sender_name,
            message: row.message,
            createdAt: row.created_at || new Date().toISOString(),
          };
          setDiscussions((prev) => {
            if (prev.some((m) => String(m.id) === String(mapped.id))) return prev;
            return [mapped, ...prev].slice(0, 25);
          });

          const isSelf = row.sender_id && row.sender_id === user.id;
          const viewingDiscussion = activePageRef.current === 'crm-discussion' && document.visibilityState === 'visible';
          if (!isSelf && !viewingDiscussion) {
            showDeviceNotification({
              id: `discussion:${row.id}`,
              title: `Diskusi: ${row.sender_name || 'Tim'}`,
              body: row.message || 'Pesan baru di Diskusi Tim',
              url: '/crm/diskusi',
              page: 'crm-discussion',
              tag: 'fhrcar-discussion',
            });
          }
        }
      )
      .subscribe();

    return () => {
      active = false;
      try {
        supabase.removeChannel(channel);
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [user]);

  // Detect newly low-stock spareparts after initial snapshot (avoid spamming on page load)
  useEffect(() => {
    if (!inventory.length) return;
    const currentLowIds = new Set<string>();
    const newlyLow: InventoryItem[] = [];

    for (const item of inventory) {
      if (item.type !== 'sparepart' || item.isActive === false) continue;
      const min = item.minStock > 0 ? item.minStock : defaultMinStock;
      if (min > 0 && item.stock <= min) {
        const key = `${item.id}:${item.stock}`;
        currentLowIds.add(key);
        if (knownLowStockRef.current && !knownLowStockRef.current.has(key)) {
          newlyLow.push(item);
        }
      }
    }

    if (knownLowStockRef.current !== null && newlyLow.length > 0) {
      const part = newlyLow[0];
      const min = part.minStock > 0 ? part.minStock : defaultMinStock;
      showDeviceNotification({
        id: `stock:${part.id}:${part.stock}`,
        title: part.stock <= 0 ? `Stok Habis: ${part.name}` : `Stok Menipis: ${part.name}`,
        body:
          newlyLow.length > 1
            ? `Sisa ${part.stock} ${part.unit || 'pcs'} (+${newlyLow.length - 1} sparepart lain).`
            : `Sisa ${part.stock} ${part.unit || 'pcs'} (minimum ${min} ${part.unit || 'pcs'}).`,
        url: '/crm/inventory',
        page: 'crm-inventory',
        tag: `stock-${part.id}`,
      });
    }

    knownLowStockRef.current = currentLowIds;
  }, [inventory, defaultMinStock]);

  // Close dropdown on outside click or Escape key
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const notifications = useMemo(
    () =>
      buildNotificationsFromData({
        orders,
        inventory,
        discussions,
        readIds,
        defaultMinStock,
        currentUserId: user?.id,
      }),
    [orders, inventory, discussions, readIds, defaultMinStock, user?.id]
  );

  const counts = useMemo(() => {
    let unread = 0;
    let booking = 0;
    let stock = 0;
    let discussion = 0;
    let unreadDiscussion = 0;
    for (const n of notifications) {
      if (!n.read) unread += 1;
      if (n.category === 'booking') booking += 1;
      if (n.category === 'stock') stock += 1;
      if (n.category === 'discussion') {
        discussion += 1;
        if (!n.read) unreadDiscussion += 1;
      }
    }
    return { unread, booking, stock, discussion, unreadDiscussion };
  }, [notifications]);

  useEffect(() => {
    onUnreadDiscussionChange?.(counts.unreadDiscussion);
  }, [counts.unreadDiscussion, onUnreadDiscussionChange]);

  const filtered = useMemo(() => {
    if (filter === 'all') return notifications;
    return notifications.filter((n) => n.category === filter);
  }, [notifications, filter]);

  const markRead = (id: string) => {
    setReadIds((prev: Set<string>) => {
      if (prev.has(id)) return prev;
      const next = new Set<string>(prev);
      next.add(id);
      saveReadIds(user?.id, next);
      return next;
    });
  };

  const markAllRead = () => {
    const next = new Set<string>(readIds);
    for (const n of notifications) next.add(n.id);
    saveReadIds(user?.id, next);
    setReadIds(next);
  };

  const handleOpenItem = (item: AppNotification) => {
    markRead(item.id);
    setOpen(false);
    onNavigate(item.targetPage);
  };

  const handleEnablePush = async () => {
    setBusyPush(true);
    setFeedback(null);
    const res = await enablePushNotifications(user);
    const status = await getPushStatus();
    setPushStatus(status);
    setFeedback({
      kind: !res.ok ? 'err' : res.subscribed && res.savedToServer ? 'ok' : 'warn',
      text: res.message,
    });
    setBusyPush(false);
  };

  const handleDisablePush = async () => {
    setBusyPush(true);
    setFeedback(null);
    const res = await disablePushNotifications();
    const status = await getPushStatus();
    setPushStatus(status);
    setFeedback({ kind: res.ok ? 'warn' : 'err', text: res.message });
    setBusyPush(false);
  };

  const handleTest = async () => {
    setBusyTest(true);
    setFeedback(null);
    const res = await sendTestNotification(pushStatus.subscribed && pushStatus.vapidConfigured);
    setFeedback({ kind: res.ok ? 'ok' : 'err', text: res.message });
    setBusyTest(false);
  };

  const renderCategoryIcon = (item: AppNotification) => {
    if (item.category === 'booking') {
      return (
        <div
          className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
            item.urgent ? 'bg-red-100 text-red-700' : 'bg-blue-50 text-blue-600'
          }`}
        >
          {item.urgent ? <AlertTriangle size={15} /> : <CalendarClock size={15} />}
        </div>
      );
    }
    if (item.category === 'stock') {
      return (
        <div
          className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${
            item.urgent ? 'bg-red-100 text-red-700' : 'bg-amber-50 text-amber-600'
          }`}
        >
          <Package size={15} />
        </div>
      );
    }
    return (
      <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center flex-shrink-0">
        <MessageSquare size={15} />
      </div>
    );
  };

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => {
          setOpen((prev) => !prev);
          setFeedback(null);
        }}
        aria-label={`Notifikasi${counts.unread > 0 ? `, ${counts.unread} belum dibaca` : ''}`}
        aria-expanded={open}
        title="Notifikasi"
        className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors ${
          open ? 'bg-slate-100 text-slate-900' : 'text-slate-500 hover:bg-slate-100'
        }`}
      >
        {counts.unread > 0 ? <BellRing size={18} className="text-red-600" /> : <Bell size={18} />}
        {counts.unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-white leading-none">
            {counts.unread > 99 ? '99+' : counts.unread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Panel notifikasi"
          className="fixed left-3 right-3 top-16 sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[390px] bg-white rounded border border-slate-200 shadow-xl shadow-slate-900/10 z-50 overflow-hidden flex flex-col max-h-[calc(100vh-5rem)] sm:max-h-[540px]"
        >
          {/* Header */}
          <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-2 flex-shrink-0">
            <h2 className="text-sm font-bold text-slate-900">Notifikasi</h2>
            {counts.unread > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-red-50 text-red-700 text-[10px] font-bold">
                {counts.unread} baru
              </span>
            )}
            <div className="flex-1" />
            {counts.unread > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-red-600 transition-colors"
              >
                <CheckCheck size={13} />
                Tandai dibaca
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Tutup notifikasi"
              className="sm:hidden p-1 text-slate-400 hover:text-slate-700"
            >
              <X size={16} />
            </button>
          </div>

          {/* Device / Web Push control strip */}
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-100 flex-shrink-0 space-y-2">
            {pushStatus.support === 'ios-needs-install' && (
              <div className="flex items-start gap-2 text-[11px] text-amber-800">
                <Info size={14} className="flex-shrink-0 mt-0.5" />
                <p>
                  Di iPhone/iPad, ketuk <strong>Bagikan → Tambahkan ke Layar Utama</strong> dulu agar notifikasi bisa aktif.
                </p>
              </div>
            )}

            {pushStatus.support === 'insecure' && (
              <div className="flex items-start gap-2 text-[11px] text-amber-800">
                <Info size={14} className="flex-shrink-0 mt-0.5" />
                <p>Notifikasi perangkat memerlukan HTTPS agar aktif di luar browser.</p>
              </div>
            )}

            {pushStatus.support === 'unsupported' && (
              <div className="flex items-start gap-2 text-[11px] text-slate-600">
                <BellOff size={14} className="flex-shrink-0 mt-0.5" />
                <p>Browser ini tidak mendukung notifikasi latar belakang.</p>
              </div>
            )}

            {pushStatus.support === 'supported' && pushStatus.permission === 'denied' && (
              <div className="flex items-start gap-2 text-[11px] text-red-700">
                <BellOff size={14} className="flex-shrink-0 mt-0.5" />
                <p>
                  Izin notifikasi diblokir. Buka pengaturan browser/HP → Izin Situs → Notifikasi → <strong>Izinkan</strong>.
                </p>
              </div>
            )}

            {pushStatus.support === 'supported' && pushStatus.permission === 'default' && (
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] text-slate-600 leading-snug">
                  Aktifkan agar notif muncul di luar browser / PWA.
                </p>
                <button
                  type="button"
                  disabled={busyPush}
                  onClick={handleEnablePush}
                  className="flex-shrink-0 px-3 py-1.5 rounded bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold transition-colors disabled:opacity-50"
                >
                  {busyPush ? 'Memproses...' : 'Aktifkan'}
                </button>
              </div>
            )}

            {pushStatus.support === 'supported' && pushStatus.permission === 'granted' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full flex-shrink-0 ${
                        pushStatus.subscribed ? 'bg-emerald-500' : 'bg-amber-500'
                      }`}
                    />
                    <span className="text-[11px] font-semibold text-slate-700 truncate">
                      {pushStatus.subscribed
                        ? 'Push aktif (keluar saat PWA ditutup)'
                        : 'Aktif saat tab/PWA berjalan'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <button
                      type="button"
                      disabled={busyTest}
                      onClick={handleTest}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-100 text-[10px] font-bold text-slate-700 disabled:opacity-50"
                    >
                      <Send size={10} />
                      {busyTest ? 'Kirim...' : 'Tes'}
                    </button>
                    {pushStatus.vapidConfigured && !pushStatus.subscribed && (
                      <button
                        type="button"
                        disabled={busyPush}
                        onClick={handleEnablePush}
                        className="px-2 py-1 rounded bg-red-600 hover:bg-red-700 text-white text-[10px] font-bold disabled:opacity-50"
                      >
                        Aktifkan Push
                      </button>
                    )}
                    {pushStatus.subscribed && (
                      <button
                        type="button"
                        disabled={busyPush}
                        onClick={handleDisablePush}
                        className="px-2 py-1 rounded text-[10px] font-semibold text-slate-500 hover:text-red-600 disabled:opacity-50"
                      >
                        Matikan
                      </button>
                    )}
                  </div>
                </div>
                {!pushStatus.vapidConfigured && (
                  <p className="text-[10px] text-amber-700 leading-snug">
                    Agar tetap masuk saat PWA <strong>ditutup total</strong>, aktifkan Web Push (VAPID key & Supabase Edge Function).
                  </p>
                )}
              </div>
            )}

            {feedback && (
              <p
                role="status"
                className={`text-[11px] px-2.5 py-1.5 rounded border leading-snug ${
                  feedback.kind === 'ok'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                    : feedback.kind === 'warn'
                    ? 'bg-amber-50 border-amber-200 text-amber-800'
                    : 'bg-red-50 border-red-200 text-red-700'
                }`}
              >
                {feedback.text}
              </p>
            )}
          </div>

          {/* Filter tabs */}
          <div className="px-3 pt-2 border-b border-slate-100 flex gap-1 flex-shrink-0 overflow-x-auto">
            {(
              [
                ['all', `Semua (${notifications.length})`],
                ['booking', `Booking (${counts.booking})`],
                ['stock', `Stok (${counts.stock})`],
                ['discussion', `Diskusi (${counts.discussion})`],
              ] as [FilterTab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-2.5 py-2 text-[11px] font-semibold border-b-2 whitespace-nowrap transition-colors ${
                  filter === key
                    ? 'border-red-600 text-red-600'
                    : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <div className="py-10 px-6 text-center">
                <Bell size={28} className="mx-auto text-slate-300 mb-2" />
                <p className="text-xs font-semibold text-slate-600">Belum ada notifikasi</p>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Booking baru, stok menipis, dan pesan tim akan tampil di sini.
                </p>
              </div>
            ) : (
              filtered.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleOpenItem(item)}
                  className={`w-full text-left px-4 py-3 flex items-start gap-3 hover:bg-slate-50 transition-colors ${
                    item.read ? 'bg-white' : 'bg-red-50/40'
                  }`}
                >
                  {renderCategoryIcon(item)}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <p
                        className={`text-xs leading-snug truncate ${
                          item.read ? 'font-semibold text-slate-700' : 'font-bold text-slate-900'
                        }`}
                      >
                        {item.title}
                      </p>
                      {!item.read && (
                        <span className="w-2 h-2 rounded-full bg-red-600 flex-shrink-0 mt-1" />
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug line-clamp-2 mt-0.5">
                      {item.body}
                    </p>
                    <p className="text-[10px] text-slate-400 mt-1">
                      {formatRelativeTimeID(item.createdAt)}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>

          {/* Footer */}
          <div className="px-4 py-2 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between text-[11px] flex-shrink-0">
            <span className="text-slate-400">Terhubung real-time Supabase</span>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onNavigate('crm-booking');
              }}
              className="font-semibold text-red-600 hover:text-red-700"
            >
              Buka Booking Area
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
