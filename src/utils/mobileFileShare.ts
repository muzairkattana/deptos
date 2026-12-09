/**
 * Mobile-safe File Save / Native Share & Image Compression utilities.
 *
 * Fixes two critical mobile PWA issues:
 * 1. Programmatic <a download> on blob URLs can silently fail or trap standalone
 *    iOS/Android PWA users on a blank preview screen; Web Share API (files) opens
 *    the native phone Share/Save sheet cleanly when available on touch devices.
 * 2. Smartphone camera photos (8–15MB) uploaded as stamps, signatures, or certificate
 *    templates can crash mobile browser canvas memory and bloat IndexedDB unless
 *    resized/compressed first.
 */

export function isMobileTouchEnvironment(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const coarsePointer =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const mobileUa = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
  return coarsePointer || mobileUa;
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, base64 = ''] = dataUrl.split(',');
  const mimeMatch = header.match(/data:([^;]+);/);
  const mimeType = mimeMatch?.[1] || 'application/octet-stream';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

/**
 * Triggers a direct browser file download (<a download>) without invoking the OS Web Share sheet.
 * Safe for programmatic/automated downloads where two simultaneous navigator.share() calls would throw.
 */
export function downloadBlobDirectly(blob: Blob, fileName: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadDataUrlDirectly(dataUrl: string, fileName: string): void {
  downloadBlobDirectly(dataUrlToBlob(dataUrl), fileName);
}

/**
 * Saves or shares a Blob reliably across Android/iOS PWAs and desktop browsers.
 * Uses native Web Share API with File attachment on mobile devices when supported,
 * and falls back cleanly to standard browser file download.
 */
export async function saveOrShareBlob(
  blob: Blob,
  fileName: string,
  shareTitle?: string
): Promise<'shared' | 'downloaded'> {
  if (
    isMobileTouchEnvironment() &&
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof File !== 'undefined'
  ) {
    try {
      const file = new File([blob], fileName, { type: blob.type || 'application/octet-stream' });
      const canShareFiles =
        typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
      if (canShareFiles) {
        await navigator.share({
          files: [file],
          title: shareTitle || fileName,
        });
        return 'shared';
      }
    } catch (err) {
      // User dismissed share sheet — do not force duplicate download
      if (err instanceof Error && err.name === 'AbortError') {
        return 'shared';
      }
      // Otherwise fall through to standard download
    }
  }

  downloadBlobDirectly(blob, fileName);
  return 'downloaded';
}

export async function saveOrShareDataUrl(
  dataUrl: string,
  fileName: string,
  shareTitle?: string
): Promise<'shared' | 'downloaded'> {
  const blob = dataUrlToBlob(dataUrl);
  return saveOrShareBlob(blob, fileName, shareTitle);
}

/**
 * Resizes and compresses an uploaded image File into a lightweight data URL
 * so stamps, signatures, scanner images, and certificate templates stay fast
 * and never crash mobile memory.
 */
export function compressImageFileToDataUrl(
  file: File,
  options: { maxDim?: number; preserveAlpha?: boolean; quality?: number } = {}
): Promise<string> {
  const { maxDim = 1280, preserveAlpha = false, quality = 0.84 } = options;

  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please select a valid image file (PNG, JPG, or WEBP).'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.onload = () => {
      const rawUrl = String(reader.result || '');
      const img = new Image();
      img.onerror = () => resolve(rawUrl);
      img.onload = () => {
        try {
          const nw = img.naturalWidth || maxDim;
          const nh = img.naturalHeight || maxDim;
          const scale = Math.min(1, maxDim / Math.max(nw, nh));
          const targetW = Math.max(1, Math.round(nw * scale));
          const targetH = Math.max(1, Math.round(nh * scale));

          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(rawUrl);
            return;
          }

          const shouldUsePng = preserveAlpha || file.type === 'image/png';
          if (!shouldUsePng) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, targetW, targetH);
          }
          ctx.drawImage(img, 0, 0, targetW, targetH);

          const out = shouldUsePng
            ? canvas.toDataURL('image/png')
            : canvas.toDataURL('image/jpeg', quality);
          resolve(out);
        } catch {
          resolve(rawUrl);
        }
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}
