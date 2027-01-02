import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowRight,
  CalendarDays,
  CalendarRange,
  Landmark,
  Package,
  Percent,
  Plus,
  RotateCcw,
  TrendingUp,
  Users,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import { CRMOrder, InventoryItem, PageType } from '../../types';
import {
  getLocalJournalEntries,
  JournalEntryModel,
  subscribeToInventory,
  subscribeToJournalEntries,
} from '../../lib/firestoreService';
import { ALOKASI_POS_META, getAlokasiPos, getJasaMaterialSplit } from './CRMJurnal';
import { OperationsHeader } from './OperationsHeader';

interface CRMJurnalDistributionProps {
  orders: CRMOrder[];
  onNavigate: (page: PageType) => void;
}

const jakartaDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
});

const MONTH_NAMES_ID = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
const MONTH_SHORT_ID = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
];

const formatRp = (value: number) => `Rp ${Math.round(value || 0).toLocaleString('id-ID')}`;
const formatShortDate = (value: string) => {
  try {
    return new Date(value).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
  } catch {
    return value;
  }
};

function isValidMonthKey(value: string) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

function shiftMonth(monthKey: string, delta: number) {
  const [year, month] = monthKey.split('-').map(Number);
  const total = year * 12 + (month - 1) + delta;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (total % 12) + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}`;
}

function expandMonthRange(from: string, to: string, maxMonths = 36) {
  if (!isValidMonthKey(from) || !isValidMonthKey(to)) return [];
  const start = from <= to ? from : to;
  const end = from <= to ? to : from;
  const result: string[] = [];
  let cursor = start;
  while (cursor <= end && result.length < maxMonths) {
    result.push(cursor);
    cursor = shiftMonth(cursor, 1);
  }
  return result;
}

function formatMonthLabel(monthKey: string, short = false) {
  if (!isValidMonthKey(monthKey)) return monthKey;
  const [year, month] = monthKey.split('-').map(Number);
  const name = (short ? MONTH_SHORT_ID : MONTH_NAMES_ID)[month - 1];
  return `${name} ${year}`;
}

function monthRange(value: string) {
  const [year, month] = value.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return {
    start: `${value}-01`,
    end: `${value}-${String(lastDay).padStart(2, '0')}`,
  };
}

function calculateMonthDistribution(
  monthKey: string,
  orders: CRMOrder[],
  inventory: InventoryItem[],
  journalEntries: JournalEntryModel[],
) {
  const range = monthRange(monthKey);
  let totalJasa = 0;
  let serviceOrderCount = 0;
  let sparepartSell = 0;
  let sparepartCost = 0;
  let materialPaket = 0;
  let sparepartOrderCount = 0;
  let hasEstimatedCost = false;

  orders.forEach(order => {
    if (order.status === 'cancelled' || !order.totalPrice) return;
    const journalDate = order.createdAt?.split('T')[0] || order.serviceDate || '';
    if (journalDate < range.start || journalDate > range.end) return;

    let orderJasa = 0;
    let orderMaterialPaket = 0;
    (order.jasaList || []).forEach(item => {
      if (!item.nama || item.harga <= 0) return;
      const { porsiBengkel, porsiMaterial } = getJasaMaterialSplit(item, inventory);
      orderJasa += porsiBengkel;
      if (porsiMaterial > 0) orderMaterialPaket += porsiMaterial;
    });
    if (orderJasa > 0) {
      serviceOrderCount += 1;
      totalJasa += orderJasa;
    }

    let orderPartSell = 0;
    let orderPartCost = 0;
    (order.spareparts || []).forEach(part => {
      if (!part.nama || part.qty <= 0) return;
      const key = part.nama.trim().toLowerCase();
      const matchedInv = inventory.find(
        inv =>
          (part.inventoryId && inv.id === part.inventoryId) ||
          (part.id && (inv.id === part.id || inv.skuCode === part.id)) ||
          (inv.name?.trim().toLowerCase() === key)
      );
      const sellUnit = part.hargaSatuan || 0;
      const hasBuyPrice = Boolean(matchedInv?.buyPrice && matchedInv.buyPrice > 0);
      const buyUnit = hasBuyPrice ? matchedInv!.buyPrice : Math.round(sellUnit * 0.7);
      if (!hasBuyPrice && sellUnit > 0) hasEstimatedCost = true;
      orderPartSell += sellUnit * part.qty;
      orderPartCost += buyUnit * part.qty;
    });

    if (orderPartSell > 0 || orderMaterialPaket > 0) {
      sparepartOrderCount += 1;
      sparepartSell += orderPartSell;
      sparepartCost += orderPartCost;
      materialPaket += orderMaterialPaket;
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

  let expenseUmum = 0;
  let expenseSeabank = 0;
  let expenseNobuAji = 0;
  let expenseUmumCount = 0;
  let expenseSeabankCount = 0;
  let expenseNobuAjiCount = 0;

  workshopExpenses.forEach(entry => {
    const amt = entry.kredit || entry.debet || 0;
    const pos = getAlokasiPos(entry.alokasiPengeluaran);
    if (pos === 'operasional_seabank') {
      expenseSeabank += amt;
      expenseSeabankCount += 1;
    } else if (pos === 'karyawan_nobu') {
      expenseNobuAji += amt;
      expenseNobuAjiCount += 1;
    } else {
      expenseUmum += amt;
      expenseUmumCount += 1;
    }
  });

  const totalExpenses = expenseUmum + expenseSeabank + expenseNobuAji;

  // Pengeluaran riil dari Jurnal Toko bulan terpilih (pengurang keuntungan sparepart)
  const storeExpenses = journalEntries
    .filter(entry => {
      const kategori = entry.kategoriJurnal || 'toko';
      if (kategori !== 'toko') return false;
      if (entry.type !== 'manual_pengeluaran') return false;
      if (!entry.tanggal || entry.tanggal < range.start || entry.tanggal > range.end) return false;
      return true;
    })
    .sort((a, b) => a.tanggal.localeCompare(b.tanggal));

  const totalStoreExpenses = storeExpenses.reduce(
    (sum, entry) => sum + (entry.kredit || entry.debet || 0),
    0
  );

  const netJasa = totalJasa - totalExpenses;
  const jasaAfterUmum = totalJasa - expenseUmum;
  const distributableBase = Math.max(0, jasaAfterUmum);

  const operationalBeforeSpecific = Math.round(distributableBase * 0.4);
  const employeePoolBeforeSpecific = distributableBase - operationalBeforeSpecific;

  const operationalRaw = operationalBeforeSpecific - expenseSeabank;
  const employeePoolRaw = employeePoolBeforeSpecific - expenseNobuAji;

  const operational = Math.max(0, operationalRaw);
  const employeePool = Math.max(0, employeePoolRaw);
  const fahar = Math.round(employeePool * 0.4);
  const aji = Math.round(employeePool * 0.4);
  const apri = employeePool - fahar - aji;

  const sparepartGrossProfit = sparepartSell - sparepartCost + materialPaket;
  const netSparepartProfit = sparepartGrossProfit - totalStoreExpenses;
  const sparepartDistributable = Math.max(0, netSparepartProfit);

  // Alokasi transfer ke rekening bank
  const bankNobuFahar = sparepartDistributable;
  const bankNobuAji = employeePool; // 60% jasa setelah potong pengeluaran khusus Nobu Aji
  const bankSeabank = operational; // 40% jasa setelah potong pengeluaran khusus Seabank

  return {
    monthKey,
    totalJasa,
    serviceOrderCount,
    workshopExpenses,
    totalExpenses,
    expenseUmum,
    expenseSeabank,
    expenseNobuAji,
    expenseUmumCount,
    expenseSeabankCount,
    expenseNobuAjiCount,
    jasaAfterUmum,
    netJasa,
    distributableBase,
    operationalBeforeSpecific,
    employeePoolBeforeSpecific,
    operationalRaw,
    employeePoolRaw,
    operational,
    employeePool,
    employees: [
      { name: 'Fahar', share: '40% dari bagian karyawan bersih', totalShare: '24%', amount: fahar },
      { name: 'Aji', share: '40% dari bagian karyawan bersih', totalShare: '24%', amount: aji },
      { name: 'Apri', share: '20% dari bagian karyawan bersih', totalShare: '12%', amount: apri },
    ],
    sparepartSell,
    sparepartCost,
    materialPaket,
    sparepartOrderCount,
    hasEstimatedCost,
    sparepartGrossProfit,
    storeExpenses,
    totalStoreExpenses,
    netSparepartProfit,
    sparepartDistributable,
    bankNobuFahar,
    bankNobuAji,
    bankSeabank,
    totalBankTransfer: bankNobuFahar + bankNobuAji + bankSeabank,
  };
}

export function CRMJurnalDistribution({ orders, onNavigate }: CRMJurnalDistributionProps) {
  const currentMonth = jakartaDate.format(new Date()).slice(0, 7);
  const [selectedMonth, setSelectedMonth] = useState(currentMonth);
  const activeMonth = isValidMonthKey(selectedMonth) ? selectedMonth : currentMonth;

  // Gabung periode lintas bulan/tahun khusus bagian Pembagian Rekening Bank
  const [isCombineBank, setIsCombineBank] = useState(false);
  const [combinedMonths, setCombinedMonths] = useState<string[]>(() => [shiftMonth(currentMonth, -1), currentMonth]);
  const [rangeFrom, setRangeFrom] = useState(() => shiftMonth(currentMonth, -1));
  const [rangeTo, setRangeTo] = useState(currentMonth);
  const [extraMonthInput, setExtraMonthInput] = useState(() => shiftMonth(currentMonth, -2));

  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [journalEntries, setJournalEntries] = useState<JournalEntryModel[]>(getLocalJournalEntries);

  useEffect(() => {
    const unsubscribeInventory = subscribeToInventory(setInventory);
    const unsubscribeJournal = subscribeToJournalEntries(setJournalEntries);
    return () => {
      unsubscribeInventory();
      unsubscribeJournal();
    };
  }, []);

  const distribution = useMemo(
    () => calculateMonthDistribution(activeMonth, orders, inventory, journalEntries),
    [activeMonth, orders, inventory, journalEntries]
  );

  const sortedCombinedMonths = useMemo(
    () => Array.from(new Set(combinedMonths.filter(isValidMonthKey))).sort(),
    [combinedMonths]
  );

  const bankSummary = useMemo(() => {
    const activeMonths = isCombineBank && sortedCombinedMonths.length > 0
      ? sortedCombinedMonths
      : [activeMonth];

    const perMonth = activeMonths.map(monthKey =>
      calculateMonthDistribution(monthKey, orders, inventory, journalEntries)
    );

    const totals = perMonth.reduce(
      (acc, item) => {
        acc.bankNobuFahar += item.bankNobuFahar;
        acc.bankNobuAji += item.bankNobuAji;
        acc.bankSeabank += item.bankSeabank;
        acc.totalBankTransfer += item.totalBankTransfer;
        acc.expenseNobuAji += item.expenseNobuAji;
        acc.expenseSeabank += item.expenseSeabank;
        acc.operationalBeforeSpecific += item.operationalBeforeSpecific;
        acc.employeePoolBeforeSpecific += item.employeePoolBeforeSpecific;
        return acc;
      },
      {
        bankNobuFahar: 0,
        bankNobuAji: 0,
        bankSeabank: 0,
        totalBankTransfer: 0,
        expenseNobuAji: 0,
        expenseSeabank: 0,
        operationalBeforeSpecific: 0,
        employeePoolBeforeSpecific: 0,
      }
    );

    const isMulti = perMonth.length > 1;
    const periodTitle = isMulti
      ? perMonth.length <= 3
        ? perMonth.map(p => formatMonthLabel(p.monthKey, true)).join(' + ')
        : `${formatMonthLabel(perMonth[0].monthKey, true)} – ${formatMonthLabel(perMonth[perMonth.length - 1].monthKey, true)} (${perMonth.length} bulan)`
      : formatMonthLabel(activeMonth);

    return {
      isMulti,
      months: activeMonths,
      perMonth,
      periodTitle,
      ...totals,
    };
  }, [isCombineBank, sortedCombinedMonths, activeMonth, orders, inventory, journalEntries]);

  const handleToggleCombineBank = () => {
    if (!isCombineBank) {
      const prev = shiftMonth(activeMonth, -1);
      setRangeFrom(prev);
      setRangeTo(activeMonth);
      setCombinedMonths([prev, activeMonth]);
      setExtraMonthInput(shiftMonth(activeMonth, -2));
      setIsCombineBank(true);
    } else {
      setIsCombineBank(false);
    }
  };

  const handleRangeChange = (nextFrom: string, nextTo: string) => {
    setRangeFrom(nextFrom);
    setRangeTo(nextTo);
    const expanded = expandMonthRange(nextFrom, nextTo);
    if (expanded.length > 0) {
      setCombinedMonths(expanded);
    }
  };

  const handleAddExtraMonth = () => {
    if (!isValidMonthKey(extraMonthInput)) return;
    setCombinedMonths(prev => Array.from(new Set([...prev, extraMonthInput])).sort());
  };

  const handleRemoveCombinedMonth = (target: string) => {
    setCombinedMonths(prev => {
      if (prev.length <= 1) return prev;
      return prev.filter(m => m !== target);
    });
  };

  const distributionRows = [
    {
      name: 'Operasional bengkel (Seabank)',
      basis: distribution.expenseSeabank > 0
        ? `40% jasa (${formatRp(distribution.operationalBeforeSpecific)}) − khusus Seabank (${formatRp(distribution.expenseSeabank)})`
        : '40% dari dasar bagi jasa',
      totalShare: '40%',
      amount: distribution.operational,
      isDeficit: distribution.operationalRaw < 0,
      kind: 'operations',
    },
    {
      name: 'Bagian karyawan (Nobu Aji)',
      basis: distribution.expenseNobuAji > 0
        ? `60% jasa (${formatRp(distribution.employeePoolBeforeSpecific)}) − khusus Nobu Aji (${formatRp(distribution.expenseNobuAji)})`
        : '60% dari dasar bagi jasa',
      totalShare: '60%',
      amount: distribution.employeePool,
      isDeficit: distribution.employeePoolRaw < 0,
      kind: 'group',
    },
    ...distribution.employees.map(employee => ({
      name: employee.name,
      basis: employee.share,
      totalShare: employee.totalShare,
      amount: employee.amount,
      isDeficit: false,
      kind: 'employee',
    })),
  ];

  const isDeficit = distribution.jasaAfterUmum < 0;
  const isSeabankDeficit = distribution.operationalRaw < 0;
  const isNobuAjiDeficit = distribution.employeePoolRaw < 0;
  const isSparepartDeficit = distribution.netSparepartProfit < 0;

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
              <p className="text-xs font-bold text-emerald-700">Mengikuti perubahan SPK, Jurnal Bengkel &amp; Jurnal Toko</p>
            </div>
            <h2 className="mt-2 text-base font-bold text-slate-900">Pembagian sisa jasa bersih &amp; keuntungan sparepart</h2>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-500">
              Dasar pembagian jasa dihitung dari <strong>total jasa servis dikurangi pengeluaran Jurnal Bengkel</strong> pada bulan terpilih.
              Keuntungan bersih sparepart (termasuk alokasi material paket dikurangi pengeluaran Jurnal Toko) ditampilkan terpisah dan dialokasikan ke rekening bank di bagian bawah.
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

        {(isDeficit || isSeabankDeficit || isNobuAjiDeficit) && (
          <div className="space-y-2">
            {isDeficit && (
              <div className="flex items-start gap-2.5 rounded border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-800">
                <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-600" />
                <p className="leading-relaxed">
                  Pengeluaran umum/rata bulan ini ({formatRp(distribution.expenseUmum)}) melebihi total pendapatan jasa ({formatRp(distribution.totalJasa)})
                  sebesar <strong>{formatRp(Math.abs(distribution.jasaAfterUmum))}</strong>. Dasar pembagian jasa otomatis dihitung <strong>Rp 0</strong> agar tidak bernilai minus.
                </p>
              </div>
            )}
            {isSeabankDeficit && (
              <div className="flex items-start gap-2.5 rounded border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
                <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-600" />
                <p className="leading-relaxed">
                  Pengeluaran khusus <strong>Operasional 40% (Seabank)</strong> bulan ini ({formatRp(distribution.expenseSeabank)}) melebihi jatah awal 40% ({formatRp(distribution.operationalBeforeSpecific)})
                  sebesar <strong>{formatRp(Math.abs(distribution.operationalRaw))}</strong>. Alokasi BANK SEABANK otomatis dihitung <strong>Rp 0</strong> tanpa memotong jatah karyawan.
                </p>
              </div>
            )}
            {isNobuAjiDeficit && (
              <div className="flex items-start gap-2.5 rounded border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-800">
                <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-600" />
                <p className="leading-relaxed">
                  Pengeluaran khusus <strong>Karyawan 60% (Nobu Aji)</strong> bulan ini ({formatRp(distribution.expenseNobuAji)}) melebihi jatah awal 60% ({formatRp(distribution.employeePoolBeforeSpecific)})
                  sebesar <strong>{formatRp(Math.abs(distribution.employeePoolRaw))}</strong>. Alokasi BANK NOBU AJI/BCA otomatis dihitung <strong>Rp 0</strong> tanpa memotong jatah operasional.
                </p>
              </div>
            )}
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
            <p className="mt-1 text-[11px] text-slate-500">
              {distribution.workshopExpenses.length} transaksi • Rata {formatRp(distribution.expenseUmum)}
              {distribution.expenseSeabank > 0 ? ` • Seabank ${formatRp(distribution.expenseSeabank)}` : ''}
              {distribution.expenseNobuAji > 0 ? ` • Nobu ${formatRp(distribution.expenseNobuAji)}` : ''}
            </p>
          </article>
          <article className={`rounded border bg-white p-4 ${distribution.netJasa < 0 ? 'border-red-300' : 'border-emerald-200'}`}>
            <div className="flex items-center justify-between gap-2">
              <p className={`text-[11px] font-bold uppercase tracking-wide ${distribution.netJasa < 0 ? 'text-red-700' : 'text-emerald-700'}`}>Sisa jasa bersih</p>
              <Wallet size={16} className={distribution.netJasa < 0 ? 'text-red-600' : 'text-emerald-600'} />
            </div>
            <p className={`mt-2 break-words text-xl font-extrabold tabular-nums ${distribution.netJasa < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
              {distribution.netJasa < 0 ? `- ${formatRp(Math.abs(distribution.netJasa))}` : formatRp(distribution.netJasa)}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">Total jasa − seluruh pengeluaran bengkel</p>
          </article>
        </section>

        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Ringkasan porsi pembagian">
          <article className={`rounded border bg-white p-4 ${isSeabankDeficit ? 'border-red-300' : 'border-red-100'}`}>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wide text-red-700">Operasional · 40% (Seabank)</p>
              <Percent size={16} className="text-red-600" />
            </div>
            <p className="mt-2 break-words text-xl font-extrabold tabular-nums text-red-700">{formatRp(distribution.operational)}</p>
            <p className="mt-1 text-[11px] text-slate-500">
              {distribution.expenseSeabank > 0
                ? `Jatah 40% (${formatRp(distribution.operationalBeforeSpecific)}) − khusus Seabank (${formatRp(distribution.expenseSeabank)})`
                : '40% dari dasar bagi jasa'}
            </p>
          </article>
          <article className={`rounded border bg-white p-4 ${isNobuAjiDeficit ? 'border-amber-300' : 'border-slate-200'}`}>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Bagian karyawan · 60% (Nobu Aji)</p>
              <Users size={16} className="text-slate-700" />
            </div>
            <p className="mt-2 break-words text-xl font-extrabold tabular-nums text-slate-900">{formatRp(distribution.employeePool)}</p>
            <p className="mt-1 text-[11px] text-slate-500">
              {distribution.expenseNobuAji > 0
                ? `Jatah 60% (${formatRp(distribution.employeePoolBeforeSpecific)}) − khusus Nobu Aji (${formatRp(distribution.expenseNobuAji)})`
                : 'Dibagi ke Fahar, Aji, dan Apri'}
            </p>
          </article>
        </section>

        <section className="overflow-hidden rounded border border-slate-200 bg-white" aria-labelledby="distribution-table-heading">
          <div className="border-b border-slate-100 px-4 py-3 sm:px-5">
            <h2 id="distribution-table-heading" className="text-sm font-bold text-slate-900">Rincian pembagian · {selectedMonth}</h2>
            <p className="mt-1 text-xs text-slate-500">
              Pengeluaran umum/rata memotong total jasa sebelum dibagi 40%/60%. Pengeluaran khusus langsung memotong pos Seabank atau Nobu Aji.
            </p>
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
                  <th className="px-4 py-3 text-right">Persentase dasar bagi</th>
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
                  <td className="px-4 py-3 font-semibold text-amber-800 sm:px-5">Pengeluaran umum / rata (40/60)</td>
                  <td className="px-4 py-3 text-amber-700">{distribution.expenseUmumCount} transaksi (tidak pilih pos khusus)</td>
                  <td className="px-4 py-3 text-right text-slate-400">—</td>
                  <td className="px-4 py-3 text-right font-mono font-semibold text-amber-700 sm:px-5">
                    {distribution.expenseUmum > 0 ? `- ${formatRp(distribution.expenseUmum)}` : formatRp(0)}
                  </td>
                </tr>
                <tr className={`font-bold ${isDeficit ? 'bg-red-50/60' : 'bg-emerald-50/60'}`}>
                  <td className={`px-4 py-3 sm:px-5 ${isDeficit ? 'text-red-900' : 'text-emerald-900'}`}>Dasar bagi jasa (40% / 60%)</td>
                  <td className={`px-4 py-3 ${isDeficit ? 'text-red-700' : 'text-emerald-700'}`}>
                    {isDeficit ? 'Defisit (dasar pembagian dihitung Rp 0)' : 'Total jasa − pengeluaran umum/rata'}
                  </td>
                  <td className={`px-4 py-3 text-right ${isDeficit ? 'text-red-800' : 'text-emerald-800'}`}>
                    {distribution.distributableBase > 0 ? '100%' : '0%'}
                  </td>
                  <td className={`px-4 py-3 text-right font-mono sm:px-5 ${isDeficit ? 'text-red-700' : 'text-emerald-800'}`}>
                    {distribution.jasaAfterUmum < 0 ? `- ${formatRp(Math.abs(distribution.jasaAfterUmum))}` : formatRp(distribution.jasaAfterUmum)}
                  </td>
                </tr>
                {distributionRows.map(row => (
                  <tr key={row.name} className={row.kind === 'group' ? 'bg-slate-50/50 font-semibold' : ''}>
                    <td className={`px-4 py-3 sm:px-5 ${row.kind === 'employee' ? 'pl-8 text-slate-700' : 'font-semibold text-slate-800'}`}>{row.name}</td>
                    <td className={`px-4 py-3 ${row.isDeficit ? 'text-red-600 font-semibold' : 'text-slate-500'}`}>
                      {row.basis}
                      {row.isDeficit ? ' (defisit → Rp 0)' : ''}
                    </td>
                    <td className="px-4 py-3 text-right font-bold text-slate-700">{row.totalShare}</td>
                    <td className={`px-4 py-3 text-right font-mono font-bold sm:px-5 ${row.kind === 'operations' ? 'text-red-700' : 'text-slate-800'}`}>{formatRp(row.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                <tr>
                  <td className="px-4 py-3 text-slate-900 sm:px-5" colSpan={2}>Total teralokasi bersih</td>
                  <td className="px-4 py-3 text-right text-slate-800">{distribution.operational + distribution.employeePool > 0 ? '100%' : '0%'}</td>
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
              <p className="mt-0.5 text-xs text-slate-500">Daftar pengeluaran manual dari Jurnal Bengkel beserta pos pembebanannya.</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {distribution.expenseSeabank > 0 && (
                <span className="rounded border border-red-200 bg-red-50 px-2 py-1 font-mono text-[11px] font-bold text-red-700">
                  Seabank: - {formatRp(distribution.expenseSeabank)}
                </span>
              )}
              {distribution.expenseNobuAji > 0 && (
                <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 font-mono text-[11px] font-bold text-emerald-700">
                  Nobu Aji: - {formatRp(distribution.expenseNobuAji)}
                </span>
              )}
              <span className="rounded bg-amber-50 px-2.5 py-1 text-xs font-bold font-mono text-amber-700 border border-amber-200">
                Total: {distribution.totalExpenses > 0 ? `- ${formatRp(distribution.totalExpenses)}` : formatRp(0)}
              </span>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="crm-records w-full min-w-[640px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 sm:px-5">Tanggal</th>
                  <th className="px-4 py-2.5">Keterangan</th>
                  <th className="px-4 py-2.5">Pos Beban</th>
                  <th className="px-4 py-2.5">Sumber Dana</th>
                  <th className="px-4 py-2.5 text-right sm:px-5">Jumlah</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {distribution.workshopExpenses.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-xs text-slate-500">
                      Belum ada pengeluaran manual di Jurnal Bengkel pada bulan ini.
                    </td>
                  </tr>
                ) : (
                  distribution.workshopExpenses.map(entry => {
                    const pos = getAlokasiPos(entry.alokasiPengeluaran);
                    const meta = ALOKASI_POS_META[pos];
                    return (
                      <tr key={entry.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5 font-medium text-slate-700 whitespace-nowrap sm:px-5">{formatShortDate(entry.tanggal)}</td>
                        <td className="px-4 py-2.5 font-medium text-slate-800">{entry.keterangan}</td>
                        <td className="px-4 py-2.5 whitespace-nowrap">
                          <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}>
                            {meta.shortLabel}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap">
                          {entry.sumberDana === 'kas_tangan' ? 'Kas di Tangan' : 'Bank'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-red-600 whitespace-nowrap sm:px-5">
                          - {formatRp(entry.kredit || entry.debet || 0)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="overflow-hidden rounded border border-slate-200 bg-white" aria-labelledby="sparepart-profit-heading">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5">
            <div>
              <div className="flex items-center gap-2">
                <Package size={16} className="text-amber-600" />
                <h2 id="sparepart-profit-heading" className="text-sm font-bold text-slate-900">Keuntungan sparepart · {selectedMonth}</h2>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                Dihitung dari (penjualan sparepart − modal HPP + alokasi material paket) dikurangi pengeluaran manual Jurnal Toko.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('crm-jurnal-toko')}
              className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3 py-1.5 text-xs font-bold text-slate-700 transition hover:border-red-200 hover:bg-red-50 hover:text-red-700"
            >
              Buka jurnal toko <ArrowRight size={14} />
            </button>
          </div>

          {isSparepartDeficit && (
            <div className="mx-4 mt-3 flex items-start gap-2.5 rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 sm:mx-5">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-600" />
              <p className="leading-relaxed">
                Pengeluaran Jurnal Toko bulan ini ({formatRp(distribution.totalStoreExpenses)}) melebihi keuntungan kotor sparepart ({formatRp(distribution.sparepartGrossProfit)})
                sebesar <strong>{formatRp(Math.abs(distribution.netSparepartProfit))}</strong>. Alokasi BANK NOBU FAHAR otomatis dihitung <strong>Rp 0</strong> agar tidak bernilai minus.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4 sm:p-5">
            <article className="rounded border border-slate-200 bg-slate-50/40 p-3.5">
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Penjualan sparepart</p>
              <p className="mt-1.5 break-words text-lg font-extrabold tabular-nums text-slate-900">{formatRp(distribution.sparepartSell)}</p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                {distribution.sparepartOrderCount} SPK • + material paket {formatRp(distribution.materialPaket)}
              </p>
            </article>
            <article className="rounded border border-slate-200 bg-slate-50/40 p-3.5">
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                Modal sparepart (HPP){distribution.hasEstimatedCost ? ' · est.' : ''}
              </p>
              <p className="mt-1.5 break-words text-lg font-extrabold tabular-nums text-slate-800">
                {distribution.sparepartCost > 0 ? `- ${formatRp(distribution.sparepartCost)}` : formatRp(0)}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">
                {distribution.hasEstimatedCost ? 'Sebagian pakai est. 70% harga jual' : 'Sesuai harga beli inventori'}
              </p>
            </article>
            <article className="rounded border border-amber-200 bg-amber-50/30 p-3.5">
              <p className="text-[10px] font-bold uppercase tracking-wide text-amber-700">Pengeluaran toko</p>
              <p className="mt-1.5 break-words text-lg font-extrabold tabular-nums text-amber-700">
                {distribution.totalStoreExpenses > 0 ? `- ${formatRp(distribution.totalStoreExpenses)}` : formatRp(0)}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">{distribution.storeExpenses.length} transaksi pengeluaran manual</p>
            </article>
            <article className={`rounded border p-3.5 ${isSparepartDeficit ? 'border-red-300 bg-red-50/40' : 'border-emerald-200 bg-emerald-50/40'}`}>
              <div className="flex items-center justify-between gap-2">
                <p className={`text-[10px] font-bold uppercase tracking-wide ${isSparepartDeficit ? 'text-red-700' : 'text-emerald-700'}`}>
                  Keuntungan bersih sparepart
                </p>
                <TrendingUp size={15} className={isSparepartDeficit ? 'text-red-600' : 'text-emerald-600'} />
              </div>
              <p className={`mt-1.5 break-words text-lg font-extrabold tabular-nums ${isSparepartDeficit ? 'text-red-700' : 'text-emerald-700'}`}>
                {distribution.netSparepartProfit < 0
                  ? `- ${formatRp(Math.abs(distribution.netSparepartProfit))}`
                  : formatRp(distribution.netSparepartProfit)}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">Masuk ke BANK NOBU FAHAR</p>
            </article>
          </div>

          <div className="overflow-x-auto border-t border-slate-100">
            <table className="crm-records w-full min-w-[600px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 sm:px-5">Komponen sparepart</th>
                  <th className="px-4 py-2.5">Keterangan</th>
                  <th className="px-4 py-2.5 text-right sm:px-5">Jumlah</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="px-4 py-2.5 font-semibold text-slate-800 sm:px-5">Penjualan sparepart fisik</td>
                  <td className="px-4 py-2.5 text-slate-500">Total harga jual item sparepart SPK</td>
                  <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-800 sm:px-5">{formatRp(distribution.sparepartSell)}</td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 font-semibold text-slate-800 sm:px-5">Modal sparepart (HPP)</td>
                  <td className="px-4 py-2.5 text-slate-500">
                    {distribution.hasEstimatedCost ? 'Harga beli inventori (item belum diisi pakai est. 70%)' : 'Harga beli inventori'}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-700 sm:px-5">
                    {distribution.sparepartCost > 0 ? `- ${formatRp(distribution.sparepartCost)}` : formatRp(0)}
                  </td>
                </tr>
                <tr>
                  <td className="px-4 py-2.5 font-semibold text-slate-800 sm:px-5">Alokasi material paket</td>
                  <td className="px-4 py-2.5 text-slate-500">Porsi material paket jasa (modal Rp 0)</td>
                  <td className="px-4 py-2.5 text-right font-mono font-semibold text-emerald-700 sm:px-5">{formatRp(distribution.materialPaket)}</td>
                </tr>
                <tr className="bg-slate-50/60 font-semibold">
                  <td className="px-4 py-2.5 text-slate-800 sm:px-5">Keuntungan kotor sparepart</td>
                  <td className="px-4 py-2.5 text-slate-500">Penjualan − Modal + Material paket</td>
                  <td className="px-4 py-2.5 text-right font-mono text-slate-900 sm:px-5">{formatRp(distribution.sparepartGrossProfit)}</td>
                </tr>
                <tr className="bg-amber-50/40">
                  <td className="px-4 py-2.5 font-semibold text-amber-800 sm:px-5">Pengeluaran Jurnal Toko</td>
                  <td className="px-4 py-2.5 text-amber-700">{distribution.storeExpenses.length} transaksi pengeluaran manual</td>
                  <td className="px-4 py-2.5 text-right font-mono font-semibold text-amber-700 sm:px-5">
                    {distribution.totalStoreExpenses > 0 ? `- ${formatRp(distribution.totalStoreExpenses)}` : formatRp(0)}
                  </td>
                </tr>
              </tbody>
              <tfoot className={`border-t-2 border-slate-200 font-bold ${isSparepartDeficit ? 'bg-red-50/60' : 'bg-emerald-50/60'}`}>
                <tr>
                  <td className={`px-4 py-3 sm:px-5 ${isSparepartDeficit ? 'text-red-900' : 'text-emerald-900'}`} colSpan={2}>
                    Keuntungan bersih sparepart · {selectedMonth}
                  </td>
                  <td className={`px-4 py-3 text-right font-mono sm:px-5 ${isSparepartDeficit ? 'text-red-700' : 'text-emerald-800'}`}>
                    {distribution.netSparepartProfit < 0
                      ? `- ${formatRp(Math.abs(distribution.netSparepartProfit))}`
                      : formatRp(distribution.netSparepartProfit)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        <section className="overflow-hidden rounded border border-slate-200 bg-white" aria-labelledby="store-expense-deduction-heading">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
            <div>
              <h2 id="store-expense-deduction-heading" className="text-sm font-bold text-slate-900">Pengeluaran pengurang sparepart · {selectedMonth}</h2>
              <p className="mt-0.5 text-xs text-slate-500">Daftar pengeluaran manual dari Jurnal Toko yang otomatis mengurangi keuntungan sparepart.</p>
            </div>
            <span className="rounded border border-amber-200 bg-amber-50 px-2.5 py-1 font-mono text-xs font-bold text-amber-700">
              {distribution.totalStoreExpenses > 0 ? `- ${formatRp(distribution.totalStoreExpenses)}` : formatRp(0)}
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
                {distribution.storeExpenses.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-xs text-slate-500">
                      Belum ada pengeluaran manual di Jurnal Toko pada bulan ini.
                    </td>
                  </tr>
                ) : (
                  distribution.storeExpenses.map(entry => (
                    <tr key={entry.id} className="hover:bg-slate-50/70">
                      <td className="whitespace-nowrap px-4 py-2.5 font-medium text-slate-700 sm:px-5">{formatShortDate(entry.tanggal)}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-800">{entry.keterangan}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-slate-500">
                        {entry.sumberDana === 'kas_tangan' ? 'Kas di Tangan' : 'Bank'}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono font-bold text-red-600 sm:px-5">
                        - {formatRp(entry.kredit || entry.debet || 0)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="overflow-hidden rounded border border-slate-200 bg-white" aria-labelledby="bank-allocation-heading">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-4 py-3 sm:px-5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Landmark size={16} className="shrink-0 text-red-600" />
                <h2 id="bank-allocation-heading" className="text-sm font-bold text-slate-900">
                  Pembagian rekening bank · {bankSummary.periodTitle}
                </h2>
                {bankSummary.isMulti && (
                  <span className="rounded border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-bold text-red-700">
                    Gabungan {bankSummary.perMonth.length} bulan
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                Ringkasan transfer: keuntungan bersih sparepart masuk ke BANK NOBU FAHAR, sedangkan jasa dibagi 60% ke BANK NOBU AJI/BCA dan 40% ke BANK SEABANK (dikurangi pengeluaran khusus masing-masing pos bila ada).
              </p>
            </div>
            <button
              type="button"
              onClick={handleToggleCombineBank}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded border px-3 py-2 text-xs font-bold transition ${
                isCombineBank
                  ? 'border-slate-800 bg-slate-800 text-white hover:bg-slate-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-red-200 hover:bg-red-50 hover:text-red-700'
              }`}
            >
              {isCombineBank ? (
                <>
                  <RotateCcw size={13} /> Kembali 1 Bulan
                </>
              ) : (
                <>
                  <CalendarRange size={13} /> Gabung Bulan
                </>
              )}
            </button>
          </div>

          {isCombineBank && (
            <div className="space-y-3 border-b border-slate-100 bg-slate-50/70 px-4 py-3.5 sm:px-5">
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div className="space-y-1.5">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                    Gabung rentang bulan (urutan bebas, bisa lintas tahun)
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex min-h-9 flex-1 min-w-[140px] items-center gap-1.5 rounded border border-slate-200 bg-white px-2.5">
                      <span className="shrink-0 text-[10px] font-bold uppercase text-slate-400">Dari</span>
                      <input
                        type="month"
                        aria-label="Dari bulan"
                        value={rangeFrom}
                        onChange={e => handleRangeChange(e.target.value, rangeTo)}
                        className="w-full min-w-0 bg-transparent text-xs font-bold text-slate-700 outline-none"
                      />
                    </label>
                    <span className="text-xs font-bold text-slate-400">↔</span>
                    <label className="flex min-h-9 flex-1 min-w-[140px] items-center gap-1.5 rounded border border-slate-200 bg-white px-2.5">
                      <span className="shrink-0 text-[10px] font-bold uppercase text-slate-400">Ke</span>
                      <input
                        type="month"
                        aria-label="Sampai bulan"
                        value={rangeTo}
                        onChange={e => handleRangeChange(rangeFrom, e.target.value)}
                        className="w-full min-w-0 bg-transparent text-xs font-bold text-slate-700 outline-none"
                      />
                    </label>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-slate-500">
                    Atau tambah bulan tertentu
                  </p>
                  <div className="flex items-center gap-2">
                    <label className="flex min-h-9 flex-1 min-w-0 items-center gap-1.5 rounded border border-slate-200 bg-white px-2.5">
                      <CalendarDays size={13} className="shrink-0 text-red-600" />
                      <input
                        type="month"
                        aria-label="Tambah bulan lain"
                        value={extraMonthInput}
                        onChange={e => setExtraMonthInput(e.target.value)}
                        className="w-full min-w-0 bg-transparent text-xs font-bold text-slate-700 outline-none"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={handleAddExtraMonth}
                      className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded bg-red-600 px-3 text-xs font-bold text-white transition hover:bg-red-700"
                    >
                      <Plus size={13} /> Tambah
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                  Periode digabung ({sortedCombinedMonths.length}):
                </span>
                {sortedCombinedMonths.map(monthKey => (
                  <span
                    key={monthKey}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-bold text-slate-700"
                  >
                    {formatMonthLabel(monthKey)}
                    {sortedCombinedMonths.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveCombinedMonth(monthKey)}
                        aria-label={`Hapus ${formatMonthLabel(monthKey)}`}
                        className="rounded p-0.5 text-slate-400 transition hover:bg-red-50 hover:text-red-600"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </span>
                ))}
              </div>
              <p className="text-[11px] text-slate-500">
                Contoh: pilih <strong>Desember 2026</strong> dan <strong>Januari 2027</strong> (atau sebaliknya). Nominal tiap bulan dihitung sesuai aturan masing-masing bulan lalu dijumlahkan ke total transfer.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3 sm:p-5">
            <article className="rounded border border-amber-200 bg-amber-50/40 p-4">
              <p className="text-[11px] font-bold uppercase tracking-wide text-amber-800">BANK NOBU FAHAR</p>
              <p className="mt-2 break-words font-mono text-xl font-extrabold tabular-nums text-amber-900">
                {formatRp(bankSummary.bankNobuFahar)}
              </p>
              <p className="mt-1 text-[11px] text-slate-600">
                {bankSummary.isMulti
                  ? bankSummary.perMonth.length <= 3
                    ? bankSummary.perMonth.map(p => `${formatMonthLabel(p.monthKey, true)}: ${formatRp(p.bankNobuFahar)}`).join(' + ')
                    : `Total bersih sparepart ${bankSummary.perMonth.length} bulan`
                  : 'Total bersih keuntungan sparepart'}
              </p>
            </article>
            <article className="rounded border border-emerald-200 bg-emerald-50/40 p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wide text-emerald-800">BANK NOBU AJI/BCA</p>
                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">60%</span>
              </div>
              <p className="mt-2 break-words font-mono text-xl font-extrabold tabular-nums text-emerald-800">
                {formatRp(bankSummary.bankNobuAji)}
              </p>
              <p className="mt-1 text-[11px] text-slate-600">
                {bankSummary.isMulti
                  ? bankSummary.perMonth.length <= 3
                    ? bankSummary.perMonth.map(p => `${formatMonthLabel(p.monthKey, true)}: ${formatRp(p.bankNobuAji)}`).join(' + ')
                    : `Total bagian karyawan ${bankSummary.perMonth.length} bulan`
                  : bankSummary.expenseNobuAji > 0
                    ? `${formatRp(bankSummary.employeePoolBeforeSpecific)} − khusus ${formatRp(bankSummary.expenseNobuAji)}`
                    : '60% dari dasar bagi jasa'}
              </p>
            </article>
            <article className="rounded border border-red-200 bg-red-50/40 p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[11px] font-bold uppercase tracking-wide text-red-700">BANK SEABANK</p>
                <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-700">40%</span>
              </div>
              <p className="mt-2 break-words font-mono text-xl font-extrabold tabular-nums text-red-700">
                {formatRp(bankSummary.bankSeabank)}
              </p>
              <p className="mt-1 text-[11px] text-slate-600">
                {bankSummary.isMulti
                  ? bankSummary.perMonth.length <= 3
                    ? bankSummary.perMonth.map(p => `${formatMonthLabel(p.monthKey, true)}: ${formatRp(p.bankSeabank)}`).join(' + ')
                    : `Total operasional ${bankSummary.perMonth.length} bulan`
                  : bankSummary.expenseSeabank > 0
                    ? `${formatRp(bankSummary.operationalBeforeSpecific)} − khusus ${formatRp(bankSummary.expenseSeabank)}`
                    : '40% dari dasar bagi jasa'}
              </p>
            </article>
          </div>

          <div className="overflow-x-auto border-t border-slate-100">
            <table className="crm-records w-full min-w-[540px] text-left text-xs">
              <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 sm:px-5">Rekening tujuan</th>
                  <th className="px-4 py-2.5">Sumber alokasi</th>
                  <th className="px-4 py-2.5 text-right">Porsi</th>
                  <th className="px-4 py-2.5 text-right sm:px-5">
                    {bankSummary.isMulti ? 'Total transfer gabungan' : 'Jumlah transfer'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="px-4 py-3 font-bold text-slate-900 sm:px-5">BANK NOBU FAHAR</td>
                  <td className="px-4 py-3 text-slate-500">
                    {bankSummary.isMulti
                      ? `Total bersih keuntungan sparepart (${bankSummary.perMonth.length} bulan)`
                      : 'Total bersih keuntungan sparepart'}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold text-slate-700">100% sparepart</td>
                  <td className="px-4 py-3 text-right font-mono font-bold text-amber-800 sm:px-5">{formatRp(bankSummary.bankNobuFahar)}</td>
                </tr>
                <tr>
                  <td className="px-4 py-3 font-bold text-slate-900 sm:px-5">BANK NOBU AJI/BCA</td>
                  <td className="px-4 py-3 text-slate-500">
                    {bankSummary.expenseNobuAji > 0
                      ? `Bagian karyawan (60%) − pengeluaran khusus Nobu Aji (${formatRp(bankSummary.expenseNobuAji)})`
                      : bankSummary.isMulti
                        ? `Dasar bagi jasa karyawan (${bankSummary.perMonth.length} bulan)`
                        : 'Dasar bagi jasa (setara bagian karyawan)'}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold text-slate-700">60% jasa</td>
                  <td className="px-4 py-3 text-right font-mono font-bold text-emerald-700 sm:px-5">{formatRp(bankSummary.bankNobuAji)}</td>
                </tr>
                <tr>
                  <td className="px-4 py-3 font-bold text-slate-900 sm:px-5">BANK SEABANK</td>
                  <td className="px-4 py-3 text-slate-500">
                    {bankSummary.expenseSeabank > 0
                      ? `Operasional (40%) − pengeluaran khusus Seabank (${formatRp(bankSummary.expenseSeabank)})`
                      : bankSummary.isMulti
                        ? `Dasar bagi jasa operasional (${bankSummary.perMonth.length} bulan)`
                        : 'Dasar bagi jasa (setara operasional)'}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold text-slate-700">40% jasa</td>
                  <td className="px-4 py-3 text-right font-mono font-bold text-red-700 sm:px-5">{formatRp(bankSummary.bankSeabank)}</td>
                </tr>
              </tbody>
              <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                <tr>
                  <td className="px-4 py-3 text-slate-900 sm:px-5" colSpan={3}>
                    {bankSummary.isMulti
                      ? `Total alokasi transfer 3 bank (${bankSummary.perMonth.length} bulan gabungan)`
                      : 'Total alokasi transfer 3 bank'}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-slate-900 sm:px-5">{formatRp(bankSummary.totalBankTransfer)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {bankSummary.isMulti && (
            <div className="border-t border-slate-200">
              <div className="bg-slate-50/70 px-4 py-2.5 sm:px-5">
                <h3 className="text-xs font-bold text-slate-800">Rincian gabungan per bulan</h3>
                <p className="text-[11px] text-slate-500">
                  Masing-masing bulan dihitung terpisah terlebih dahulu, lalu dijumlahkan ke total gabungan di atas.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="crm-records w-full min-w-[600px] text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 sm:px-5">Periode</th>
                      <th className="px-4 py-2.5 text-right">BANK NOBU FAHAR</th>
                      <th className="px-4 py-2.5 text-right">BANK NOBU AJI/BCA (60%)</th>
                      <th className="px-4 py-2.5 text-right">BANK SEABANK (40%)</th>
                      <th className="px-4 py-2.5 text-right sm:px-5">Total Bulan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bankSummary.perMonth.map(item => (
                      <tr key={item.monthKey} className="hover:bg-slate-50/70">
                        <td className="whitespace-nowrap px-4 py-2.5 font-semibold text-slate-800 sm:px-5">
                          {formatMonthLabel(item.monthKey)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono font-semibold text-amber-800">
                          {formatRp(item.bankNobuFahar)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono font-semibold text-emerald-700">
                          {formatRp(item.bankNobuAji)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono font-semibold text-red-700">
                          {formatRp(item.bankSeabank)}
                        </td>
                        <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono font-bold text-slate-900 sm:px-5">
                          {formatRp(item.totalBankTransfer)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                    <tr>
                      <td className="px-4 py-2.5 text-slate-900 sm:px-5">
                        Total ({bankSummary.perMonth.length} bulan)
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-amber-900">
                        {formatRp(bankSummary.bankNobuFahar)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-emerald-800">
                        {formatRp(bankSummary.bankNobuAji)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-red-700">
                        {formatRp(bankSummary.bankSeabank)}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right font-mono text-slate-900 sm:px-5">
                        {formatRp(bankSummary.totalBankTransfer)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}
        </section>

        <p className="text-[11px] leading-relaxed text-slate-500">
          Rumus Jasa: Dasar Bagi Jasa = Total Jasa Kotor − Pengeluaran Umum/Rata (transaksi yang tidak memilih pos khusus). Selanjutnya dibagi 40% untuk operasional (BANK SEABANK) dan 60% untuk bagian karyawan (BANK NOBU AJI/BCA).
          Pengeluaran yang dipilih khusus <strong>Operasional 40% (Seabank)</strong> hanya mengurangi jatah Seabank, dan pengeluaran khusus <strong>Karyawan 60% (Nobu Aji)</strong> hanya mengurangi jatah Nobu Aji.
          Dari bagian karyawan bersih, Fahar menerima 40%, Aji 40%, dan Apri 20% (sisa pembulatan dialokasikan ke Apri).
          Rumus Sparepart: Keuntungan Bersih Sparepart = (Penjualan Sparepart − Modal HPP + Material Paket) − Pengeluaran Jurnal Toko, seluruhnya dialokasikan ke BANK NOBU FAHAR.
          Fitur <strong>Gabung Bulan</strong> pada bagian rekening bank menjumlahkan hasil bersih masing-masing bulan yang dipilih (mendukung lintas tahun dan urutan bulan bebas).
        </p>
      </div>
    </div>
  );
}
