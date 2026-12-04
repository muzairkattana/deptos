import type { DeptSettings } from '../types';

export interface PinValidationResult {
  valid: boolean;
  error?: string;
}

export interface BiometricSupportInfo {
  supported: boolean;
  platformAvailable: boolean;
  reason?: string;
}

export function validatePinFormat(pin: string): PinValidationResult {
  const cleaned = (pin || '').trim();
  if (!/^\d{4,6}$/.test(cleaned)) {
    return {
      valid: false,
      error: 'PIN must be 4 to 6 digits (numbers only).',
    };
  }
  return { valid: true };
}

function randomHex(byteLen = 16): string {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function toBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(base64url: string): Uint8Array {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const base64 = (base64url + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Derives a salted PBKDF2-SHA256 digest for the user's self-configured app PIN.
 */
export async function hashPin(
  pin: string,
  existingSalt?: string
): Promise<{ pinHash: string; pinSalt: string }> {
  const salt = existingSalt || randomHex(16);
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(pin),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(salt),
      iterations: 60000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  const pinHash = Array.from(new Uint8Array(bits))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return { pinHash, pinSalt: salt };
}

/**
 * Verifies a candidate PIN against salted PBKDF2 hash (with legacy plaintext fallback).
 */
export async function verifyPin(
  candidatePin: string,
  settings: Pick<DeptSettings, 'adminPin' | 'pinHash' | 'pinSalt'>
): Promise<boolean> {
  const cleaned = (candidatePin || '').trim();
  if (!cleaned) return false;

  if (settings.pinHash && settings.pinSalt) {
    const { pinHash } = await hashPin(cleaned, settings.pinSalt);
    return constantTimeEqual(pinHash, settings.pinHash);
  }
  if (settings.adminPin && settings.adminPin.length >= 4) {
    return constantTimeEqual(cleaned, settings.adminPin);
  }
  return false;
}

export function hasPinConfigured(
  settings: Pick<DeptSettings, 'pinLockEnabled' | 'adminPin' | 'pinHash' | 'pinSalt'>
): boolean {
  if (!settings.pinLockEnabled) return false;
  return Boolean((settings.pinHash && settings.pinSalt) || (settings.adminPin && settings.adminPin.length >= 4));
}

export function hasBiometricConfigured(
  settings: Pick<DeptSettings, 'biometricLockEnabled' | 'biometricCredentialId'>
): boolean {
  return Boolean(settings.biometricLockEnabled && settings.biometricCredentialId);
}

export function isAppLockConfigured(
  settings: Pick<
    DeptSettings,
    'pinLockEnabled' | 'adminPin' | 'pinHash' | 'pinSalt' | 'biometricLockEnabled' | 'biometricCredentialId'
  >
): boolean {
  return hasPinConfigured(settings) || hasBiometricConfigured(settings);
}

/**
 * Checks whether the current device/browser supports WebAuthn platform biometrics
 * (Android Fingerprint / Face Unlock, iOS Touch ID / Face ID, Windows Hello, macOS Touch ID).
 */
export async function checkBiometricSupport(): Promise<BiometricSupportInfo> {
  if (typeof window === 'undefined' || !window.PublicKeyCredential || !navigator.credentials) {
    return {
      supported: false,
      platformAvailable: false,
      reason: 'Biometric authentication is not supported in this browser.',
    };
  }
  if (!window.isSecureContext) {
    return {
      supported: false,
      platformAvailable: false,
      reason: 'Biometric lock requires HTTPS or localhost.',
    };
  }
  try {
    const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    return {
      supported: true,
      platformAvailable: available,
      reason: available
        ? undefined
        : 'No built-in fingerprint or Face ID sensor detected on this device/browser.',
    };
  } catch {
    return {
      supported: true,
      platformAvailable: false,
      reason: 'Unable to query device biometric sensor.',
    };
  }
}

/**
 * Enrolls this device's built-in Fingerprint / Face ID authenticator using WebAuthn.
 */
export async function enrollBiometricLock(
  appShortName: string,
  ownerName: string
): Promise<{ credentialId: string; enrolledAt: string }> {
  const support = await checkBiometricSupport();
  if (!support.supported) {
    throw new Error(support.reason || 'Biometric authentication is not supported here.');
  }

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const userId = new Uint8Array(16);
  crypto.getRandomValues(userId);

  const credential = (await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: {
        name: appShortName || 'App Lock',
        id: window.location.hostname,
      },
      user: {
        id: userId,
        name: (ownerName || 'device-owner').toLowerCase().replace(/\s+/g, '.'),
        displayName: ownerName || 'App Owner',
      },
      pubKeyCredParams: [
        { alg: -7, type: 'public-key' }, // ES256
        { alg: -257, type: 'public-key' }, // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      timeout: 60000,
      attestation: 'none',
    },
  })) as PublicKeyCredential | null;

  if (!credential) {
    throw new Error('Biometric registration was cancelled.');
  }

  return {
    credentialId: toBase64Url(credential.rawId),
    enrolledAt: new Date().toISOString(),
  };
}

/**
 * Prompts the device's Fingerprint / Face ID sensor to verify the owner and unlock the app.
 */
export async function verifyBiometricLock(credentialId: string): Promise<boolean> {
  if (!credentialId) {
    throw new Error('No fingerprint credential enrolled.');
  }
  const support = await checkBiometricSupport();
  if (!support.supported) {
    throw new Error(support.reason || 'Biometric authentication is unavailable.');
  }

  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);

  const rawIdBytes = fromBase64Url(credentialId);
  const allowIdBuffer = rawIdBytes.buffer.slice(
    rawIdBytes.byteOffset,
    rawIdBytes.byteOffset + rawIdBytes.byteLength
  ) as ArrayBuffer;

  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: window.location.hostname,
      allowCredentials: [
        {
          id: allowIdBuffer,
          type: 'public-key',
          transports: ['internal'],
        },
      ],
      userVerification: 'required',
      timeout: 60000,
    },
  })) as PublicKeyCredential | null;

  return Boolean(assertion && assertion.rawId);
}
