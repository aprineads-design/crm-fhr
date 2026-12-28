export async function registerServiceWorker() {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
  } catch (error) {
    console.error('[FHRCAR Service] Pendaftaran service worker gagal', error);
  }
}
