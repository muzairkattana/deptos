import fs from 'fs';
import path from 'path';
import type { CertificateConfig } from '../types.ts';
import { bindCertificateConfigToForm } from './certificatePersistence.ts';

export interface StoredFormCertificateRecord {
  workspaceId: string;
  formId: string;
  certificateConfig: CertificateConfig;
  savedAt: string;
}

interface PersistedCertificateStoreFile {
  version: number;
  items: Record<string, StoredFormCertificateRecord>;
}

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const MAX_SERVER_CERT_DATA_URL_CHARS = 8_000_000;

function isValidScopedId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_RE.test(value.trim());
}

function makeScopedKey(workspaceId: string, formId: string): string {
  return `${workspaceId.trim()}::${formId.trim()}`;
}

function createEmptyFile(): PersistedCertificateStoreFile {
  return { version: 1, items: {} };
}

/**
 * Disk-backed, strictly isolated per-(workspaceId, formId) certificate store.
 * Every certificate is keyed by BOTH workspaceId and formId so:
 * - Uploaded certificates are persisted online automatically and never vanish on reload
 * - One form's certificate is NEVER returned or exposed to another form or workspace
 */
export class CertificateDiskStore {
  private readonly baseDir: string;
  private readonly filePath: string;
  private state: PersistedCertificateStoreFile;

  constructor(baseDir?: string) {
    const resolvedBase = path.resolve(baseDir || path.join(process.cwd(), 'data'));
    const resolvedFile = path.resolve(resolvedBase, 'certificates-store.json');
    if (!resolvedFile.startsWith(resolvedBase + path.sep)) {
      throw new Error('Invalid certificate store path.');
    }
    this.baseDir = resolvedBase;
    this.filePath = resolvedFile;
    this.state = this.loadFromDisk();
  }

  private loadFromDisk(): PersistedCertificateStoreFile {
    try {
      if (!fs.existsSync(this.filePath)) {
        return createEmptyFile();
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedCertificateStoreFile>;
      if (!parsed || typeof parsed !== 'object' || !parsed.items || typeof parsed.items !== 'object') {
        return createEmptyFile();
      }
      return {
        version: 1,
        items: parsed.items,
      };
    } catch {
      return createEmptyFile();
    }
  }

  private persistToDisk(): void {
    fs.mkdirSync(this.baseDir, { recursive: true });
    const tmpPath = path.resolve(
      this.baseDir,
      `certificates-store.${process.pid}.${Date.now()}.tmp`
    );
    if (!tmpPath.startsWith(this.baseDir + path.sep)) {
      throw new Error('Refused write outside certificate store directory.');
    }
    fs.writeFileSync(tmpPath, JSON.stringify(this.state), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  saveCertificate(input: {
    workspaceId: string;
    formId: string;
    certificateConfig: CertificateConfig;
  }): { ok: true; workspaceId: string; formId: string; savedAt: string } {
    if (!isValidScopedId(input.workspaceId)) {
      throw new Error('Invalid workspace identifier.');
    }
    if (!isValidScopedId(input.formId)) {
      throw new Error('Invalid form identifier.');
    }
    if (!input.certificateConfig || typeof input.certificateConfig !== 'object') {
      throw new Error('Certificate configuration is required.');
    }
    const rawDataUrl = input.certificateConfig.templateDataUrl;
    if (typeof rawDataUrl !== 'string' || !rawDataUrl.trim().startsWith('data:image/')) {
      throw new Error('A valid uploaded certificate image is required.');
    }
    if (rawDataUrl.length > MAX_SERVER_CERT_DATA_URL_CHARS) {
      throw new Error('Certificate image exceeds the maximum supported size.');
    }

    const workspaceId = input.workspaceId.trim();
    const formId = input.formId.trim();
    const savedAt = new Date().toISOString();
    const boundConfig: CertificateConfig = {
      ...bindCertificateConfigToForm(input.certificateConfig, formId),
      savedOnlineAt: savedAt,
      removedAt: undefined,
    };

    const key = makeScopedKey(workspaceId, formId);
    this.state.items[key] = {
      workspaceId,
      formId,
      certificateConfig: boundConfig,
      savedAt,
    };
    this.persistToDisk();

    return { ok: true, workspaceId, formId, savedAt };
  }

  getCertificate(workspaceId: string, formId: string): StoredFormCertificateRecord | null {
    if (!isValidScopedId(workspaceId) || !isValidScopedId(formId)) {
      return null;
    }
    const key = makeScopedKey(workspaceId, formId);
    const entry = this.state.items[key];
    if (!entry) return null;
    // Double-check strict ownership isolation before returning
    if (entry.workspaceId !== workspaceId.trim() || entry.formId !== formId.trim()) {
      return null;
    }
    return {
      ...entry,
      certificateConfig: bindCertificateConfigToForm(entry.certificateConfig, entry.formId),
    };
  }

  deleteCertificate(workspaceId: string, formId: string): boolean {
    if (!isValidScopedId(workspaceId) || !isValidScopedId(formId)) {
      return false;
    }
    const key = makeScopedKey(workspaceId, formId);
    if (!this.state.items[key]) {
      return false;
    }
    delete this.state.items[key];
    this.persistToDisk();
    return true;
  }
}
