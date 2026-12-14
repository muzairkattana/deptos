import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Award,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FilePlus2,
  FileText,
  GraduationCap,
  KeyRound,
  Lock,
  Mail,
  MonitorSmartphone,
  Palette,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import type {
  DepartmentPortalAccount,
  PortalActiveDevice,
  PortalType,
  SocietyCategory,
  TabId,
  UniversityBrandingConfig,
  UniversityRegistryState,
} from '../types';
import { DEFAULT_UNIVERSITY_LOGO_PATH } from '../data/seedData';
import { FIREBASE_PROJECT_ID } from '../firebase';
import {
  buildDepartmentRefPrefix,
  buildDepartmentShortCode,
  buildSocietyRefPrefix,
  buildSocietyShortCode,
  computeUniversityAnalytics,
  getPortalRoleLabels,
  getPortalType,
  isSocietyPortalAccount,
  isUniversityLevelPortalId,
  isValidDepartmentEmail,
  normalizeDepartmentEmail,
  normalizeLegacyCentralPortalName,
  resolveUniversityPortalName,
  SOCIETY_CATEGORIES,
  splitPortalsByType,
  UNIVERSITY_LEVEL_PORTAL_ID,
  UNIVERSITY_LEVEL_WORKSPACE_ID,
  type DepartmentWorkspaceStats,
} from '../utils/universityAdmin';
import {
  extractLogoBrandColor,
  normalizeLegacyBrandShortName,
  SYSTEM_BRAND_NAME,
} from '../utils/brandingEngine';
import { compressLogoForCloudSync } from '../utils/mobileFileShare';
import { CLOUD_LOGO_TARGET_MAX_CHARS } from '../utils/logoSync';
import { ConfirmDialog } from './ConfirmDialog';
import { PortalRoleMatrixCard } from './PortalRoleMatrixCard';
import { UniversityExecutiveDigestPanel } from './UniversityExecutiveDigestPanel';
import type { ExecutiveDigestWorkspaceInput } from '../utils/universityExecutiveDigest';

export interface CreateDepartmentPortalInput {
  departmentName: string;
  shortCode: string;
  refPrefix: string;
  portalType?: PortalType;
  societyCategory?: SocietyCategory;
  hodName: string;
  coordinatorName: string;
  email: string;
  password: string;
  logoDataUrl?: string;
  allowCustomDepartmentLogo?: boolean;
}

export interface UpdateDepartmentPortalInput {
  departmentName?: string;
  shortCode?: string;
  refPrefix?: string;
  portalType?: PortalType;
  societyCategory?: SocietyCategory;
  hodName?: string;
  coordinatorName?: string;
  email?: string;
  password?: string;
  logoDataUrl?: string;
  allowCustomDepartmentLogo?: boolean;
}

interface UniversityAdminViewProps {
  registry: UniversityRegistryState;
  activeDepartmentId: string;
  workspaceStats: Record<string, DepartmentWorkspaceStats>;
  portalDevices?: PortalActiveDevice[];
  universityAdminEmail: string | null;
  isSyncingCloud?: boolean;
  onCreateDepartment: (
    input: CreateDepartmentPortalInput
  ) => Promise<{ ok: boolean; error?: string; department?: DepartmentPortalAccount }>;
  onUpdateDepartment: (
    deptId: string,
    patch: UpdateDepartmentPortalInput
  ) => Promise<{ ok: boolean; error?: string }>;
  onToggleDepartmentActive: (deptId: string, active: boolean) => Promise<void>;
  onRevokeDepartmentSessions: (deptId: string) => Promise<void>;
  onDeleteDepartment: (deptId: string) => Promise<void>;
  onOpenDepartmentPortal: (deptId: string, targetTab?: TabId) => Promise<void>;
  onUpdateUniversityBranding: (
    branding: UniversityBrandingConfig,
    applyToAllDepartments: boolean
  ) => Promise<void>;
  onOpenDepartmentLoginPreview?: () => void;
  onOpenSocietyLoginPreview?: () => void;
  onOpenStudentPortal?: () => void;
  onOpenLogs?: () => void;
  executiveWorkspaces?: ExecutiveDigestWorkspaceInput[];
  isLoadingDigest?: boolean;
  onRefreshExecutiveDigest?: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

type UniSubTab = 'departments' | 'societies' | 'digest' | 'branding' | 'access';

const BRAND_ACCENT_PRESETS = [
  { name: 'Royal University', hex: '#1B3B8C' },
  { name: 'Academic Blue', hex: '#2563EB' },
  { name: 'Emerald Campus', hex: '#15803D' },
  { name: 'Teal Engineering', hex: '#0F766E' },
  { name: 'Crimson Heritage', hex: '#BE123C' },
  { name: 'Deep Slate', hex: '#334155' },
];

function generateStrongPassword(): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%';
  const pick = (pool: string) => {
    const arr = new Uint32Array(1);
    if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
      window.crypto.getRandomValues(arr);
      return pool[arr[0] % pool.length];
    }
    return pool[Math.floor(Math.random() * pool.length)];
  };
  return [
    pick(upper),
    pick(upper),
    pick(lower),
    pick(lower),
    pick(lower),
    pick(digits),
    pick(digits),
    pick(symbols),
    pick(upper),
    pick(digits),
  ].join('');
}

