import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowDownRight, ArrowRight, CalendarDays, Percent, Users, Wallet, Wrench } from 'lucide-react';
import { CRMOrder, InventoryItem, PageType } from '../../types';
import {
  getLocalJournalEntries,
  JournalEntryModel,
  subscribeToInventory,
  subscribeToJournalEntries,
} from '../../lib/firestoreService';
import { getJasaMaterialSplit } from './CRMJurnal';
import { OperationsHeader } from './OperationsHeader';

interface CRMJurnalDistributionProps {
  orders: CRMOrder[];
  onNavigate: (page: PageType) => void;
}

const jakartaDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
});

const formatRp = (value: number) => `Rp ${Math.round(value || 0).toLocaleString('id-ID')}`;
const formatShortDate = (value: string) => {
  try {
    return new Date(value).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch {
    return value;
  }
};

function monthRange(value: string) {
  const [year, month] = value.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return {
    start: `${value}-01`,
    end: `${value}-${String(lastDay).padStart(2, '0')}`,
  };
}

export function CRMJurnalDistribution({ orders, onNavigate }: CRMJurnalDistributionProps) {
  const currentMonth = jakartaDate.format(new Date()).slice(0, 7);
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [journalEntries, setJournalEntries] = useState<JournalEntryModel[]>(getLocalJournalEntries);
  const range = monthRange(selectedMonth || currentMonth);

  useEffect(() => {
    const unsubscribeInventory = subscribeToInventory(setInventory);
    const unsubscribeJournal = subscribeToJournalEntries(setJournalEntries);
    return () => {
      unsubscribeInventory();
      unsubscribeJournal();
    };
  }, []);

  const distribution = useMemo(() => {
    let totalJasa = 0;
    let serviceOrderCount = 0;

    orders.forEach(order => {
      if (order.status === 'cancelled' || !order.totalPrice) return;
      const journalDate = order.createdAt?.split('T')[0] || '';
      if (journalDate < range.start || journalDate > range.end) return;

      const orderJasa = (order.jasaList || []).reduce((sum, item) => {
        if (!item.nama || item.harga <= 0) return sum;
        return sum + getJasaMaterialSplit(item, inventory).porsiBengkel;
      }, 0);
      if (orderJasa > 0) {
        serviceOrderCount += 1;
        totalJasa += orderJasa;
      }
    });

    // Pengeluaran riil dari Jurnal Bengkel bulan terpilih (tidak termasuk pengalihan dana Kas <-> Bank)
    const workshopExpenses = journalEntries
      .filter(entry => {
        const kategori = entry.kategoriJurnal || 'toko';
        if (kategori !== 'bengkel') return false;
        if (entry.type !== 'manual_pengeluaran') return false;
        if (!entry.tanggal || entry.tanggal < range.start || entry.tanggal > range.end) return false;
        return true;
      })
      .sort((a, b) => a.tanggal.localeCompare(b.tanggal));

    const totalExpenses = workshopExpenses.reduce(
      (sum, entry) => sum + (entry.kredit || entry.debet || 0),
      0
    );

    const netJasa = totalJasa - totalExpenses;
    const distributableBase = Math.max(0, netJasa);

    const operational = Math.round(distributableBase * 0.4);
    const employeePool = distributableBase - operational;
    const fahar = Math.round(employeePool * 0.4);
    const aji = Math.round(employeePool * 0.4);
    const apri = employeePool - fahar - aji;

    return {
      totalJasa,
      serviceOrderCount,
      workshopExpenses,
      totalExpenses,
      netJasa,
      distributableBase,
      operational,
      employeePool,
      employees: [
        { name: 'Fahar', share: '40% dari bagian karyawan', totalShare: '24%', amount: fahar },
        { name: 'Aji', share: '40% dari bagian karyawan', totalShare: '24%', amount: aji },
        { name: 'Apri', share: '20% dari bagian karyawan', totalShare: '12%', amount: apri },
      ],
    };
  }, [orders, inventory, journalEntries, range.start, range.end]);

  const distributionRows = [
    { name: 'Operasional bengkel', basis: '40% dari sisa jasa bersih', totalShare: '40%', amount: distribution.operational, kind: 'operations' },
    { name: 'Bagian karyawan', basis: '60% dari sisa jasa bersih', totalShare: '60%', amount: distribution.employeePool, kind: 'group' },
    ...distribution.employees.map(employee => ({
      name: employee.name,
      basis: employee.share,
      totalShare: employee.totalShare,
      amount: employee.amount,
      kind: 'employee',
    })),
  ];

  const isDeficit = distribution.netJasa < 0;

  return (
    <div className="min-h-screen w-full min-w-0 bg-[#f4f6fb] pb-8 font-sans">
      <OperationsHeader
        title="Tabel Pembagian Realtime"
        icon={<Percent size={19} />}
        tabs={[
          { id: 'toko', label: 'Jurnal Toko' },
          { id: 'bengkel', label: 'Jurnal Bengkel' },
          { id: 'pembagian', label: 'Pembagian Realtime' },
        ]}
        active="pembagian"
        select={id => onNavigate(id === 'toko' ? 'crm-jurnal-toko' : id === 'bengkel' ? 'crm-jurnal-bengkel' : 'crm-jurnal-pembagian')}
        actions={(
          <label className="flex min-h-9 items-center gap-2 rounded border border-slate-200 bg-white px-3">
            <CalendarDays size={14} className="shrink-0 text-red-600" />
            <span className="text-[10px] font-bold uppercase text-slate-500">Bulan</span>
            <input
              type="month"
              aria-label="Bulan pembagian jasa"
              max={currentMonth}
              value={selectedMonth}
              onChange={event => setSelectedMonth(event.target.value)}
              className="min-w-0 bg-transparent text-xs font-bold text-slate-700 outline-none"
            />
          </label>
        )}
      />

      <div className="w-full min-w-0 space-y-4 px-4 py-5 sm:px-6">
        <section className="flex flex-wrap items-start justify-between gap-3 rounded border border-slate-200 bg-white p-4 sm:p-5">
          <div>
            <div className="flex items-center gap-2">
              <span className="relative flex size-2.5">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                <span className="relative inline-flex size-2.5 rounded-full bg-emerald-600" />
              </span>
              <p className="text-xs font-bold text-emerald-700">Mengikuti perubahan SPK &amp; Jurnal Bengkel</p>
            </div>
            <h2 className="mt-2 text-base font-bold text-slate-900">Pembagian sisa jasa bersih bengkel</h2>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500">
              Dasar pembagian dihitung dari <strong>total jasa servis dikurangi pengeluaran Jurnal Bengkel</strong> pada bulan terpilih.
              Nilai material, sparepart, dan pengalihan dana Kas ↔ Bank tidak memengaruhi dasar pembagian.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('crm-jurnal-bengkel')}
            className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 transition hover:border-red-200 hover:bg-red-50 hover:text-red-700"
          >
            Buka jurnal bengkel <ArrowRight size={14} />
          </button>
        </section>

        {isDeficit && (
          <div className="flex items-start gap-2.5 rounded border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-800">
            <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-600" />
            <p className="leading-relaxed">
              Pengeluaran Jurnal Bengkel bulan ini ({formatRp(distribution.totalExpenses)}) melebihi total pendapatan jasa ({formatRp(distribution.totalJasa)})
              sebesar <strong>{formatRp(Math.abs(distribution.netJasa))}</strong>. Pembagian otomatis dihitung <strong>Rp 0</strong> agar tidak bernilai minus.
            </p>
          </div>
        )}

        <section className="grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Ringkasan sisa jasa bersih">
          <article className="rounded border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Total jasa kotor</p>
              <Wrench size={16} className="text-slate-600" />
            </div>
            <p className="mt-2 break-words text-xl font-extrabold tabular-nums text-slate-900">{formatRp(distribution.totalJasa)}</p>
            <p className="mt-1 text-[11px] text-slate-500">{distribution.serviceOrderCount} SPK dengan jasa servis</p>
          </article>
          <article className="rounded border border-amber-200 bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wide text-amber-700">Pengeluaran bengkel</p>
              <ArrowDownRight size={16} className="text-amber-600" />
            </div>
            <p className="mt-2 break-words text-xl font-extrabold tabular-nums text-amber-700">
              {distribution.totalExpenses > 0 ? `- ${formatRp(distribution.totalExpenses)}` : formatRp(0)}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">{distribution.workshopExpenses.length} transaksi pengeluaran manual</p>
          </article>
          <article className={`rounded border bg-white p-4 ${isDeficit ? 'border-red-300' : 'border-emerald-200'}`}>
            <div className="flex items-center justify-between gap-2">
              <p className={`text-[11px] font-bold uppercase tracking-wide ${isDeficit ? 'text-red-700' : 'text-emerald-700'}`}>Sisa jasa bersih</p>
              <Wallet size={16} className={isDeficit ? 'text-red-600' : 'text-emerald-600'} />
            </div>
            <p className={`mt-2 break-words text-xl font-extrabold tabular-nums ${isDeficit ? 'text-red-700' : 'text-emerald-700'}`}>
              {distribution.netJasa < 0 ? `- ${formatRp(Math.abs(distribution.netJasa))}` : formatRp(distribution.netJasa)}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">Dasar pembagian riil (jasa - pengeluaran)</p>
          </article>
        </section>

        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Ringkasan porsi pembagian">
          <article className="rounded border border-red-100 bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wide text-red-700">Operasional · 40%</p>
              <Percent size={16} className="text-red-600" />
            </div>
            <p className="mt-2 break-words text-xl font-extrabold tabular-nums text-red-700">{formatRp(distribution.operational)}</p>
            <p className="mt-1 text-[11px] text-slate-500">40% dari sisa jasa bersih</p>
          </article>
          <article className="rounded border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Bagian karyawan · 60%</p>
              <Users size={16} className="text-slate-700" />
            </div>
            <p className="mt-2 break-words text-xl font-extrabold tabular-nums text-slate-900">{formatRp(distribution.employeePool)}</p>
            <p className="mt-1 text-[11px] text-slate-500">Dibagi ke Fahar, Aji, dan Apri</p>
          </article>
        </section>

        <section className="overflow-hidden rounded border border-slate-200 bg-white" aria-labelledby="distribution-table-heading">
          <div className="border-b border-slate-100 px-4 py-3 sm:px-5">
            <h2 id="distribution-table-heading" className="text-sm font-bold text-slate-900">Rincian pembagian · {selectedMonth}</h2>
            <p className="mt-1 text-xs text-slate-500">Porsi operasional dan karyawan dihitung dari sisa jasa bersih setelah dikurangi pengeluaran Jurnal Bengkel.</p>
          </div>

          <div className="h-3 overflow-hidden bg-slate-100" aria-label="Grafik persentase pembagian sisa jasa bersih">
            <div className="flex h-full w-full">
              <div className="h-full bg-red-600" style={{ width: '40%' }} title="Operasional 40%" />
              <div className="h-full bg-slate-900" style={{ width: '24%' }} title="Fahar 24%" />
              <div className="h-full bg-slate-600" style={{ width: '24%' }} title="Aji 24%" />
              <div className="h-full bg-red-300" style={{ width: '12%' }} title="Apri 12%" />
            </div>
          </div>

          <div className="flex flex-wrap gap-x-5 gap-y-2 border-b border-slate-100 px-4 py-3 text-[11px] font-semibold text-slate-600 sm:px-5">
            <span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-sm bg-red-600" />Operasional 40%</span>
            <span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-sm bg-slate-900" />Fahar 24%</span>
            <span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-sm bg-slate-600" />Aji 24%</span>
            <span className="inline-flex items-center gap-1.5"><i className="size-2 rounded-sm bg-red-300" />Apri 12%</span>
          </div>

          <div className="overflow-x-auto">
            <table className="crm-records w-full min-w-[640px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3 sm:px-5">Alokasi</th>
                  <th className="px-4 py-3">Dasar pembagian</th>
                  <th className="px-4 py-3 text-right">Persentase sisa jasa</th>
                  <th className="px-4 py-3 text-right sm:px-5">Jumlah</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr className="bg-slate-50/40">
                  <td className="px-4 py-3 font-semibold text-slate-800 sm:px-5">Total jasa kotor</td>
                  <td className="px-4 py-3 text-slate-500">{distribution.serviceOrderCount} SPK jasa servis</td>
                  <td className="px-4 py-3 text-right text-slate-400">—</td>
                  <td className="px-4 py-3 text-right font-mono font-semibold text-slate-800 sm:px-5">{formatRp(distribution.totalJasa)}</td>
                </tr>
                <tr className="bg-amber-50/40">
                  <td className="px-4 py-3 font-semibold text-amber-800 sm:px-5">Pengeluaran Jurnal Bengkel</td>
                  <td className="px-4 py-3 text-amber-700">{distribution.workshopExpenses.length} transaksi pengeluaran</td>
                  <td className="px-4 py-3 text-right text-slate-400">—</td>
                  <td className="px-4 py-3 text-right font-mono font-semibold text-amber-700 sm:px-5">
                    {distribution.totalExpenses > 0 ? `- ${formatRp(distribution.totalExpenses)}` : formatRp(0)}
                  </td>
                </tr>
                <tr className={`font-bold ${isDeficit ? 'bg-red-50/60' : 'bg-emerald-50/60'}`}>
                  <td className={`px-4 py-3 sm:px-5 ${isDeficit ? 'text-red-900' : 'text-emerald-900'}`}>Sisa jasa bersih</td>
                  <td className={`px-4 py-3 ${isDeficit ? 'text-red-700' : 'text-emerald-700'}`}>
                    {isDeficit ? 'Defisit (dasar pembagian dihitung Rp 0)' : 'Dasar pembagian riil'}
                  </td>
                  <td className={`px-4 py-3 text-right ${isDeficit ? 'text-red-800' : 'text-emerald-800'}`}>
                    {distribution.distributableBase > 0 ? '100%' : '0%'}
                  </td>
                  <td className={`px-4 py-3 text-right font-mono sm:px-5 ${isDeficit ? 'text-red-700' : 'text-emerald-800'}`}>
                    {distribution.netJasa < 0 ? `- ${formatRp(Math.abs(distribution.netJasa))}` : formatRp(distribution.netJasa)}
                  </td>
                </tr>
                {distributionRows.map(row => (
                  <tr key={row.name} className={row.kind === 'group' ? 'bg-slate-50/50 font-semibold' : ''}>
                    <td className={`px-4 py-3 sm:px-5 ${row.kind === 'employee' ? 'pl-8 text-slate-700' : 'font-semibold text-slate-800'}`}>{row.name}</td>
                    <td className="px-4 py-3 text-slate-500">{row.basis}</td>
                    <td className="px-4 py-3 text-right font-bold text-slate-700">{row.totalShare}</td>
                    <td className={`px-4 py-3 text-right font-mono font-bold sm:px-5 ${row.kind === 'operations' ? 'text-red-700' : 'text-slate-800'}`}>{formatRp(row.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                <tr>
                  <td className="px-4 py-3 text-slate-900 sm:px-5" colSpan={2}>Total teralokasi</td>
                  <td className="px-4 py-3 text-right text-slate-800">{distribution.distributableBase > 0 ? '100%' : '0%'}</td>
                  <td className="px-4 py-3 text-right font-mono text-red-700 sm:px-5">{formatRp(distribution.operational + distribution.employeePool)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        <section className="overflow-hidden rounded border border-slate-200 bg-white" aria-labelledby="expense-deduction-heading">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
            <div>
              <h2 id="expense-deduction-heading" className="text-sm font-bold text-slate-900">Pengeluaran pengurang jasa · {selectedMonth}</h2>
              <p className="mt-0.5 text-xs text-slate-500">Daftar pengeluaran manual dari Jurnal Bengkel yang otomatis mengurangi total jasa.</p>
            </div>
            <span className="rounded bg-amber-50 px-2.5 py-1 text-xs font-bold font-mono text-amber-700 border border-amber-200">
              {distribution.totalExpenses > 0 ? `- ${formatRp(distribution.totalExpenses)}` : formatRp(0)}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="crm-records w-full min-w-[540px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 sm:px-5">Tanggal</th>
                  <th className="px-4 py-2.5">Keterangan</th>
                  <th className="px-4 py-2.5">Sumber Dana</th>
                  <th className="px-4 py-2.5 text-right sm:px-5">Jumlah</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {distribution.workshopExpenses.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-xs text-slate-500">
                      Belum ada pengeluaran manual di Jurnal Bengkel pada bulan ini.
                    </td>
                  </tr>
                ) : (
                  distribution.workshopExpenses.map(entry => (
                    <tr key={entry.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-2.5 font-medium text-slate-700 whitespace-nowrap sm:px-5">{formatShortDate(entry.tanggal)}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-800">{entry.keterangan}</td>
                      <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap">
                        {entry.sumberDana === 'kas_tangan' ? 'Kas di Tangan' : 'Bank'}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold text-red-600 whitespace-nowrap sm:px-5">
                        - {formatRp(entry.kredit || entry.debet || 0)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <p className="text-[11px] leading-relaxed text-slate-500">
          Rumus: Sisa Jasa Bersih = Total Jasa Kotor − Pengeluaran Jurnal Bengkel. Selanjutnya 40% untuk operasional dan 60% untuk karyawan.
          Dari bagian karyawan, Fahar menerima 40%, Aji 40%, dan Apri 20%. Angka dibulatkan ke rupiah terdekat; sisa pembulatan dialokasikan ke Apri agar jumlah tetap sama dengan bagian karyawan.
        </p>
      </div>
    </div>
  );
}
