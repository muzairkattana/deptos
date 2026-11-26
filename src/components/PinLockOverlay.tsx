import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Delete, Fingerprint, Loader2, Lock, ShieldCheck } from 'lucide-react';
import type { DeptSettings } from '../types';
import {
  hasBiometricConfigured,
  hasPinConfigured,
  verifyBiometricLock,
  verifyPin,
} from '../utils/appLock';

interface PinLockOverlayProps {
  settings: DeptSettings;
  appShortName: string;
  universityLogoUrl: string;
  departmentLogoUrl?: string;
  onUnlock: () => void;
}

const MAX_ATTEMPTS = 5;
const COOLDOWN_SECONDS = 15;

export const PinLockOverlay: React.FC<PinLockOverlayProps> = ({
  settings,
  appShortName,
  universityLogoUrl,
  departmentLogoUrl,
  onUnlock,
}) => {
  const pinEnabled = hasPinConfigured(settings);
  const biometricEnabled = hasBiometricConfigured(settings);

  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [verifyingPin, setVerifyingPin] = useState(false);
  const [scanningBiometric, setScanningBiometric] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [cooldownLeft, setCooldownLeft] = useState(0);
  const autoPromptedRef = useRef(false);

  // Cooldown countdown after repeated failed PIN tries
  useEffect(() => {
    if (cooldownLeft <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownLeft]);

  const handleBiometricUnlock = useCallback(async () => {
    if (!biometricEnabled || !settings.biometricCredentialId || scanningBiometric) return;
    setError('');
    setScanningBiometric(true);
    try {
      const ok = await verifyBiometricLock(settings.biometricCredentialId);
      if (ok) {
        onUnlock();
      } else {
        setError('Biometric verification did not match. Try again or enter your PIN.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/NotAllowedError|abort|cancel/i.test(msg)) {
        setError('Fingerprint prompt dismissed. Tap Fingerprint again or unlock with PIN.');
      } else {
        setError(msg || 'Biometric unlock unavailable right now. Use your PIN to unlock.');
      }
    } finally {
      setScanningBiometric(false);
    }
  }, [biometricEnabled, settings.biometricCredentialId, scanningBiometric, onUnlock]);

  // Auto-trigger biometric prompt once on mount when enabled
  useEffect(() => {
    if (biometricEnabled && !autoPromptedRef.current) {
      autoPromptedRef.current = true;
      const t = window.setTimeout(() => {
        handleBiometricUnlock();
      }, 250);
      return () => window.clearTimeout(t);
    }
  }, [biometricEnabled, handleBiometricUnlock]);

  const attemptPinVerify = useCallback(
    async (candidate: string) => {
      if (!pinEnabled || verifyingPin || cooldownLeft > 0) return;
      if (candidate.length < 4) {
        setError('Enter your 4 to 6 digit PIN.');
        return;
      }
      setVerifyingPin(true);
      try {
        const ok = await verifyPin(candidate, settings);
        if (ok) {
          setError('');
          setPin('');
          setFailedAttempts(0);
          onUnlock();
        } else {
          const nextAttempts = failedAttempts + 1;
          setFailedAttempts(nextAttempts);
          setPin('');
          if (nextAttempts >= MAX_ATTEMPTS) {
            setCooldownLeft(COOLDOWN_SECONDS);
            setFailedAttempts(0);
            setError(`Too many incorrect attempts. Try again in ${COOLDOWN_SECONDS}s.`);
          } else {
            setError(
              `Incorrect PIN (${MAX_ATTEMPTS - nextAttempts} ${
                MAX_ATTEMPTS - nextAttempts === 1 ? 'attempt' : 'attempts'
              } left).`
            );
          }
        }
      } finally {
        setVerifyingPin(false);
      }
    },
    [pinEnabled, verifyingPin, cooldownLeft, settings, failedAttempts, onUnlock]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    attemptPinVerify(pin);
  };

  const appendDigit = (digit: string) => {
    if (cooldownLeft > 0 || verifyingPin) return;
    setError('');
    setPin((prev) => (prev.length < 6 ? prev + digit : prev));
  };

  const hasDistinctDeptLogo =
    Boolean(departmentLogoUrl) &&
    Boolean(universityLogoUrl) &&
    departmentLogoUrl !== universityLogoUrl;

  return (
    <div
      data-testid="app-lock-screen"
      className="fixed inset-0 z-50 bg-[#F8FAFC] flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="w-full max-w-sm rounded-[28px] bg-white border border-slate-200 p-6 shadow-[0_18px_50px_-14px_rgba(15,23,42,0.16)] text-center space-y-5">
        {/* Brand Header */}
        <div className="space-y-2.5">
          <div className="relative w-16 h-16 rounded-2xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] p-1.5 flex items-center justify-center mx-auto shadow-xs">
            {universityLogoUrl ? (
              <img
                src={universityLogoUrl}
                alt={`${appShortName} logo`}
                className="w-full h-full object-contain"
              />
            ) : (
              <Lock className="w-7 h-7 text-[var(--brand-primary)]" />
            )}
            {hasDistinctDeptLogo && (
              <img
                src={departmentLogoUrl}
                alt={`${settings.departmentName} crest`}
                className="w-6 h-6 rounded-full bg-white border border-slate-200 p-0.5 object-contain absolute -bottom-1.5 -right-1.5 shadow-xs"
              />
            )}
          </div>
          <div>
            <h1 className="font-display text-xl font-extrabold text-slate-900 tracking-tight">
              {appShortName} Locked
            </h1>
            <p className="text-xs text-slate-500 mt-0.5 truncate">{settings.departmentName}</p>
          </div>
        </div>

        {/* Biometric Fingerprint / Face ID Unlock Button */}
        {biometricEnabled && (
          <div className="space-y-2">
            <button
              type="button"
              disabled={scanningBiometric}
              onClick={handleBiometricUnlock}
              data-testid="biometric-unlock-btn"
              className="w-full min-h-[50px] px-4 rounded-2xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center justify-center gap-2.5 shadow-sm active:scale-95 transition-all"
            >
              {scanningBiometric ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Fingerprint className="w-5 h-5" />
              )}
              {scanningBiometric ? 'Scanning Biometric…' : 'Unlock with Fingerprint / Face ID'}
            </button>
            {pinEnabled && (
              <div className="flex items-center gap-2 pt-1">
                <span className="h-px flex-1 bg-slate-200" />
                <span className="text-[11px] font-medium text-slate-400">or enter PIN</span>
                <span className="h-px flex-1 bg-slate-200" />
              </div>
            )}
          </div>
        )}

        {/* PIN Input + Tactile Numeric Keypad */}
        {pinEnabled && (
          <form onSubmit={handleSubmit} className="space-y-4">
            <input
              type="password"
              inputMode="numeric"
              maxLength={6}
              autoFocus={!biometricEnabled}
              disabled={cooldownLeft > 0 || verifyingPin}
              value={pin}
              onChange={(e) => {
                setPin(e.target.value.replace(/[^\d]/g, '').slice(0, 6));
                setError('');
              }}
              placeholder="••••"
              aria-label="Enter App PIN"
              data-testid="pin-unlock-input"
              className="w-full min-h-[48px] text-center tracking-[0.45em] font-mono-tabular text-xl rounded-2xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:outline-none focus:border-[var(--brand-primary)]"
            />

            {/* Touch-Friendly Mobile Keypad */}
            <div className="grid grid-cols-3 gap-2">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                <button
                  key={digit}
                  type="button"
                  disabled={cooldownLeft > 0 || verifyingPin}
                  onClick={() => appendDigit(digit)}
                  className="min-h-[46px] rounded-xl bg-slate-100/90 hover:bg-[var(--brand-soft-bg)] text-slate-900 font-display text-base font-bold active:scale-95 transition-all disabled:opacity-40"
                >
                  {digit}
                </button>
              ))}
              <button
                type="button"
                disabled={cooldownLeft > 0 || verifyingPin || !pin}
                onClick={() => {
                  setPin('');
                  setError('');
                }}
                className="min-h-[46px] rounded-xl bg-slate-100/70 hover:bg-slate-200/70 text-slate-600 text-xs font-semibold active:scale-95 transition-all disabled:opacity-40"
              >
                Clear
              </button>
              <button
                type="button"
                disabled={cooldownLeft > 0 || verifyingPin}
                onClick={() => appendDigit('0')}
                className="min-h-[46px] rounded-xl bg-slate-100/90 hover:bg-[var(--brand-soft-bg)] text-slate-900 font-display text-base font-bold active:scale-95 transition-all disabled:opacity-40"
              >
                0
              </button>
              <button
                type="button"
                aria-label="Backspace digit"
                disabled={cooldownLeft > 0 || verifyingPin || !pin}
                onClick={() => setPin((prev) => prev.slice(0, -1))}
                className="min-h-[46px] rounded-xl bg-slate-100/70 hover:bg-slate-200/70 text-slate-700 flex items-center justify-center active:scale-95 transition-all disabled:opacity-40"
              >
                <Delete className="w-4 h-4" />
              </button>
            </div>

            <button
              type="submit"
              disabled={verifyingPin || cooldownLeft > 0 || pin.length < 4}
              data-testid="pin-unlock-submit"
              className="w-full min-h-[46px] rounded-2xl bg-slate-900 hover:bg-slate-800 disabled:opacity-45 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 active:scale-95 transition-all"
            >
              {verifyingPin ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
              {cooldownLeft > 0
                ? `Wait ${cooldownLeft}s…`
                : verifyingPin
                  ? 'Verifying PIN…'
                  : 'Unlock with PIN'}
            </button>
          </form>
        )}

        {error && (
          <p
            role="alert"
            className="text-xs font-medium text-red-600 bg-red-50 border border-red-200 rounded-xl px-3 py-2"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
};
