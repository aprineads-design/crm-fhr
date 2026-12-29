export function buildServiceBookWaUrl(name: string, phone: string, spkNumber?: string) {
  const digits = (phone || '').replace(/\D/g, '');
  const localPhone = digits.startsWith('62') ? '0' + digits.slice(2) : digits;
  const waPhone = digits.startsWith('0') ? '62' + digits.slice(1) : digits;
  const pin = localPhone.slice(-4);
  const base = import.meta.env.VITE_WEBSITE_URL || window.location.origin;
  const url = new URL('/buku-servis', base);
  if (localPhone) url.searchParams.set('phone', localPhone);
  if (spkNumber) url.searchParams.set('spk', spkNumber);

  const message = [
    `Halo Bpk/Ibu *${(name || '').trim()}*,`,
    '',
    'Terima kasih telah menjadi pelanggan setia *FHRCAR Auto Services*.',
    '',
    'Buku Servis Digital, riwayat pengerjaan, kartu garansi resmi (1 Bulan), dan rekomendasi jadwal servis berkala kendaraan Anda dapat diakses melalui link berikut:',
    '',
    `🔗 *Link Buku Servis:* ${url.toString()}`,
    `🔑 *Kode PIN Akses:* ${pin} (4 digit terakhir no. HP Anda)`,
    '',
    'Simpan link ini untuk memantau kondisi dan riwayat servis mobil Anda kapan saja.',
    'Salam hangat,',
    '*FHRCAR Auto Services*',
  ].join('\n');

  return `https://wa.me/${waPhone}?text=${encodeURIComponent(message)}`;
}
