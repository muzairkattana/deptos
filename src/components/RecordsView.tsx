import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Award,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Edit3,
  Eye,
  FileArchive,
  FileImage,
  ImagePlus,
  LayoutGrid,
  Mail,
  MessageSquare,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  ScanText,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Table2,
  Trash2,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import type {
  CertificateDeliveryStatus,
  DeptForm,
  DeptSettings,
  ExternalRecordFilter,
  FormRecord,
  PaymentMethod,
  PaymentStatus,
  RecordAttachment,
  RecordPaymentInfo,
  RecordStatus,
  WorkspaceRole,
} from '../types';
import {
  detectDuplicateRecords,
  extractParticipantName,
  extractRecordPhone,
  filterAndSortRecords,
  isEmailFormField,
  isEmailValue,
  validateRecordInput,
} from '../utils/deptLogic';
import {
  getResponderVisibleFields,
  injectAutoSubmissionTimestamps,
  isAutoSubmissionTimestampField,
} from '../utils/importTimestampParser';
import { dispatchParticipantCertificate } from '../services/certificateDispatch';
import {
  createDefaultCertificateConfig,
  downloadAllCertificatesPdf,
  hasUploadedCertificateTemplate,
  normalizeCertificateConfig,
} from '../utils/certificateEngine';
import { readAndCompressImage } from '../utils/imageUpload';
import { ConfirmDialog } from './ConfirmDialog';
import { RecordDetailModal } from './RecordDetailModal';
import { CertificatePreviewModal } from './CertificatePreviewModal';
import { CandidateQrModal } from './CandidateQrModal';
import {
  BatchCertificateExportModal,
  type BatchExportDocumentType,
} from './BatchCertificateExportModal';
import { ParticipantFieldValue } from './ParticipantFieldValue';
import { ColumnFilterHeader } from './ColumnFilterHeader';
import {
  applyColumnFiltersAndSort,
  countActiveColumnFilters,
  getUniqueColumnValues,
  inferColumnFilterKind,
  type ColumnFilterMap,
  type ColumnFilterRule,
  type ColumnSortSpec,
  type FilterableColumnDef,
} from '../utils/tableColumnFilterEngine';
import {
  PaymentActionModal,
  type PaymentModalInitialMode,
} from './PaymentActionModal';
import {
  buildPaymentWhatsAppNotice,
  computePaymentSummary,
  detectPaymentFromRecordData,
  formatMoney,
  getEffectivePayment,
  inferSuggestedFeeAmount,
  markRecordPaid,
  markRecordRefunded,
  normalizeFormPaymentConfig,
  PAYMENT_METHODS,
  resetRecordUnpaid,
  resolveQuickPayParams,
  sanitizeAmount,
  sanitizeDecimalInput,
  type DetectedSubmissionPayment,
} from '../utils/paymentLedger';
import { getRecordAttendance } from '../utils/attendanceEngine';
import {
  computeDepartmentAnalytics,
  groupRecordsByDepartment,
  resolveDepartmentFieldId,
} from '../utils/departmentAnalytics';
import { DepartmentBreakdownPanel } from './DepartmentBreakdownPanel';

