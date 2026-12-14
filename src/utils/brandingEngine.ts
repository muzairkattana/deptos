/**
 * Auto-Adaptive Logo-to-Theme Color Extraction & Dynamic App Icon / PWA Manifest Engine.
 * Keeps the crisp light theme foundation (#F8FAFC / #FFFFFF / dark slate text) while
 * deriving WCAG-accessible brand accent tokens directly from any organization's logo.
 */

import { saveOrShareDataUrl } from './mobileFileShare';

export interface BrandPalette {
  primary: string;
  hover: string;
  softBg: string;
  border: string;
  textOnSoft: string;
  rgbTuple: string;
}

export function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex(r: number, g: number, b: number): string {
  return `#${clampByte(r).toString(16).padStart(2, '0')}${clampByte(g)
    .toString(16)
    .padStart(2, '0')}${clampByte(b).toString(16).padStart(2, '0')}`.toUpperCase();
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = (hex || '').replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (full.length !== 6) return [37, 99, 235];
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return [37, 99, 235];
  return [r, g, b];
}

export function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrastRatio(rgb1: [number, number, number], rgb2: [number, number, number]): number {
  const l1 = relativeLuminance(rgb1[0], rgb1[1], rgb1[2]);
  const l2 = relativeLuminance(rgb2[0], rgb2[1], rgb2[2]);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }
  return [h * 360, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360 / 360;
  if (s === 0) {
    const v = clampByte(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    clampByte(hue2rgb(p, q, hn + 1 / 3) * 255),
    clampByte(hue2rgb(p, q, hn) * 255),
    clampByte(hue2rgb(p, q, hn - 1 / 3) * 255),
  ];
}

/**
 * Ensures the extracted or user-picked brand color maintains WCAG AA readability
 * against white text on buttons (target contrast >= 4.5:1)
 * without losing its distinctive hue.
 */
export function ensureAccessibleBrandColor(hex: string): string {
  let [r, g, b] = hexToRgb(hex);
  let [h, s, l] = rgbToHsl(r, g, b);

  // Avoid washed-out grays if very desaturated
  if (s < 0.16) s = 0.24;
  // Clamp extreme lightness so white text remains crisp and light-theme surfaces harmonize
  if (l > 0.48) l = 0.44;
  if (l < 0.22) l = 0.28;

  [r, g, b] = hslToRgb(h, s, l);
  let tries = 0;
  while (contrastRatio([r, g, b], [255, 255, 255]) < 4.5 && l > 0.14 && tries < 22) {
    l -= 0.02;
    [r, g, b] = hslToRgb(h, s, l);
    tries += 1;
  }
  return rgbToHex(r, g, b);
}

/**
 * Derives full light-theme brand palette tokens from a primary accent hex.
 */
export function deriveBrandPalette(inputHex: string): BrandPalette {
  const primary = ensureAccessibleBrandColor(inputHex || '#2563EB');
  const [r, g, b] = hexToRgb(primary);
  const [h, s, l] = rgbToHsl(r, g, b);

  const hoverRgb = hslToRgb(h, Math.min(1, s * 1.04), Math.max(0.15, l - 0.07));
  const softRgb = hslToRgb(h, Math.min(0.68, Math.max(0.28, s * 0.62)), 0.95);
  const borderRgb = hslToRgb(h, Math.min(0.65, Math.max(0.26, s * 0.58)), 0.82);

  let textLight = Math.min(0.32, Math.max(0.18, l - 0.12));
  let textOnSoftRgb = hslToRgb(h, Math.min(0.85, s), textLight);
  let tries = 0;
  while (contrastRatio(textOnSoftRgb, softRgb) < 4.5 && textLight > 0.12 && tries < 14) {
    textLight -= 0.02;
    textOnSoftRgb = hslToRgb(h, Math.min(0.85, s), textLight);
    tries += 1;
  }

  return {
    primary,
    hover: rgbToHex(...hoverRgb),
    softBg: rgbToHex(...softRgb),
    border: rgbToHex(...borderRgb),
    textOnSoft: rgbToHex(...textOnSoftRgb),
    rgbTuple: `${r}, ${g}, ${b}`,
  };
}

/**
 * Pure pixel analyzer: inspects RGBA image buffer, ignores transparent, near-white,
 * and near-black pixels, weights vibrant chromatic pixels, and returns the dominant hex color.
 */
export function extractDominantColorFromPixels(
  rgbaData: Uint8ClampedArray | number[],
  fallbackHex = '#2563EB'
): string {
  const buckets = new Map<
    string,
    { weight: number; rSum: number; gSum: number; bSum: number; count: number }
  >();

  for (let i = 0; i < rgbaData.length; i += 4) {
    const r = rgbaData[i];
    const g = rgbaData[i + 1];
    const b = rgbaData[i + 2];
    const a = rgbaData[i + 3];

    // Skip transparent or semi-transparent pixels
    if (a < 128) continue;

    // Skip pure/near-white background pixels
    if (r > 236 && g > 236 && b > 236) continue;

    // Skip pure/near-black outline pixels
    if (r < 24 && g < 24 && b < 24) continue;

    const [, sat, light] = rgbToHsl(r, g, b);
    // Ignore washed-out grays & extreme highlights/shadows
    if (sat < 0.14 || light < 0.08 || light > 0.92) continue;

    // Quantize into 24-step buckets so similar brand tones cluster cleanly
    const qr = Math.floor(r / 24);
    const qg = Math.floor(g / 24);
    const qb = Math.floor(b / 24);
    const key = `${qr}-${qg}-${qb}`;

    // Favor saturated mid-tone pixels over dull borders
    const weight = 1 + sat * 2.5 * (1 - Math.abs(light - 0.45));
    const existing = buckets.get(key);
    if (existing) {
      existing.weight += weight;
      existing.rSum += r * weight;
      existing.gSum += g * weight;
      existing.bSum += b * weight;
      existing.count += 1;
    } else {
      buckets.set(key, {
        weight,
        rSum: r * weight,
        gSum: g * weight,
        bSum: b * weight,
        count: 1,
      });
    }
  }

  let best: { weight: number; rSum: number; gSum: number; bSum: number } | null = null;
  for (const bucket of buckets.values()) {
    if (!best || bucket.weight > best.weight) {
      best = bucket;
    }
  }

  if (!best || best.weight <= 0) {
    return ensureAccessibleBrandColor(fallbackHex);
  }

  const avgR = best.rSum / best.weight;
  const avgG = best.gSum / best.weight;
  const avgB = best.bSum / best.weight;
  return ensureAccessibleBrandColor(rgbToHex(avgR, avgG, avgB));
}

/**
 * Loads an image URL or data URL onto an offscreen HTML5 canvas and extracts its dominant brand color.
 */
export function extractLogoBrandColor(imageSrc: string, fallbackHex = '#2563EB'): Promise<string> {
  return new Promise((resolve) => {
    if (!imageSrc || typeof document === 'undefined') {
      resolve(ensureAccessibleBrandColor(fallbackHex));
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 96;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(ensureAccessibleBrandColor(fallbackHex));
          return;
        }
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        resolve(extractDominantColorFromPixels(data, fallbackHex));
      } catch {
        resolve(ensureAccessibleBrandColor(fallbackHex));
      }
    };
    img.onerror = () => resolve(ensureAccessibleBrandColor(fallbackHex));
    img.src = imageSrc;
  });
}

