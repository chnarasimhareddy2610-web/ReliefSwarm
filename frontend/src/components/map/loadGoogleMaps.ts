/**
 * Loads the Google Maps JavaScript API once, using the recommended async
 * bootstrap. Rejects if the key is refused (gm_authFailure) or the script
 * cannot load, so the caller can fall back to the keyless basemap.
 */
let pending: Promise<void> | null = null;

declare global {
  interface Window {
    gm_authFailure?: () => void;
    __reliefswarmMapsReady?: () => void;
  }
}

export function loadGoogleMaps(apiKey: string): Promise<void> {
  if (pending) return pending;
  pending = new Promise<void>((resolve, reject) => {
    // The typings declare `google` as always present; at runtime it only exists once the script has loaded.
    if (typeof window.google?.maps?.importLibrary === 'function') return resolve();
    window.gm_authFailure = () => reject(new Error('Google Maps rejected the browser key.'));
    window.__reliefswarmMapsReady = () => resolve();
    const params = new URLSearchParams({ key: apiKey, v: 'weekly', loading: 'async', callback: '__reliefswarmMapsReady' });
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`;
    script.async = true;
    script.onerror = () => reject(new Error('Google Maps script failed to load.'));
    document.head.append(script);
  }).catch((error: unknown) => {
    pending = null;
    throw error;
  });
  return pending;
}