interface RecordsViewProps {
  forms: DeptForm[];
  records: FormRecord[];
  selectedFormId: string;
  settings: DeptSettings;
  role?: WorkspaceRole;
  isSyncingCloud?: boolean;
  onSyncCloud?: () => void;
  externalFilter?: ExternalRecordFilter | null;
  onClearExternalFilter?: () => void;
  focusRecordId?: string | null;
  onConsumeFocusRecord?: () => void;
  onSelectForm: (formId: string) => void;
  onUpdateForm?: (form: DeptForm) => void;
  onAddRecord: (
    formId: string,
    data: Record<string, string>,
    status: RecordStatus,
    notes?: string,
    attachments?: RecordAttachment[]
  ) => void;
  onUpdateRecord: (record: FormRecord) => void;
  onDeleteRecords: (recordIds: string[]) => void;
  onOpenExport: (formId: string, filteredRecords?: FormRecord[]) => void;
  onOpenBulkEmail?: (params: { formId: string; selectedRecordIds?: string[] }) => void;
  onOpenFileImporter?: () => void;
  onOpenPageScanner?: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

export const RecordsView: React.FC<RecordsViewProps> = ({
  forms,
  records,
  selectedFormId,
  settings,
  role = 'Admin',
  isSyncingCloud = false,
  onSyncCloud,
  externalFilter,
  onClearExternalFilter,
  focusRecordId,
  onConsumeFocusRecord,
  onSelectForm,
  onUpdateForm,
  onAddRecord,
  onUpdateRecord,
  onDeleteRecords,
  onOpenExport,
  onOpenBulkEmail,
  onOpenFileImporter,
  onOpenPageScanner,
  onToast,
}) => {
  const readOnly = role === 'Viewer';
  const [viewMode, setViewMode] = useState<'cards' | 'table'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'cards' : 'table'
  );
  const [search, setSearch] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('All');
  const [columnFilters, setColumnFilters] = useState<ColumnFilterMap>({});
  const [columnSort, setColumnSort] = useState<ColumnSortSpec | null>(null);
  const [statusFilter, setStatusFilter] = useState('All');
  const [attendanceFilter, setAttendanceFilter] = useState<'All' | 'Present' | 'Absent'>('All');
  const [departmentFilter, setDepartmentFilter] = useState<string | null>(null);
  const [groupByDepartment, setGroupByDepartment] = useState(false);
  const [certFilter, setCertFilter] = useState<'All' | CertificateDeliveryStatus>('All');
  const [paymentFilter, setPaymentFilter] = useState<'All' | PaymentStatus>('All');
  const [duplicatesOnly, setDuplicatesOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'submittedAt' | 'name' | 'status'>('submittedAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<25 | 50 | 100>(25);

  // Selection, Certificate Modal, Shareable QR Modal, Payment Modal & CRUD Drawer
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [detailRecordId, setDetailRecordId] = useState<string | null>(null);
  const [certPreviewRecordId, setCertPreviewRecordId] = useState<string | null>(null);
  const [qrModalRecordId, setQrModalRecordId] = useState<string | null>(null);
  const [paymentModalTarget, setPaymentModalTarget] = useState<{
    recordId: string;
    mode: PaymentModalInitialMode;
  } | null>(null);
  const [editingFeeInline, setEditingFeeInline] = useState(false);
  const [inlineFeeInput, setInlineFeeInput] = useState('');
  const [confirmBulkCertOpen, setConfirmBulkCertOpen] = useState(false);
  const [bulkSendingCerts, setBulkSendingCerts] = useState(false);
  const [bulkDownloadingCerts, setBulkDownloadingCerts] = useState(false);
  const [batchExportOpen, setBatchExportOpen] = useState(false);
  const [batchExportDocType, setBatchExportDocType] =
    useState<BatchExportDocumentType>('certificates');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState<FormRecord | null>(null);
  const [draftData, setDraftData] = useState<Record<string, string>>({});
  const [draftStatus, setDraftStatus] = useState<RecordStatus>('Verified');
  const [draftNotes, setDraftNotes] = useState('');
  const [draftAttachments, setDraftAttachments] = useState<RecordAttachment[]>([]);
  const [draftUploadKind, setDraftUploadKind] = useState<RecordAttachment['kind']>('photo');
  const [draftUploading, setDraftUploading] = useState(false);
  const [draftErrors, setDraftErrors] = useState<Record<string, string>>({});
  const drawerFileRef = useRef<HTMLInputElement | null>(null);

  // Confirmations
  const [deleteTargetIds, setDeleteTargetIds] = useState<string[] | null>(null);

  const activeForm = forms.find((f) => f.id === selectedFormId) || forms[0] || null;

  // Apply external filter triggered by Dashboard quick-view, University portal, or AI Copilot
  useEffect(() => {
    if (!externalFilter) return;
    if (externalFilter.formId) onSelectForm(externalFilter.formId);
    setDepartmentFilter(externalFilter.departmentKey || null);
    setSemesterFilter('All');
    setStatusFilter(externalFilter.statusFilter || 'All');
    setAttendanceFilter(externalFilter.attendanceFilter || 'All');
    setPaymentFilter(externalFilter.paymentFilter || 'All');
    setCertFilter(externalFilter.certificateFilter || 'All');
    if (typeof externalFilter.groupByDepartment === 'boolean') {
      setGroupByDepartment(externalFilter.groupByDepartment);
    }
    setSearch(typeof externalFilter.search === 'string' ? externalFilter.search : '');
    setDuplicatesOnly(Boolean(externalFilter.duplicatesOnly));
  }, [externalFilter, onSelectForm]);

  // Open a specific candidate record immediately (e.g., from Dashboard Recent Submissions or QR Scanner)
  useEffect(() => {
    if (!focusRecordId) return;
    const target = records.find((r) => r.id === focusRecordId);
    if (!target) return;
    onSelectForm(target.formId);
    setSearch('');
    setSemesterFilter('All');
    setStatusFilter('All');
    setAttendanceFilter('All');
    setPaymentFilter('All');
    setDepartmentFilter(null);
    setCertFilter('All');
    setDuplicatesOnly(false);
    setDetailRecordId(target.id);
    onConsumeFocusRecord?.();
  }, [focusRecordId, onConsumeFocusRecord, onSelectForm, records]);

  const formRecords = useMemo(
    () => (activeForm ? records.filter((r) => r.formId === activeForm.id) : []),
    [activeForm, records]
  );

  const departmentSummary = useMemo(
    () => computeDepartmentAnalytics(formRecords, activeForm),
    [formRecords, activeForm]
  );

  const hasExplicitDeptColumn = useMemo(
    () => Boolean(resolveDepartmentFieldId(activeForm)),
    [activeForm]
  );

  // Reset department filter when switching forms (unless currently carried in externalFilter)
  useEffect(() => {
    if (externalFilter?.departmentKey && externalFilter.formId === activeForm?.id) {
      return;
    }
    setDepartmentFilter(null);
  }, [activeForm?.id]);

  const duplicateGroups = useMemo(
    () => (settings.autoDuplicateCheck ? detectDuplicateRecords(formRecords) : []),
    [formRecords, settings.autoDuplicateCheck]
  );

  const duplicateIdSet = useMemo(() => {
    const s = new Set<string>();
    duplicateGroups.forEach((g) => g.recordIds.forEach((id) => s.add(id)));
    return s;
  }, [duplicateGroups]);

  const hasActiveFormCertTemplate =
    Boolean(activeForm?.certificateConfig?.enabled) &&
    hasUploadedCertificateTemplate(activeForm?.certificateConfig, activeForm?.id);

  const getEffectiveCertStatus = (rec: FormRecord): CertificateDeliveryStatus => {
    if (rec.certificateStatus) return rec.certificateStatus;
    return hasActiveFormCertTemplate ? 'Pending' : 'Not Enabled';
  };

  const pendingCertRecords = useMemo(
    () =>
      formRecords.filter((r) => {
        const st = getEffectiveCertStatus(r);
        return st === 'Pending' || st === 'Failed' || st === 'Queued';
      }),
    [formRecords, hasActiveFormCertTemplate]
  );

  const activePaymentConfig = useMemo(
    () => normalizeFormPaymentConfig(activeForm?.paymentConfig),
    [activeForm?.paymentConfig]
  );

  const detectedPaymentsById = useMemo(() => {
    const map = new Map<string, DetectedSubmissionPayment>();
    for (const rec of formRecords) {
      map.set(rec.id, detectPaymentFromRecordData(rec, activeForm));
    }
    return map;
  }, [formRecords, activeForm]);

  const suggestedFeeAmount = useMemo(
    () => inferSuggestedFeeAmount(formRecords, activeForm),
    [formRecords, activeForm]
  );

  const paymentSummary = useMemo(
    () =>
      computePaymentSummary(formRecords, {
        ...activePaymentConfig,
        amount: activePaymentConfig.amount > 0 ? activePaymentConfig.amount : suggestedFeeAmount,
      }),
    [formRecords, activePaymentConfig, suggestedFeeAmount]
  );

  const unpaidDetectedRecords = useMemo(
    () =>
      formRecords.filter((rec) => {
        if (getEffectivePayment(rec).status !== 'Unpaid') return false;
        const det = detectedPaymentsById.get(rec.id);
        return Boolean(det?.detected);
      }),
    [formRecords, detectedPaymentsById]
  );

  const paidAwaitingRefundRecords = useMemo(
    () => formRecords.filter((rec) => getEffectivePayment(rec).status === 'Paid'),
    [formRecords]
  );

  const [lastPaymentUndo, setLastPaymentUndo] = useState<{
    label: string;
    snapshots: Array<{ recordId: string; prevPayment?: RecordPaymentInfo }>;
  } | null>(null);
  const [bulkPaymentPanel, setBulkPaymentPanel] = useState<'pay' | 'repay' | null>(null);
  const [bulkPayMethod, setBulkPayMethod] = useState<PaymentMethod>('EasyPaisa');
  const [bulkPayAmountInput, setBulkPayAmountInput] = useState('');
  const [quickPayMode, setQuickPayMode] = useState(false);
  const [quickPayMethod, setQuickPayMethod] = useState<PaymentMethod>('Cash');

  const refundModeActive = Boolean(
    activeForm?.paymentConfig?.refundable === true || paymentSummary.refundedCount > 0
  );
  const collectionPercent =
    paymentSummary.totalParticipants > 0
      ? Math.round((paymentSummary.everPaidCount / paymentSummary.totalParticipants) * 100)
      : 0;

  const sequenceNumberById = useMemo(() => {
    const map = new Map<string, number>();
    formRecords.forEach((rec, idx) => {
      map.set(rec.id, idx + 1);
    });
    return map;
  }, [formRecords]);

  const recordFilterColumns = useMemo<FilterableColumnDef<FormRecord>[]>(() => {
    if (!activeForm) return [];
    const cols: FilterableColumnDef<FormRecord>[] = [
      {
        id: '__seq__',
        label: '#',
        kind: 'sequence',
        getValue: (rec, idx) => String(sequenceNumberById.get(rec.id) ?? idx + 1),
        getNumericValue: (rec, idx) => sequenceNumberById.get(rec.id) ?? idx + 1,
      },
    ];

    for (const field of activeForm.fields) {
      const sampleValues = formRecords
        .slice(0, 30)
        .map((r) => String(r.data[field.id] ?? '').trim())
        .filter(Boolean);
      const kind = inferColumnFilterKind(field.type, field.label, sampleValues);
      cols.push({
        id: `field:${field.id}`,
        label: field.label,
        kind,
        getValue: (rec) => String(rec.data[field.id] ?? '').trim(),
      });
    }

    cols.push(
      {
        id: '__dept__',
        label: 'Department',
        kind: 'department',
        getValue: (rec) => departmentSummary.recordDepartmentMap[rec.id]?.name || '',
      },
      {
        id: '__payment__',
        label: 'Payment & Refund',
        kind: 'status',
        getValue: (rec) => {
          const p = getEffectivePayment(rec);
          return p.amountPaid > 0 ? `${p.status} (${p.amountPaid})` : p.status;
        },
        getNumericValue: (rec) => getEffectivePayment(rec).amountPaid || 0,
      },
      {
        id: '__attendance__',
        label: 'Attendance',
        kind: 'status',
        getValue: (rec) => getRecordAttendance(rec).status,
      },
      {
        id: '__status__',
        label: 'Status',
        kind: 'status',
        getValue: (rec) => rec.status,
      },
      {
        id: '__cert__',
        label: 'Certificate',
        kind: 'status',
        getValue: (rec) => getEffectiveCertStatus(rec),
      },
      {
        id: '__submitted__',
        label: 'Submitted At',
        kind: 'datetime',
        getValue: (rec) => (rec.submittedAt ? new Date(rec.submittedAt).toLocaleString() : ''),
        getTimestamp: (rec) => {
          const ts = Date.parse(rec.submittedAt);
          return Number.isNaN(ts) ? null : ts;
        },
      }
    );
    return cols;
  }, [activeForm, formRecords, sequenceNumberById, departmentSummary.recordDepartmentMap]);

  const recordColumnDefMap = useMemo(() => {
    const map = new Map<string, FilterableColumnDef<FormRecord>>();
    for (const col of recordFilterColumns) map.set(col.id, col);
    return map;
  }, [recordFilterColumns]);

  const uniqueColumnValuesMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const col of recordFilterColumns) {
      map.set(col.id, getUniqueColumnValues(formRecords, col));
    }
    return map;
  }, [recordFilterColumns, formRecords]);

  const activeColumnFilterCount = useMemo(
    () => countActiveColumnFilters(columnFilters),
    [columnFilters]
  );

  const handleChangeColumnFilter = (columnId: string, nextRule: ColumnFilterRule | null) => {
    setColumnFilters((prev) => {
      const next = { ...prev };
      if (!nextRule) {
        delete next[columnId];
      } else {
        next[columnId] = nextRule;
      }
      return next;
    });
  };

  useEffect(() => {
    setColumnFilters({});
    setColumnSort(null);
  }, [activeForm?.id]);

  const visibleRecords = useMemo(() => {
    const base = filterAndSortRecords(formRecords, {
      search,
      semester: semesterFilter,
      status: statusFilter,
      sortBy,
      sortDir,
    });
    const preFiltered = base.filter((rec) => {
      if (
        departmentFilter &&
        departmentSummary.recordDepartmentMap[rec.id]?.key !== departmentFilter
      ) {
        return false;
      }
      if (attendanceFilter !== 'All' && getRecordAttendance(rec).status !== attendanceFilter) {
        return false;
      }
      if (certFilter !== 'All' && getEffectiveCertStatus(rec) !== certFilter) {
        return false;
      }
      if (paymentFilter !== 'All' && getEffectivePayment(rec).status !== paymentFilter) {
        return false;
      }
      if (duplicatesOnly && !duplicateIdSet.has(rec.id)) {
        return false;
      }
      return true;
    });
    return applyColumnFiltersAndSort(preFiltered, recordFilterColumns, columnFilters, columnSort);
  }, [
    formRecords,
    search,
    semesterFilter,
    statusFilter,
    attendanceFilter,
    departmentFilter,
    departmentSummary.recordDepartmentMap,
    certFilter,
    paymentFilter,
    duplicatesOnly,
    duplicateIdSet,
    sortBy,
    sortDir,
    activeForm?.certificateConfig?.enabled,
    recordFilterColumns,
    columnFilters,
    columnSort,
  ]);

  const totalPages = Math.max(1, Math.ceil(visibleRecords.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedRecords = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return visibleRecords.slice(start, start + pageSize);
  }, [visibleRecords, safePage, pageSize]);

  const groupedPaginatedRecords = useMemo(
    () => (groupByDepartment ? groupRecordsByDepartment(paginatedRecords, activeForm) : []),
    [groupByDepartment, paginatedRecords, activeForm]
  );

  useEffect(() => {
    setPage(1);
  }, [
    activeForm?.id,
    search,
    semesterFilter,
    statusFilter,
    attendanceFilter,
    departmentFilter,
    certFilter,
    paymentFilter,
    duplicatesOnly,
    pageSize,
    columnFilters,
    columnSort,
  ]);

  const handleSaveRecordPayment = (rec: FormRecord, nextPayment: RecordPaymentInfo) => {
    const who = activeForm ? extractParticipantName(rec, activeForm) : rec.id;
    setLastPaymentUndo({
      label: who,
      snapshots: [{ recordId: rec.id, prevPayment: rec.payment }],
    });
    onUpdateRecord({
      ...rec,
      payment: nextPayment,
      syncState: 'Synced',
    });
    const cur = activePaymentConfig.currency;
    if (nextPayment.status === 'Refunded') {
      onToast(
        `Repaid ${who}: ${formatMoney(nextPayment.refundAmount ?? nextPayment.amountPaid, cur)}${
          nextPayment.refundMethod ? ` via ${nextPayment.refundMethod}` : ''
        }.`,
        'success'
      );
    } else if (nextPayment.status === 'Paid') {
      onToast(
        `Paid ${who}: ${formatMoney(nextPayment.amountPaid, cur)}${
          nextPayment.paymentMethod ? ` via ${nextPayment.paymentMethod}` : ''
        }.`,
        'success'
      );
    } else {
      onToast(`Marked ${who} as Unpaid.`, 'info');
    }
  };

  // 1-Tap Quick Pay (uses coordinator's chosen default method & form fee automatically)
  const handleQuickPayRecord = (rec: FormRecord) => {
    const resolved = resolveQuickPayParams(rec, activeForm, suggestedFeeAmount, quickPayMethod);
    if (resolved.amountPaid <= 0 && !resolved.detected.detected) {
      setPaymentModalTarget({ recordId: rec.id, mode: 'pay' });
      return;
    }
    const next = markRecordPaid(rec.payment, {
      amountPaid: resolved.amountPaid,
      method: resolved.detected.method || quickPayMethod,
      reference: resolved.reference,
    });
    handleSaveRecordPayment(rec, next);
  };

  // 1-Tap Toggle Paid / Unpaid in Quick Pay Checklist mode
  const handleToggleQuickPayStatus = (rec: FormRecord) => {
    const eff = getEffectivePayment(rec);
    if (eff.status === 'Paid') {
      handleSaveRecordPayment(rec, resetRecordUnpaid());
      return;
    }
    handleQuickPayRecord(rec);
  };

  // 1-Click Export Payment Sheet CSV
  const handleExportPaymentsCsv = () => {
    if (!activeForm || formRecords.length === 0) {
      onToast('No participant records to export yet.', 'info');
      return;
    }
    const esc = (v: unknown) => {
      let raw = String(v ?? '');
      const isIntlPhone =
        raw.startsWith('+') &&
        /^[+\d()\s.-]{7,24}$/.test(raw) &&
        raw.replace(/\D/g, '').length >= 7 &&
        raw.replace(/\D/g, '').length <= 15;
      if (!isIntlPhone && /^[=+\-@\t\r]/.test(raw)) {
        raw = `'${raw}`;
      }
      const s = raw.replace(/"/g, '""');
      return /[",\r\n]/.test(raw) ? `"${s}"` : s;
    };
    const headers = [
      'Participant Name',
      'Reg No',
      'Phone',
      'Payment Status',
      `Amount Paid (${activePaymentConfig.currency})`,
      'Payment Method',
      'Reference / Txn ID',
      'Paid At',
      ...(refundModeActive
        ? [`Refund Amount (${activePaymentConfig.currency})`, 'Refund Method', 'Refunded At']
        : []),
    ];
    const rows = visibleRecords.map((rec) => {
      const eff = getEffectivePayment(rec);
      const name = extractParticipantName(rec, activeForm);
      const regNo = rec.data.regNo || rec.verificationCode || '';
      const phone = extractRecordPhone(rec, activeForm) || '';
      return [
        name,
        regNo,
        phone,
        eff.status === 'Refunded' ? 'Refunded' : eff.status,
        eff.amountPaid || 0,
        eff.paymentMethod || '',
        eff.paymentReference || '',
        eff.paidAt ? new Date(eff.paidAt).toLocaleString() : '',
        ...(refundModeActive
          ? [
              eff.refundAmount ?? 0,
              eff.refundMethod || '',
              eff.refundedAt ? new Date(eff.refundedAt).toLocaleString() : '',
            ]
          : []),
      ]
        .map(esc)
        .join(',');
    });
    const csv = `\uFEFF${[headers.map(esc).join(','), ...rows].join('\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeForm.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-payments.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast(`Exported payment sheet (${visibleRecords.length} rows).`, 'success');
  };

  // 1-Tap Quick Repay (refunds full paid amount via original or default method immediately)
  const handleQuickRepayRecord = (rec: FormRecord) => {
    const eff = getEffectivePayment(rec);
    const refundAmt = eff.amountPaid > 0 ? eff.amountPaid : suggestedFeeAmount;
    const next = markRecordRefunded(rec.payment, {
      refundAmount: refundAmt,
      method: eff.paymentMethod || quickPayMethod || 'EasyPaisa',
    });
    handleSaveRecordPayment(rec, next);
  };

  // 1-Tap Confirm All Auto-Detected Payments from Form Columns
  const handleConfirmAllDetected = () => {
    if (unpaidDetectedRecords.length === 0) return;
    const snapshots: Array<{ recordId: string; prevPayment?: RecordPaymentInfo }> = [];
    for (const rec of unpaidDetectedRecords) {
      snapshots.push({ recordId: rec.id, prevPayment: rec.payment });
      const resolved = resolveQuickPayParams(rec, activeForm, suggestedFeeAmount, 'Cash');
      const next =
        resolved.detected.suggestedStatus === 'Refunded'
          ? markRecordRefunded(rec.payment, {
              refundAmount: resolved.amountPaid,
              method: resolved.method,
              reference: resolved.reference,
            })
          : markRecordPaid(rec.payment, {
              amountPaid: resolved.amountPaid,
              method: resolved.method,
              reference: resolved.reference,
            });
      onUpdateRecord({
        ...rec,
        payment: next,
        syncState: 'Synced',
      });
    }
    setLastPaymentUndo({
      label: `${unpaidDetectedRecords.length} detected payments`,
      snapshots,
    });
    onToast(
      `Confirmed ${unpaidDetectedRecords.length} auto-detected payment(s) in 1 click.`,
      'success'
    );
  };

  // Bulk Mark Paid or Bulk Mark Repaid (for selected rows or all unpaid/paid rows)
  const handleBulkPaymentAction = (
    action: 'pay' | 'repay',
    targetRecords: FormRecord[],
    methodOverride?: PaymentMethod,
    amountOverride?: number
  ) => {
    if (targetRecords.length === 0) return;
    const snapshots: Array<{ recordId: string; prevPayment?: RecordPaymentInfo }> = [];
    let updatedCount = 0;

    for (const rec of targetRecords) {
      const eff = getEffectivePayment(rec);
      if (action === 'pay' && eff.status !== 'Unpaid') continue;
      if (action === 'repay' && eff.status !== 'Paid') continue;

      snapshots.push({ recordId: rec.id, prevPayment: rec.payment });
      if (action === 'pay') {
        const resolved = resolveQuickPayParams(
          rec,
          activeForm,
          amountOverride && amountOverride > 0 ? amountOverride : suggestedFeeAmount,
          methodOverride || 'Cash'
        );
        const amt =
          resolved.detected.amount > 0
            ? resolved.detected.amount
            : amountOverride && amountOverride > 0
              ? amountOverride
              : resolved.amountPaid;
        const next = markRecordPaid(rec.payment, {
          amountPaid: amt,
          method: resolved.detected.method || methodOverride || resolved.method,
          reference: resolved.reference,
        });
        onUpdateRecord({ ...rec, payment: next, syncState: 'Synced' });
      } else {
        const refundAmt =
          amountOverride && amountOverride > 0
            ? amountOverride
            : eff.amountPaid > 0
              ? eff.amountPaid
              : suggestedFeeAmount;
        const next = markRecordRefunded(rec.payment, {
          refundAmount: refundAmt,
          method: methodOverride || eff.paymentMethod || 'EasyPaisa',
        });
        onUpdateRecord({ ...rec, payment: next, syncState: 'Synced' });
      }
      updatedCount += 1;
    }

    if (updatedCount === 0) {
      onToast(
        action === 'pay'
          ? 'No unpaid students in selection.'
          : 'No paid students awaiting refund in selection.',
        'info'
      );
      return;
    }

    setLastPaymentUndo({
      label: `${updatedCount} student(s)`,
      snapshots,
    });
    setBulkPaymentPanel(null);
    onToast(
      action === 'pay'
        ? `Marked ${updatedCount} student(s) Paid.`
        : `Marked ${updatedCount} student(s) Repaid / Refunded.`,
      'success'
    );
  };

  const handleUndoLastPaymentAction = () => {
    if (!lastPaymentUndo) return;
    const recMap = new Map(records.map((r) => [r.id, r]));
    for (const snap of lastPaymentUndo.snapshots) {
      const target = recMap.get(snap.recordId);
      if (!target) continue;
      onUpdateRecord({
        ...target,
        payment: snap.prevPayment,
        syncState: 'Synced',
      });
    }
    onToast(`Undid payment update for ${lastPaymentUndo.label}.`, 'info');
    setLastPaymentUndo(null);
  };

  const executeBulkSendPendingCerts = async () => {
    setConfirmBulkCertOpen(false);
    if (!activeForm || pendingCertRecords.length === 0) return;
    setBulkSendingCerts(true);
    let sentCount = 0;
    let failCount = 0;
    let lastError = '';
    try {
      for (let i = 0; i < pendingCertRecords.length; i++) {
        const rec = pendingCertRecords[i];
        const res = await dispatchParticipantCertificate({
          form: activeForm,
          record: rec,
          settings,
          origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        });
        if (res.status === 'Sent') {
          sentCount += 1;
          onUpdateRecord({
            ...rec,
            certificateStatus: 'Sent',
            certificateId: res.certificateId,
            certificateSentAt: new Date().toISOString(),
            certificateError: undefined,
          });
        } else {
          failCount += 1;
          if (res.error) lastError = res.error;
          onUpdateRecord({
            ...rec,
            certificateStatus: 'Failed',
            certificateId: res.certificateId,
            certificateError: res.error,
          });
        }
        // Polite 250ms pacing to avoid Gmail / Apps Script rate-limit bursts
        if (i < pendingCertRecords.length - 1) {
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      if (sentCount > 0 && failCount === 0) {
        onToast(`Sent ${sentCount} certificate(s) successfully.`, 'success');
      } else if (sentCount > 0) {
        onToast(
          `Sent ${sentCount} certificate(s); ${failCount} failed${lastError ? ` (${lastError})` : ''}.`,
          'warning'
        );
      } else {
        onToast(
          lastError ||
            `Could not dispatch ${failCount} certificate(s). Check email service connection or participant email addresses.`,
          'warning'
        );
      }
    } finally {
      setBulkSendingCerts(false);
    }
  };

  const openCreateDrawer = () => {
    setEditingRecord(null);
    setDraftData({});
    setDraftStatus('Verified');
    setDraftNotes('');
    setDraftAttachments([]);
    setDraftErrors({});
    setDrawerOpen(true);
  };

  const openEditDrawer = (rec: FormRecord) => {
    setEditingRecord(rec);
    setDraftData({ ...rec.data });
    setDraftStatus(rec.status);
    setDraftNotes(rec.notes || '');
    setDraftAttachments(rec.attachments || []);
    setDraftErrors({});
    setDrawerOpen(true);
  };

  const handleDraftImageUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setDraftUploading(true);
    try {
      const added: RecordAttachment[] = [];
      for (const file of Array.from(files).slice(0, 4)) {
        const att = await readAndCompressImage(file, draftUploadKind);
        added.push(att);
      }
      setDraftAttachments((prev) => [...added, ...prev]);
      onToast(`Attached ${added.length} image(s) to record.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to attach image.', 'error');
    } finally {
      setDraftUploading(false);
      if (drawerFileRef.current) drawerFileRef.current.value = '';
    }
  };

  const handleSaveRecord = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeForm) return;
    const errs = validateRecordInput(activeForm, draftData);
    if (Object.keys(errs).length > 0) {
      setDraftErrors(errs);
      onToast('Please fix highlighted required fields.', 'warning');
      return;
    }

    const stampedData = injectAutoSubmissionTimestamps(activeForm, draftData, {
      preserveExisting: Boolean(editingRecord),
    }).data;

    if (editingRecord) {
      onUpdateRecord({
        ...editingRecord,
        data: stampedData,
        status: draftStatus,
        notes: draftNotes,
        attachments: draftAttachments,
        syncState: 'Synced',
      });
      onToast('Record updated live.', 'success');
    } else {
      onAddRecord(activeForm.id, stampedData, draftStatus, draftNotes, draftAttachments);
      onToast('New record saved live.', 'success');
    }
    setDrawerOpen(false);
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const toggleSelectAll = () => {
    if (selectedIds.length === visibleRecords.length && visibleRecords.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(visibleRecords.map((r) => r.id));
    }
  };

  const rowPadClass = settings.tableDensity === 'compact' ? 'py-2' : 'py-3.5';

  return (
    <div className="space-y-5">
      {/* Header & Form Switcher */}
      <section className="rounded-[24px] bg-white border border-slate-200/90 shadow-[0_1px_2px_rgba(15,23,42,0.03),0_10px_28px_-20px_rgba(15,23,42,0.12)] overflow-hidden">
        <div className="bg-luminous-banner px-5 sm:px-6 py-5 text-slate-900 border-b border-sky-200/75 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <h1 className="font-display fluid-hero-title font-bold text-slate-900 tracking-tight truncate">
                Records &amp; Tables
              </h1>
              <p className="text-xs text-slate-600 mt-1">
                Separate table per form ·{' '}
                <span className="font-mono-tabular font-semibold text-slate-900">{forms.length}</span> tables ·{' '}
                <span className="font-mono-tabular font-semibold text-slate-900">{formRecords.length}</span> rows
              </p>
            </div>
            {(onOpenFileImporter || onOpenPageScanner) && (
              <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto shrink-0">
                {onOpenFileImporter && (
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={onOpenFileImporter}
                    className="min-h-[42px] px-3 sm:px-3.5 py-2 rounded-xl border border-sky-200/95 bg-white hover:bg-slate-50 text-slate-900 text-xs font-semibold shadow-2xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-40"
                  >
                    <Upload className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                    Import File
                  </button>
                )}
                {onOpenPageScanner && (
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={onOpenPageScanner}
                    className="min-h-[42px] px-3 sm:px-3.5 py-2 rounded-xl border border-sky-200/95 bg-white hover:bg-slate-50 text-slate-900 text-xs font-semibold shadow-2xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-40"
                  >
                    <ScanText className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                    Scan Page
                  </button>
                )}
              </div>
            )}
          </div>

          {forms.length > 0 && (
            <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
              {forms.map((f) => {
                const isSelected = f.id === activeForm?.id;
                const rowCount = records.filter((r) => r.formId === f.id).length;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      onSelectForm(f.id);
                      setSelectedIds([]);
                    }}
                    className={`min-h-[40px] px-3.5 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
                      isSelected
                        ? 'bg-[var(--brand-primary)] border-[var(--brand-primary)] text-white shadow-xs'
                        : 'bg-white/90 border-sky-200/90 text-slate-700 hover:bg-white hover:text-slate-950'
                    }`}
                  >
                    <Table2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="max-w-[200px] truncate">{f.title || 'Untitled Table'}</span>
                    <span
                      className={`font-mono-tabular text-[11px] ${
                        isSelected ? 'text-white/85' : 'text-slate-500'
                      }`}
                    >
                      ({rowCount})
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div className="p-4 sm:p-5 space-y-4">
        <div className="flex flex-col gap-3">
          {/* Organized Responsive Action Toolbar: Symmetrical 2-column grid on mobile, crisp inline toolbar on desktop */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:flex lg:flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={openCreateDrawer}
              disabled={readOnly || !activeForm}
              className="col-span-2 sm:col-span-1 lg:order-last min-h-[42px] px-4 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shadow-xs transition-colors"
            >
              <Plus className="w-4 h-4 shrink-0" />
              Add Record
            </button>

            <button
              type="button"
              data-testid="records-download-all-certs-btn"
              onClick={async () => {
                if (!activeForm || formRecords.length === 0) return;
                if (!hasUploadedCertificateTemplate(activeForm.certificateConfig, activeForm.id)) {
                  onToast(
                    `Upload a certificate template in Forms → ${activeForm.title} → Certificates first.`,
                    'warning'
                  );
                  return;
                }
                setBulkDownloadingCerts(true);
                try {
                  const certCfg = normalizeCertificateConfig(
                    activeForm.certificateConfig ||
                      createDefaultCertificateConfig(activeForm, settings)
                  );
                  const { fileName, count } = await downloadAllCertificatesPdf({
                    form: activeForm,
                    records: formRecords,
                    settings,
                    config: certCfg,
                    origin: window.location.origin,
                    nameOnly: true,
                  });
                  onToast(
                    `Downloaded ${count} Name-Only certificate(s): ${fileName}`,
                    'success'
                  );
                } catch (err) {
                  onToast(
                    err instanceof Error ? err.message : 'Bulk certificate export failed.',
                    'error'
                  );
                } finally {
                  setBulkDownloadingCerts(false);
                }
              }}
              disabled={!activeForm || formRecords.length === 0 || bulkDownloadingCerts}
              className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-45 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Award className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
              <span className="truncate">
                {bulkDownloadingCerts ? 'Exporting…' : `All Certs (${formRecords.length})`}
              </span>
            </button>

            <button
              type="button"
              data-testid="records-batch-export-btn"
              onClick={() => {
                setBatchExportDocType('certificates');
                setBatchExportOpen(true);
              }}
              disabled={!activeForm}
              title="Generate a single ZIP file containing individual PDF certificates for selected participants"
              className="min-h-[42px] px-3 py-2 rounded-xl border border-sky-200 bg-sky-50/85 hover:bg-sky-100/80 disabled:opacity-45 text-sky-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <FileArchive className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
              <span className="truncate">
                Certs ZIP{selectedIds.length > 0 ? ` (${selectedIds.length})` : ''}
              </span>
            </button>

            <button
              type="button"
              data-testid="records-batch-badges-btn"
              onClick={() => {
                setBatchExportDocType('badges');
                setBatchExportOpen(true);
              }}
              disabled={!activeForm || formRecords.length === 0}
              title="Generate a single ZIP file containing official QR Verification Badges (PNG & PDF) for selected participants"
              className="min-h-[42px] px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50/85 hover:bg-emerald-100/80 disabled:opacity-45 text-emerald-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <span className="truncate">
                Badges ZIP{selectedIds.length > 0 ? ` (${selectedIds.length})` : ''}
              </span>
            </button>

            {onOpenBulkEmail && (
              <button
                type="button"
                data-testid="records-bulk-email-btn"
                onClick={() =>
                  activeForm &&
                  onOpenBulkEmail({
                    formId: activeForm.id,
                    selectedRecordIds: selectedIds.length > 0 ? selectedIds : undefined,
                  })
                }
                disabled={!activeForm || formRecords.length === 0}
                title="Send announcements, verification badges, certificates, or links to these participants"
                className="min-h-[42px] px-3 py-2 rounded-xl border border-indigo-200 bg-indigo-50/85 hover:bg-indigo-100/80 disabled:opacity-45 text-indigo-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Mail className="w-4 h-4 text-indigo-700 shrink-0" />
                <span className="truncate">
                  Bulk Email{selectedIds.length > 0 ? ` (${selectedIds.length})` : ''}
                </span>
              </button>
            )}

            <button
              type="button"
              data-testid="records-export-report-btn"
              onClick={() => activeForm && onOpenExport(activeForm.id, visibleRecords)}
              disabled={!activeForm}
              className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span className="truncate">
                Export{visibleRecords.length !== formRecords.length ? ` (${visibleRecords.length}/${formRecords.length})` : ''}
              </span>
            </button>

            {onSyncCloud && (
              <button
                type="button"
                data-testid="sync-live-db-btn"
                onClick={onSyncCloud}
                disabled={isSyncingCloud}
                className={`${
                  !hasActiveFormCertTemplate ? 'col-span-2 sm:col-span-1' : ''
                } min-h-[42px] px-3 py-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] hover:opacity-90 disabled:opacity-45 text-[var(--brand-text-on-soft)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors`}
              >
                <RefreshCw className={`w-4 h-4 shrink-0 ${isSyncingCloud ? 'animate-spin' : ''}`} />
                <span className="truncate">{isSyncingCloud ? 'Syncing…' : 'Sync Cloud'}</span>
              </button>
            )}

            {hasActiveFormCertTemplate && (
              <button
                type="button"
                onClick={() => setConfirmBulkCertOpen(true)}
                disabled={readOnly || bulkSendingCerts || pendingCertRecords.length === 0}
                className={`${
                  !onSyncCloud ? 'col-span-2 sm:col-span-1' : ''
                } min-h-[42px] px-3 py-2 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft-bg)] hover:opacity-90 disabled:opacity-45 text-[var(--brand-text-on-soft)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors`}
              >
                <Send className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {bulkSendingCerts
                    ? 'Sending…'
                    : `Send Pending (${pendingCertRecords.length})`}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Search & Filter Controls */}
        <div className="flex flex-col xl:flex-row xl:items-center gap-2.5 pt-2 border-t border-slate-100">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, Reg No, email, WhatsApp…"
              aria-label="Search records"
              className="w-full min-h-[42px] pl-10 pr-3 rounded-xl border border-slate-200 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[var(--dept-accent)]"
            />
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap xl:flex-nowrap items-center gap-2 w-full xl:w-auto shrink-0">
            {departmentSummary.departments.length > 1 && (
              <select
                aria-label="Filter by student department"
                data-testid="records-department-filter"
                value={departmentFilter ?? 'All'}
                onChange={(e) =>
                  setDepartmentFilter(e.target.value === 'All' ? null : e.target.value)
                }
                className="w-full sm:w-auto max-w-full sm:max-w-[220px] min-w-0 min-h-[42px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 truncate"
              >
                <option value="All">
                  All Depts ({departmentSummary.departments.length})
                </option>
                {departmentSummary.departments.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.name} ({d.strength})
                  </option>
                ))}
              </select>
            )}

            <select
              aria-label="Filter by semester"
              value={semesterFilter}
              onChange={(e) => setSemesterFilter(e.target.value)}
              className="w-full sm:w-auto min-h-[42px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="All">All Semesters</option>
              {['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'].map((s) => (
                <option key={s} value={s}>
                  {s} Sem
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by status"
              data-testid="records-status-filter"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full sm:w-auto min-h-[42px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="All">All Status</option>
              <option value="Verified">Verified</option>
              <option value="Pending">Pending</option>
              <option value="Flagged">Flagged</option>
            </select>

            <select
              aria-label="Filter by attendance"
              data-testid="records-attendance-filter"
              value={attendanceFilter}
              onChange={(e) => setAttendanceFilter(e.target.value as 'All' | 'Present' | 'Absent')}
              className="w-full sm:w-auto min-h-[42px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="All">All Attendance</option>
              <option value="Present">Present</option>
              <option value="Absent">Absent</option>
            </select>

            <select
              aria-label="Filter by payment status"
              data-testid="records-payment-filter"
              value={paymentFilter}
              onChange={(e) => setPaymentFilter(e.target.value as 'All' | PaymentStatus)}
              className="w-full sm:w-auto min-h-[42px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="All">All Payments</option>
              <option value="Unpaid">Unpaid ({paymentSummary.unpaidCount})</option>
              <option value="Paid">Paid ({paymentSummary.paidCount})</option>
              <option value="Refunded">Repaid / Refunded ({paymentSummary.refundedCount})</option>
            </select>

            <select
              aria-label="Filter by certificate status"
              value={certFilter}
              onChange={(e) => setCertFilter(e.target.value as 'All' | CertificateDeliveryStatus)}
              className="w-full sm:w-auto min-h-[42px] rounded-xl border border-slate-200 bg-white px-2.5 text-xs text-slate-700"
            >
              <option value="All">All Certs</option>
              <option value="Sent">Cert: Sent</option>
              <option value="Pending">Cert: Pending</option>
              <option value="Failed">Cert: Failed</option>
              <option value="Not Enabled">Cert: Not Enabled</option>
            </select>

            <div className="col-span-2 sm:col-span-1 grid grid-cols-2 sm:inline-flex p-0.5 rounded-xl bg-slate-100 shrink-0 w-full sm:w-auto">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                aria-label="Mobile card view"
                aria-pressed={viewMode === 'cards'}
                className={`min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg transition-colors ${
                  viewMode === 'cards' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                }`}
              >
                <LayoutGrid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-label="Spreadsheet table view"
                aria-pressed={viewMode === 'table'}
                className={`min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg transition-colors ${
                  viewMode === 'table' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
                }`}
              >
                <Table2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Active Filter & Local Duplicate Strip (immediately below search/filters so Quick-View banners are always visible above the fold) */}
        {(externalFilter ||
          duplicatesOnly ||
          statusFilter !== 'All' ||
          attendanceFilter !== 'All' ||
          departmentFilter !== null ||
          certFilter !== 'All' ||
          paymentFilter !== 'All' ||
          duplicateGroups.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {(externalFilter?.explanation ||
                duplicatesOnly ||
                statusFilter !== 'All' ||
                attendanceFilter !== 'All' ||
                departmentFilter !== null ||
                certFilter !== 'All' ||
                paymentFilter !== 'All') && (
                <div
                  data-testid="records-quick-filter-banner"
                  className="flex flex-wrap items-center gap-2 text-[var(--brand-text-on-soft)] bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] rounded-lg px-3 py-1.5"
                >
                  <Award className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {externalFilter?.explanation ||
                      [
                        departmentFilter
                          ? `Department: ${
                              departmentSummary.departments.find((d) => d.key === departmentFilter)
                                ?.name || departmentFilter
                            }`
                          : null,
                        statusFilter !== 'All' ? `Status: ${statusFilter}` : null,
                        attendanceFilter !== 'All' ? `Attendance: ${attendanceFilter}` : null,
                        paymentFilter !== 'All'
                          ? `Payment: ${
                              paymentFilter === 'Refunded' ? 'Repaid / Refunded' : paymentFilter
                            }`
                          : null,
                        certFilter !== 'All' ? `Certificate: ${certFilter}` : null,
                        duplicatesOnly ? 'Duplicate records only' : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                  </span>
                  <span className="font-mono-tabular font-semibold text-slate-700">
                    ({visibleRecords.length})
                  </span>
                  <button
                    type="button"
                    data-testid="records-reset-quick-filter"
                    onClick={() => {
                      setDepartmentFilter(null);
                      setSemesterFilter('All');
                      setStatusFilter('All');
                      setAttendanceFilter('All');
                      setCertFilter('All');
                      setPaymentFilter('All');
                      setGroupByDepartment(false);
                      setDuplicatesOnly(false);
                      setSearch('');
                      onClearExternalFilter?.();
                    }}
                    className="font-bold hover:underline ml-1"
                  >
                    Reset
                  </button>
                </div>
              )}
            </div>

            {duplicateGroups.length > 0 && (
              <button
                type="button"
                onClick={() => setDuplicatesOnly((prev) => !prev)}
                className="flex items-center gap-2 text-amber-800 bg-amber-50 hover:bg-amber-100/80 border border-amber-200/80 rounded-lg px-3 py-1.5 transition-colors text-left"
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Duplicate registration detected:{' '}
                  {duplicateGroups.map((g) => `${g.value} (${g.recordIds.length}×)`).join(', ')}
                </span>
                <span className="font-semibold underline ml-1 whitespace-nowrap">
                  {duplicatesOnly ? 'Show All' : 'Filter Duplicates'}
                </span>
              </button>
            )}
          </div>
        )}

        {/* Easy Payment Manager & Quick Pay Checklist Strip */}
        {activeForm && (
          <div
            data-search-target="payment-manager"
            data-testid="records-payment-summary-strip"
            className="rounded-2xl border border-slate-200/90 bg-slate-50/75 p-3 sm:p-4 space-y-3"
          >
            {/* Header Row: Title, Fee, Quick Pay Checklist Toggle, Export CSV, Set Fee & Undo */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                  <Wallet className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-xs sm:text-[13px] font-bold text-slate-900">
                      Payment Manager
                    </span>
                    <span className="text-[11px] font-mono-tabular font-semibold text-slate-600 whitespace-nowrap">
                      {suggestedFeeAmount > 0
                        ? `Fee: ${formatMoney(suggestedFeeAmount, activePaymentConfig.currency)}`
                        : 'No fee set yet'}
                    </span>
                  </div>
                  {paymentSummary.totalParticipants > 0 && (
                    <div className="flex items-center gap-2 mt-1">
                      <div className="w-24 sm:w-32 h-1.5 rounded-full bg-slate-200 overflow-hidden">
                        <div
                          className="h-full bg-emerald-600 rounded-full transition-all duration-300"
                          style={{ width: `${collectionPercent}%` }}
                        />
                      </div>
                      <span className="text-[10.5px] font-mono-tabular text-slate-500 whitespace-nowrap">
                        {paymentSummary.everPaidCount}/{paymentSummary.totalParticipants} paid ({collectionPercent}%)
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {!readOnly && lastPaymentUndo && (
                  <button
                    type="button"
                    data-testid="payment-undo-btn"
                    onClick={handleUndoLastPaymentAction}
                    className="min-h-[34px] px-2.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3 shrink-0" />
                    Undo
                  </button>
                )}

                {!readOnly && formRecords.length > 0 && (
                  <button
                    type="button"
                    data-testid="toggle-quick-pay-mode-btn"
                    onClick={() => setQuickPayMode((prev) => !prev)}
                    className={`min-h-[34px] px-3 rounded-lg border text-[11.5px] font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                      quickPayMode
                        ? 'bg-emerald-600 border-emerald-600 text-white shadow-2xs'
                        : 'bg-white border-emerald-300 text-emerald-800 hover:bg-emerald-50'
                    }`}
                  >
                    <ClipboardCheck className="w-3.5 h-3.5 shrink-0" />
                    {quickPayMode ? 'Exit Quick Pay' : 'Quick Pay Checklist'}
                  </button>
                )}

                {formRecords.length > 0 && (
                  <button
                    type="button"
                    data-testid="export-payments-csv-btn"
                    onClick={handleExportPaymentsCsv}
                    className="min-h-[34px] px-2.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                  >
                    <Download className="w-3 h-3 shrink-0" />
                    Export Sheet
                  </button>
                )}

                {!readOnly && onUpdateForm && (
                  <button
                    type="button"
                    data-testid="edit-fee-inline-btn"
                    onClick={() => {
                      setInlineFeeInput(
                        suggestedFeeAmount > 0 ? String(suggestedFeeAmount) : ''
                      );
                      setEditingFeeInline((prev) => !prev);
                    }}
                    className={`min-h-[34px] px-2.5 rounded-lg border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      editingFeeInline
                        ? 'bg-[var(--brand-primary)] border-[var(--brand-primary)] text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:border-[var(--brand-primary)]'
                    }`}
                  >
                    {activePaymentConfig.amount > 0 ? 'Fee Settings' : '+ Set Fee'}
                  </button>
                )}
              </div>
            </div>

            {/* Easy 1-Step Fee & Refund Settings Drawer (Inline) */}
            {!readOnly && onUpdateForm && editingFeeInline && (
              <div
                data-testid="inline-fee-setup-drawer"
                className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative w-32">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] font-bold text-slate-400 font-mono-tabular">
                      {activePaymentConfig.currency}
                    </span>
                    <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={inlineFeeInput}
                      onChange={(e) => setInlineFeeInput(sanitizeDecimalInput(e.target.value))}
                      placeholder="Amount"
                      aria-label="Standard event fee amount"
                      className="w-full min-h-[36px] rounded-lg border border-slate-300 bg-white pl-11 pr-2.5 text-xs font-mono-tabular font-bold text-slate-900"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {[500, 1000, 1500, 2000].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setInlineFeeInput(String(preset))}
                        className={`min-h-[32px] px-2.5 rounded-lg border text-[11px] font-mono-tabular font-semibold transition-colors ${
                          sanitizeAmount(inlineFeeInput) === preset
                            ? 'bg-emerald-50 border-emerald-500 text-emerald-900'
                            : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {preset.toLocaleString('en-US')}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    data-testid="save-inline-fee-btn"
                    onClick={() => {
                      const nextAmount = sanitizeAmount(inlineFeeInput);
                      onUpdateForm({
                        ...activeForm,
                        paymentConfig: {
                          ...activePaymentConfig,
                          enabled: nextAmount > 0,
                          amount: nextAmount,
                          refundable: activeForm.paymentConfig?.refundable === true,
                        },
                      });
                      setEditingFeeInline(false);
                      onToast(
                        nextAmount > 0
                          ? `Event fee set to ${formatMoney(nextAmount, activePaymentConfig.currency)}.`
                          : 'Set event as Free (no registration fee).',
                        'success'
                      );
                    }}
                    className="min-h-[36px] px-3 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold whitespace-nowrap"
                  >
                    Save Fee
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingFeeInline(false)}
                    className="min-h-[36px] px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600 whitespace-nowrap"
                  >
                    Close
                  </button>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-0.5">
                  <input
                    type="checkbox"
                    checked={activeForm?.paymentConfig?.refundable === true}
                    onChange={(e) =>
                      onUpdateForm({
                        ...activeForm,
                        paymentConfig: {
                          ...activePaymentConfig,
                          refundable: e.target.checked,
                        },
                      })
                    }
                    className="w-4 h-4 accent-sky-600"
                  />
                  <span>
                    Enable Refund / Repay Mode (show Repay buttons when refunding students via university grant)
                  </span>
                </label>
              </div>
            )}

            {/* 1-Tap Default Payment Method Selector (used by every Quick Pay click) */}
            {!readOnly && formRecords.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-500 mr-0.5">
                    1-Tap Pay Method:
                  </span>
                  {(['Cash', 'EasyPaisa', 'JazzCash', 'Bank Transfer'] as PaymentMethod[]).map((m) => {
                    const active = quickPayMethod === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        data-testid={`quick-pay-method-${m.toLowerCase().replace(/\s+/g, '-')}`}
                        onClick={() => setQuickPayMethod(m)}
                        className={`min-h-[30px] px-2.5 rounded-lg border text-[11px] font-semibold transition-colors whitespace-nowrap ${
                          active
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                        }`}
                      >
                        {m === 'Bank Transfer' ? 'Bank' : m}
                      </button>
                    );
                  })}
                </div>
                {suggestedFeeAmount === 0 && !editingFeeInline && onUpdateForm && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-500">Quick fee:</span>
                    {[500, 1000, 1500].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          onUpdateForm({
                            ...activeForm,
                            paymentConfig: {
                              ...activePaymentConfig,
                              enabled: true,
                              amount: amt,
                            },
                          });
                          onToast(`Fee set to ${formatMoney(amt, activePaymentConfig.currency)}.`, 'success');
                        }}
                        className="min-h-[28px] px-2 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-[11px] font-mono-tabular font-semibold"
                      >
                        +{amt}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Auto-Detected Form Payments Banner (1-Click Confirm All!) */}
            {!readOnly && unpaidDetectedRecords.length > 0 && (
              <div
                data-testid="detected-payments-banner"
                className="rounded-xl border border-amber-200/90 bg-amber-50/90 px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <Sparkles className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-amber-950 leading-snug">
                      {unpaidDetectedRecords.length} payment
                      {unpaidDetectedRecords.length === 1 ? '' : 's'} auto-detected from form entries
                    </p>
                    <p className="text-[11px] text-amber-800 leading-snug">
                      Tap once to verify all detected slips &amp; amounts automatically.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="confirm-all-detected-btn"
                  onClick={handleConfirmAllDetected}
                  className="w-full sm:w-auto min-h-[38px] sm:min-h-[34px] px-3.5 rounded-xl sm:rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-2xs active:scale-[0.98] transition-all whitespace-nowrap shrink-0"
                >
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  Confirm All ({unpaidDetectedRecords.length})
                </button>
              </div>
            )}

            {/* Clean Tap-to-Filter Stat Cards (3 cards normally; 4th Refunded card only when Refund Mode is enabled) */}
            <div className={`grid gap-2 ${refundModeActive ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-3'}`}>
              <button
                type="button"
                data-testid="payment-stat-unpaid"
                onClick={() => setPaymentFilter((prev) => (prev === 'Unpaid' ? 'All' : 'Unpaid'))}
                className={`rounded-xl border px-2.5 sm:px-3 py-2 text-left min-w-0 transition-all ${
                  paymentFilter === 'Unpaid'
                    ? 'bg-rose-50 border-rose-400 ring-1 ring-rose-200'
                    : 'bg-white border-slate-200/90 hover:border-rose-300'
                }`}
              >
                <p className="text-[10px] sm:text-[10.5px] font-semibold uppercase tracking-wide text-rose-600 truncate">
                  Unpaid
                </p>
                <p className="text-base font-extrabold font-mono-tabular text-slate-900 mt-0.5">
                  {paymentSummary.unpaidCount}
                </p>
                <p className="text-[10.5px] text-slate-500 font-mono-tabular truncate">
                  {suggestedFeeAmount > 0
                    ? `Pending ${formatMoney(paymentSummary.outstandingToCollect, paymentSummary.currency)}`
                    : 'Awaiting payment'}
                </p>
              </button>

              <button
                type="button"
                data-testid="payment-stat-paid"
                onClick={() => setPaymentFilter((prev) => (prev === 'Paid' ? 'All' : 'Paid'))}
                className={`rounded-xl border px-2.5 sm:px-3 py-2 text-left min-w-0 transition-all ${
                  paymentFilter === 'Paid'
                    ? 'bg-emerald-50 border-emerald-400 ring-1 ring-emerald-200'
                    : 'bg-white border-slate-200/90 hover:border-emerald-300'
                }`}
              >
                <p className="text-[10px] sm:text-[10.5px] font-semibold uppercase tracking-wide text-emerald-700 truncate">
                  {refundModeActive ? 'Paid (To Repay)' : 'Paid'}
                </p>
                <p className="text-base font-extrabold font-mono-tabular text-slate-900 mt-0.5">
                  {paymentSummary.paidCount}
                </p>
                <p className="text-[10.5px] text-emerald-700 font-mono-tabular font-semibold truncate">
                  {formatMoney(paymentSummary.pendingRefundAmount, paymentSummary.currency)}
                </p>
              </button>

              {refundModeActive && (
                <button
                  type="button"
                  data-testid="payment-stat-refunded"
                  onClick={() =>
                    setPaymentFilter((prev) => (prev === 'Refunded' ? 'All' : 'Refunded'))
                  }
                  className={`rounded-xl border px-2.5 sm:px-3 py-2 text-left min-w-0 transition-all ${
                    paymentFilter === 'Refunded'
                      ? 'bg-sky-50 border-sky-400 ring-1 ring-sky-200'
                      : 'bg-white border-slate-200/90 hover:border-sky-300'
                  }`}
                >
                  <p className="text-[10px] sm:text-[10.5px] font-semibold uppercase tracking-wide text-sky-700 truncate">
                    Refunded
                  </p>
                  <p className="text-base font-extrabold font-mono-tabular text-slate-900 mt-0.5">
                    {paymentSummary.refundedCount}
                  </p>
                  <p className="text-[10.5px] text-sky-700 font-mono-tabular font-semibold truncate">
                    {formatMoney(paymentSummary.totalRefunded, paymentSummary.currency)} sent
                  </p>
                </button>
              )}

              <button
                type="button"
                data-testid="payment-stat-total"
                onClick={() => setPaymentFilter('All')}
                className={`rounded-xl border px-2.5 sm:px-3 py-2 text-left min-w-0 transition-all ${
                  paymentFilter === 'All'
                    ? 'bg-[var(--brand-soft-bg)] border-[var(--brand-border)]'
                    : 'bg-white border-slate-200/90 hover:border-slate-300'
                }`}
              >
                <p className="text-[10px] sm:text-[10.5px] font-semibold uppercase tracking-wide text-[var(--brand-text-on-soft)] truncate">
                  Total Collected
                </p>
                <p className="text-base font-extrabold font-mono-tabular text-slate-900 mt-0.5 truncate">
                  {formatMoney(paymentSummary.totalCollected, paymentSummary.currency)}
                </p>
                <p className="text-[10.5px] text-slate-500 font-mono-tabular truncate">
                  {paymentSummary.everPaidCount} / {paymentSummary.totalParticipants} paid
                </p>
              </button>
            </div>

            {/* Fast Bulk Pay (and Bulk Repay ONLY when Refund Mode is enabled) */}
            {!readOnly &&
              (paymentSummary.unpaidCount > 1 ||
                (refundModeActive && paidAwaitingRefundRecords.length > 0)) && (
                <div className="pt-0.5 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {paymentSummary.unpaidCount > 1 && (
                      <button
                        type="button"
                        data-testid="open-bulk-pay-btn"
                        onClick={() => {
                          setBulkPayAmountInput(suggestedFeeAmount > 0 ? String(suggestedFeeAmount) : '');
                          setBulkPayMethod(quickPayMethod);
                          setBulkPaymentPanel((prev) => (prev === 'pay' ? null : 'pay'));
                        }}
                        className={`min-h-[34px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                          bulkPaymentPanel === 'pay'
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'bg-white border-emerald-200 text-emerald-800 hover:bg-emerald-50'
                        }`}
                      >
                        <ArrowDownLeft className="w-3.5 h-3.5 shrink-0" />
                        <span>Mark All Unpaid Paid ({paymentSummary.unpaidCount})</span>
                      </button>
                    )}

                    {refundModeActive && paidAwaitingRefundRecords.length > 0 && (
                      <button
                        type="button"
                        data-testid="open-bulk-repay-btn"
                        onClick={() => {
                          setBulkPayMethod('EasyPaisa');
                          setBulkPaymentPanel((prev) => (prev === 'repay' ? null : 'repay'));
                        }}
                        className={`min-h-[34px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                          bulkPaymentPanel === 'repay'
                            ? 'bg-sky-600 border-sky-600 text-white'
                            : 'bg-white border-sky-200 text-sky-800 hover:bg-sky-50'
                        }`}
                      >
                        <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                        <span>Bulk Refund ({paidAwaitingRefundRecords.length})</span>
                      </button>
                    )}
                  </div>

                  {bulkPaymentPanel && (
                    <div
                      data-testid="bulk-payment-panel"
                      className={`rounded-xl border p-3 space-y-2.5 ${
                        bulkPaymentPanel === 'repay'
                          ? 'bg-sky-50/90 border-sky-200'
                          : 'bg-emerald-50/90 border-emerald-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-bold text-slate-900">
                          {bulkPaymentPanel === 'repay'
                            ? `Refund all ${paidAwaitingRefundRecords.length} paid student(s)`
                            : `Mark all ${paymentSummary.unpaidCount} unpaid student(s) Paid`}
                        </p>
                        <button
                          type="button"
                          onClick={() => setBulkPaymentPanel(null)}
                          aria-label="Close bulk payment strip"
                          className="p-1 rounded-lg text-slate-500 hover:bg-white/80"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                        {bulkPaymentPanel === 'pay' && (
                          <div className="relative sm:w-36 shrink-0">
                            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[11px] font-bold text-slate-400 font-mono-tabular">
                              {activePaymentConfig.currency}
                            </span>
                            <input
                              type="text"
                              inputMode="decimal"
                              autoComplete="off"
                              value={bulkPayAmountInput}
                              onChange={(e) => setBulkPayAmountInput(sanitizeDecimalInput(e.target.value))}
                              placeholder={suggestedFeeAmount > 0 ? String(suggestedFeeAmount) : 'Amount'}
                              aria-label="Bulk payment amount"
                              className="w-full min-h-[38px] pl-11 pr-2.5 rounded-lg border border-slate-300 bg-white text-xs font-mono-tabular font-bold text-slate-900"
                            />
                          </div>
                        )}

                        <select
                          aria-label="Bulk payment method"
                          value={bulkPayMethod}
                          onChange={(e) => setBulkPayMethod(e.target.value as PaymentMethod)}
                          className="min-h-[38px] px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 sm:w-36"
                        >
                          {PAYMENT_METHODS.map((m) => (
                            <option key={m} value={m}>
                              Via {m}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          data-testid="confirm-bulk-payment-btn"
                          onClick={() => {
                            if (bulkPaymentPanel === 'pay') {
                              handleBulkPaymentAction(
                                'pay',
                                visibleRecords,
                                bulkPayMethod,
                                sanitizeAmount(bulkPayAmountInput)
                              );
                            } else {
                              handleBulkPaymentAction('repay', paidAwaitingRefundRecords, bulkPayMethod);
                            }
                          }}
                          className={`min-h-[38px] px-3.5 rounded-lg text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shadow-2xs ${
                            bulkPaymentPanel === 'repay'
                              ? 'bg-sky-600 hover:bg-sky-700'
                              : 'bg-emerald-600 hover:bg-emerald-700'
                          }`}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          {bulkPaymentPanel === 'repay'
                            ? `Refund All (${paidAwaitingRefundRecords.length})`
                            : `Confirm All Paid`}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
          </div>
        )}

        </div>
      </section>

      {/* Department-Wise Student & Attendance Highlights (All Departments Unified on One Page) */}
      {activeForm && formRecords.length > 0 && (
        <DepartmentBreakdownPanel
          variant="records"
          summary={departmentSummary}
          scopeLabel={activeForm.title}
          selectedDepartmentKey={departmentFilter}
          onSelectDepartment={(key) => setDepartmentFilter(key)}
          groupByDepartment={groupByDepartment}
          onToggleGroupByDepartment={() => setGroupByDepartment((prev) => !prev)}
          onToast={(msg, tone) => onToast(msg, tone === 'error' ? 'error' : tone === 'success' ? 'success' : 'info')}
        />
      )}

      {/* Bulk Action Bar */}
      {selectedIds.length > 0 && (
        <div className="rounded-2xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-slate-900 p-3.5 sm:px-4 sm:py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
          <p className="text-xs font-medium text-slate-800">
            <span className="font-mono-tabular font-bold text-slate-950">{selectedIds.length}</span> record(s) selected
          </p>
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
            {!readOnly && (
              <>
                <button
                  type="button"
                  data-testid="bulk-bar-mark-paid-btn"
                  onClick={() => {
                    const picked = formRecords.filter((r) => selectedIds.includes(r.id));
                    handleBulkPaymentAction('pay', picked, quickPayMethod, suggestedFeeAmount);
                  }}
                  className="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl sm:rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <ArrowDownLeft className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Mark Paid ({selectedIds.length})</span>
                </button>
                {refundModeActive && (
                  <button
                    type="button"
                    data-testid="bulk-bar-mark-repaid-btn"
                    onClick={() => {
                      const picked = formRecords.filter((r) => selectedIds.includes(r.id));
                      handleBulkPaymentAction('repay', picked, 'EasyPaisa');
                    }}
                    className="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl sm:rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Mark Refunded ({selectedIds.length})</span>
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              data-testid="bulk-bar-batch-export-btn"
              onClick={() => {
                setBatchExportDocType('certificates');
                setBatchExportOpen(true);
              }}
              className="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl sm:rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <FileArchive className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Certs ZIP ({selectedIds.length})</span>
            </button>
            <button
              type="button"
              data-testid="bulk-bar-batch-badges-btn"
              onClick={() => {
                setBatchExportDocType('badges');
                setBatchExportOpen(true);
              }}
              className="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl sm:rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">Badges ZIP ({selectedIds.length})</span>
            </button>
            {onOpenBulkEmail && activeForm && (
              <button
                type="button"
                data-testid="bulk-bar-email-btn"
                onClick={() =>
                  onOpenBulkEmail({
                    formId: activeForm.id,
                    selectedRecordIds: selectedIds,
                  })
                }
                className="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl sm:rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Mail className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Email ({selectedIds.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl sm:rounded-lg bg-white border border-slate-200 text-xs font-semibold text-slate-700 hover:text-slate-950 hover:bg-slate-50 inline-flex items-center justify-center transition-colors"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => setDeleteTargetIds(selectedIds)}
              className="min-h-[40px] sm:min-h-[34px] px-3 py-1.5 rounded-xl sm:rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>Delete</span>
            </button>
          </div>
        </div>
      )}

      {/* Records Display: Table or Cards */}
      {!activeForm ? (
        <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center text-sm text-slate-500">
          Create a form in the Forms tab to start collecting and managing records.
        </div>
      ) : visibleRecords.length === 0 ? (
        <div className="rounded-2xl bg-white border border-slate-200 p-10 text-center">
          <p className="text-sm font-semibold text-slate-800">No matching records found</p>
          <p className="text-xs text-slate-500 mt-1">
            Adjust your filters or add a new departmental record manually.
          </p>
          <button
            type="button"
            onClick={openCreateDrawer}
            className="mt-4 min-h-[44px] px-4 py-2 rounded-xl bg-[var(--dept-accent)] text-white text-xs font-semibold"
          >
            Add First Record
          </button>
        </div>
      ) : quickPayMode ? (
        /* Dedicated 1-Tap Quick Pay Checklist Mode (super fast student fee check-off) */
        <section
          data-testid="quick-pay-checklist-panel"
          aria-label="Quick Pay Checklist"
          className="rounded-2xl bg-white border border-slate-200 overflow-hidden"
        >
          <div className="px-4 py-3 border-b border-slate-100 bg-emerald-50/50 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs sm:text-sm font-bold text-slate-900">
                Quick Pay Checklist — Tap any student to mark Paid via {quickPayMethod}
              </h3>
              <p className="text-[11px] text-slate-500">
                Showing {paginatedRecords.length} of {visibleRecords.length} participants · Tap Details for custom amount or slip preview.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setQuickPayMode(false)}
              className="min-h-[32px] px-3 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
            >
              Back to Full Records
            </button>
          </div>
          <div className="divide-y divide-slate-100">
            {paginatedRecords.map((rec) => {
              const primary = extractParticipantName(rec, activeForm);
              const regVal = rec.data.regNo || rec.verificationCode || '';
              const phone = extractRecordPhone(rec, activeForm);
              const effPay = getEffectivePayment(rec);
              const det = detectedPaymentsById.get(rec.id);
              const payCur = det?.currency || activePaymentConfig.currency;
              const quickAmt = det && det.amount > 0 ? det.amount : suggestedFeeAmount;
              const hasProof =
                Boolean(det?.hasProofAttachment) ||
                (rec.attachments || []).some(
                  (a) =>
                    a.kind === 'screenshot' ||
                    a.kind === 'photo' ||
                    a.dataUrl?.startsWith('data:image/')
                );
              const waUrl = phone
                ? buildPaymentWhatsAppNotice({
                    phone,
                    participantName: primary,
                    formTitle: activeForm.title,
                    departmentName: settings.departmentName,
                    payment: effPay,
                    feeAmount: quickAmt,
                    currency: payCur,
                  })
                : null;

              return (
                <div
                  key={rec.id}
                  data-testid={`quick-pay-row-${rec.id}`}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-slate-900 truncate">{primary}</span>
                      {regVal && (
                        <span className="text-[11px] font-mono-tabular text-slate-500">
                          {regVal}
                        </span>
                      )}
                      {hasProof && (
                        <button
                          type="button"
                          onClick={() => setPaymentModalTarget({ recordId: rec.id, mode: 'pay' })}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--brand-primary)] hover:underline"
                        >
                          <FileImage className="w-3 h-3" />
                          View Slip
                        </button>
                      )}
                    </div>
                    <p className="text-[11.5px] text-slate-500 mt-0.5 font-mono-tabular">
                      {effPay.status === 'Paid'
                        ? `Paid ${formatMoney(effPay.amountPaid, payCur)}${effPay.paymentMethod ? ` via ${effPay.paymentMethod}` : ''}${effPay.paymentReference ? ` · Ref: ${effPay.paymentReference}` : ''}`
                        : effPay.status === 'Refunded'
                          ? `Refunded ${formatMoney(effPay.refundAmount ?? effPay.amountPaid, payCur)}`
                          : quickAmt > 0
                            ? `Fee due: ${formatMoney(quickAmt, payCur)}`
                            : 'Tap Mark Paid to record amount'}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {effPay.status === 'Paid' ? (
                      <button
                        type="button"
                        data-testid={`quick-pay-toggle-${rec.id}`}
                        onClick={() => handleToggleQuickPayStatus(rec)}
                        className="min-h-[38px] px-3.5 rounded-xl bg-emerald-50 border border-emerald-300 hover:bg-emerald-100 text-emerald-800 text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        Paid ✓
                      </button>
                    ) : effPay.status === 'Refunded' ? (
                      <span className="min-h-[38px] px-3 rounded-xl bg-sky-50 border border-sky-200 text-sky-800 text-xs font-bold inline-flex items-center">
                        Refunded
                      </span>
                    ) : (
                      <button
                        type="button"
                        data-testid={`quick-pay-toggle-${rec.id}`}
                        onClick={() => handleQuickPayRecord(rec)}
                        className="min-h-[38px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-2xs active:scale-[0.98] transition-all whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5 shrink-0" />
                        {quickAmt > 0 ? `Mark Paid (${quickAmt.toLocaleString('en-US')})` : 'Mark Paid'}
                      </button>
                    )}

                    {refundModeActive && effPay.status === 'Paid' && (
                      <button
                        type="button"
                        onClick={() => handleQuickRepayRecord(rec)}
                        className="min-h-[38px] px-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" />
                        Refund
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        setPaymentModalTarget({
                          recordId: rec.id,
                          mode: effPay.status === 'Refunded' ? 'repay' : 'pay',
                        })
                      }
                      className="min-h-[38px] px-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold whitespace-nowrap"
                    >
                      Details
                    </button>

                    {waUrl && (
                      <a
                        href={waUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={effPay.status === 'Paid' ? 'Send WhatsApp receipt' : 'Send WhatsApp fee reminder'}
                        aria-label={`Send WhatsApp payment message to ${primary}`}
                        className="min-h-[38px] min-w-[38px] rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 inline-flex items-center justify-center transition-colors"
                      >
                        <MessageSquare className="w-4 h-4" />
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : viewMode === 'table' ? (() => {
        const tableColSpan =
          activeForm.fields.length +
          (hasExplicitDeptColumn ? 8 : 9); // checkbox + # + Payment + (Dept?) + Attendance + Status + Cert + Submitted + Actions

        const renderTableRow = (rec: FormRecord) => {
          const isDupe = duplicateIdSet.has(rec.id);
          const certStatus = getEffectiveCertStatus(rec);
          const deptInfo = departmentSummary.recordDepartmentMap[rec.id];
          const att = getRecordAttendance(rec);
          const seqNum = sequenceNumberById.get(rec.id) ?? 0;
          return (
            <tr
              key={rec.id}
              data-testid={`records-table-row-${rec.id}`}
              className={`group hover:bg-slate-50/90 transition-colors ${
                isDupe ? 'bg-amber-50/40' : 'bg-white'
              }`}
            >
              <td className={`pl-4 pr-2 ${rowPadClass}`}>
                <input
                  type="checkbox"
                  aria-label={`Select record ${rec.data.fullName || rec.id}`}
                  checked={selectedIds.includes(rec.id)}
                  onChange={() => toggleSelectId(rec.id)}
                  className="w-4 h-4 accent-[var(--brand-primary)]"
                />
              </td>
              <td className={`px-2 ${rowPadClass} font-mono-tabular text-[11px] font-semibold text-slate-500 whitespace-nowrap`}>
                {seqNum}
              </td>
              {activeForm.fields.slice(0, 1).map((f) => {
                const rawVal = rec.data[f.id] || '';
                const val = rawVal || '—';
                const isMono =
                  f.id.toLowerCase().includes('reg') ||
                  f.type === 'number' ||
                  f.type === 'phone' ||
                  f.id.toLowerCase().includes('id');
                return (
                  <td
                    key={f.id}
                    title={val}
                    className={`px-2.5 ${rowPadClass} max-w-[165px] truncate ${
                      isMono ? 'font-mono-tabular text-slate-700' : 'font-medium text-slate-900'
                    }`}
                  >
                    <ParticipantFieldValue field={f} value={rawVal} />
                  </td>
                );
              })}
              {!hasExplicitDeptColumn && (
                <td className={`px-2.5 ${rowPadClass} whitespace-nowrap`}>
                  {deptInfo ? (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="font-mono-tabular text-[11px] font-bold text-[var(--brand-primary)]">
                        {deptInfo.shortCode}
                      </span>
                      <span className="text-slate-700 font-medium max-w-[140px] truncate" title={deptInfo.name}>
                        {deptInfo.name}
                      </span>
                    </span>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </td>
              )}
              <td className={`px-2.5 ${rowPadClass} whitespace-nowrap`}>
                {(() => {
                  const effPay = getEffectivePayment(rec);
                  const det = detectedPaymentsById.get(rec.id);
                  const payCur = det?.currency || activePaymentConfig.currency;
                  const quickAmt =
                    det && det.amount > 0 ? det.amount : suggestedFeeAmount;
                  const hasDetectedUnconfirmed =
                    effPay.status === 'Unpaid' && Boolean(det?.detected);

                  return (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={readOnly}
                        onClick={() =>
                          setPaymentModalTarget({
                            recordId: rec.id,
                            mode: effPay.status === 'Refunded' ? 'repay' : 'pay',
                          })
                        }
                        data-testid={`table-payment-badge-${rec.id}`}
                        title="Click to edit payment method, receipt, or WhatsApp notice"
                        className={`px-2 py-1 rounded-lg border text-[11px] font-semibold font-mono-tabular inline-flex items-center gap-1 transition-colors ${
                          effPay.status === 'Refunded'
                            ? 'bg-sky-50 border-sky-200 text-sky-800 hover:bg-sky-100'
                            : effPay.status === 'Paid'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                              : hasDetectedUnconfirmed
                                ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                                : 'bg-rose-50 border-rose-200 text-rose-700 hover:bg-rose-100'
                        }`}
                      >
                        {effPay.status === 'Refunded'
                          ? `Refunded · ${formatMoney(effPay.refundAmount ?? effPay.amountPaid, payCur)}`
                          : effPay.status === 'Paid'
                            ? `Paid · ${formatMoney(effPay.amountPaid, payCur)}`
                            : hasDetectedUnconfirmed
                              ? det && det.amount > 0
                                ? `Detected · ${formatMoney(det.amount, payCur)}`
                                : 'Detected Proof'
                              : 'Unpaid'}
                      </button>

                      {!readOnly && effPay.status === 'Unpaid' && (
                        <button
                          type="button"
                          data-testid={`table-pay-btn-${rec.id}`}
                          onClick={() => handleQuickPayRecord(rec)}
                          title={
                            quickAmt > 0
                              ? `1-Click Mark Paid (${formatMoney(quickAmt, payCur)} via ${det?.method || quickPayMethod})`
                              : 'Record payment'
                          }
                          className="min-h-[28px] px-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold inline-flex items-center gap-0.5 transition-colors whitespace-nowrap"
                        >
                          <Check className="w-3 h-3 shrink-0" />
                          {hasDetectedUnconfirmed
                            ? 'Confirm'
                            : quickAmt > 0
                              ? `Pay ${quickAmt.toLocaleString('en-US')}`
                              : 'Pay'}
                        </button>
                      )}

                      {!readOnly && refundModeActive && effPay.status === 'Paid' && (
                        <button
                          type="button"
                          data-testid={`table-repay-btn-${rec.id}`}
                          onClick={() => handleQuickRepayRecord(rec)}
                          title="1-Click Mark Refunded"
                          className="min-h-[28px] px-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold inline-flex items-center gap-0.5 transition-colors whitespace-nowrap"
                        >
                          <ArrowUpRight className="w-3 h-3 shrink-0" />
                          Refund
                        </button>
                      )}
                    </div>
                  );
                })()}
              </td>
              {activeForm.fields.slice(1).map((f) => {
                const rawVal = rec.data[f.id] || '';
                const val = rawVal || '—';
                const isMono =
                  f.id.toLowerCase().includes('reg') ||
                  f.type === 'number' ||
                  f.type === 'phone' ||
                  f.id.toLowerCase().includes('id');
                return (
                  <td
                    key={f.id}
                    title={val}
                    className={`px-2.5 ${rowPadClass} max-w-[165px] truncate ${
                      isMono ? 'font-mono-tabular text-slate-700' : 'font-medium text-slate-900'
                    }`}
                  >
                    <ParticipantFieldValue field={f} value={rawVal} />
                  </td>
                );
              })}
              <td className={`px-2.5 ${rowPadClass} whitespace-nowrap`}>
                <span
                  className={`font-semibold ${
                    att.status === 'Present' ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {att.status}
                </span>
              </td>
              <td className={`px-2.5 ${rowPadClass} whitespace-nowrap`}>
                <span
                  className={`font-semibold ${
                    rec.status === 'Verified'
                      ? 'text-emerald-700'
                      : rec.status === 'Flagged'
                        ? 'text-red-600'
                        : 'text-amber-700'
                  }`}
                >
                  {rec.status}
                  {isDupe ? ' · Dup' : ''}
                </span>
              </td>
              <td className={`px-2.5 ${rowPadClass} whitespace-nowrap`}>
                <button
                  type="button"
                  onClick={() => setCertPreviewRecordId(rec.id)}
                  className={`text-xs font-semibold hover:underline inline-flex items-center gap-1 transition-colors ${
                    certStatus === 'Sent'
                      ? 'text-emerald-700'
                      : certStatus === 'Failed'
                        ? 'text-red-600'
                        : certStatus === 'Pending'
                          ? 'text-amber-700'
                          : 'text-slate-500'
                  }`}
                >
                  {certStatus}
                </button>
              </td>
              <td className={`px-2.5 ${rowPadClass} font-mono-tabular text-[11px] text-slate-500 whitespace-nowrap`}>
                {rec.submittedAt ? new Date(rec.submittedAt).toLocaleString() : '—'}
              </td>
              <td
                className={`sticky right-0 pl-3 pr-4 ${rowPadClass} text-right whitespace-nowrap border-l border-slate-100 ${
                  isDupe ? 'bg-[#FFFBF2] group-hover:bg-slate-50' : 'bg-white group-hover:bg-slate-50'
                }`}
              >
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    data-testid={`generate-qr-btn-${rec.id}`}
                    onClick={() => setQrModalRecordId(rec.id)}
                    aria-label={`Generate QR Code for ${rec.data.fullName || rec.id}`}
                    title="Generate Shareable Candidate QR Code"
                    className="min-h-[32px] px-2 inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50/80 hover:bg-[var(--brand-primary)] hover:border-[var(--brand-primary)] text-sky-900 hover:text-white text-[11px] font-semibold transition-colors"
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    <span>QR</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCertPreviewRecordId(rec.id)}
                    aria-label={`Certificate for ${rec.data.fullName || rec.id}`}
                    title="Preview, Download PDF/PNG & Send Certificate"
                    className="min-h-[32px] px-2 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white hover:border-[var(--brand-primary)] text-slate-700 text-[11px] font-semibold transition-colors"
                  >
                    <Award className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                    <span>Cert</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDetailRecordId(rec.id)}
                    aria-label={`View details for ${rec.data.fullName || rec.id}`}
                    title="Full details, PDF & Email"
                    className="min-h-[32px] px-2 inline-flex items-center gap-1 rounded-lg bg-[var(--brand-soft-bg)] hover:bg-[var(--brand-primary)] text-[var(--brand-text-on-soft)] hover:text-white text-[11px] font-semibold transition-colors"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>View</span>
                    {rec.attachments && rec.attachments.length > 0 && (
                      <span className="font-mono-tabular opacity-85">({rec.attachments.length})</span>
                    )}
                  </button>
                  {!readOnly && (
                    <>
                      <button
                        type="button"
                        onClick={() => openEditDrawer(rec)}
                        aria-label={`Edit ${rec.data.fullName || rec.id}`}
                        className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTargetIds([rec.id])}
                        aria-label={`Delete ${rec.data.fullName || rec.id}`}
                        className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-lg text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          );
        };

        const renderHeaderFilter = (colId: string, align: 'left' | 'right' = 'left') => {
          const col = recordColumnDefMap.get(colId);
          if (!col) return null;
          return (
            <ColumnFilterHeader
              columnId={col.id}
              label={col.label}
              kind={col.kind}
              uniqueValues={uniqueColumnValuesMap.get(col.id) || []}
              rule={columnFilters[col.id]}
              sort={columnSort}
              onChangeRule={handleChangeColumnFilter}
              onChangeSort={setColumnSort}
              align={align}
            />
          );
        };

        return (
          <div className="rounded-2xl bg-white border border-slate-200 overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            {(activeColumnFilterCount > 0 || columnSort) && (
              <div
                data-testid="records-active-column-filters-bar"
                className="px-4 py-2 bg-[var(--brand-soft-bg)] border-b border-[var(--brand-border)] flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--brand-text-on-soft)]"
              >
                <span className="font-medium">
                  {activeColumnFilterCount > 0
                    ? `${activeColumnFilterCount} column filter${activeColumnFilterCount === 1 ? '' : 's'} active`
                    : 'Custom column sort active'}
                  {columnSort && recordColumnDefMap.get(columnSort.columnId)
                    ? ` · Sorted by ${recordColumnDefMap.get(columnSort.columnId)!.label} (${columnSort.direction === 'asc' ? 'Asc' : 'Desc'})`
                    : ''}
                  {' · '}
                  <strong className="font-mono-tabular">{visibleRecords.length}</strong> of{' '}
                  <strong className="font-mono-tabular">{formRecords.length}</strong> records
                </span>
                <button
                  type="button"
                  data-testid="records-reset-column-filters-btn"
                  onClick={() => {
                    setColumnFilters({});
                    setColumnSort(null);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white border border-[var(--brand-border)] font-semibold hover:bg-slate-50 transition-colors"
                >
                  Clear Column Filters
                </button>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold text-slate-600">
                    <th className="pl-4 pr-2 py-3 w-10">
                      <input
                        type="checkbox"
                        aria-label="Select all visible records"
                        checked={selectedIds.length === visibleRecords.length && visibleRecords.length > 0}
                        onChange={toggleSelectAll}
                        className="w-4 h-4 accent-[var(--dept-accent)]"
                      />
                    </th>
                    <th className="px-2 py-3 whitespace-nowrap">
                      {renderHeaderFilter('__seq__')}
                    </th>
                    {activeForm.fields.slice(0, 1).map((f) => (
                      <th key={f.id} className="px-2.5 py-3 whitespace-nowrap">
                        {renderHeaderFilter(`field:${f.id}`)}
                      </th>
                    ))}
                    {!hasExplicitDeptColumn && (
                      <th className="px-2.5 py-3 whitespace-nowrap">
                        {renderHeaderFilter('__dept__')}
                      </th>
                    )}
                    <th className="px-2.5 py-3 whitespace-nowrap">
                      {renderHeaderFilter('__payment__')}
                    </th>
                    {activeForm.fields.slice(1).map((f) => (
                      <th key={f.id} className="px-2.5 py-3 whitespace-nowrap">
                        {renderHeaderFilter(`field:${f.id}`)}
                      </th>
                    ))}
                    <th className="px-2.5 py-3 whitespace-nowrap">
                      {renderHeaderFilter('__attendance__')}
                    </th>
                    <th className="px-2.5 py-3 whitespace-nowrap">
                      {renderHeaderFilter('__status__')}
                    </th>
                    <th className="px-2.5 py-3 whitespace-nowrap">
                      {renderHeaderFilter('__cert__', 'right')}
                    </th>
                    <th className="px-2.5 py-3 whitespace-nowrap">
                      {renderHeaderFilter('__submitted__', 'right')}
                    </th>
                    <th className="sticky right-0 bg-slate-50 pl-3 pr-4 py-3 text-right whitespace-nowrap border-l border-slate-200/80">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs text-slate-800">
                  {groupByDepartment && groupedPaginatedRecords.length > 0
                    ? groupedPaginatedRecords.map((group) => (
                        <React.Fragment key={group.department.key}>
                          <tr
                            data-testid={`records-table-dept-group-${group.department.shortCode.toLowerCase()}`}
                            className="bg-slate-50/95 border-y border-slate-200/90"
                          >
                            <td colSpan={tableColSpan} className="px-4 py-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`w-7 h-6 rounded-md border font-mono-tabular text-[10px] font-extrabold flex items-center justify-center shrink-0 ${group.department.colorTokens.codeBgClass}`}
                                  >
                                    {group.department.shortCode}
                                  </span>
                                  <span className="font-bold text-slate-900">
                                    {group.department.name}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] font-mono-tabular">
                                  <span className="font-semibold text-slate-700">
                                    Strength: {group.department.strength}
                                  </span>
                                  <span aria-hidden="true" className="text-slate-300">·</span>
                                  <span className="font-semibold text-emerald-700">
                                    Present: {group.department.present}
                                  </span>
                                  <span aria-hidden="true" className="text-slate-300">·</span>
                                  <span
                                    className={
                                      group.department.absent > 0
                                        ? 'font-semibold text-amber-700'
                                        : 'text-slate-400'
                                    }
                                  >
                                    Absent: {group.department.absent}
                                  </span>
                                  <span aria-hidden="true" className="text-slate-300">·</span>
                                  <span className="font-bold text-slate-900">
                                    {group.department.attendanceRate}% Attendance
                                  </span>
                                </div>
                              </div>
                            </td>
                          </tr>
                          {group.records.map((rec) => renderTableRow(rec))}
                        </React.Fragment>
                      ))
                    : paginatedRecords.map((rec) => renderTableRow(rec))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })() : (() => {
        const renderRecordCard = (rec: FormRecord) => {
            const primary = extractParticipantName(rec, activeForm);
            const isDupe = duplicateIdSet.has(rec.id);
            const deptInfo = departmentSummary.recordDepartmentMap[rec.id];
            const att = getRecordAttendance(rec);

            const regField = activeForm.fields.find((f) =>
              /\b(reg|registration|roll|student\s*id)\b/i.test(`${f.id} ${f.label}`)
            );
            const regValue = (
              (regField ? rec.data[regField.id] : '') ||
              rec.data.regNo ||
              ''
            ).trim();
            const submittedShort = new Date(rec.submittedAt).toLocaleDateString();

            const nameField = activeForm.fields.find(
              (f) =>
                /\b(full\s*name|participant\s*name|student\s*name|candidate\s*name|name)\b/i.test(
                  `${f.id} ${f.label}`
                ) && !/\b(father|guardian|mother|university|department|organization)\b/i.test(`${f.id} ${f.label}`)
            );

            // Pick up to 4 meaningful, non-duplicated fields for the card body
            const seenValues = new Set<string>([primary.trim().toLowerCase()]);
            if (regValue) seenValues.add(regValue.toLowerCase());
            const cardFields = activeForm.fields
              .filter((f) => {
                if (nameField && f.id === nameField.id) return false;
                if (regField && f.id === regField.id && regValue) return false;
                const val = String(rec.data[f.id] ?? '').trim();
                if (!val) return false;
                const norm = val.toLowerCase();
                if (seenValues.has(norm)) return false;
                seenValues.add(norm);
                return true;
              })
              .slice(0, 4);

            // Fallback: if all other fields were empty, still show up to 2 remaining fields so card stays informative
            const displayFields =
              cardFields.length > 0
                ? cardFields
                : activeForm.fields
                    .filter((f) => (!nameField || f.id !== nameField.id) && (!regField || f.id !== regField.id))
                    .slice(0, 2);

            return (
              <article
                key={rec.id}
                className={`rounded-2xl bg-white border p-4 flex flex-col justify-between gap-3.5 overflow-hidden min-w-0 transition-shadow hover:shadow-sm ${
                  isDupe ? 'border-amber-300' : 'border-slate-200'
                }`}
              >
                <div className="space-y-3 min-w-0">
                  {/* Card Header: Full-width identity without cramped buttons */}
                  <div className="flex items-start gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      aria-label={`Select ${primary}`}
                      checked={selectedIds.includes(rec.id)}
                      onChange={() => toggleSelectId(rec.id)}
                      className="w-4 h-4 mt-1 shrink-0 accent-[var(--brand-primary)]"
                    />
                    <div className="min-w-0 flex-1">
                      <h3
                        title={primary}
                        className="text-[15px] font-bold text-slate-900 leading-snug truncate"
                      >
                        {primary}
                      </h3>
                      <p className="text-xs text-slate-500 font-mono-tabular mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                        <span className="truncate max-w-full">{regValue || submittedShort}</span>
                        {deptInfo && (
                          <>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="font-sans font-semibold text-[var(--brand-primary)]">
                              {deptInfo.name}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span
                          className={
                            att.status === 'Present'
                              ? 'text-emerald-700 font-semibold'
                              : 'text-amber-700 font-semibold'
                          }
                        >
                          {att.status}
                        </span>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span
                          className={
                            rec.status === 'Verified'
                              ? 'text-emerald-700 font-semibold'
                              : rec.status === 'Flagged'
                                ? 'text-red-600 font-semibold'
                                : 'text-amber-700 font-semibold'
                          }
                        >
                          {rec.status}
                        </span>
                        {isDupe && (
                          <>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="text-amber-700 font-semibold">Duplicate</span>
                          </>
                        )}
                      </p>
                    </div>
                  </div>

                  {rec.attachments && rec.attachments.length > 0 && (
                    <div className="flex items-center gap-2">
                      {rec.attachments.slice(0, 3).map((att) => (
                        <button
                          key={att.id}
                          type="button"
                          onClick={() => setDetailRecordId(rec.id)}
                          className="w-10 h-10 rounded-xl overflow-hidden border border-slate-200 bg-slate-100 shrink-0"
                          title={att.name}
                        >
                          <img src={att.dataUrl} alt={att.name} className="w-full h-full object-cover" />
                        </button>
                      ))}
                      <span className="text-[11px] font-medium text-slate-500 truncate">
                        {rec.attachments.length} image{rec.attachments.length === 1 ? '' : 's'} attached
                      </span>
                    </div>
                  )}

                  {displayFields.length > 0 && (
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 pt-3 border-t border-slate-100 text-xs">
                      {displayFields.map((f) => {
                        const rawVal = String(rec.data[f.id] ?? '').trim();
                        const isWide =
                          isEmailFormField(f) ||
                          isEmailValue(rawVal) ||
                          rawVal.length > 22;
                        return (
                          <div
                            key={f.id}
                            className={`min-w-0 ${isWide ? 'col-span-2' : 'col-span-1'}`}
                          >
                            <dt className="text-[11px] text-slate-400 truncate">{f.label}</dt>
                            <dd
                              title={rawVal || '—'}
                              className="text-slate-800 font-medium mt-0.5 min-w-0 truncate"
                            >
                              <ParticipantFieldValue field={f} value={rawVal} />
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  )}
                </div>

                {/* Participant Payment & University Refund (Pay / Repay) Strip — Mobile Optimized 1-Tap */}
                {(() => {
                  const effPay = getEffectivePayment(rec);
                  const det = detectedPaymentsById.get(rec.id);
                  const payCur = det?.currency || activePaymentConfig.currency;
                  const quickAmt = det && det.amount > 0 ? det.amount : suggestedFeeAmount;
                  const hasDetectedUnconfirmed =
                    effPay.status === 'Unpaid' && Boolean(det?.detected);

                  const metaText =
                    effPay.status === 'Refunded'
                      ? [
                          effPay.refundMethod ? `via ${effPay.refundMethod}` : null,
                          effPay.refundedAt
                            ? new Date(effPay.refundedAt).toLocaleDateString()
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : effPay.status === 'Paid'
                        ? [
                            effPay.paymentMethod ? `via ${effPay.paymentMethod}` : null,
                            effPay.paymentReference ? `Ref: ${effPay.paymentReference}` : null,
                            effPay.paidAt
                              ? new Date(effPay.paidAt).toLocaleDateString()
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')
                        : hasDetectedUnconfirmed
                          ? [
                              det?.method ? `via ${det.method}` : null,
                              det?.reference ? `TID: ${det.reference}` : null,
                              det?.hasProofAttachment ? 'Slip attached' : null,
                              !det?.method && !det?.reference && det?.rawSnippet
                                ? det.rawSnippet
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || 'Found in form submission'
                          : suggestedFeeAmount > 0
                            ? `Fee: ${formatMoney(suggestedFeeAmount, payCur)}`
                            : 'Tap Pay to record';

                  return (
                    <div
                      data-testid={`card-payment-row-${rec.id}`}
                      className={`rounded-xl border px-3 py-2.5 flex items-center justify-between gap-2 min-w-0 ${
                        effPay.status === 'Refunded'
                          ? 'bg-sky-50/75 border-sky-200/90'
                          : effPay.status === 'Paid'
                            ? 'bg-emerald-50/75 border-emerald-200/90'
                            : hasDetectedUnconfirmed
                              ? 'bg-amber-50/85 border-amber-300/90'
                              : 'bg-rose-50/55 border-rose-200/80'
                      }`}
                    >
                      <button
                        type="button"
                        disabled={readOnly}
                        onClick={() =>
                          setPaymentModalTarget({
                            recordId: rec.id,
                            mode: effPay.status === 'Paid' ? 'repay' : 'pay',
                          })
                        }
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {hasDetectedUnconfirmed ? (
                            <Sparkles className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                          ) : (
                            <Wallet
                              className={`w-3.5 h-3.5 shrink-0 ${
                                effPay.status === 'Refunded'
                                  ? 'text-sky-700'
                                  : effPay.status === 'Paid'
                                    ? 'text-emerald-700'
                                    : 'text-rose-600'
                              }`}
                            />
                          )}
                          <span
                            className={`text-xs font-bold font-mono-tabular truncate ${
                              effPay.status === 'Refunded'
                                ? 'text-sky-900'
                                : effPay.status === 'Paid'
                                  ? 'text-emerald-900'
                                  : hasDetectedUnconfirmed
                                    ? 'text-amber-950'
                                    : 'text-rose-800'
                            }`}
                          >
                            {effPay.status === 'Refunded'
                              ? `Repaid · ${formatMoney(effPay.refundAmount ?? effPay.amountPaid, payCur)}`
                              : effPay.status === 'Paid'
                                ? `Paid · ${formatMoney(effPay.amountPaid, payCur)}`
                                : hasDetectedUnconfirmed
                                  ? det && det.amount > 0
                                    ? `Detected · ${formatMoney(det.amount, payCur)}`
                                    : 'Detected Payment'
                                  : 'Unpaid'}
                          </span>
                        </div>
                        <p className="text-[10.5px] text-slate-600 truncate mt-0.5">{metaText}</p>
                      </button>

                      {!readOnly && (
                        <div className="flex items-center gap-1 shrink-0">
                          {effPay.status === 'Unpaid' && (
                            <>
                              <button
                                type="button"
                                data-testid={`card-pay-btn-${rec.id}`}
                                onClick={() => handleQuickPayRecord(rec)}
                                className="min-h-[36px] px-2.5 sm:px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1 shadow-2xs active:scale-[0.98] transition-all whitespace-nowrap"
                              >
                                <Check className="w-3.5 h-3.5 shrink-0" />
                                {hasDetectedUnconfirmed
                                  ? 'Confirm'
                                  : quickAmt > 0
                                    ? `Pay ${quickAmt.toLocaleString('en-US')}`
                                    : 'Pay'}
                              </button>
                              <button
                                type="button"
                                data-testid={`card-pay-edit-btn-${rec.id}`}
                                aria-label={`Edit payment details for ${primary}`}
                                title="Edit amount, method or send WhatsApp"
                                onClick={() =>
                                  setPaymentModalTarget({ recordId: rec.id, mode: 'pay' })
                                }
                                className="min-h-[36px] min-w-[34px] rounded-lg border border-slate-200/90 bg-white hover:bg-slate-50 text-slate-600 inline-flex items-center justify-center transition-colors"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          {effPay.status === 'Paid' && (
                            <>
                              {refundModeActive && (
                                <button
                                  type="button"
                                  data-testid={`card-repay-btn-${rec.id}`}
                                  onClick={() => handleQuickRepayRecord(rec)}
                                  className="min-h-[36px] px-2.5 sm:px-3 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold inline-flex items-center gap-1 shadow-2xs active:scale-[0.98] transition-all whitespace-nowrap"
                                >
                                  <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                                  Refund
                                </button>
                              )}
                              <button
                                type="button"
                                data-testid={`card-repay-edit-btn-${rec.id}`}
                                aria-label={`Edit payment details for ${primary}`}
                                title="Edit payment receipt, method or send WhatsApp"
                                onClick={() =>
                                  setPaymentModalTarget({
                                    recordId: rec.id,
                                    mode: refundModeActive ? 'repay' : 'pay',
                                  })
                                }
                                className="min-h-[36px] min-w-[34px] rounded-lg border border-emerald-200 bg-white hover:bg-emerald-50 text-emerald-800 inline-flex items-center justify-center transition-colors"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          {effPay.status === 'Refunded' && (
                            <button
                              type="button"
                              data-testid={`card-edit-payment-btn-${rec.id}`}
                              onClick={() =>
                                setPaymentModalTarget({ recordId: rec.id, mode: 'repay' })
                              }
                              className="min-h-[36px] px-2.5 rounded-lg border border-sky-200 bg-white hover:bg-sky-50 text-sky-800 text-xs font-semibold transition-colors whitespace-nowrap"
                            >
                              Edit
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Dedicated Full-Width Action Bar & Subtle Footer */}
                <div className="space-y-2.5 pt-3 border-t border-slate-100">
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      data-testid={`generate-qr-card-btn-${rec.id}`}
                      onClick={() => setQrModalRecordId(rec.id)}
                      aria-label={`Generate QR Code for ${primary}`}
                      className="min-h-[42px] px-2.5 rounded-xl border border-sky-200 bg-sky-50/80 hover:bg-[var(--brand-primary)] hover:border-[var(--brand-primary)] text-xs font-semibold text-sky-900 hover:text-white inline-flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all whitespace-nowrap"
                    >
                      <QrCode className="w-3.5 h-3.5 shrink-0" />
                      <span>QR</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCertPreviewRecordId(rec.id)}
                      aria-label={`Certificate for ${primary}`}
                      className="min-h-[42px] px-2.5 rounded-xl border border-slate-200 bg-white hover:border-[var(--brand-primary)] hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all whitespace-nowrap"
                    >
                      <Award className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                      <span>Cert</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailRecordId(rec.id)}
                      aria-label={`View details and QR pass for ${primary}`}
                      className="min-h-[42px] px-2.5 rounded-xl bg-[var(--brand-soft-bg)] hover:bg-[var(--brand-primary)] text-[var(--brand-text-on-soft)] hover:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all whitespace-nowrap"
                    >
                      <Eye className="w-3.5 h-3.5 shrink-0" />
                      <span>Pass</span>
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="text-[11px] font-medium truncate">
                      Cert: <strong className="font-semibold text-slate-700">{getEffectiveCertStatus(rec)}</strong>
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {!readOnly && (
                        <button
                          type="button"
                          onClick={() => openEditDrawer(rec)}
                          className="min-h-[36px] px-2.5 rounded-lg text-slate-700 hover:bg-slate-100 text-xs font-semibold transition-colors"
                        >
                          Edit
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setDetailRecordId(rec.id)}
                        className="min-h-[36px] px-2.5 rounded-lg text-[var(--brand-text-on-soft)] hover:bg-[var(--brand-soft-bg)] text-xs font-semibold transition-colors"
                      >
                        Details
                      </button>
                      {!readOnly && (
                        <button
                          type="button"
                          onClick={() => setDeleteTargetIds([rec.id])}
                          className="min-h-[36px] px-2.5 rounded-lg text-red-600 hover:bg-red-50 text-xs font-semibold transition-colors"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
        };

        if (groupByDepartment && groupedPaginatedRecords.length > 0) {
          return (
            <div data-testid="records-cards-grouped-by-dept" className="space-y-5">
              {groupedPaginatedRecords.map((group) => (
                <section key={group.department.key} className="space-y-3">
                  <div className="rounded-xl bg-white border border-slate-200/90 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`w-7 h-7 rounded-md border font-mono-tabular text-[10px] font-extrabold flex items-center justify-center shrink-0 ${group.department.colorTokens.codeBgClass}`}
                      >
                        {group.department.shortCode}
                      </span>
                      <h3 className="text-sm font-bold text-slate-900 truncate">
                        {group.department.name}
                      </h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs font-mono-tabular">
                      <span className="font-semibold text-slate-700">
                        Strength: {group.department.strength}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="font-semibold text-emerald-700">
                        Present: {group.department.present}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span
                        className={
                          group.department.absent > 0
                            ? 'font-semibold text-amber-700'
                            : 'text-slate-400'
                        }
                      >
                        Absent: {group.department.absent}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="font-bold text-slate-900">
                        {group.department.attendanceRate}%
                      </span>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {group.records.map((rec) => renderRecordCard(rec))}
                  </div>
                </section>
              ))}
            </div>
          );
        }

        return (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {paginatedRecords.map((rec) => renderRecordCard(rec))}
          </div>
        );
      })()}

      {/* Scalable Pagination Bar */}
      {activeForm && visibleRecords.length > 0 && (
        <div
          data-testid="records-pagination-bar"
          className="rounded-2xl bg-white border border-slate-200 p-3.5 sm:px-4 sm:py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600"
        >
          <div className="flex items-center justify-between sm:justify-start gap-2 w-full sm:w-auto">
            <span>
              Showing{' '}
              <strong className="font-mono-tabular text-slate-900">
                {(safePage - 1) * pageSize + 1}–{Math.min(safePage * pageSize, visibleRecords.length)}
              </strong>{' '}
              of <strong className="font-mono-tabular text-slate-900">{visibleRecords.length}</strong>
            </span>
            <select
              aria-label="Records per page"
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value) as 25 | 50 | 100)}
              className="min-h-[38px] rounded-xl border border-slate-200 bg-slate-50 px-2.5 text-xs font-semibold text-slate-700"
            >
              <option value={25}>25 / page</option>
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
            </select>
          </div>

          <div className="grid grid-cols-[1fr_auto_1fr] sm:flex items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="min-h-[40px] sm:min-h-[36px] px-3.5 rounded-xl sm:rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 font-semibold text-slate-700 inline-flex items-center justify-center"
            >
              Prev
            </button>
            <span className="font-mono-tabular font-semibold text-slate-700 px-2 text-center">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="min-h-[40px] sm:min-h-[36px] px-3.5 rounded-xl sm:rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 font-semibold text-slate-700 inline-flex items-center justify-center"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {/* Slide-Up Add / Edit Record Drawer */}
      {drawerOpen && activeForm && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/45 backdrop-blur-[2px] p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="record-drawer-title"
        >
          <div className="w-full sm:max-w-lg max-h-[90vh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 shadow-xl overflow-hidden">
            <div className="sm:hidden w-10 h-1.5 bg-slate-200 rounded-full mx-auto mt-3 shrink-0" />
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-100 shrink-0">
              <div>
                <h2 id="record-drawer-title" className="text-base font-bold text-slate-900">
                  {editingRecord ? 'Edit Record Details' : 'Add New Record'}
                </h2>
                <p className="text-xs text-slate-500">{activeForm.title}</p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close record editor"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveRecord} className="overflow-y-auto p-6 space-y-4">
              {(editingRecord ? activeForm.fields : getResponderVisibleFields(activeForm.fields)).map((field) => {
                const inputId = `drawer-field-${field.id}`;
                if (editingRecord && isAutoSubmissionTimestampField(field)) {
                  return (
                    <div key={field.id}>
                      <label htmlFor={inputId} className="block text-xs font-semibold text-slate-700 mb-1">
                        {field.label} (Auto-recorded)
                      </label>
                      <input
                        id={inputId}
                        type="text"
                        readOnly
                        value={draftData[field.id] || new Date(editingRecord.submittedAt).toLocaleString()}
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-500 cursor-not-allowed"
                      />
                    </div>
                  );
                }
                return (
                  <div key={field.id}>
                    <label htmlFor={inputId} className="block text-xs font-semibold text-slate-700 mb-1">
                      {field.label}
                      {field.required && <span className="text-red-600 ml-0.5">*</span>}
                    </label>
                    {field.type === 'dropdown' || field.type === 'radio' ? (
                      <select
                        id={inputId}
                        value={draftData[field.id] ?? ''}
                        onChange={(e) => {
                          setDraftData((prev) => ({ ...prev, [field.id]: e.target.value }));
                          setDraftErrors((er) => ({ ...er, [field.id]: '' }));
                        }}
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"
                      >
                        <option value="">Select {field.label}…</option>
                        {(field.options || []).map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    ) : field.type === 'file' ? (
                      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 px-3.5 py-2.5 flex items-center justify-between gap-3">
                        <span className="text-xs font-medium text-slate-700 truncate">
                          {draftData[field.id] || 'No file uploaded'}
                        </span>
                        <label
                          htmlFor={inputId}
                          className="min-h-[34px] px-3 rounded-lg bg-white border border-slate-200 hover:border-[var(--brand-primary)] text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <Upload className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
                          {draftData[field.id] ? 'Change File' : 'Upload File'}
                          <input
                            id={inputId}
                            type="file"
                            accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt"
                            className="hidden"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              if (!file) return;
                              const sizeKb = Math.max(1, Math.round(file.size / 1024));
                              setDraftData((prev) => ({
                                ...prev,
                                [field.id]: `${file.name} (${sizeKb} KB)`,
                              }));
                              setDraftErrors((er) => ({ ...er, [field.id]: '' }));
                              if (file.type.startsWith('image/')) {
                                try {
                                  const att = await readAndCompressImage(file, 'document');
                                  setDraftAttachments((prev) => [att, ...prev]);
                                } catch {
                                  // keep file label
                                }
                              }
                            }}
                          />
                        </label>
                      </div>
                    ) : (
                      <input
                        id={inputId}
                        type={
                          field.type === 'number'
                            ? 'number'
                            : field.type === 'date'
                              ? 'date'
                              : field.type === 'email'
                                ? 'email'
                                : field.type === 'phone'
                                  ? 'tel'
                                  : 'text'
                        }
                        value={draftData[field.id] ?? ''}
                        onChange={(e) => {
                          setDraftData((prev) => ({ ...prev, [field.id]: e.target.value }));
                          setDraftErrors((er) => ({ ...er, [field.id]: '' }));
                        }}
                        placeholder={field.placeholder || `Enter ${field.label.toLowerCase()}`}
                        className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3.5 text-sm text-slate-900"
                      />
                    )}
                    {draftErrors[field.id] && (
                      <p className="mt-1 text-xs text-red-600 font-medium">{draftErrors[field.id]}</p>
                    )}
                  </div>
                );
              })}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
                <div>
                  <label htmlFor="drawer-status" className="block text-xs font-semibold text-slate-700 mb-1">
                    Verification Status
                  </label>
                  <select
                    id="drawer-status"
                    value={draftStatus}
                    onChange={(e) => setDraftStatus(e.target.value as RecordStatus)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900"
                  >
                    <option value="Verified">Verified</option>
                    <option value="Pending">Pending</option>
                    <option value="Flagged">Flagged</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="drawer-notes" className="block text-xs font-semibold text-slate-700 mb-1">
                    Admin Note
                  </label>
                  <input
                    id="drawer-notes"
                    type="text"
                    value={draftNotes}
                    onChange={(e) => setDraftNotes(e.target.value)}
                    placeholder="Optional internal remark"
                    className="w-full min-h-[44px] rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                  />
                </div>
              </div>

              {/* Entry Photos & Screenshots Upload inside Editor */}
              <div className="pt-3 border-t border-slate-100 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-800">Entry Photo &amp; Screenshots</p>
                    <p className="text-[11px] text-slate-500">Attach participant photo or proof screenshots</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Draft attachment type"
                      value={draftUploadKind}
                      onChange={(e) => setDraftUploadKind(e.target.value as RecordAttachment['kind'])}
                      className="min-h-[34px] rounded-lg border border-slate-200 bg-slate-50 px-2 text-[11px] font-semibold text-slate-700"
                    >
                      <option value="photo">Photo</option>
                      <option value="screenshot">Screenshot</option>
                      <option value="document">ID / Doc</option>
                    </select>
                    <input
                      ref={drawerFileRef}
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => handleDraftImageUpload(e.target.files)}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => drawerFileRef.current?.click()}
                      disabled={draftUploading}
                      className="min-h-[34px] px-3 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-[11px] font-semibold inline-flex items-center gap-1 transition-colors"
                    >
                      <ImagePlus className="w-3.5 h-3.5" />
                      {draftUploading ? 'Uploading…' : 'Attach'}
                    </button>
                  </div>
                </div>
                {draftAttachments.length > 0 && (
                  <div className="grid grid-cols-3 gap-2">
                    {draftAttachments.map((att) => (
                      <div key={att.id} className="relative rounded-xl border border-slate-200 overflow-hidden bg-slate-50">
                        <img src={att.dataUrl} alt={att.name} className="w-full h-16 object-cover" />
                        <button
                          type="button"
                          onClick={() =>
                            setDraftAttachments((prev) => prev.filter((item) => item.id !== att.id))
                          }
                          aria-label={`Remove ${att.name}`}
                          className="absolute top-1 right-1 w-6 h-6 rounded-full bg-slate-900/75 text-white flex items-center justify-center"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-4 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[var(--dept-accent)] hover:bg-[var(--dept-accent-hover)] text-white text-sm font-semibold inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Save Record
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Full Entry Detail, Verification QR Code & PDF Booklet Modal */}
      <RecordDetailModal
        open={detailRecordId !== null}
        form={activeForm}
        record={records.find((r) => r.id === detailRecordId) || null}
        settings={settings}
        onClose={() => setDetailRecordId(null)}
        onEdit={(rec) => openEditDrawer(rec)}
        onUpdateRecord={onUpdateRecord}
        onToast={onToast}
      />

      {/* Shareable Candidate QR Code Modal */}
      <CandidateQrModal
        open={qrModalRecordId !== null}
        form={activeForm}
        record={records.find((r) => r.id === qrModalRecordId) || null}
        settings={settings}
        onClose={() => setQrModalRecordId(null)}
        onOpenCertificate={(recId) => setCertPreviewRecordId(recId)}
        onToast={onToast}
      />

      {/* Participant Certificate Preview, Download PDF/PNG & Email Dispatch Modal */}
      <CertificatePreviewModal
        open={certPreviewRecordId !== null}
        form={activeForm}
        record={records.find((r) => r.id === certPreviewRecordId) || null}
        settings={settings}
        readOnly={readOnly}
        onClose={() => setCertPreviewRecordId(null)}
        onUpdateRecord={onUpdateRecord}
        onToast={onToast}
      />

      {/* Batch Certificate & Verification Badge ZIP Export Modal */}
      <BatchCertificateExportModal
        open={batchExportOpen}
        forms={forms}
        records={records}
        initialFormId={activeForm?.id || ''}
        initialDocumentType={batchExportDocType}
        preselectedRecordIds={selectedIds}
        settings={settings}
        onClose={() => setBatchExportOpen(false)}
        onToast={onToast}
      />

      <ConfirmDialog
        open={confirmBulkCertOpen}
        title={`Bulk Generate & Email ${pendingCertRecords.length} Certificate(s)?`}
        description={`This will automatically render personalized high-resolution PDF & PNG certificates and send them via your configured email connector for all ${pendingCertRecords.length} pending/failed record(s) in "${activeForm?.title ?? ''}".`}
        confirmLabel="Generate & Send All"
        onConfirm={executeBulkSendPendingCerts}
        onCancel={() => setConfirmBulkCertOpen(false)}
      />

      {/* Participant Payment & University Refund Modal (Pay / Repay) */}
      <PaymentActionModal
        open={paymentModalTarget !== null}
        form={activeForm}
        record={
          paymentModalTarget
            ? records.find((r) => r.id === paymentModalTarget.recordId) || null
            : null
        }
        settings={settings}
        suggestedFeeAmount={suggestedFeeAmount}
        initialMode={paymentModalTarget?.mode || 'pay'}
        onClose={() => setPaymentModalTarget(null)}
        onSavePayment={handleSaveRecordPayment}
      />

      <ConfirmDialog
        open={deleteTargetIds !== null}
        title={`Delete ${deleteTargetIds?.length ?? 0} Record(s)?`}
        description="Selected records will be removed from this departmental sheet. You can undo immediately via the notification toast."
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          if (deleteTargetIds) {
            onDeleteRecords(deleteTargetIds);
            setSelectedIds((prev) => prev.filter((id) => !deleteTargetIds.includes(id)));
          }
          setDeleteTargetIds(null);
        }}
        onCancel={() => setDeleteTargetIds(null)}
      />
    </div>
  );
};