/**
 * Applies the derived palette across CSS custom properties on document.documentElement.
 */
export function applyDynamicBrandTheme(primaryHex: string): BrandPalette {
  const palette = deriveBrandPalette(primaryHex);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.style.setProperty('--brand-primary', palette.primary);
    root.style.setProperty('--brand-primary-hover', palette.hover);
    root.style.setProperty('--brand-soft-bg', palette.softBg);
    root.style.setProperty('--brand-border', palette.border);
    root.style.setProperty('--brand-text-on-soft', palette.textOnSoft);
    root.style.setProperty('--brand-primary-rgb', palette.rgbTuple);
    // Sync legacy variable names for seamless compatibility
    root.style.setProperty('--dept-accent', palette.primary);
    root.style.setProperty('--dept-accent-hover', palette.hover);
    root.style.setProperty('--dept-accent-soft', palette.softBg);

    const themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.content = palette.primary;
    }
  }
  return palette;
}

let activeManifestBlobUrl: string | null = null;

const SHORT_NAME_STOPWORDS = new Set([
  'of',
  'and',
  'for',
  'the',
  'in',
  'at',
  'to',
  'on',
  'by',
  '&',
  '-',
]);

/**
 * Automatically derives a crisp, mobile-home-screen-friendly short name (<= 12 chars)
 * from any University / Organization name.
 * Examples:
 * - "University of Engineering and Technology Mardan" -> "UETM"
 * - "UETM" -> "UETM"
 * - "National University of Sciences and Technology" -> "NUST"
 * - "Horizon Institute of Technology" -> "HIT"
 */
