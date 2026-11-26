import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { DeptSettings } from '../types';
import {
  applyDynamicBrandTheme,
  computeUniversityShortName,
  deriveBrandPalette,
  downloadLogoToDeviceStorage,
  extractLogoBrandColor,
  updateDynamicAppIconAndManifest,
  type BrandPalette,
} from '../utils/brandingEngine';

interface BrandingContextValue {
  settings: DeptSettings;
  palette: BrandPalette;
  appShortName: string;
  universityLogoUrl: string;
  departmentLogoUrl: string;
  isExtractingColor: boolean;
  updateBranding: (patch: Partial<DeptSettings>) => void;
  uploadUniversityLogoAndSyncTheme: (file: File) => Promise<{ accentColor: string }>;
  uploadLogoAndSyncTheme: (file: File) => Promise<{ accentColor: string }>;
  downloadLogoToDevice: (kind?: 'university' | 'department') => Promise<string>;
}

const BrandingContext = createContext<BrandingContextValue | null>(null);

interface BrandingProviderProps {
  settings: DeptSettings;
  onUpdateSettings: (patch: Partial<DeptSettings>) => void;
  children: React.ReactNode;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected logo file.'));
    reader.readAsDataURL(file);
  });
}

export const BrandingProvider: React.FC<BrandingProviderProps> = ({
  settings,
  onUpdateSettings,
  children,
}) => {
  const [isExtractingColor, setIsExtractingColor] = useState(false);

  const appShortName = useMemo(
    () => computeUniversityShortName(settings.universityName, settings.universityShortName),
    [settings.universityName, settings.universityShortName]
  );

  const universityLogoUrl = settings.universityLogoDataUrl || settings.logoDataUrl;
  const departmentLogoUrl = settings.logoDataUrl || settings.universityLogoDataUrl;

  const effectivePrimaryHex = useMemo(() => {
    if (settings.autoMatchThemeToLogo && settings.extractedLogoColor) {
      return settings.extractedLogoColor;
    }
    return settings.accentColor || '#1B3B8C';
  }, [settings.autoMatchThemeToLogo, settings.extractedLogoColor, settings.accentColor]);

  const palette = useMemo(
    () => deriveBrandPalette(effectivePrimaryHex),
    [effectivePrimaryHex]
  );

  // Sync CSS variables & theme-color meta tag immediately whenever brand color changes
  useEffect(() => {
    applyDynamicBrandTheme(effectivePrimaryHex);
  }, [effectivePrimaryHex]);

  // Sync favicon, apple-touch-icon, apple-mobile-web-app-title, document.title, and dynamic Blob PWA manifest
  // using the University Logo & University Short Name (e.g., UETM)
  useEffect(() => {
    if (!universityLogoUrl) return;
    updateDynamicAppIconAndManifest(
      universityLogoUrl,
      settings.universityName,
      settings.departmentName,
      palette.primary,
      settings.universityShortName
    );
  }, [
    universityLogoUrl,
    settings.universityName,
    settings.universityShortName,
    settings.departmentName,
    palette.primary,
  ]);

  // Upload University / Main App Logo -> updates App Icon, Main Logo, & Auto-Adaptive Theme
  const uploadUniversityLogoAndSyncTheme = useCallback(
    async (file: File): Promise<{ accentColor: string }> => {
      const dataUrl = await readFileAsDataUrl(file);
      setIsExtractingColor(true);
      try {
        const extracted = await extractLogoBrandColor(dataUrl, settings.accentColor || '#1B3B8C');
        const nextAccent = settings.autoMatchThemeToLogo ? extracted : settings.accentColor;
        onUpdateSettings({
          universityLogoDataUrl: dataUrl,
          extractedLogoColor: extracted,
          accentColor: nextAccent,
        });
        return { accentColor: nextAccent };
      } finally {
        setIsExtractingColor(false);
      }
    },
    [onUpdateSettings, settings.accentColor, settings.autoMatchThemeToLogo]
  );

  // Upload Department / Unit Crest Logo -> updates department crest across headers, PDFs, certificates & optionally theme
  const uploadLogoAndSyncTheme = useCallback(
    async (file: File): Promise<{ accentColor: string }> => {
      const dataUrl = await readFileAsDataUrl(file);
      setIsExtractingColor(true);
      try {
        const extracted = await extractLogoBrandColor(dataUrl, settings.accentColor || '#1B3B8C');
        const nextAccent = settings.autoMatchThemeToLogo ? extracted : settings.accentColor;
        onUpdateSettings({
          logoDataUrl: dataUrl,
          extractedLogoColor: extracted,
          accentColor: nextAccent,
        });
        return { accentColor: nextAccent };
      } finally {
        setIsExtractingColor(false);
      }
    },
    [onUpdateSettings, settings.accentColor, settings.autoMatchThemeToLogo]
  );

  const downloadLogoToDevice = useCallback(
    async (kind: 'university' | 'department' = 'university'): Promise<string> => {
      const src = kind === 'department' ? departmentLogoUrl : universityLogoUrl;
      const baseName =
        kind === 'department'
          ? `${appShortName}_${settings.departmentName || 'department'}`
          : `${appShortName}_${settings.universityName || 'university'}`;
      return downloadLogoToDeviceStorage(src, baseName);
    },
    [appShortName, departmentLogoUrl, settings.departmentName, settings.universityName, universityLogoUrl]
  );

  const value = useMemo<BrandingContextValue>(
    () => ({
      settings,
      palette,
      appShortName,
      universityLogoUrl,
      departmentLogoUrl,
      isExtractingColor,
      updateBranding: onUpdateSettings,
      uploadUniversityLogoAndSyncTheme,
      uploadLogoAndSyncTheme,
      downloadLogoToDevice,
    }),
    [
      settings,
      palette,
      appShortName,
      universityLogoUrl,
      departmentLogoUrl,
      isExtractingColor,
      onUpdateSettings,
      uploadUniversityLogoAndSyncTheme,
      uploadLogoAndSyncTheme,
      downloadLogoToDevice,
    ]
  );

  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
};

export function useBranding(): BrandingContextValue {
  const ctx = useContext(BrandingContext);
  if (!ctx) {
    throw new Error('useBranding must be used within a BrandingProvider');
  }
  return ctx;
}
