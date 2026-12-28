import React, { useMemo, useState } from 'react';
import { Award, CalendarDays, CheckCircle2, ClipboardList, Clock3, Wrench } from 'lucide-react';
import { CRMOrder } from '../../types';
import { OperationsHeader } from './OperationsHeader';

interface CRMReportAchievementProps {
  orders: CRMOrder[];
}

type PeriodKey = 'today' | '7d' | '30d' | '90d' | 'custom';

const periods: { id: PeriodKey; label: string; days: number }[] = [
  { id: 'today', label: 'Hari Ini', days: 1 },
  { id: '7d', label: '7 Hari', days: 7 },
  { id: '30d', label: '30 Hari', days: 30 },
  { id: '90d', label: '90 Hari', days: 90 },
];

const jakartaDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
});

function dateKey(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return '';
  return jakartaDate.format(new Date(value));
}

function shiftDate(key: string, amount: number) {
  const date = new Date(`${key}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

function displayDate(key: string) {
  const date = new Date(`${key}T12:00:00Z`);
  return date.toLocaleDateString('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
}

function formatRp(value: number) {
  return `Rp ${Math.round(value || 0).toLocaleString('id-ID')}`;
}

function orderDate(order: CRMOrder) {
  return dateKey(order.serviceDate) || dateKey(order.createdAt);
}

function getBreakdown(order: CRMOrder) {
  const jasaItems: { name: string; amount: number }[] = [];
  const materialItems: { name: string; detail?: string; amount: number }[] = [];
  (order.jasaList || []).forEach(item => {
    const hasAllocation = item.porsiJasa != null || item.porsiMaterial != null;
    if (hasAllocation) {
      const material = item.porsiMaterial || 0;
      jasaItems.push({ name: item.nama || 'Jasa servis', amount: item.porsiJasa ?? Math.max(0, (item.harga || 0) - material) });
      if (material > 0) {
        materialItems.push({ name: item.materialDesc?.trim() || `${item.nama || 'Paket jasa'} · material paket`, amount: material });
      }
    } else {
      jasaItems.push({ name: item.nama || 'Jasa servis', amount: item.harga || 0 });
    }
  });
  (order.spareparts || []).forEach(item => {
    materialItems.push({
      name: item.nama || 'Sparepart',
      detail: `${item.qty || 0} ${item.satuan || 'pcs'}`,
      amount: (item.qty || 0) * (item.hargaSatuan || 0),
    });
  });
  const jasa = jasaItems.reduce((sum, item) => sum + item.amount, 0);
  const material = materialItems.reduce((sum, item) => sum + item.amount, 0);
  return {
    jasa,
    material,
    total: jasa + material,
    jasaItems,
    materialItems,
    hasDetails: Array.isArray(order.jasaList) && Array.isArray(order.spareparts),
  };
}

export function CRMReportAchievement({ orders }: CRMReportAchievementProps) {
  const [period, setPeriod] = useState<PeriodKey>('today');
  const today = dateKey(new Date().toISOString());
  const [customFrom, setCustomFrom] = useState(today);
  const [customTo, setCustomTo] = useState(today);
  const periodInfo = periods.find(item => item.id === period);
  const rawStartDate = period === 'custom' ? customFrom : shiftDate(today, -((periodInfo?.days || 1) - 1));
  const rawEndDate = period === 'custom' ? customTo : today;
  const startDate = rawStartDate <= rawEndDate ? rawStartDate : rawEndDate;
  const endDate = rawStartDate <= rawEndDate ? rawEndDate : rawStartDate;

  const reportOrders = useMemo(() => orders.filter(order => {
    const key = orderDate(order);
    return key && key >= startDate && key <= endDate;
  }), [orders, startDate, endDate]);

  const completed = reportOrders.filter(order => order.status === 'completed');
  const inProgress = reportOrders.filter(order => order.status === 'process').length;
  const pending = reportOrders.filter(order => order.status === 'pending').length;
  const cancelled = reportOrders.filter(order => order.status === 'cancelled').length;
  const revenue = completed.reduce((sum, order) => sum + (order.totalPrice || 0), 0);
  const completionRate = reportOrders.length ? Math.round((completed.length / reportOrders.length) * 100) : 0;

  const mechanicRows = useMemo(() => {
    const byMechanic = new Map<string, { total: number; completed: number; revenue: number }>();
    reportOrders.forEach(order => {
      const name = order.mekanikName?.trim() || 'Belum ditugaskan';
      const row = byMechanic.get(name) || { total: 0, completed: 0, revenue: 0 };
      row.total += 1;
      if (order.status === 'completed') {
        row.completed += 1;
        row.revenue += order.totalPrice || 0;
      }
      byMechanic.set(name, row);
    });
    return [...byMechanic.entries()]
      .map(([name, values]) => ({ name, ...values }))
      .sort((a, b) => b.completed - a.completed || b.total - a.total || a.name.localeCompare(b.name, 'id'));
  }, [reportOrders]);

  const dailyRows = useMemo(() => {
    const byDay = new Map<string, { total: number; completed: number; revenue: number }>();
    reportOrders.forEach(order => {
      const day = orderDate(order);
      const row = byDay.get(day) || { total: 0, completed: 0, revenue: 0 };
      row.total += 1;
      if (order.status === 'completed') {
        row.completed += 1;
        row.revenue += order.totalPrice || 0;
      }
      byDay.set(day, row);
    });
    return [...byDay.entries()].sort(([a], [b]) => b.localeCompare(a));
  }, [reportOrders]);

  const dailyMechanicGroups = useMemo(() => {
    const byDay = new Map<string, Map<string, CRMOrder[]>>();
    reportOrders.forEach(order => {
      const day = orderDate(order);
      const mechanic = order.mekanikName?.trim() || 'Belum ditugaskan';
      const mechanics = byDay.get(day) || new Map<string, CRMOrder[]>();
      const rows = mechanics.get(mechanic) || [];
      rows.push(order);
      mechanics.set(mechanic, rows);
      byDay.set(day, mechanics);
    });
    return [...byDay.entries()]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([day, mechanics]) => ({
        day,
        mechanics: [...mechanics.entries()]
          .sort(([a], [b]) => a.localeCompare(b, 'id'))
          .map(([name, mechanicOrders]) => ({ name, orders: mechanicOrders })),
      }));
  }, [reportOrders]);

  const cards = [
    { label: 'Total SPK', value: reportOrders.length.toLocaleString('id-ID'), icon: ClipboardList, color: 'text-slate-900', note: period === 'today' ? 'Capaian hari ini' : period === 'custom' ? 'Pada tanggal terpilih' : `Selama ${periodInfo?.days} hari` },
    { label: 'SPK Selesai', value: completed.length.toLocaleString('id-ID'), icon: CheckCircle2, color: 'text-emerald-700', note: `${completionRate}% dari SPK periode ini` },
    { label: 'Dalam Proses', value: inProgress.toLocaleString('id-ID'), icon: Wrench, color: 'text-red-700', note: `${pending} menunggu inspeksi` },
    { label: 'Pendapatan Selesai', value: formatRp(revenue), icon: Award, color: 'text-red-700', note: 'Dari SPK berstatus selesai' },
  ];

  return (
    <div className="w-full min-w-0 min-h-screen bg-[#f4f6fb] pb-8 font-sans">
      <OperationsHeader
        title="Laporan Capaian"
        icon={<Award size={19} />}
        tabs={[]}
        active={period}
        select={id => setPeriod(id as PeriodKey)}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="achievement-period" className="sr-only">Periode laporan capaian</label>
            <select
              id="achievement-period"
              value={period}
              onChange={event => setPeriod(event.target.value as PeriodKey)}
              className="min-h-9 rounded border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 outline-none focus:border-red-400"
            >
              {periods.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
              <option value="custom">Pilih tanggal</option>
            </select>
            {period === 'custom' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  aria-label="Tanggal mulai laporan capaian"
                  max={today}
                  value={customFrom}
                  onChange={event => setCustomFrom(event.target.value)}
                  className="min-h-9 w-[132px] rounded border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700"
                />
                <span className="text-xs text-slate-400">s/d</span>
                <input
                  type="date"
                  aria-label="Tanggal akhir laporan capaian"
                  max={today}
                  value={customTo}
                  onChange={event => setCustomTo(event.target.value)}
                  className="min-h-9 w-[132px] rounded border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700"
                />
              </div>
            )}
            <span className="flex items-center gap-2 text-xs text-slate-600">
              <CalendarDays size={15} className="text-red-600" />
              {displayDate(startDate)} – {displayDate(endDate)}
            </span>
          </div>
        )}
      />

      <div className="w-full min-w-0 space-y-4 px-4 py-5 sm:px-6">
        <section className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Ringkasan capaian">
          {cards.map(card => (
            <article key={card.label} className="min-w-0 rounded border border-slate-200 bg-white p-4">
              <div className="mb-2 flex items-start justify-between gap-2">
                <h2 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{card.label}</h2>
                <card.icon size={17} className={`${card.color} shrink-0`} aria-hidden="true" />
              </div>
              <p className={`break-words text-lg font-extrabold tabular-nums ${card.color}`}>{card.value}</p>
              <p className="mt-1 text-[11px] text-slate-500">{card.note}</p>
            </article>
          ))}
        </section>

        <section className="rounded border border-slate-200 bg-white p-4 sm:p-5" aria-labelledby="achievement-progress-heading">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 id="achievement-progress-heading" className="text-sm font-bold text-slate-900">Penyelesaian SPK</h2>
            <span className="text-xs font-bold text-slate-600">{completed.length} dari {reportOrders.length} SPK</span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label="Persentase SPK selesai" aria-valuenow={completionRate} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-red-600 transition-[width]" style={{ width: `${completionRate}%` }} />
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs text-slate-600">
            <span><strong className="text-emerald-700">{completed.length}</strong> selesai</span>
            <span><strong className="text-red-700">{inProgress}</strong> dalam pengerjaan</span>
            <span><strong className="text-amber-700">{pending}</strong> menunggu</span>
            <span><strong className="text-slate-500">{cancelled}</strong> dibatalkan</span>
          </div>
        </section>

        <section className="space-y-3" aria-labelledby="daily-mechanic-detail-heading">
          <div>
            <h2 id="daily-mechanic-detail-heading" className="text-base font-bold text-slate-900">Rekapan mobil per hari</h2>
            <p className="mt-1 text-xs text-slate-500">Setiap mobil menampilkan pelanggan, kendaraan, jasa, material atau sparepart, dan subtotalnya.</p>
          </div>

          {dailyMechanicGroups.length ? dailyMechanicGroups.map(day => {
            const dayOrders = day.mechanics.flatMap(mechanic => mechanic.orders);
            const vehicleCount = dayOrders.length;
            const dayBreakdowns = dayOrders.map(getBreakdown);
            const knownBreakdowns = dayBreakdowns.filter(row => row.hasDetails);
            const dayJasa = knownBreakdowns.reduce((sum, row) => sum + row.jasa, 0);
            const dayMaterial = knownBreakdowns.reduce((sum, row) => sum + row.material, 0);
            return (
              <section key={day.day} className="overflow-hidden rounded border border-slate-200 bg-white" aria-label={`Rekapan ${displayDate(day.day)}`}>
                <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-4 py-3 sm:px-5">
                  <h3 className="text-sm font-bold text-slate-900">{displayDate(day.day)}</h3>
                  <span className="rounded-full bg-red-50 px-2.5 py-1 text-[11px] font-bold text-red-700">{vehicleCount} mobil</span>
                </header>
                <div className="grid grid-cols-1 gap-2 border-b border-slate-100 px-3 py-2.5 sm:grid-cols-3 sm:px-4">
                  <div className="flex items-center justify-between gap-2 text-xs"><span className="text-slate-500">Total jasa</span><strong className="font-mono text-slate-800">{knownBreakdowns.length ? formatRp(dayJasa) : '—'}</strong></div>
                  <div className="flex items-center justify-between gap-2 text-xs"><span className="text-slate-500">Total material / sparepart</span><strong className="font-mono text-slate-800">{knownBreakdowns.length ? formatRp(dayMaterial) : '—'}</strong></div>
                  <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs font-bold sm:border-0 sm:pt-0"><span className="text-slate-600">Total jasa + material</span><strong className="font-mono text-red-700">{knownBreakdowns.length ? formatRp(dayJasa + dayMaterial) : '—'}</strong></div>
                  {knownBreakdowns.length > 0 && knownBreakdowns.length < dayOrders.length && (
                    <p className="text-[10px] text-amber-700 sm:col-span-3">Ada SPK yang belum menyimpan rincian jasa atau sparepart.</p>
                  )}
                </div>

                <div className="space-y-3 p-3 sm:p-4">
                  {day.mechanics.map(mechanic => (
                    <section key={mechanic.name} className="overflow-hidden rounded border border-slate-200" aria-label={`Mekanik ${mechanic.name}`}>
                      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2.5 sm:px-4">
                        <div className="flex min-w-0 items-center gap-2">
                          <Wrench size={15} className="shrink-0 text-red-600" aria-hidden="true" />
                          <h4 className="truncate text-xs font-bold text-slate-900">{mechanic.name}</h4>
                        </div>
                        <span className="text-[11px] font-semibold text-slate-500">{mechanic.orders.length} mobil</span>
                      </header>

                      <div className="grid grid-cols-1 gap-2 p-2 sm:grid-cols-2 sm:p-3">
                        {mechanic.orders.map((order, index) => {
                          const breakdown = getBreakdown(order);
                          const statusLabel = order.status === 'completed'
                            ? 'Selesai'
                            : order.status === 'process'
                              ? 'Dalam pengerjaan'
                              : order.status === 'cancelled' ? 'Dibatalkan' : 'Menunggu';
                          const statusStyle = order.status === 'completed'
                            ? 'bg-emerald-50 text-emerald-700'
                            : order.status === 'cancelled'
                              ? 'bg-slate-100 text-slate-600'
                              : order.status === 'process' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700';

                          return (
                            <article key={order.id} className="min-w-0 rounded-lg border border-slate-200 bg-white p-3">
                              <div className="mb-2 flex items-start justify-between gap-2">
                                <span className="rounded bg-slate-100 px-2 py-1 text-[10px] font-bold text-slate-600">Mobil {index + 1}</span>
                                <span className={`rounded-full px-2 py-1 text-[10px] font-bold ${statusStyle}`}>{statusLabel}</span>
                              </div>
                              <p className="truncate text-sm font-bold text-slate-900">{order.customerName || 'Nama pelanggan belum diisi'}</p>
                              <p className="mt-1 break-words text-xs font-semibold text-slate-700">
                                {[order.carBrand, order.carModel].filter(Boolean).join(' ') || 'Kendaraan belum diisi'}
                                {order.carYear ? ` • ${order.carYear}` : ''}
                              </p>
                              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
                                {order.licensePlate && <span className="rounded bg-slate-50 px-1.5 py-0.5 font-mono font-bold text-slate-700">{order.licensePlate}</span>}
                                {order.serviceTime && <span>{order.serviceTime}</span>}
                                <span className="font-mono">{order.spkNumber || order.id}</span>
                              </div>

                              <div className="mt-3 grid grid-cols-2 gap-2">
                                <div className="min-w-0 rounded-md bg-slate-50 p-2.5">
                                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Jasa</p>
                                  <p className="mt-1 break-words text-xs font-bold text-slate-900">{breakdown.hasDetails ? formatRp(breakdown.jasa) : 'Belum ada rincian'}</p>
                                  {breakdown.hasDetails && (
                                    <div className="mt-2 space-y-1.5 border-t border-slate-200 pt-2">
                                      {breakdown.jasaItems.length ? breakdown.jasaItems.map((item, itemIndex) => (
                                        <div key={`${item.name}-${itemIndex}`} className="flex items-start justify-between gap-2 text-[10px] leading-snug">
                                          <span className="min-w-0 break-words text-slate-600">{item.name}</span>
                                          <span className="shrink-0 font-mono font-semibold text-slate-800">{formatRp(item.amount)}</span>
                                        </div>
                                      )) : <p className="text-[10px] text-slate-500">Tidak ada item jasa.</p>}
                                    </div>
                                  )}
                                </div>
                                <div className="min-w-0 rounded-md bg-slate-50 p-2.5">
                                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Material / Sparepart</p>
                                  <p className="mt-1 break-words text-xs font-bold text-slate-900">{breakdown.hasDetails ? formatRp(breakdown.material) : 'Belum ada rincian'}</p>
                                  {breakdown.hasDetails && (
                                    <div className="mt-2 space-y-1.5 border-t border-slate-200 pt-2">
                                      {breakdown.materialItems.length ? breakdown.materialItems.map((item, itemIndex) => (
                                        <div key={`${item.name}-${itemIndex}`} className="flex items-start justify-between gap-2 text-[10px] leading-snug">
                                          <span className="min-w-0 break-words text-slate-600">
                                            {item.name}{item.detail ? <span className="ml-1 text-slate-400">({item.detail})</span> : null}
                                          </span>
                                          <span className="shrink-0 font-mono font-semibold text-slate-800">{formatRp(item.amount)}</span>
                                        </div>
                                      )) : <p className="text-[10px] text-slate-500">Tidak ada sparepart/material.</p>}
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
                                <span className="text-[11px] font-bold text-slate-600">Total jasa + material</span>
                                <span className="text-right font-mono text-xs font-extrabold text-red-700">
                                  {breakdown.hasDetails ? formatRp(breakdown.total) : 'Belum ada rincian'}
                                </span>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              </section>
            );
          }) : (
            <div className="rounded border border-dashed border-slate-300 bg-white px-4 py-10 text-center text-sm text-slate-500">
              Belum ada mobil yang tercatat pada periode ini.
            </div>
          )}
        </section>

        <div className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
          <section className="min-w-0 overflow-hidden rounded border border-slate-200 bg-white" aria-labelledby="achievement-mechanics-heading">
            <div className="border-b border-slate-100 px-4 py-3 sm:px-5">
              <h2 id="achievement-mechanics-heading" className="text-sm font-bold text-slate-900">Capaian per mekanik</h2>
              <p className="mt-1 text-xs text-slate-500">Jumlah SPK dan pendapatan dari pekerjaan yang selesai.</p>
            </div>
            <div className="overflow-x-auto">
              <table className="crm-records min-w-full text-left text-xs">
                <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Mekanik</th>
                    <th className="px-3 py-3 text-right">SPK</th>
                    <th className="px-3 py-3 text-right">Selesai</th>
                    <th className="px-4 py-3 text-right">Pendapatan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {mechanicRows.length ? mechanicRows.map(row => (
                    <tr key={row.name}>
                      <td className="px-4 py-3 font-semibold text-slate-800">{row.name}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{row.total}</td>
                      <td className="px-3 py-3 text-right font-bold text-emerald-700 tabular-nums">{row.completed}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-slate-800">{formatRp(row.revenue)}</td>
                    </tr>
                  )) : (
                    <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">Belum ada data capaian di periode ini.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="min-w-0 overflow-hidden rounded border border-slate-200 bg-white" aria-labelledby="achievement-daily-heading">
            <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
              <Clock3 size={16} className="text-red-600" aria-hidden="true" />
              <div>
                <h2 id="achievement-daily-heading" className="text-sm font-bold text-slate-900">Capaian harian</h2>
                <p className="mt-1 text-xs text-slate-500">Rangkuman berdasarkan tanggal servis.</p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="crm-records min-w-full text-left text-xs">
                <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Tanggal</th>
                    <th className="px-3 py-3 text-right">Masuk</th>
                    <th className="px-3 py-3 text-right">Selesai</th>
                    <th className="px-4 py-3 text-right">Pendapatan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dailyRows.length ? dailyRows.map(([day, row]) => (
                    <tr key={day}>
                      <td className="px-4 py-3 font-semibold text-slate-800">{displayDate(day)}</td>
                      <td className="px-3 py-3 text-right tabular-nums">{row.total}</td>
                      <td className="px-3 py-3 text-right font-bold text-emerald-700 tabular-nums">{row.completed}</td>
                      <td className="px-4 py-3 text-right font-mono font-semibold text-slate-800">{formatRp(row.revenue)}</td>
                    </tr>
                  )) : (
                    <tr><td colSpan={4} className="px-4 py-8 text-center text-slate-500">Belum ada aktivitas di periode ini.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