export const SYSTEM_BRAND_NAME = 'UETMEvents';

/**
 * Automatically upgrades legacy "DeptOS" / "CampusOS" saved workspace short names
 * to the official "UETMEvents" brand while preserving any custom institution short name.
 */
export function normalizeLegacyBrandShortName(shortName?: string): string {
  const clean = (shortName || '').trim();
  if (!clean) return '';
  if (/^(deptos|campusos)$/i.test(clean)) {
    return SYSTEM_BRAND_NAME;
  }
  return clean;
}

export function computeUniversityShortName(
  universityName: string,
  customShortName?: string
): string {
  const custom = normalizeLegacyBrandShortName(customShortName);
  if (custom) {
    return custom.slice(0, 12);
  }
  const clean = (universityName || '').trim();
  if (!clean) return SYSTEM_BRAND_NAME;

  // If already a concise abbreviation or single short word (e.g. "UETM", "NUST", "MIT")
  if (!/\s/.test(clean) && clean.length <= 12) {
    return clean;
  }

  const words = clean
    .replace(/[(),.&/-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  const significant = words.filter((w) => !SHORT_NAME_STOPWORDS.has(w.toLowerCase()));
  const pool = significant.length > 0 ? significant : words;

  if (pool.length === 1) {
    return pool[0].slice(0, 12);
  }

  const acronym = pool
    .map((w) => {
      // Preserve existing all-caps acronyms like "UET" inside "UET Mardan" -> "UETM"
      if (w.length <= 4 && w === w.toUpperCase() && /^[A-Z0-9]+$/.test(w)) {
        return w;
      }
      return w.charAt(0).toUpperCase();
    })
    .join('')
    .replace(/[^A-Z0-9]/gi, '')
    .slice(0, 12);

  return acronym || clean.slice(0, 12);
}

function renderCircularIconDataUrl(
  img: HTMLImageElement,
  size: number,
  padRatio: number = 0
): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Transparent background clipped to a crisp circle — never draws a white square box
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
  ctx.closePath();
  ctx.clip();

  const pad = Math.round(size * padRatio);
  const maxDim = size - pad * 2;
  const nw = img.naturalWidth || maxDim;
  const nh = img.naturalHeight || maxDim;
  const scale = Math.min(maxDim / nw, maxDim / nh);
  const drawW = nw * scale;
  const drawH = nh * scale;
  const dx = (size - drawW) / 2;
  const dy = (size - drawH) / 2;
  ctx.drawImage(img, dx, dy, drawW, drawH);
  ctx.restore();

  return canvas.toDataURL('image/png');
}

function renderSquareIconDataUrl(
  img: HTMLImageElement,
  size: number,
  padRatio: number
): string {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Solid white bleed strictly for maskable / iOS home-screen icons where OS masks the shape
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, size, size);

  const pad = Math.round(size * padRatio);
  const maxDim = size - pad * 2;
  const nw = img.naturalWidth || maxDim;
  const nh = img.naturalHeight || maxDim;
  const scale = Math.min(maxDim / nw, maxDim / nh);
  const drawW = nw * scale;
  const drawH = nh * scale;
  const dx = (size - drawW) / 2;
  const dy = (size - drawH) / 2;
  ctx.drawImage(img, dx, dy, drawW, drawH);

  return canvas.toDataURL('image/png');
}

/**
 * Regenerates crisp circular transparent website favicons and PWA app icons from the
 * University Logo and dynamically updates:
 * - <link id="dynamic-favicon"> & <link id="dynamic-shortcut-icon"> (rounded transparent circle)
 * - <link id="dynamic-apple-icon">
 * - <meta id="dynamic-apple-title" name="apple-mobile-web-app-title">
 * - <meta name="theme-color">
 * - <link id="dynamic-manifest" rel="manifest"> (Blob manifest with University Short Name)
 * - document.title
 */
