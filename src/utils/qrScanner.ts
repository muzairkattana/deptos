import type { FormRecord } from '../types';
import { getRecordVerificationCode } from './deptLogic';

export interface ParsedQrVerificationPayload {
  raw: string;
  recordId?: string;
  code?: string;
  certificateId?: string;
  regNo?: string;
}

export interface QrRecordMatchResult {
  matched: boolean;
  record: FormRecord | null;
  matchedBy?: 'recordId' | 'verificationCode' | 'certificateId' | 'regNo';
  verificationCode?: string;
  parsed: ParsedQrVerificationPayload;
  reason?: string;
}

function normalizeToken(value: string): string {
  return value.trim().toUpperCase();
}

function stripCertPrefix(code: string): string {
  return normalizeToken(code).replace(/^CERT-/, '');
}

/**
 * Extracts structured verification identifiers (record ID, verification code,
 * certificate ID, or registration number) from raw QR text — supporting
 * full DeptOS verification URLs, JSON payloads, plain verification codes,
 * and key-value strings.
 */
export function parseVerificationQrPayload(rawText: string): ParsedQrVerificationPayload {
  const raw = String(rawText ?? '').trim();
  if (!raw) return { raw: '' };

  // 1. Full or relative URL (?verify=...&code=... or ?cert=... or ?record=...)
  const looksLikeUrl =
    /^https?:\/\//i.test(raw) || raw.startsWith('/?') || raw.startsWith('?') || raw.includes('verify=');
  if (looksLikeUrl) {
    try {
      const normalizedUrl = raw.startsWith('http://') || raw.startsWith('https://')
        ? raw
        : raw.startsWith('?')
          ? `https://deptos.local/${raw}`
          : raw.startsWith('/')
            ? `https://deptos.local${raw}`
            : `https://deptos.local/?${raw}`;
      const url = new URL(normalizedUrl);
      const verifyParam =
        url.searchParams.get('verify') ||
        url.searchParams.get('recordId') ||
        url.searchParams.get('record') ||
        '';
      const codeParam =
        url.searchParams.get('code') ||
        url.searchParams.get('verificationCode') ||
        url.searchParams.get('ref') ||
        '';
      const certParam =
        url.searchParams.get('cert') ||
        url.searchParams.get('certificateId') ||
        '';
      if (verifyParam || codeParam || certParam) {
        return {
          raw,
          recordId: verifyParam.trim() || undefined,
          code: codeParam.trim() || undefined,
          certificateId: certParam.trim() || undefined,
        };
      }
    } catch {
      // Fall through to non-URL parsing
    }
  }

  // 2. JSON object payload
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const recordId =
        typeof obj.verify === 'string'
          ? obj.verify
          : typeof obj.recordId === 'string'
            ? obj.recordId
            : typeof obj.id === 'string'
              ? obj.id
              : undefined;
      const code =
        typeof obj.code === 'string'
          ? obj.code
          : typeof obj.verificationCode === 'string'
            ? obj.verificationCode
            : typeof obj.ref === 'string'
              ? obj.ref
              : undefined;
      const certificateId =
        typeof obj.certificateId === 'string'
          ? obj.certificateId
          : typeof obj.cert === 'string'
            ? obj.cert
            : undefined;
      const regNo =
        typeof obj.regNo === 'string'
          ? obj.regNo
          : typeof obj.rollNo === 'string'
            ? obj.rollNo
            : undefined;
      if (recordId || code || certificateId || regNo) {
        return {
          raw,
          recordId: recordId?.trim() || undefined,
          code: code?.trim() || undefined,
          certificateId: certificateId?.trim() || undefined,
          regNo: regNo?.trim() || undefined,
        };
      }
    } catch {
      // Fall through
    }
  }

  // 3. Multi-line or labeled key-value text (e.g., "Code: HIT-CI-2026-MO101-A9K2")
  const labeledCode = raw.match(/(?:verification\s*code|ref(?:erence)?|code)\s*[:=#]\s*([A-Za-z0-9_-]{4,})/i);
  const labeledCert = raw.match(/(?:certificate\s*id|cert\s*id)\s*[:=#]\s*([A-Za-z0-9_-]{4,})/i);
  const labeledRec = raw.match(/(?:record\s*id|verify)\s*[:=#]\s*([A-Za-z0-9_-]{4,})/i);
  if (labeledCode || labeledCert || labeledRec) {
    return {
      raw,
      recordId: labeledRec?.[1]?.trim(),
      code: labeledCode?.[1]?.trim(),
      certificateId: labeledCert?.[1]?.trim(),
    };
  }

  // 4. Plain single token
  const token = raw.replace(/\s+/g, '');
  if (/^CERT-/i.test(token)) {
    return { raw, certificateId: token, code: token.replace(/^CERT-/i, '') };
  }
  if (/^rec[-_]/i.test(token)) {
    return { raw, recordId: token };
  }

  return {
    raw,
    code: token,
    regNo: raw,
  };
}

function getRecordRegNo(record: FormRecord): string {
  const direct =
    record.data.regNo ||
    record.data.rollNo ||
    record.data.registrationNo ||
    record.data.idNumber ||
    '';
  if (direct.trim()) return direct.trim();
  for (const [k, v] of Object.entries(record.data)) {
    if (/reg|roll|cnic|student.?id/i.test(k) && typeof v === 'string' && v.trim()) {
      return v.trim();
    }
  }
  return '';
}

/**
 * Matches a decoded QR payload against the workspace's candidate records.
 * Prioritizes exact record ID + verification code checks, then certificate IDs,
 * and finally registration/roll numbers.
 */
export function findCandidateRecordByQrPayload(
  rawText: string,
  records: FormRecord[],
  refPrefix = 'ORG/2026'
): QrRecordMatchResult {
  const parsed = parseVerificationQrPayload(rawText);
  if (!parsed.raw) {
    return {
      matched: false,
      record: null,
      parsed,
      reason: 'Empty QR payload or verification code.',
    };
  }

  // 1. Exact recordId match (validate code too if both are supplied)
  if (parsed.recordId) {
    const byId = records.find(
      (r) => normalizeToken(r.id) === normalizeToken(parsed.recordId!)
    );
    if (byId) {
      const expectedCode = getRecordVerificationCode(byId, refPrefix);
      if (parsed.code) {
        const suppliedNorm = stripCertPrefix(parsed.code);
        const expectedNorm = stripCertPrefix(expectedCode);
        const certNorm = byId.certificateId ? stripCertPrefix(byId.certificateId) : '';
        if (suppliedNorm !== expectedNorm && suppliedNorm !== certNorm) {
          return {
            matched: false,
            record: null,
            parsed,
            reason: `Verification code "${parsed.code}" does not match record ${byId.id}.`,
          };
        }
      }
      return {
        matched: true,
        record: byId,
        matchedBy: 'recordId',
        verificationCode: expectedCode,
        parsed,
      };
    }
  }

  // 2. Verification code match (against stored verificationCode OR deterministic code)
  const candidateCodes = [parsed.code, parsed.certificateId]
    .filter((v): v is string => Boolean(v && v.trim()))
    .map(stripCertPrefix);

  if (candidateCodes.length > 0) {
    for (const record of records) {
      const computedCode = getRecordVerificationCode(record, refPrefix);
      const computedNorm = stripCertPrefix(computedCode);
      const storedNorm = record.verificationCode ? stripCertPrefix(record.verificationCode) : '';
      const certNorm = record.certificateId ? stripCertPrefix(record.certificateId) : '';

      for (const supplied of candidateCodes) {
        if (supplied === computedNorm || (storedNorm && supplied === storedNorm)) {
          return {
            matched: true,
            record,
            matchedBy: 'verificationCode',
            verificationCode: computedCode,
            parsed,
          };
        }
        if (certNorm && supplied === certNorm) {
          return {
            matched: true,
            record,
            matchedBy: 'certificateId',
            verificationCode: computedCode,
            parsed,
          };
        }
      }
    }
  }

  // 3. Fallback: exact Registration / Roll No match
  const regCandidate = normalizeToken(parsed.regNo || parsed.raw);
  if (regCandidate.length >= 3) {
    const byReg = records.find((r) => {
      const reg = getRecordRegNo(r);
      return Boolean(reg) && normalizeToken(reg) === regCandidate;
    });
    if (byReg) {
      return {
        matched: true,
        record: byReg,
        matchedBy: 'regNo',
        verificationCode: getRecordVerificationCode(byReg, refPrefix),
        parsed,
      };
    }
  }

  return {
    matched: false,
    record: null,
    parsed,
    reason: `No candidate record matched "${parsed.code || parsed.recordId || parsed.raw}".`,
  };
}