export const UniversityAdminView: React.FC<UniversityAdminViewProps> = ({
  registry,
  activeDepartmentId,
  workspaceStats,
  portalDevices = [],
  universityAdminEmail,
  isSyncingCloud = false,
  onCreateDepartment,
  onUpdateDepartment,
  onToggleDepartmentActive,
  onRevokeDepartmentSessions,
  onDeleteDepartment,
  onOpenDepartmentPortal,
  onUpdateUniversityBranding,
  onOpenDepartmentLoginPreview,
  onOpenSocietyLoginPreview,
  onOpenStudentPortal,
  onOpenLogs,
  executiveWorkspaces = [],
  isLoadingDigest = false,
  onRefreshExecutiveDigest,
  onToast,
}) => {
  const [subTab, setSubTab] = useState<UniSubTab>('departments');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused'>('all');
  const [sortBy, setSortBy] = useState<'name' | 'forms' | 'records'>('name');

  // Societies filter state
  const [societySearch, setSocietySearch] = useState('');
  const [societyCategoryFilter, setSocietyCategoryFilter] = useState<'all' | SocietyCategory>('all');
  const [societyStatusFilter, setSocietyStatusFilter] = useState<'all' | 'active' | 'paused'>('all');
  const [societySortBy, setSocietySortBy] = useState<'name' | 'forms' | 'records'>('name');

  // Create Department / Society Modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [createPortalType, setCreatePortalType] = useState<PortalType>('department');
  const [createSocietyCategory, setCreateSocietyCategory] = useState<SocietyCategory>('Technical');
  const [createName, setCreateName] = useState('');
  const [createCode, setCreateCode] = useState('');
  const [createPrefix, setCreatePrefix] = useState('');
  const [createHod, setCreateHod] = useState('');
  const [createCoord, setCreateCoord] = useState('');
  const [createEmail, setCreateEmail] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [createShowPass, setCreateShowPass] = useState(true);
  const [createLogo, setCreateLogo] = useState('');
  const [createAllowLogo, setCreateAllowLogo] = useState(true);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');

  // Credentials & Department / Society Edit Modal state
  const [editDept, setEditDept] = useState<DepartmentPortalAccount | null>(null);
  const [editSocietyCategory, setEditSocietyCategory] = useState<SocietyCategory>('General');
  const [editName, setEditName] = useState('');
  const [editCode, setEditCode] = useState('');
  const [editPrefix, setEditPrefix] = useState('');
  const [editHod, setEditHod] = useState('');
  const [editCoord, setEditCoord] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editShowPass, setEditShowPass] = useState(false);
  const [editLogo, setEditLogo] = useState('');
  const [editAllowLogo, setEditAllowLogo] = useState(true);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');

  // Shareable credentials confirmation sheet after create/password reset
  const [createdCredentials, setCreatedCredentials] = useState<{
    departmentName: string;
    portalType: PortalType;
    email: string;
    password: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Confirm delete dialog
  const [deleteTarget, setDeleteTarget] = useState<DepartmentPortalAccount | null>(null);

  // University Branding form state
  const [uniName, setUniName] = useState(registry.universityBranding.universityName);
  const [uniShort, setUniShort] = useState(
    normalizeLegacyBrandShortName(registry.universityBranding.universityShortName) ||
      SYSTEM_BRAND_NAME
  );
  const [uniTagline, setUniTagline] = useState(registry.universityBranding.tagline);
  const [uniAddress, setUniAddress] = useState(registry.universityBranding.address);
  const [uniLogo, setUniLogo] = useState(registry.universityBranding.universityLogoDataUrl);
  const [uniAccent, setUniAccent] = useState(registry.universityBranding.accentColor || '#1B3B8C');
  const [lockBranding, setLockBranding] = useState(registry.universityBranding.lockBrandingForDepartments);
  const [brandingBusy, setBrandingBusy] = useState(false);

  // Inline University Portal rename state (syncs directly to Firestore + all existing forms)
  const resolvedUniPortalName = resolveUniversityPortalName(registry.universityBranding);
  const [editingUniPortalName, setEditingUniPortalName] = useState(false);
  const [uniPortalNameDraft, setUniPortalNameDraft] = useState(resolvedUniPortalName);
  const [savingUniPortalName, setSavingUniPortalName] = useState(false);

  const centralStats = workspaceStats[UNIVERSITY_LEVEL_WORKSPACE_ID] || {
    workspaceId: UNIVERSITY_LEVEL_WORKSPACE_ID,
    formsCount: 0,
    activeFormsCount: 0,
    recordsCount: 0,
    verifiedRecordsCount: 0,
    staffCount: 0,
  };

  const { departments: academicDepartments, societies: societyPortals } = useMemo(
    () => splitPortalsByType(registry.departments),
    [registry.departments]
  );

  const analytics = useMemo(
    () => computeUniversityAnalytics(registry.departments, workspaceStats, true),
    [registry.departments, workspaceStats]
  );

  const onlineDevicesByWorkspace = useMemo(() => {
    const map: Record<string, number> = {};
    for (const dev of portalDevices) {
      if (dev.workspaceId) {
        map[dev.workspaceId] = (map[dev.workspaceId] || 0) + 1;
      }
    }
    return map;
  }, [portalDevices]);

  const filteredDepartments = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = academicDepartments.filter((d) => {
      if (statusFilter === 'active' && !d.active) return false;
      if (statusFilter === 'paused' && d.active) return false;
      if (!q) return true;
      return (
        d.departmentName.toLowerCase().includes(q) ||
        d.shortCode.toLowerCase().includes(q) ||
        d.email.toLowerCase().includes(q) ||
        d.hodName.toLowerCase().includes(q) ||
        d.coordinatorName.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'forms') {
        const af = workspaceStats[a.workspaceId]?.formsCount || 0;
        const bf = workspaceStats[b.workspaceId]?.formsCount || 0;
        if (bf !== af) return bf - af;
      } else if (sortBy === 'records') {
        const ar = workspaceStats[a.workspaceId]?.recordsCount || 0;
        const br = workspaceStats[b.workspaceId]?.recordsCount || 0;
        if (br !== ar) return br - ar;
      }
      if (a.isPrimary && !b.isPrimary) return -1;
      if (!a.isPrimary && b.isPrimary) return 1;
      return a.departmentName.localeCompare(b.departmentName);
    });
  }, [academicDepartments, search, statusFilter, sortBy, workspaceStats]);

  const filteredSocieties = useMemo(() => {
    const q = societySearch.trim().toLowerCase();
    const list = societyPortals.filter((s) => {
      if (societyStatusFilter === 'active' && !s.active) return false;
      if (societyStatusFilter === 'paused' && s.active) return false;
      if (
        societyCategoryFilter !== 'all' &&
        (s.societyCategory || 'General') !== societyCategoryFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        s.departmentName.toLowerCase().includes(q) ||
        s.shortCode.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q) ||
        s.hodName.toLowerCase().includes(q) ||
        s.coordinatorName.toLowerCase().includes(q) ||
        String(s.societyCategory || '').toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (societySortBy === 'forms') {
        const af = workspaceStats[a.workspaceId]?.formsCount || 0;
        const bf = workspaceStats[b.workspaceId]?.formsCount || 0;
        if (bf !== af) return bf - af;
      } else if (societySortBy === 'records') {
        const ar = workspaceStats[a.workspaceId]?.recordsCount || 0;
        const br = workspaceStats[b.workspaceId]?.recordsCount || 0;
        if (br !== ar) return br - ar;
      }
      return a.departmentName.localeCompare(b.departmentName);
    });
  }, [
    societyPortals,
    societySearch,
    societyCategoryFilter,
    societyStatusFilter,
    societySortBy,
    workspaceStats,
  ]);

  const isUniversityCentralActive = isUniversityLevelPortalId(activeDepartmentId);
  const currentPortalOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://portal.university.edu';

  const handleCopyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      onToast(`${label} copied to clipboard.`, 'success');
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      onToast('Could not copy automatically.', 'warning');
    }
  };

  const openCreateModal = (portalType: PortalType = 'department') => {
    setCreatePortalType(portalType);
    setCreateSocietyCategory('Technical');
    setCreateName('');
    setCreateCode('');
    setCreatePrefix('');
    setCreateHod('');
    setCreateCoord('');
    setCreateEmail('');
    setCreatePassword(generateStrongPassword());
    setCreateShowPass(true);
    setCreateLogo('');
    setCreateAllowLogo(true);
    setCreateError('');
    setCreateOpen(true);
  };

  const handleSwitchCreatePortalType = (nextType: PortalType) => {
    setCreatePortalType(nextType);
    if (createName.trim()) {
      const uniShort = registry.universityBranding.universityShortName || 'UETM';
      const derivedCode =
        nextType === 'society'
          ? buildSocietyShortCode(createName)
          : buildDepartmentShortCode(createName);
      setCreateCode(derivedCode);
      setCreatePrefix(
        nextType === 'society'
          ? buildSocietyRefPrefix(uniShort, derivedCode)
          : buildDepartmentRefPrefix(uniShort, derivedCode)
      );
    }
  };

  const handleCreateDeptNameChange = (val: string) => {
    setCreateName(val);
    const uniShort = registry.universityBranding.universityShortName || 'UETM';
    const derivedCode =
      createPortalType === 'society'
        ? buildSocietyShortCode(val)
        : buildDepartmentShortCode(val);
    setCreateCode(derivedCode);
    setCreatePrefix(
      createPortalType === 'society'
        ? buildSocietyRefPrefix(uniShort, derivedCode)
        : buildDepartmentRefPrefix(uniShort, derivedCode)
    );
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    const name = createName.trim();
    const email = normalizeDepartmentEmail(createEmail);
    const password = createPassword;
    const isSoc = createPortalType === 'society';

    if (name.length < 3) {
      setCreateError(
        `Enter the full ${isSoc ? 'society' : 'department'} name (at least 3 characters).`
      );
      return;
    }
    if (!isValidDepartmentEmail(email)) {
      setCreateError(
        `Enter a valid ${isSoc ? 'society' : 'department'} portal login email address.`
      );
      return;
    }
    if (password.length < 6) {
      setCreateError(
        `${isSoc ? 'Society' : 'Department'} portal password must be at least 6 characters.`
      );
      return;
    }

    setCreateBusy(true);
    try {
      const uniShort = registry.universityBranding.universityShortName || 'UETM';
      const code = (
        createCode.trim() ||
        (isSoc ? buildSocietyShortCode(name) : buildDepartmentShortCode(name))
      ).toUpperCase();
      const prefix =
        createPrefix.trim() ||
        (isSoc
          ? buildSocietyRefPrefix(uniShort, code)
          : buildDepartmentRefPrefix(uniShort, code));
      const res = await onCreateDepartment({
        departmentName: name,
        shortCode: code,
        refPrefix: prefix,
        portalType: createPortalType,
        ...(isSoc ? { societyCategory: createSocietyCategory } : {}),
        hodName: createHod.trim() || (isSoc ? 'Faculty Advisor' : 'Head of Department'),
        coordinatorName:
          createCoord.trim() || (isSoc ? 'Society President' : 'Department Coordinator'),
        email,
        password,
        logoDataUrl: createLogo,
        allowCustomDepartmentLogo: createAllowLogo,
      });
      if (!res.ok) {
        setCreateError(
          res.error || `Could not create ${isSoc ? 'society' : 'department'} portal.`
        );
        return;
      }
      setCreateOpen(false);
      if (isSoc) {
        setSubTab('societies');
      }
      setCreatedCredentials({
        departmentName: name,
        portalType: createPortalType,
        email,
        password,
      });
    } finally {
      setCreateBusy(false);
    }
  };

  const openEditModal = (dept: DepartmentPortalAccount) => {
    setEditDept(dept);
    setEditSocietyCategory(dept.societyCategory || 'General');
    setEditName(dept.departmentName);
    setEditCode(dept.shortCode);
    setEditPrefix(dept.refPrefix);
    setEditHod(dept.hodName);
    setEditCoord(dept.coordinatorName);
    setEditEmail(dept.email || '');
    setEditPassword('');
    setEditShowPass(false);
    setEditLogo(dept.logoDataUrl || '');
    setEditAllowLogo(dept.allowCustomDepartmentLogo !== false);
    setEditError('');
  };

  const handleUploadDeptLogo = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'create' | 'edit'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await compressLogoForCloudSync(file, {
        maxChars: CLOUD_LOGO_TARGET_MAX_CHARS,
        maxDim: 320,
      });
      if (target === 'create') setCreateLogo(dataUrl);
      else setEditLogo(dataUrl);
      const isSocTarget =
        target === 'create'
          ? createPortalType === 'society'
          : isSocietyPortalAccount(editDept);
      onToast(
        `${isSocTarget ? 'Society' : 'Department'} logo ready for online sync. Save changes to update across all portals and devices.`,
        'success'
      );
    } catch {
      onToast('Could not read the selected logo image.', 'error');
    }
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editDept) return;
    setEditError('');
    const editPortalType = getPortalType(editDept);
    const isSoc = editPortalType === 'society';

    const email = normalizeDepartmentEmail(editEmail);
    if (email && !isValidDepartmentEmail(email)) {
      setEditError(`Enter a valid ${isSoc ? 'society' : 'department'} portal email address.`);
      return;
    }
    if (!editDept.passwordHash && !editDept.hasCredentials && email && editPassword.length < 6) {
      setEditError('Set an initial password (at least 6 characters) when assigning portal email.');
      return;
    }
    if (editPassword && editPassword.length < 6) {
      setEditError('New password must be at least 6 characters.');
      return;
    }

    setEditBusy(true);
    try {
      const res = await onUpdateDepartment(editDept.id, {
        departmentName: editName.trim() || editDept.departmentName,
        shortCode: editCode.trim().toUpperCase() || editDept.shortCode,
        refPrefix: editPrefix.trim() || editDept.refPrefix,
        portalType: editPortalType,
        ...(isSoc ? { societyCategory: editSocietyCategory } : {}),
        hodName: editHod.trim(),
        coordinatorName: editCoord.trim(),
        email,
        password: editPassword || undefined,
        logoDataUrl: editLogo,
        allowCustomDepartmentLogo: editAllowLogo,
      });
      if (!res.ok) {
        setEditError(
          res.error || `Could not save ${isSoc ? 'society' : 'department'} portal settings.`
        );
        return;
      }
      const savedDeptName = editName.trim() || editDept.departmentName;
      const savedPassword = editPassword;
      setEditDept(null);
      if (email && savedPassword) {
        setCreatedCredentials({
          departmentName: savedDeptName,
          portalType: editPortalType,
          email,
          password: savedPassword,
        });
      }
    } finally {
      setEditBusy(false);
    }
  };

  const handleUploadUniversityLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await compressLogoForCloudSync(file, {
        maxChars: CLOUD_LOGO_TARGET_MAX_CHARS,
        maxDim: 360,
      });
      setUniLogo(dataUrl);
      const color = await extractLogoBrandColor(dataUrl);
      if (color) {
        setUniAccent(color);
      }
      onToast('Official University Logo loaded and optimized for online sync. Click Save Branding to apply to all portals.', 'success');
    } catch {
      onToast('Could not read the selected image file.', 'error');
    }
  };

  const handleSaveUniPortalName = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = normalizeLegacyCentralPortalName(uniPortalNameDraft.trim());
    if (!cleaned) {
      onToast('Portal name cannot be empty.', 'warning');
      return;
    }
    setSavingUniPortalName(true);
    try {
      await onUpdateUniversityBranding(
        {
          ...registry.universityBranding,
          portalName: cleaned,
          updatedAt: new Date().toISOString(),
        },
        false
      );
      setUniPortalNameDraft(cleaned);
      setEditingUniPortalName(false);
    } finally {
      setSavingUniPortalName(false);
    }
  };

  const handleSaveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uniName.trim()) {
      onToast('University name cannot be empty.', 'warning');
      return;
    }
    setBrandingBusy(true);
    try {
      await onUpdateUniversityBranding(
        {
          universityName: uniName.trim(),
          universityShortName:
            normalizeLegacyBrandShortName(uniShort) || SYSTEM_BRAND_NAME,
          ...(registry.universityBranding.portalName
            ? { portalName: registry.universityBranding.portalName }
            : {}),
          tagline: uniTagline.trim(),
          address: uniAddress.trim(),
          universityLogoDataUrl: uniLogo,
          accentColor: uniAccent,
          lockBrandingForDepartments: lockBranding,
          updatedAt: new Date().toISOString(),
        },
        true
      );
    } finally {
      setBrandingBusy(false);
    }
  };

  const effectiveUniLogo = uniLogo || DEFAULT_UNIVERSITY_LOGO_PATH;

  return (
    <div className="space-y-5 pb-20 lg:pb-8">
      {/* Executive Command Header */}
      <section className="rounded-xl bg-white border border-slate-200 p-4 sm:p-6">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="flex items-start gap-4 min-w-0">
            <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-xl border border-slate-200 bg-slate-50 p-1.5 flex items-center justify-center shrink-0 overflow-hidden">
              <img
                src={registry.universityBranding.universityLogoDataUrl || DEFAULT_UNIVERSITY_LOGO_PATH}
                alt="Official University Logo"
                className="w-full h-full object-contain"
              />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-medium text-slate-500">
                <span className="font-semibold text-[var(--brand-primary)] inline-flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  University Super Administration
                </span>
                <span>·</span>
                <span>
                  {normalizeLegacyBrandShortName(registry.universityBranding.universityShortName) ||
                    SYSTEM_BRAND_NAME}
                </span>
                {universityAdminEmail && (
                  <>
                    <span>·</span>
                    <span className="truncate">{universityAdminEmail}</span>
                  </>
                )}
                {isSyncingCloud && (
                  <>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1 text-sky-700">
                      <RefreshCw className="w-3 h-3 animate-spin" />
                      Syncing
                    </span>
                  </>
                )}
              </div>
              <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight mt-1 truncate">
                {registry.universityBranding.universityName}
              </h1>
              <p className="text-xs text-slate-600 mt-0.5">
                Provision isolated department &amp; student society portals, manage login credentials, run university-wide forms, and enforce official report branding.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              data-testid="uni-open-central-portal-btn"
              onClick={() => onOpenDepartmentPortal(UNIVERSITY_LEVEL_PORTAL_ID, 'home')}
              className="min-h-[40px] px-3.5 rounded-lg border border-slate-200 bg-white text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
            >
              <GraduationCap className="w-4 h-4 text-[var(--brand-primary)]" />
              Open University Portal
            </button>
            <button
              type="button"
              data-testid="uni-create-society-btn"
              onClick={() => openCreateModal('society')}
              className="min-h-[40px] px-3.5 rounded-lg border border-[var(--brand-primary)]/30 bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[var(--brand-primary)] hover:text-white transition-colors whitespace-nowrap"
            >
              <Award className="w-4 h-4" />
              Create Society Portal
            </button>
            <button
              type="button"
              data-testid="uni-create-dept-btn"
              onClick={() => openCreateModal('department')}
              className="min-h-[40px] px-4 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              Create Department Portal
            </button>
          </div>
        </div>
      </section>

      {/* 4-Column Interactive Institutional KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        <button
          type="button"
          data-testid="uni-kpi-departments"
          onClick={() => setSubTab('departments')}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-[var(--brand-primary)]/50 hover:bg-slate-50/60 p-3.5 sm:p-4 transition-colors active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
            <span className="truncate">Department Portals</span>
            <Building2 className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
          </div>
          <p className="fluid-kpi-value font-bold text-slate-900 mt-1.5 tabular-nums leading-none">
            {analytics.academicDepartments}
          </p>
          <p className="text-[11px] text-slate-500 mt-1.5 tabular-nums truncate">
            {analytics.activeAcademicDepartments} active · {analytics.pausedAcademicDepartments} paused
          </p>
        </button>

        <button
          type="button"
          data-testid="uni-kpi-societies"
          onClick={() => setSubTab('societies')}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/30 p-3.5 sm:p-4 transition-colors active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
            <span className="truncate">Society Portals</span>
            <Award className="w-4 h-4 text-indigo-600 shrink-0" />
          </div>
          <p className="fluid-kpi-value font-bold text-slate-900 mt-1.5 tabular-nums leading-none">
            {analytics.totalSocieties}
          </p>
          <p className="text-[11px] text-slate-500 mt-1.5 tabular-nums truncate">
            {analytics.activeSocieties} active · {analytics.pausedSocieties} paused
          </p>
        </button>

        <button
          type="button"
          data-testid="uni-kpi-total-forms"
          onClick={() => {
            setSubTab('digest');
            onRefreshExecutiveDigest?.();
          }}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-emerald-300 hover:bg-emerald-50/30 p-3.5 sm:p-4 transition-colors active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
            <span className="truncate">Total Forms</span>
            <FileText className="w-4 h-4 text-emerald-600 shrink-0" />
          </div>
          <p className="fluid-kpi-value font-bold text-slate-900 mt-1.5 tabular-nums leading-none">
            {analytics.totalForms}
          </p>
          <p className="text-[11px] text-slate-500 mt-1.5 tabular-nums truncate">
            {centralStats.formsCount} uni · {analytics.departmentForms} dept · {analytics.societyForms} society
          </p>
        </button>

        <button
          type="button"
          data-testid="uni-kpi-total-participants"
          onClick={() => {
            setSubTab('digest');
            onRefreshExecutiveDigest?.();
          }}
          className="text-left rounded-xl bg-white border border-slate-200 hover:border-amber-300 hover:bg-amber-50/30 p-3.5 sm:p-4 transition-colors active:scale-[0.99]"
        >
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500">
            <span className="truncate">Total Participants</span>
            <Users className="w-4 h-4 text-amber-600 shrink-0" />
          </div>
          <p className="fluid-kpi-value font-bold text-slate-900 mt-1.5 tabular-nums leading-none">
            {analytics.totalRecords}
          </p>
          <p className="text-[11px] text-slate-500 mt-1.5 tabular-nums truncate">
            {analytics.totalVerifiedRecords} verified · {portalDevices.length} live devices
          </p>
        </button>
      </div>

      {/* Sub-Tab Navigation Bar */}
      <div className="flex items-center justify-between border-b border-slate-200 overflow-x-auto">
        <div className="flex items-center gap-1 -mb-px">
          {(
            [
              { id: 'departments', label: `Departments (${academicDepartments.length})` },
              { id: 'societies', label: `Societies (${societyPortals.length})` },
              { id: 'digest', label: 'Executive Digest & Calendar' },
              { id: 'branding', label: 'University Logo & Reports' },
              { id: 'access', label: `Live Devices & Access (${portalDevices.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={`uni-subtab-${t.id}`}
              onClick={() => {
                setSubTab(t.id);
                if (t.id === 'digest') {
                  onRefreshExecutiveDigest?.();
                }
              }}
              className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                subTab === t.id
                  ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* SUB-TAB 2: UNIVERSITY-WIDE EXECUTIVE DIGEST & CAMPUS CONFLICT DETECTOR */}
      {subTab === 'digest' && (
        <UniversityExecutiveDigestPanel
          workspaces={executiveWorkspaces}
          branding={registry.universityBranding}
          isLoading={isLoadingDigest}
          onRefresh={onRefreshExecutiveDigest}
          onOpenPortal={(portalId, targetTab) => void onOpenDepartmentPortal(portalId, targetTab)}
          onToast={onToast}
        />
      )}

      {/* SUB-TAB 1: PORTALS & DIRECTORY */}
      {subTab === 'departments' && (
        <div className="space-y-4">
          {/* Featured University-Level Central Portal Strip */}
          <section
            data-testid="uni-central-portal-card"
            className={`rounded-xl bg-white border p-4 sm:p-5 transition-colors ${
              isUniversityCentralActive
                ? 'border-[var(--brand-primary)] ring-1 ring-[var(--brand-primary)]/15'
                : 'border-slate-200'
            }`}
          >
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="w-11 h-11 rounded-lg bg-[var(--brand-primary)] text-white flex items-center justify-center shrink-0">
                  <GraduationCap className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <h2 className="text-sm font-bold text-slate-900">
                      {resolvedUniPortalName}
                    </h2>
                    <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1">
                      {isUniversityCentralActive && (
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      )}
                      {isUniversityCentralActive ? 'Currently Open' : 'Isolated All-University Workspace'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Create university-wide forms (Convocation, Admissions, Scholarships, Campus Events) completely separate from individual departments.
                  </p>
                  {editingUniPortalName && (
                    <form
                      onSubmit={handleSaveUniPortalName}
                      className="mt-2.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2 max-w-xl"
                    >
                      <input
                        type="text"
                        data-testid="uni-portal-rename-input"
                        value={uniPortalNameDraft}
                        onChange={(e) => setUniPortalNameDraft(e.target.value)}
                        placeholder="e.g., University of Engineering and Technology Mardan — University Portal"
                        className="flex-1 min-h-[36px] rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
                      />
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="submit"
                          disabled={savingUniPortalName || !uniPortalNameDraft.trim()}
                          data-testid="uni-portal-rename-save-btn"
                          className="min-h-[36px] px-3 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold disabled:opacity-50"
                        >
                          {savingUniPortalName ? 'Syncing…' : 'Save & Sync Cloud'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setUniPortalNameDraft(resolvedUniPortalName);
                            setEditingUniPortalName(false);
                          }}
                          className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-slate-600 text-xs font-semibold hover:bg-slate-50"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs text-slate-600 tabular-nums">
                    <span>
                      <strong className="text-slate-900">{centralStats.formsCount}</strong> forms
                    </span>
                    <span className="text-slate-300">·</span>
                    <span>
                      <strong className="text-slate-900">{centralStats.activeFormsCount}</strong> active
                    </span>
                    <span className="text-slate-300">·</span>
                    <span>
                      <strong className="text-slate-900">{centralStats.recordsCount}</strong> participants
                    </span>
                    <span className="text-slate-300">·</span>
                    <span>
                      <strong className="text-emerald-700">{centralStats.verifiedRecordsCount}</strong> verified
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="uni-portal-rename-btn"
                  onClick={() => {
                    setUniPortalNameDraft(resolvedUniPortalName);
                    setEditingUniPortalName((v) => !v);
                  }}
                  className="min-h-[38px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                >
                  Rename Portal
                </button>
                <button
                  type="button"
                  data-testid="uni-create-central-form-btn"
                  onClick={() => onOpenDepartmentPortal(UNIVERSITY_LEVEL_PORTAL_ID, 'forms')}
                  className="min-h-[38px] px-3.5 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95 whitespace-nowrap"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  Create University Form
                </button>
                <button
                  type="button"
                  onClick={() => onOpenDepartmentPortal(UNIVERSITY_LEVEL_PORTAL_ID, 'home')}
                  className="min-h-[38px] px-3.5 rounded-lg border border-slate-200 bg-white text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                  Open Workspace
                </button>
              </div>
            </div>
          </section>

          {/* Department Portals Directory Table/Card Container */}
          <section className="rounded-xl bg-white border border-slate-200 overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Department Portals Directory ({filteredDepartments.length})
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Each department has its own isolated forms, participant records, attendance, staff, and University-controlled login credentials.
                </p>
              </div>

              <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 shrink-0">
                <div className="relative flex-1 sm:flex-none sm:w-52">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search department, code, email..."
                    aria-label="Search department portals"
                    className="w-full min-h-[36px] pl-8 pr-3 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400"
                  />
                </div>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'paused')}
                  aria-label="Filter departments by status"
                  className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
                >
                  <option value="all">All Status</option>
                  <option value="active">Active Only</option>
                  <option value="paused">Paused Only</option>
                </select>

                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'name' | 'forms' | 'records')}
                  aria-label="Sort departments"
                  className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
                >
                  <option value="name">Sort: Name</option>
                  <option value="forms">Sort: Most Forms</option>
                  <option value="records">Sort: Most Records</option>
                </select>
              </div>
            </div>

            {filteredDepartments.length === 0 ? (
              <div className="p-8 text-center" data-testid="uni-departments-empty-state">
                <Building2 className="w-8 h-8 text-slate-300 mx-auto" />
                {academicDepartments.length === 0 ? (
                  <>
                    <p className="text-sm font-semibold text-slate-800 mt-2">
                      No department portals created yet
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                      Create department portals as needed. Every department gets its own isolated forms, records, attendance, and login credentials, and can be edited or deleted anytime.
                    </p>
                    <button
                      type="button"
                      data-testid="uni-create-first-dept-btn"
                      onClick={() => openCreateModal('department')}
                      className="mt-4 min-h-[38px] px-4 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95"
                    >
                      <Plus className="w-4 h-4" />
                      Create First Department Portal
                    </button>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-slate-800 mt-2">
                      No department portals match your filter
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      Try clearing your search or create a new ready-to-use department portal.
                    </p>
                  </>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredDepartments.map((dept) => {
                  const stats = workspaceStats[dept.workspaceId] || {
                    workspaceId: dept.workspaceId,
                    formsCount: 0,
                    activeFormsCount: 0,
                    recordsCount: 0,
                    verifiedRecordsCount: 0,
                    staffCount: 0,
                  };
                  const isSelected = activeDepartmentId === dept.id;
                  const hasCredentials = Boolean(
                    dept.email && (dept.passwordHash || dept.hasCredentials)
                  );
                  const liveOnlineCount = onlineDevicesByWorkspace[dept.workspaceId] || 0;

                  return (
                    <div
                      key={dept.id}
                      data-testid={`uni-dept-card-${dept.shortCode.toLowerCase()}`}
                      className={`p-4 sm:p-5 transition-colors ${
                        isSelected ? 'bg-[var(--brand-primary)]/[0.03]' : 'hover:bg-slate-50/60'
                      }`}
                    >
                      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                        {/* Left: Department Identity & Unboxed Metadata */}
                        <div className="flex items-start gap-3.5 min-w-0 flex-1">
                          <div className="w-11 h-11 rounded-lg border border-slate-200 bg-slate-50 text-slate-800 flex items-center justify-center font-bold text-xs shrink-0 overflow-hidden">
                            {dept.logoDataUrl ? (
                              <img
                                src={dept.logoDataUrl}
                                alt={dept.departmentName}
                                className="w-full h-full object-contain p-1"
                              />
                            ) : (
                              dept.shortCode
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <h3 className="text-sm font-bold text-slate-900 truncate">
                                {dept.departmentName}
                              </h3>
                              <span
                                className={`text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap ${
                                  dept.active ? 'text-emerald-700' : 'text-amber-700'
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    dept.active ? 'bg-emerald-500' : 'bg-amber-500'
                                  }`}
                                />
                                {dept.active ? 'Active' : 'Paused'}
                              </span>
                              {isSelected && (
                                <span className="text-xs font-semibold text-[var(--brand-primary)]">
                                  · Currently Selected
                                </span>
                              )}
                              {liveOnlineCount > 0 && (
                                <span className="text-xs font-medium text-sky-700">
                                  · {liveOnlineCount} live {liveOnlineCount === 1 ? 'device' : 'devices'}
                                </span>
                              )}
                            </div>

                            <p className="text-xs text-slate-600 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <span className="font-mono text-[11px] font-semibold text-slate-700">
                                {dept.shortCode}
                              </span>
                              <span>·</span>
                              <span className="font-mono text-[11px] text-slate-500">{dept.refPrefix}</span>
                              {dept.hodName && (
                                <>
                                  <span>·</span>
                                  <span>HOD: {dept.hodName}</span>
                                </>
                              )}
                              {dept.coordinatorName && (
                                <>
                                  <span>·</span>
                                  <span>Coord: {dept.coordinatorName}</span>
                                </>
                              )}
                            </p>

                            {/* Credentials & Metrics Inline Strip */}
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs tabular-nums">
                              <span className="inline-flex items-center gap-1.5 text-slate-700">
                                <Mail className="w-3.5 h-3.5 text-slate-400" />
                                {hasCredentials ? (
                                  <span className="font-mono text-[11px] font-medium text-slate-800">
                                    {dept.email}
                                  </span>
                                ) : (
                                  <span className="text-amber-700 font-medium">
                                    Login email &amp; password not assigned
                                  </span>
                                )}
                              </span>
                              <span className="text-slate-300">·</span>
                              <span className="text-slate-600">
                                <strong className="text-slate-900">{stats.formsCount}</strong> forms (
                                {stats.activeFormsCount} active)
                              </span>
                              <span className="text-slate-300">·</span>
                              <span className="text-slate-600">
                                <strong className="text-slate-900">{stats.recordsCount}</strong> participants (
                                <strong className="text-emerald-700">{stats.verifiedRecordsCount}</strong> verified)
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* Right: Clean Single-Line Action Controls */}
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => onOpenDepartmentPortal(dept.id, 'home')}
                            className="min-h-[34px] px-3 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95 whitespace-nowrap"
                          >
                            <ArrowUpRight className="w-3.5 h-3.5" />
                            Open Portal
                          </button>

                          <button
                            type="button"
                            onClick={() => onOpenDepartmentPortal(dept.id, 'forms')}
                            className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <FilePlus2 className="w-3.5 h-3.5" />
                            New Form
                          </button>

                          <button
                            type="button"
                            onClick={() => openEditModal(dept)}
                            className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            Email &amp; Password
                          </button>

                          <button
                            type="button"
                            onClick={() => onToggleDepartmentActive(dept.id, !dept.active)}
                            aria-label={
                              dept.active
                                ? `Pause ${dept.departmentName} portal`
                                : `Activate ${dept.departmentName} portal`
                            }
                            className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            {dept.active ? (
                              <>
                                <PauseCircle className="w-3.5 h-3.5 text-amber-600" />
                                Pause
                              </>
                            ) : (
                              <>
                                <PlayCircle className="w-3.5 h-3.5 text-emerald-600" />
                                Activate
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            data-testid={`uni-delete-dept-btn-${dept.shortCode.toLowerCase()}`}
                            onClick={() => setDeleteTarget(dept)}
                            aria-label={`Delete ${dept.departmentName}`}
                            className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-rose-700 hover:border-rose-200 hover:bg-rose-50 text-xs font-semibold inline-flex items-center justify-center"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* SUB-TAB 1B: STUDENT SOCIETIES & CLUBS PORTALS */}
      {subTab === 'societies' && (
        <div className="space-y-4">
          {/* Societies Isolation & Governance Overview Strip */}
          <section className="rounded-xl bg-white border border-slate-200 p-4 sm:p-5">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="w-11 h-11 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
                  <Award className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <h2 className="text-sm font-bold text-slate-900">
                      Student Societies &amp; Clubs Portal Hub
                    </h2>
                    <span className="text-xs font-semibold text-indigo-700">
                      · Strictly Isolated Society Workspaces
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Every society receives its own private workspace for events, registrations, attendance sheets, QR passes, certificates, emails, and cabinet directory — with zero access to other societies, academic departments, or University Admin controls.
                  </p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs text-slate-600 tabular-nums">
                    <span>
                      <strong className="text-slate-900">{analytics.totalSocieties}</strong> societies
                    </span>
                    <span className="text-slate-300">·</span>
                    <span>
                      <strong className="text-emerald-700">{analytics.activeSocieties}</strong> active
                    </span>
                    <span className="text-slate-300">·</span>
                    <span>
                      <strong className="text-slate-900">{analytics.societyForms}</strong> forms
                    </span>
                    <span className="text-slate-300">·</span>
                    <span>
                      <strong className="text-slate-900">{analytics.societyRecords}</strong> participants
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onOpenSocietyLoginPreview && (
                  <button
                    type="button"
                    onClick={onOpenSocietyLoginPreview}
                    className="min-h-[38px] px-3.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <UserCog className="w-3.5 h-3.5" />
                    Preview Society Login
                  </button>
                )}
                <button
                  type="button"
                  data-testid="uni-societies-tab-create-btn"
                  onClick={() => openCreateModal('society')}
                  className="min-h-[38px] px-4 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  Create Society Portal
                </button>
              </div>
            </div>
          </section>

          {/* Societies Directory */}
          <section
            data-testid="uni-societies-directory"
            className="rounded-xl bg-white border border-slate-200 overflow-hidden"
          >
            <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Society Portals Directory ({filteredSocieties.length})
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Manage society credentials, annual cabinet password handovers, logos, and portal status.
                </p>
              </div>

              <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 shrink-0">
                <div className="relative flex-1 sm:flex-none sm:w-52">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={societySearch}
                    onChange={(e) => setSocietySearch(e.target.value)}
                    placeholder="Search society, advisor, president..."
                    aria-label="Search society portals"
                    className="w-full min-h-[36px] pl-8 pr-3 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 placeholder:text-slate-400"
                  />
                </div>

                <select
                  value={societyCategoryFilter}
                  onChange={(e) =>
                    setSocietyCategoryFilter(e.target.value as 'all' | SocietyCategory)
                  }
                  aria-label="Filter societies by category"
                  className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
                >
                  <option value="all">All Categories</option>
                  {SOCIETY_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>

                <select
                  value={societyStatusFilter}
                  onChange={(e) =>
                    setSocietyStatusFilter(e.target.value as 'all' | 'active' | 'paused')
                  }
                  aria-label="Filter societies by status"
                  className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
                >
                  <option value="all">All Status</option>
                  <option value="active">Active Only</option>
                  <option value="paused">Paused Only</option>
                </select>

                <select
                  value={societySortBy}
                  onChange={(e) =>
                    setSocietySortBy(e.target.value as 'name' | 'forms' | 'records')
                  }
                  aria-label="Sort societies"
                  className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700"
                >
                  <option value="name">Sort: Name</option>
                  <option value="forms">Sort: Most Forms</option>
                  <option value="records">Sort: Most Records</option>
                </select>
              </div>
            </div>

            {filteredSocieties.length === 0 ? (
              <div className="p-8 text-center" data-testid="uni-societies-empty-state">
                <Award className="w-8 h-8 text-slate-300 mx-auto" />
                {societyPortals.length === 0 ? (
                  <>
                    <p className="text-sm font-semibold text-slate-800 mt-2">
                      No society portals created yet
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                      Provision dedicated portals for student societies (e.g., IEEE, GDG, Literary, Sports, Welfare). Each society manages only its own events, attendance, certificates, emails, and members.
                    </p>
                    <button
                      type="button"
                      data-testid="uni-create-first-society-btn"
                      onClick={() => openCreateModal('society')}
                      className="mt-4 min-h-[38px] px-4 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95"
                    >
                      <Plus className="w-4 h-4" />
                      Create First Society Portal
                    </button>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-slate-800 mt-2">
                      No society portals match your filter
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      Try clearing your search or category filter, or create a new society portal.
                    </p>
                  </>
                )}
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredSocieties.map((soc) => {
                  const stats = workspaceStats[soc.workspaceId] || {
                    workspaceId: soc.workspaceId,
                    formsCount: 0,
                    activeFormsCount: 0,
                    recordsCount: 0,
                    verifiedRecordsCount: 0,
                    staffCount: 0,
                  };
                  const isSelected = activeDepartmentId === soc.id;
                  const hasCredentials = Boolean(
                    soc.email && (soc.passwordHash || soc.hasCredentials)
                  );
                  const liveOnlineCount = onlineDevicesByWorkspace[soc.workspaceId] || 0;

                  return (
                    <div
                      key={soc.id}
                      data-testid={`uni-society-card-${soc.shortCode.toLowerCase()}`}
                      className={`p-4 sm:p-5 transition-colors ${
                        isSelected ? 'bg-indigo-50/40' : 'hover:bg-slate-50/60'
                      }`}
                    >
                      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                        <div className="flex items-start gap-3.5 min-w-0 flex-1">
                          <div className="w-11 h-11 rounded-lg border border-indigo-200/80 bg-indigo-50/60 text-indigo-800 flex items-center justify-center font-bold text-xs shrink-0 overflow-hidden">
                            {soc.logoDataUrl ? (
                              <img
                                src={soc.logoDataUrl}
                                alt={soc.departmentName}
                                className="w-full h-full object-contain p-1"
                              />
                            ) : (
                              soc.shortCode
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <h3 className="text-sm font-bold text-slate-900 truncate">
                                {soc.departmentName}
                              </h3>
                              <span className="text-[11px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/70 px-1.5 py-0.5 rounded">
                                {soc.societyCategory || 'General'}
                              </span>
                              <span
                                className={`text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap ${
                                  soc.active ? 'text-emerald-700' : 'text-amber-700'
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    soc.active ? 'bg-emerald-500' : 'bg-amber-500'
                                  }`}
                                />
                                {soc.active ? 'Active' : 'Paused'}
                              </span>
                              {isSelected && (
                                <span className="text-xs font-semibold text-[var(--brand-primary)]">
                                  · Currently Selected
                                </span>
                              )}
                              {liveOnlineCount > 0 && (
                                <span className="text-xs font-medium text-sky-700">
                                  · {liveOnlineCount} live {liveOnlineCount === 1 ? 'device' : 'devices'}
                                </span>
                              )}
                            </div>

                            <p className="text-xs text-slate-600 mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              <span className="font-mono text-[11px] font-semibold text-slate-700">
                                {soc.shortCode}
                              </span>
                              <span>·</span>
                              <span className="font-mono text-[11px] text-slate-500">
                                {soc.refPrefix}
                              </span>
                              {soc.hodName && (
                                <>
                                  <span>·</span>
                                  <span>Advisor: {soc.hodName}</span>
                                </>
                              )}
                              {soc.coordinatorName && (
                                <>
                                  <span>·</span>
                                  <span>President: {soc.coordinatorName}</span>
                                </>
                              )}
                            </p>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-xs tabular-nums">
                              <span className="inline-flex items-center gap-1.5 text-slate-700">
                                <Mail className="w-3.5 h-3.5 text-slate-400" />
                                {hasCredentials ? (
                                  <span className="font-mono text-[11px] font-medium text-slate-800">
                                    {soc.email}
                                  </span>
                                ) : (
                                  <span className="text-amber-700 font-medium">
                                    Login email &amp; password not assigned
                                  </span>
                                )}
                              </span>
                              <span className="text-slate-300">·</span>
                              <span className="text-slate-600">
                                <strong className="text-slate-900">{stats.formsCount}</strong> forms (
                                {stats.activeFormsCount} active)
                              </span>
                              <span className="text-slate-300">·</span>
                              <span className="text-slate-600">
                                <strong className="text-slate-900">{stats.recordsCount}</strong> participants (
                                <strong className="text-emerald-700">
                                  {stats.verifiedRecordsCount}
                                </strong>{' '}
                                verified)
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            data-testid={`uni-open-society-btn-${soc.shortCode.toLowerCase()}`}
                            onClick={() => onOpenDepartmentPortal(soc.id, 'home')}
                            className="min-h-[34px] px-3 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95 whitespace-nowrap"
                          >
                            <ArrowUpRight className="w-3.5 h-3.5" />
                            Open Portal
                          </button>

                          <button
                            type="button"
                            onClick={() => onOpenDepartmentPortal(soc.id, 'forms')}
                            className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <FilePlus2 className="w-3.5 h-3.5" />
                            New Form
                          </button>

                          <button
                            type="button"
                            onClick={() => openEditModal(soc)}
                            className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            Credentials &amp; Handover
                          </button>

                          <button
                            type="button"
                            onClick={() => onToggleDepartmentActive(soc.id, !soc.active)}
                            aria-label={
                              soc.active
                                ? `Pause ${soc.departmentName} portal`
                                : `Activate ${soc.departmentName} portal`
                            }
                            className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            {soc.active ? (
                              <>
                                <PauseCircle className="w-3.5 h-3.5 text-amber-600" />
                                Pause
                              </>
                            ) : (
                              <>
                                <PlayCircle className="w-3.5 h-3.5 text-emerald-600" />
                                Activate
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            data-testid={`uni-delete-society-btn-${soc.shortCode.toLowerCase()}`}
                            onClick={() => setDeleteTarget(soc)}
                            aria-label={`Delete ${soc.departmentName}`}
                            className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-rose-700 hover:border-rose-200 hover:bg-rose-50 text-xs font-semibold inline-flex items-center justify-center"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* SUB-TAB 2: UNIVERSITY LOGO & REPORT BRANDING */}
      {subTab === 'branding' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          <form
            onSubmit={handleSaveBranding}
            className="xl:col-span-7 rounded-xl bg-white border border-slate-200 p-5 space-y-5"
          >
            <div className="border-b border-slate-100 pb-3.5">
              <h2 className="text-sm font-bold text-slate-900">
                Official University Logo &amp; Institutional Identity
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Printed automatically on every University &amp; Department PDF report, attendance sheet, verification pass, and certificate.
              </p>
            </div>

            {/* Logo uploader */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 rounded-xl border border-slate-200 bg-slate-50/70">
              <div className="w-20 h-20 rounded-xl border border-slate-200 bg-white p-2 flex items-center justify-center shrink-0 overflow-hidden">
                <img
                  src={effectiveUniLogo}
                  alt="University emblem preview"
                  className="w-full h-full object-contain"
                />
              </div>
              <div className="flex-1 min-w-0 space-y-2">
                <p className="text-xs font-bold text-slate-900">University Emblem / Seal</p>
                <p className="text-[11px] text-slate-500">
                  Transparent PNG or crisp SVG/JPG recommended. Automatically compressed for fast cloud sync.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="min-h-[34px] px-3 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer hover:opacity-95 whitespace-nowrap">
                    <Upload className="w-3.5 h-3.5" />
                    Upload Logo
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleUploadUniversityLogo}
                      className="sr-only"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={async () => {
                      const col = await extractLogoBrandColor(effectiveUniLogo);
                      if (col) {
                        setUniAccent(col);
                        onToast(`Matched accent color ${col} from logo.`, 'success');
                      }
                    }}
                    className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Match Accent
                  </button>
                  {uniLogo && (
                    <button
                      type="button"
                      onClick={() => setUniLogo('')}
                      className="min-h-[34px] px-3 rounded-lg border border-slate-200 bg-white text-slate-600 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Default
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              <div className="sm:col-span-2">
                <label htmlFor="uni-brand-name" className="block text-xs font-semibold text-slate-700 mb-1">
                  University Full Name
                </label>
                <input
                  id="uni-brand-name"
                  type="text"
                  value={uniName}
                  onChange={(e) => setUniName(e.target.value)}
                  className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                  required
                />
              </div>
              <div>
                <label htmlFor="uni-brand-short" className="block text-xs font-semibold text-slate-700 mb-1">
                  Short Code
                </label>
                <input
                  id="uni-brand-short"
                  type="text"
                  value={uniShort}
                  onChange={(e) => setUniShort(e.target.value.toUpperCase())}
                  maxLength={12}
                  className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs font-mono text-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label htmlFor="uni-brand-tagline" className="block text-xs font-semibold text-slate-700 mb-1">
                  Official Tagline / Motto
                </label>
                <input
                  id="uni-brand-tagline"
                  type="text"
                  value={uniTagline}
                  onChange={(e) => setUniTagline(e.target.value)}
                  className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                />
              </div>
              <div>
                <label htmlFor="uni-brand-address" className="block text-xs font-semibold text-slate-700 mb-1">
                  Campus Address (Report Header)
                </label>
                <input
                  id="uni-brand-address"
                  type="text"
                  value={uniAddress}
                  onChange={(e) => setUniAddress(e.target.value)}
                  className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                />
              </div>
            </div>

            {/* Accent color */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5">
                  <Palette className="w-3.5 h-3.5 text-slate-400" />
                  University Accent Color
                </span>
                <span className="text-xs font-mono text-slate-500">{uniAccent}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {BRAND_ACCENT_PRESETS.map((preset) => (
                  <button
                    key={preset.hex}
                    type="button"
                    onClick={() => setUniAccent(preset.hex)}
                    className={`min-h-[32px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 ${
                      uniAccent.toLowerCase() === preset.hex.toLowerCase()
                        ? 'border-slate-900 bg-slate-900 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span
                      className="w-3 h-3 rounded-full border border-black/15"
                      style={{ backgroundColor: preset.hex }}
                    />
                    {preset.name}
                  </button>
                ))}
                <input
                  type="color"
                  value={uniAccent}
                  onChange={(e) => setUniAccent(e.target.value)}
                  aria-label="Pick custom university accent color"
                  className="w-8 h-8 rounded-md border border-slate-200 cursor-pointer"
                />
              </div>
            </div>

            <label className="flex items-start gap-3 p-3.5 rounded-lg border border-slate-200 bg-slate-50/70 cursor-pointer">
              <input
                type="checkbox"
                checked={lockBranding}
                onChange={(e) => setLockBranding(e.target.checked)}
                className="w-4 h-4 mt-0.5 accent-[var(--brand-primary)]"
              />
              <div>
                <p className="text-xs font-bold text-slate-900 inline-flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-slate-500" />
                  Lock University Logo &amp; Accent Color across all Department Portals
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Department coordinators cannot overwrite the official University Name, Logo, or institutional report branding.
                </p>
              </div>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="submit"
                disabled={brandingBusy}
                className="min-h-[40px] px-5 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95 disabled:opacity-60 whitespace-nowrap"
              >
                <CheckCircle2 className="w-4 h-4" />
                {brandingBusy ? 'Saving & Pushing...' : 'Save & Apply to All Portals'}
              </button>
            </div>
          </form>

          {/* Right: Live A4 Report Letterhead Preview */}
          <div className="xl:col-span-5 rounded-xl bg-white border border-slate-200 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Live Official Report Preview</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Printed letterhead on PDF reports, attendance registers &amp; passes.
                </p>
              </div>
              <span className="text-[11px] font-mono text-slate-500">A4 · Print Ready</span>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs space-y-4">
              <div
                className="flex items-center gap-3.5 pb-3.5 border-b-2"
                style={{ borderColor: uniAccent }}
              >
                <img
                  src={effectiveUniLogo}
                  alt="Preview logo"
                  className="w-12 h-12 object-contain shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-extrabold text-slate-900 uppercase tracking-tight leading-snug">
                    {uniName || 'University Name'}
                  </p>
                  <p className="text-[11px] font-semibold mt-0.5" style={{ color: uniAccent }}>
                    {registry.departments[0]?.departmentName || resolvedUniPortalName} · Official Report
                  </p>
                  <p className="text-[10px] text-slate-500 truncate mt-0.5">
                    {uniTagline || 'Academic Excellence'} · {uniAddress || 'Main Campus'}
                  </p>
                </div>
              </div>

              <div className="space-y-2 text-[11px]">
                <div className="flex items-center justify-between text-slate-500 font-mono">
                  <span>
                    Ref: {uniShort || 'UNIV'}-{registry.departments[0]?.shortCode || 'UNI'}/{new Date().getFullYear()}/001
                  </span>
                  <span>Date: {new Date().toLocaleDateString()}</span>
                </div>
                <div className="rounded-md border border-slate-100 bg-slate-50 p-3 space-y-1.5">
                  <div className="h-2.5 w-2/3 rounded bg-slate-200" />
                  <div className="h-2 w-full rounded bg-slate-200/80" />
                  <div className="h-2 w-5/6 rounded bg-slate-200/70" />
                </div>
                <div className="grid grid-cols-3 gap-2 pt-1">
                  <div className="rounded border border-slate-100 p-2 text-center">
                    <p className="text-[10px] text-slate-400">Registered</p>
                    <p className="text-xs font-bold text-slate-800 tabular-nums">142</p>
                  </div>
                  <div className="rounded border border-slate-100 p-2 text-center">
                    <p className="text-[10px] text-slate-400">Verified</p>
                    <p className="text-xs font-bold text-emerald-700 tabular-nums">128</p>
                  </div>
                  <div className="rounded border border-slate-100 p-2 text-center">
                    <p className="text-[10px] text-slate-400">Attendance</p>
                    <p className="text-xs font-bold text-slate-800 tabular-nums">90.1%</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 3: LIVE DEVICES & ACCESS GOVERNANCE */}
      {subTab === 'access' && (
        <div className="space-y-4">
          {/* Live Connected Portal Devices Snapshot */}
          <section className="rounded-xl bg-white border border-slate-200 overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Live Active Portal Devices ({portalDevices.length})
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Real-time devices currently signed into University Admin, Department Portals, and Delegated Staff accounts.
                </p>
              </div>
              {onOpenLogs && (
                <button
                  type="button"
                  onClick={onOpenLogs}
                  className="min-h-[36px] px-3.5 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95 whitespace-nowrap"
                >
                  <MonitorSmartphone className="w-3.5 h-3.5" />
                  Open Full Logs &amp; Device Monitor
                </button>
              )}
            </div>

            {portalDevices.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                Only this University Admin browser is currently active. When department coordinators or staff log in from any phone or computer, their live device telemetry appears here and in the Logs tab.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {portalDevices.slice(0, 6).map((dev) => (
                  <div
                    key={dev.sessionId}
                    className="px-4 sm:px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 truncate">
                        {dev.actorName}{' '}
                        <span className="font-normal text-slate-500">
                          · {dev.actorIdentifier} · {dev.departmentName || dev.portalName}
                        </span>
                      </p>
                      <p className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
                        {dev.deviceLabel} · {dev.osName} · {dev.browserName} · IP {dev.ipAddress}
                        {dev.batteryLevel !== null ? ` · Battery ${dev.batteryLevel}%` : ''}
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1 shrink-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      {dev.portalTier === 'university'
                        ? 'University Admin'
                        : dev.portalTier === 'department'
                          ? 'Department Portal'
                          : 'Staff'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 3-Tier Role & Privacy Responsibility Matrix */}
          <PortalRoleMatrixCard mode="matrix" />

          {/* 3-Tier Access Architecture & Share Portal Link */}
          <section className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  3-Tier Institutional Access Control
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Firebase Project: <span className="font-mono text-slate-700">{FIREBASE_PROJECT_ID}</span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyText('portal-url', currentPortalOrigin, 'Portal link')}
                  className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                >
                  {copiedKey === 'portal-url' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  Copy Portal URL
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleCopyText(
                      'student-portal-url',
                      `${currentPortalOrigin}/?portal=student`,
                      'Student Self-Service Portal link'
                    )
                  }
                  className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                >
                  {copiedKey === 'student-portal-url' ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  Copy Student Portal Link
                </button>
                {onOpenStudentPortal && (
                  <button
                    type="button"
                    data-testid="uni-open-student-portal-btn"
                    onClick={onOpenStudentPortal}
                    className="min-h-[36px] px-3 rounded-lg bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[var(--brand-primary)] hover:text-white transition-colors whitespace-nowrap"
                  >
                    <GraduationCap className="w-3.5 h-3.5" />
                    Open Student Portal
                  </button>
                )}
                {onOpenDepartmentLoginPreview && (
                  <button
                    type="button"
                    onClick={onOpenDepartmentLoginPreview}
                    className="min-h-[36px] px-3 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <UserCog className="w-3.5 h-3.5" />
                    Preview Department Login
                  </button>
                )}
                {onOpenSocietyLoginPreview && (
                  <button
                    type="button"
                    onClick={onOpenSocietyLoginPreview}
                    className="min-h-[36px] px-3 rounded-lg border border-indigo-200 bg-indigo-50/70 text-indigo-800 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-indigo-100/70 whitespace-nowrap"
                  >
                    <Award className="w-3.5 h-3.5" />
                    Preview Society Login
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-1.5">
                <p className="text-xs font-bold text-[var(--brand-primary)]">
                  Tier 1 · University Super Admin
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Authenticated via Firebase Auth Email &amp; Password. Full authority over University-Level forms, every department &amp; society portal, official logo branding, credentials, and live device sessions.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-1.5">
                <p className="text-xs font-bold text-sky-700">
                  Tier 2 · Department &amp; Society Portals
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Sign in using email &amp; password provisioned by University Admin. Strictly isolated to their own workspace&apos;s forms, records, attendance, cabinet/contacts, and staff. Rotating credentials revokes active sessions instantly.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-1.5">
                <p className="text-xs font-bold text-emerald-700">
                  Tier 3 · Delegated Staff Accounts
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Attendance Officers, Form Creators, and Event Coordinators created inside each portal with role-restricted access and live device tracking.
                </p>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* CREATE DEPARTMENT OR SOCIETY PORTAL MODAL */}
      {createOpen && (() => {
        const createLabels = getPortalRoleLabels(createPortalType);
        const isSocCreate = createPortalType === 'society';
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto">
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Create ${createLabels.portalLabel}`}
              className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto"
            >
              <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Create Ready {createLabels.portalLabel}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Provisions an isolated {createLabels.unitLabel.toLowerCase()} workspace and portal email &amp; password.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  aria-label="Close modal"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleCreateSubmit} className="p-5 space-y-3.5">
                {/* Portal Type Switcher */}
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-slate-100 border border-slate-200/80">
                  <button
                    type="button"
                    onClick={() => handleSwitchCreatePortalType('department')}
                    className={`min-h-[34px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                      !isSocCreate
                        ? 'bg-white text-[var(--brand-primary)] shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Building2 className="w-3.5 h-3.5" />
                    Department Portal
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchCreatePortalType('society')}
                    className={`min-h-[34px] rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all ${
                      isSocCreate
                        ? 'bg-white text-indigo-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Award className="w-3.5 h-3.5" />
                    Society Portal
                  </button>
                </div>

                {createError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{createError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="create-dept-name"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      {createLabels.unitLabel} Name *
                    </label>
                    <input
                      id="create-dept-name"
                      type="text"
                      value={createName}
                      onChange={(e) => handleCreateDeptNameChange(e.target.value)}
                      placeholder={createLabels.namePlaceholder}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                      required
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="create-dept-code"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Short Code *
                    </label>
                    <input
                      id="create-dept-code"
                      type="text"
                      value={createCode}
                      onChange={(e) => setCreateCode(e.target.value.toUpperCase())}
                      placeholder={createLabels.shortCodePlaceholder}
                      maxLength={8}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs font-mono text-slate-900"
                      required
                    />
                  </div>
                </div>

                {isSocCreate && (
                  <div>
                    <label
                      htmlFor="create-society-category"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Society Category *
                    </label>
                    <select
                      id="create-society-category"
                      value={createSocietyCategory}
                      onChange={(e) => setCreateSocietyCategory(e.target.value as SocietyCategory)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-900"
                    >
                      {SOCIETY_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="create-dept-prefix"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Ref Prefix
                    </label>
                    <input
                      id="create-dept-prefix"
                      type="text"
                      value={createPrefix}
                      onChange={(e) => setCreatePrefix(e.target.value)}
                      placeholder={isSocCreate ? 'UETM-SOC-IEEE/2026' : 'UETM-SE/2026'}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs font-mono text-slate-900"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="create-dept-hod"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      {createLabels.headLabel}
                    </label>
                    <input
                      id="create-dept-hod"
                      type="text"
                      value={createHod}
                      onChange={(e) => setCreateHod(e.target.value)}
                      placeholder={createLabels.headPlaceholder}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="create-dept-coord"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      {createLabels.coordinatorLabel}
                    </label>
                    <input
                      id="create-dept-coord"
                      type="text"
                      value={createCoord}
                      onChange={(e) => setCreateCoord(e.target.value)}
                      placeholder={createLabels.coordinatorPlaceholder}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                    />
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100 space-y-3">
                  <p className="text-xs font-bold text-slate-900">
                    {createLabels.portalLabel} Login Credentials
                  </p>
                  <div>
                    <label
                      htmlFor="create-dept-email"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Portal Login Email *
                    </label>
                    <input
                      id="create-dept-email"
                      type="email"
                      value={createEmail}
                      onChange={(e) => setCreateEmail(e.target.value)}
                      placeholder={createLabels.emailPlaceholder}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                      required
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label htmlFor="create-dept-pass" className="text-xs font-semibold text-slate-700">
                        Portal Password *
                      </label>
                      <button
                        type="button"
                        onClick={() => setCreatePassword(generateStrongPassword())}
                        className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline"
                      >
                        Generate Strong Password
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        id="create-dept-pass"
                        type={createShowPass ? 'text' : 'password'}
                        value={createPassword}
                        onChange={(e) => setCreatePassword(e.target.value)}
                        className="w-full min-h-[38px] rounded-lg border border-slate-200 pl-3 pr-10 text-xs font-mono text-slate-900"
                        required
                        minLength={6}
                      />
                      <button
                        type="button"
                        onClick={() => setCreateShowPass((v) => !v)}
                        aria-label={createShowPass ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      >
                        {createShowPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Department / Society Logo Assignment (Optional — defaults to University Logo) */}
                <div className="pt-2 border-t border-slate-100">
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-full border border-slate-200 bg-white p-1 flex items-center justify-center shrink-0 overflow-hidden">
                        <img
                          src={createLogo || effectiveUniLogo}
                          alt={`${createLabels.unitLabel} logo preview`}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-800">
                          {createLabels.unitLabel} Logo{' '}
                          <span className="text-slate-400 font-normal">(Optional)</span>
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {createLogo
                            ? `Custom ${createLabels.unitLabel.toLowerCase()} logo assigned alongside official University Logo.`
                            : 'Uses the official University Logo by default.'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <label className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        {createLogo ? 'Change' : 'Assign Logo'}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          onChange={(e) => void handleUploadDeptLogo(e, 'create')}
                          className="sr-only"
                        />
                      </label>
                      {createLogo && (
                        <button
                          type="button"
                          onClick={() => setCreateLogo('')}
                          className="min-h-[32px] px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-600"
                        >
                          Use Default
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="min-h-[38px] px-4 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={createBusy}
                    data-testid="uni-create-dept-submit"
                    className="min-h-[38px] px-4 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold hover:opacity-95 disabled:opacity-60"
                  >
                    {createBusy
                      ? 'Creating Portal...'
                      : isSocCreate
                        ? 'Create Society Portal'
                        : 'Create Ready Portal'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* EDIT DEPARTMENT OR SOCIETY & CREDENTIALS MODAL */}
      {editDept && (() => {
        const editPortalType = getPortalType(editDept);
        const editLabels = getPortalRoleLabels(editPortalType);
        const isSocEdit = editPortalType === 'society';
        const hasExistingCreds = Boolean(editDept.passwordHash || editDept.hasCredentials);
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4 overflow-y-auto">
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Manage ${editLabels.portalLabel} Credentials`}
              className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden my-auto"
            >
              <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {isSocEdit
                      ? 'Manage Society Credentials & Handover'
                      : 'Manage Department Email & Password'}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Changing email or password immediately signs out previous sessions for {editDept.departmentName} while keeping all historical records safe.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditDept(null)}
                  aria-label="Close modal"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleEditSubmit} className="p-5 space-y-3.5">
                {editError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{editError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label htmlFor="edit-dept-name" className="block text-xs font-semibold text-slate-700 mb-1">
                      {editLabels.unitLabel} Name
                    </label>
                    <input
                      id="edit-dept-name"
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label htmlFor="edit-dept-code" className="block text-xs font-semibold text-slate-700 mb-1">
                      Short Code
                    </label>
                    <input
                      id="edit-dept-code"
                      type="text"
                      value={editCode}
                      onChange={(e) => setEditCode(e.target.value.toUpperCase())}
                      maxLength={8}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs font-mono text-slate-900"
                    />
                  </div>
                </div>

                {isSocEdit && (
                  <div>
                    <label
                      htmlFor="edit-society-category"
                      className="block text-xs font-semibold text-slate-700 mb-1"
                    >
                      Society Category
                    </label>
                    <select
                      id="edit-society-category"
                      value={editSocietyCategory}
                      onChange={(e) => setEditSocietyCategory(e.target.value as SocietyCategory)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-900"
                    >
                      {SOCIETY_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="edit-dept-prefix" className="block text-xs font-semibold text-slate-700 mb-1">
                      Ref Prefix
                    </label>
                    <input
                      id="edit-dept-prefix"
                      type="text"
                      value={editPrefix}
                      onChange={(e) => setEditPrefix(e.target.value)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs font-mono text-slate-900"
                    />
                  </div>
                  <div>
                    <label htmlFor="edit-dept-hod" className="block text-xs font-semibold text-slate-700 mb-1">
                      {editLabels.headLabel}
                    </label>
                    <input
                      id="edit-dept-hod"
                      type="text"
                      value={editHod}
                      onChange={(e) => setEditHod(e.target.value)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                    />
                  </div>
                  <div>
                    <label htmlFor="edit-dept-coord" className="block text-xs font-semibold text-slate-700 mb-1">
                      {editLabels.coordinatorLabel}
                    </label>
                    <input
                      id="edit-dept-coord"
                      type="text"
                      value={editCoord}
                      onChange={(e) => setEditCoord(e.target.value)}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                    />
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100 space-y-3">
                  <div>
                    <label htmlFor="edit-dept-email" className="block text-xs font-semibold text-slate-700 mb-1">
                      {editLabels.portalLabel} Email
                    </label>
                    <input
                      id="edit-dept-email"
                      type="email"
                      value={editEmail}
                      onChange={(e) => setEditEmail(e.target.value)}
                      placeholder={editLabels.emailPlaceholder}
                      className="w-full min-h-[38px] rounded-lg border border-slate-200 px-3 text-xs text-slate-900"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label htmlFor="edit-dept-pass" className="text-xs font-semibold text-slate-700">
                        New Password {hasExistingCreds ? '(leave blank to keep current)' : '*'}
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setEditPassword(generateStrongPassword());
                          setEditShowPass(true);
                        }}
                        className="text-[11px] font-semibold text-[var(--brand-primary)] hover:underline"
                      >
                        Generate Password
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        id="edit-dept-pass"
                        type={editShowPass ? 'text' : 'password'}
                        value={editPassword}
                        onChange={(e) => setEditPassword(e.target.value)}
                        placeholder={hasExistingCreds ? '••••••••••' : 'Enter initial password'}
                        className="w-full min-h-[38px] rounded-lg border border-slate-200 pl-3 pr-10 text-xs font-mono text-slate-900"
                      />
                      <button
                        type="button"
                        onClick={() => setEditShowPass((v) => !v)}
                        aria-label={editShowPass ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                      >
                        {editShowPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Department / Society Logo Assignment */}
                <div className="pt-2 border-t border-slate-100">
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-full border border-slate-200 bg-white p-1 flex items-center justify-center shrink-0 overflow-hidden">
                        <img
                          src={editLogo || effectiveUniLogo}
                          alt={`${editLabels.unitLabel} logo preview`}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-slate-800">
                          {editLabels.unitLabel} Logo{' '}
                          <span className="text-slate-400 font-normal">(Optional)</span>
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {editLogo
                            ? `Custom ${editLabels.unitLabel.toLowerCase()} logo assigned for this portal.`
                            : 'Using official University Logo by default.'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <label className="min-h-[32px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" />
                        {editLogo ? 'Change' : 'Assign Logo'}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          onChange={(e) => void handleUploadDeptLogo(e, 'edit')}
                          className="sr-only"
                        />
                      </label>
                      {editLogo && (
                        <button
                          type="button"
                          onClick={() => setEditLogo('')}
                          className="min-h-[32px] px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[11px] font-medium text-slate-600"
                        >
                          Use Default
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => onRevokeDepartmentSessions(editDept.id)}
                    className="min-h-[36px] px-3 rounded-lg border border-rose-200 bg-rose-50 text-rose-700 text-xs font-semibold hover:bg-rose-100"
                  >
                    Force Sign-Out All Devices
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setEditDept(null)}
                      className="min-h-[36px] px-3.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={editBusy}
                      className="min-h-[36px] px-4 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold hover:opacity-95 disabled:opacity-60"
                    >
                      {editBusy ? 'Saving...' : 'Save Credentials'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* SHAREABLE CREDENTIALS CONFIRMATION MODAL */}
      {createdCredentials && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${createdCredentials.portalType === 'society' ? 'Society' : 'Department'} Portal Credentials Ready`}
            className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-emerald-700">
                  {createdCredentials.portalType === 'society'
                    ? 'Society Portal Ready'
                    : 'Department Portal Ready'}
                </p>
                <h3 className="text-base font-bold text-slate-900 mt-0.5">
                  {createdCredentials.departmentName}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Share these login details with the{' '}
                  {createdCredentials.portalType === 'society'
                    ? 'society president / faculty advisor'
                    : 'department coordinator'}
                  . Password is stored hashed and cannot be viewed again.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCreatedCredentials(null)}
                aria-label="Close credentials summary"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2 text-xs font-mono">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Portal URL:</span>
                <span className="text-slate-900 truncate">{currentPortalOrigin}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Sign-In Tab:</span>
                <span className="text-slate-900 font-semibold">
                  {createdCredentials.portalType === 'society' ? 'Society' : 'Department'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Email:</span>
                <span className="text-slate-900 font-semibold">{createdCredentials.email}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Password:</span>
                <span className="text-slate-900 font-semibold">{createdCredentials.password}</span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() =>
                  handleCopyText(
                    'cred-invite',
                    `${createdCredentials.portalType === 'society' ? 'Society' : 'Department'} Portal Ready — ${createdCredentials.departmentName}\nPortal Link: ${currentPortalOrigin}\nSelect "${createdCredentials.portalType === 'society' ? 'Society' : 'Department'}" tab\nEmail: ${createdCredentials.email}\nPassword: ${createdCredentials.password}`,
                    'Login invite'
                  )
                }
                className="min-h-[38px] px-4 rounded-lg bg-[var(--brand-primary)] text-white text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-95"
              >
                {copiedKey === 'cred-invite' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                Copy Login Invite
              </button>
              <button
                type="button"
                onClick={() => setCreatedCredentials(null)}
                data-testid="uni-cred-done-btn"
                className="min-h-[38px] px-4 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONFIRM DELETE DIALOG */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={
          isSocietyPortalAccount(deleteTarget)
            ? 'Delete Society Portal?'
            : 'Delete Department Portal?'
        }
        description={
          deleteTarget
            ? `Remove "${deleteTarget.departmentName}" (${deleteTarget.shortCode}) and revoke its ${isSocietyPortalAccount(deleteTarget) ? 'society' : 'department'} portal login credentials immediately?`
            : ''
        }
        confirmLabel="Delete Portal"
        destructive
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (deleteTarget) {
            await onDeleteDepartment(deleteTarget.id);
          }
          setDeleteTarget(null);
        }}
      />
    </div>
  );
};