export function updateDynamicAppIconAndManifest(
  universityLogoSrc: string,
  orgName: string,
  deptName: string,
  themeColor: string,
  customShortName?: string
): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined') {
      resolve(null);
      return;
    }

    const appShortName = computeUniversityShortName(orgName, customShortName);
    const fullAppName = orgName
      ? `${appShortName} — ${orgName}`
      : `${appShortName} — ${deptName || 'Workspace'}`;

    document.title = deptName ? `${appShortName} — ${deptName}` : fullAppName;

    const appleTitleMeta = document.querySelector<HTMLMetaElement>(
      'meta[name="apple-mobile-web-app-title"]'
    );
    if (appleTitleMeta) {
      appleTitleMeta.content = appShortName;
    }

    const effectiveLogoSrc = universityLogoSrc || '/assets/aistudio/small_logo_3a03b7a5.png';

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const circularFavicon64 = renderCircularIconDataUrl(img, 64, 0);
        const circularIcon192 = renderCircularIconDataUrl(img, 192, 0);
        const circularIcon512 = renderCircularIconDataUrl(img, 512, 0);
        const iconMaskable512 = renderSquareIconDataUrl(img, 512, 0.16);
        const apple180 = renderCircularIconDataUrl(img, 180, 0.02);

        if (!circularIcon512) {
          resolve(null);
          return;
        }

        // Update Favicon (rounded transparent circle, never square white box)
        let favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
        if (!favicon) {
          favicon = document.createElement('link');
          favicon.rel = 'icon';
          document.head.appendChild(favicon);
        }
        favicon.type = 'image/png';
        favicon.href = circularFavicon64 || circularIcon192;

        const shortcutIcon = document.querySelector<HTMLLinkElement>('link[rel="shortcut icon"]');
        if (shortcutIcon) {
          shortcutIcon.type = 'image/png';
          shortcutIcon.href = circularFavicon64 || circularIcon192;
        }

        // Update Apple Touch Icon
        let appleIcon = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
        if (!appleIcon) {
          appleIcon = document.createElement('link');
          appleIcon.rel = 'apple-touch-icon';
          document.head.appendChild(appleIcon);
        }
        appleIcon.href = apple180 || circularIcon192;

        // Update Dynamic Blob PWA Manifest with University Short Name & Circular University Logo Icons
        const manifest = {
          id: '/',
          name: fullAppName,
          short_name: appShortName,
          description: `${orgName || appShortName} — ${deptName || 'Management Suite'}`,
          start_url: window.location.origin + '/',
          scope: window.location.origin + '/',
          display: 'standalone',
          orientation: 'portrait',
          background_color: '#F8FAFC',
          theme_color: themeColor || '#1B3B8C',
          icons: [
            {
              src: circularIcon192,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: circularIcon512,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: iconMaskable512,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        };

        if (activeManifestBlobUrl) {
          URL.revokeObjectURL(activeManifestBlobUrl);
        }
        const blob = new Blob([JSON.stringify(manifest)], { type: 'application/manifest+json' });
        activeManifestBlobUrl = URL.createObjectURL(blob);

        let manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
        if (!manifestLink) {
          manifestLink = document.createElement('link');
          manifestLink.rel = 'manifest';
          document.head.appendChild(manifestLink);
        }
        manifestLink.href = activeManifestBlobUrl;

        resolve(circularIcon512);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = effectiveLogoSrc;
  });
}

/**
 * Triggers a clean download of the organization's saved logo back to the user's phone/device storage.
 */
export async function downloadLogoToDeviceStorage(
  logoSrc: string,
  orgName: string
): Promise<string> {
  const safeName = (orgName || 'organization')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);

  let dataUrl = logoSrc;
  if (!logoSrc.startsWith('data:')) {
    const res = await fetch(logoSrc);
    const blob = await res.blob();
    dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  const ext = dataUrl.includes('image/svg')
    ? 'svg'
    : dataUrl.includes('image/webp')
      ? 'webp'
      : dataUrl.includes('image/jpeg')
        ? 'jpg'
        : 'png';

  const fileName = `${safeName || 'org'}_logo.${ext}`;
  await saveOrShareDataUrl(dataUrl, fileName, `${orgName || 'Organization'} Logo`);
  return fileName;
}
