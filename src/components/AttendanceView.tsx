import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  ArrowUpDown,
  Camera,
  CameraOff,
  Check,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  ImageUp,
  Keyboard,
  Loader2,
  MapPin,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  SwitchCamera,
  UserCheck,
  UserMinus,
  Users,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import type { DeptForm, DeptSettings, ExternalAttendanceFilter, FormRecord } from '../types';
import {
  applyRecordAttendance,
  buildAttendanceCsv,
  computeAttendanceStats,
  DEFAULT_SCAN_COOLDOWN_MS,
  evaluateAttendanceQrScan,
  extractParticipantRegNo,
  filterAttendanceRecords,
  getRecordAttendance,
  isLinkedGoogleForm,
  playAttendanceSound,
  sortFormsForAttendance,
  unlockAttendanceAudio,
  type AttendanceFilter,
  type AttendanceScanOutcome,
} from '../utils/attendanceEngine';
import {
  extractParticipantName,
  extractRecordEmail,
  extractRecordPhone,
  getRecordVerificationCode,
} from '../utils/deptLogic';
import { saveOrShareBlob } from '../utils/mobileFileShare';
import {
  downloadAttendanceExcelSheet,
  downloadAttendancePdfSheet,
} from '../services/attendanceExport';
import { ParticipantFieldValue } from './ParticipantFieldValue';
import { projectMinimalAttendanceStudent } from '../utils/staffRoles';
import {
  computeDepartmentAnalytics,
  groupRecordsByDepartment,
} from '../utils/departmentAnalytics';
import { DepartmentBreakdownPanel } from './DepartmentBreakdownPanel';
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
import { preserveExactPhoneString } from '../utils/phoneFormat';
import {
  applyRecordSessionAttendance,
  buildMultiSessionAttendanceCsv,
  computeMultiSessionStats,
  evaluateParticipantEligibility,
  getRecordSessionAttendance,
  normalizeAttendanceConfig,
} from '../utils/attendanceSessions';
import {
  applyQueuedCheckInsToRecords,
  enqueueOfflineCheckIn,
  flushOfflineCheckInQueue,
  readOfflineCheckInQueue,
  saveOfflineCheckInQueue,
  type QueuedCheckInItem,
} from '../utils/offlineCheckInQueue';
import { MultiSessionAttendancePanel } from './MultiSessionAttendancePanel';
import type { MultiSessionAttendanceConfig } from '../types';

export interface AttendanceMarkedEvent {
  recordId: string;
  studentName: string;
  regNo: string;
  formId: string;
  formTitle: string;
  status: 'Present' | 'Absent';
  method: 'qr' | 'manual';
}

interface AttendanceViewProps {
  forms: DeptForm[];
  records: FormRecord[];
  selectedFormId: string;
  settings: DeptSettings;
  restrictedMode?: boolean;
  isSyncingCloud?: boolean;
  onSyncCloud?: () => void;
  onSelectForm: (formId: string) => void;
  onUpdateForm?: (form: DeptForm) => void;
  onUpdateRecord: (updated: FormRecord) => void;
  onBulkUpdateRecords: (updatedRecords: FormRecord[]) => void;
  onAttendanceMarked?: (event: AttendanceMarkedEvent) => void;
  initialDepartmentFilter?: string | null;
  onConsumeInitialDepartmentFilter?: () => void;
  externalFilter?: ExternalAttendanceFilter | null;
  onClearExternalFilter?: () => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

interface RecentScanEntry {
  id: string;
  kind: 'checked-in' | 'already-present' | 'wrong-form' | 'invalid';
  title: string;
  subtitle: string;
  timeLabel: string;
}

type RosterSortMode = 'default' | 'name' | 'absent-first' | 'present-first';
type MobileSectionTab = 'scanner' | 'roster';

function formatTimeShort(iso?: string): string {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

export const AttendanceView: React.FC<AttendanceViewProps> = ({
  forms,
  records,
  selectedFormId,
  settings,
  restrictedMode = false,
  isSyncingCloud = false,
  onSyncCloud,
  onSelectForm,
  onUpdateForm,
  onUpdateRecord,
  onBulkUpdateRecords,
  onAttendanceMarked,
  initialDepartmentFilter,
  onConsumeInitialDepartmentFilter,
  externalFilter,
  onClearExternalFilter,
  onToast,
}) => {
  const orderedForms = useMemo(() => sortFormsForAttendance(forms), [forms]);

  const activeForm = useMemo(() => {
    const exact = orderedForms.find((f) => f.id === selectedFormId);
    return exact || orderedForms[0] || null;
  }, [orderedForms, selectedFormId]);

  const activeFormId = activeForm?.id || '';

  // Multi-Day / Multi-Session Attendance configuration & selected session slot
  const multiConfig = useMemo(() => normalizeAttendanceConfig(activeForm), [activeForm]);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

  const effectiveSessionId = useMemo(() => {
    if (!multiConfig.enabled || multiConfig.sessions.length === 0) return null;
    if (selectedSessionId && multiConfig.sessions.some((s) => s.id === selectedSessionId)) {
      return selectedSessionId;
    }
    return multiConfig.sessions[0].id;
  }, [multiConfig, selectedSessionId]);

  // Offline-First Gate Check-In Queue (persisted in localStorage for weak campus Wi-Fi)
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [forceOfflineMode, setForceOfflineMode] = useState<boolean>(false);
  const [offlineQueue, setOfflineQueue] = useState<QueuedCheckInItem[]>(() =>
    readOfflineCheckInQueue()
  );
  const [isFlushingQueue, setIsFlushingQueue] = useState<boolean>(false);

  useEffect(() => {
    saveOfflineCheckInQueue(offlineQueue);
  }, [offlineQueue]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const effectiveRecords = useMemo(
    () => applyQueuedCheckInsToRecords(records, offlineQueue, forms),
    [records, offlineQueue, forms]
  );

  const formRecords = useMemo(
    () => (activeFormId ? effectiveRecords.filter((r) => r.formId === activeFormId) : []),
    [effectiveRecords, activeFormId]
  );

  const multiStats = useMemo(
    () => computeMultiSessionStats(formRecords, activeForm),
    [formRecords, activeForm]
  );

  const stats = useMemo(() => {
    if (!effectiveSessionId) return computeAttendanceStats(formRecords);
    const total = formRecords.length;
    let present = 0;
    for (const rec of formRecords) {
      if (getRecordSessionAttendance(rec, effectiveSessionId).status === 'Present') {
        present += 1;
      }
    }
    const absent = Math.max(0, total - present);
    const rate = total > 0 ? Math.round((present / total) * 100) : 0;
    return { total, present, absent, rate };
  }, [formRecords, effectiveSessionId]);

  const methodBreakdown = useMemo(() => {
    let qr = 0;
    let manual = 0;
    for (const rec of formRecords) {
      const att = getRecordSessionAttendance(rec, effectiveSessionId);
      if (att.status === 'Present') {
        if (att.method === 'qr') qr += 1;
        else manual += 1;
      }
    }
    return { qr, manual };
  }, [formRecords, effectiveSessionId]);

  const departmentSummary = useMemo(
    () => computeDepartmentAnalytics(formRecords, activeForm),
    [formRecords, activeForm]
  );

  // Search, filter, sort, department highlight & mobile panel state
  const [searchQuery, setSearchQuery] = useState('');
  const [attendanceFilter, setAttendanceFilter] = useState<AttendanceFilter>('all');
  const [selectedDepartmentKey, setSelectedDepartmentKey] = useState<string | null>(null);
  const [groupByDepartment, setGroupByDepartment] = useState<boolean>(false);
  const [sortMode, setSortMode] = useState<RosterSortMode>('default');
  const [mobileSection, setMobileSection] = useState<MobileSectionTab>('scanner');
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

  // Export busy indicators
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);

  // Audio mute preference
  const [soundMuted, setSoundMuted] = useState(false);

  // Continuous QR scanner state
  const [scannerActive, setScannerActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [manualCodeInput, setManualCodeInput] = useState('');

  // Live check-in feedback banner & recent scan feed
  const [lastFeedback, setLastFeedback] = useState<{
    id: number;
    outcome: AttendanceScanOutcome;
  } | null>(null);
  const [recentScans, setRecentScans] = useState<RecentScanEntry[]>([]);
  const [recentlyUpdatedRecordId, setRecentlyUpdatedRecordId] = useState<string | null>(null);

  // Refs for stable continuous video scanning loop
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastDecodeTickRef = useRef<number>(0);
  const scanCooldownMapRef = useRef<Map<string, number>>(new Map());
  const feedbackTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  // Keep latest reactive values in a ref so the continuous camera loop never reads stale state
  const latestRef = useRef({
    activeFormId,
    forms,
    records: effectiveRecords,
    refPrefix: settings.refPrefix,
    soundMuted,
    effectiveSessionId,
    allSessionIds: multiConfig.sessions.map((s) => s.id),
    isOfflineActive: !isOnline || forceOfflineMode,
    onUpdateRecord,
    onAttendanceMarked,
  });
  latestRef.current = {
    activeFormId,
    forms,
    records: effectiveRecords,
    refPrefix: settings.refPrefix,
    soundMuted,
    effectiveSessionId,
    allSessionIds: multiConfig.sessions.map((s) => s.id),
    isOfflineActive: !isOnline || forceOfflineMode,
    onUpdateRecord,
    onAttendanceMarked,
  };

  const handleFlushOfflineQueue = useCallback(async () => {
    if (isFlushingQueue || offlineQueue.length === 0) return;
    if (!isOnline || forceOfflineMode) {
      onToast('Reconnect to Wi-Fi or turn off Offline Gate Mode to sync queued check-ins.', 'info');
      return;
    }
    setIsFlushingQueue(true);
    try {
      const recordMap = new Map(records.map((r) => [r.id, r]));
      const formMap = new Map(forms.map((f) => [f.id, f]));
      const result = await flushOfflineCheckInQueue(offlineQueue, async (item) => {
        const baseRec = recordMap.get(item.recordId);
        if (!baseRec) return;
        const form = formMap.get(item.formId);
        const allIds = normalizeAttendanceConfig(form).sessions.map((s) => s.id);
        const updated = applyRecordSessionAttendance(
          baseRec,
          item.sessionId,
          item.status,
          item.method,
          item.checkedInAt,
          allIds
        );
        recordMap.set(item.recordId, updated);
        onUpdateRecord({ ...updated, syncState: 'Synced' });
      });
      setOfflineQueue(result.remaining);
      if (result.synced.length > 0) {
        onSyncCloud?.();
        onToast(
          `Synced ${result.synced.length} queued check-${result.synced.length === 1 ? 'in' : 'ins'} to cloud.`,
          'success'
        );
      }
    } finally {
      setIsFlushingQueue(false);
    }
  }, [isFlushingQueue, offlineQueue, isOnline, forceOfflineMode, records, forms, onUpdateRecord, onSyncCloud, onToast]);

  // Auto-flush offline check-in queue the moment connectivity returns and offline mode is off
  useEffect(() => {
    if (isOnline && !forceOfflineMode && offlineQueue.length > 0 && !isFlushingQueue) {
      void handleFlushOfflineQueue();
    }
  }, [isOnline, forceOfflineMode, offlineQueue.length, isFlushingQueue, handleFlushOfflineQueue]);

  const [columnFilters, setColumnFilters] = useState<ColumnFilterMap>({});
  const [columnSort, setColumnSort] = useState<ColumnSortSpec | null>(null);
  const [exportScope, setExportScope] = useState<'filtered' | 'complete'>('complete');

  // Clear reset confirmation, department filter, column filters, and cooldown map when switching forms
  // (preserve incoming quick-view externalFilter if it targets this exact form)
  useEffect(() => {
    setConfirmResetOpen(false);
    setColumnFilters({});
    setColumnSort(null);
    scanCooldownMapRef.current.clear();
    if (externalFilter && (!externalFilter.formId || externalFilter.formId === activeFormId)) {
      return;
    }
    setSelectedDepartmentKey(null);
  }, [activeFormId]);

  // Apply external quick-view filter from Dashboard or University portal
  useEffect(() => {
    if (!externalFilter) return;
    if (externalFilter.formId) onSelectForm(externalFilter.formId);
    setSelectedDepartmentKey(externalFilter.departmentKey || null);
    setAttendanceFilter(externalFilter.attendanceFilter || 'all');
    if (typeof externalFilter.groupByDepartment === 'boolean') {
      setGroupByDepartment(externalFilter.groupByDepartment);
    }
    setMobileSection('roster');
  }, [externalFilter, onSelectForm]);

  // Apply legacy initial department filter if provided directly
  useEffect(() => {
    if (!initialDepartmentFilter) return;
    setSelectedDepartmentKey(initialDepartmentFilter);
    setMobileSection('roster');
    onConsumeInitialDepartmentFilter?.();
  }, [initialDepartmentFilter, onConsumeInitialDepartmentFilter]);

  const stopCameraStream = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setScannerActive(false);
    setCameraStarting(false);
  }, []);

  // Ensure camera & timers are cleaned up on unmount
  useEffect(() => {
    return () => {
      stopCameraStream();
      if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    };
  }, [stopCameraStream]);

  const pushFeedbackAndFeed = useCallback((outcome: AttendanceScanOutcome) => {
    if (outcome.kind === 'cooldown') return;

    const feedbackId = Date.now();
    setLastFeedback({ id: feedbackId, outcome });
    if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => {
      setLastFeedback((curr) => (curr && curr.id === feedbackId ? null : curr));
    }, 3200);

    const timeLabel = formatTimeShort(new Date().toISOString());
    const entry: RecentScanEntry = {
      id: `${feedbackId}-${Math.random().toString(36).slice(2, 6)}`,
      kind: outcome.kind,
      title:
        outcome.participantName ||
        (outcome.kind === 'wrong-form' ? 'Different Form Badge' : 'Unrecognized Badge'),
      subtitle:
        outcome.kind === 'checked-in'
          ? outcome.regNo
            ? `${outcome.regNo} · Marked Present`
            : 'Marked Present via QR'
          : outcome.kind === 'already-present'
            ? outcome.regNo
              ? `${outcome.regNo} · Already Checked In`
              : 'Already Checked In'
            : outcome.kind === 'wrong-form'
              ? `Belongs to ${outcome.otherFormTitle || 'another form'}`
              : 'No matching participant in this form',
      timeLabel,
    };

    setRecentScans((prev) => [entry, ...prev].slice(0, 12));
  }, []);

  const processScannedPayload = useCallback(
    (rawText: string, bypassCooldown = false) => {
      const {
        activeFormId: curFormId,
        forms: curForms,
        records: curRecords,
        refPrefix,
        soundMuted: muted,
        effectiveSessionId: curSessionId,
        allSessionIds,
        isOfflineActive,
        onUpdateRecord: persistRecord,
      } = latestRef.current;

      if (!curFormId) return;

      const outcome = evaluateAttendanceQrScan({
        rawText,
        activeFormId: curFormId,
        forms: curForms,
        allRecords: curRecords,
        refPrefix,
        lastScans: scanCooldownMapRef.current,
        nowMs: Date.now(),
        cooldownMs: bypassCooldown ? 0 : DEFAULT_SCAN_COOLDOWN_MS,
      });

      if (outcome.kind === 'cooldown') {
        return;
      }

      const targetForm = curForms.find((f) => f.id === curFormId);

      // Multi-session override: check session-specific status even if participant was checked in on a previous day/slot
      if (
        curSessionId &&
        (outcome.kind === 'checked-in' || outcome.kind === 'already-present') &&
        outcome.record
      ) {
        const sessionState = getRecordSessionAttendance(outcome.record, curSessionId);
        if (sessionState.status === 'Present') {
          playAttendanceSound('duplicate', muted);
          pushFeedbackAndFeed({
            ...outcome,
            kind: 'already-present',
            checkedInAt: sessionState.checkedInAt,
            message: `${outcome.participantName || 'Participant'} is already Present for this session.`,
          });
          return;
        }
        const checkedInAt = new Date().toISOString();
        const sessionUpdated = applyRecordSessionAttendance(
          outcome.record,
          curSessionId,
          'Present',
          'qr',
          checkedInAt,
          allSessionIds
        );
        const participantName =
          outcome.participantName || extractParticipantName(sessionUpdated, targetForm);
        const regNo = outcome.regNo || extractParticipantRegNo(sessionUpdated, targetForm) || '';

        if (isOfflineActive) {
          setOfflineQueue((prev) =>
            enqueueOfflineCheckIn(prev, {
              recordId: sessionUpdated.id,
              formId: curFormId,
              sessionId: curSessionId,
              status: 'Present',
              method: 'qr',
              checkedInAt,
              participantName,
              regNo,
            })
          );
        } else {
          persistRecord(sessionUpdated);
        }

        latestRef.current.onAttendanceMarked?.({
          recordId: sessionUpdated.id,
          studentName: participantName,
          regNo,
          formId: curFormId,
          formTitle: targetForm?.title || 'Event Form',
          status: 'Present',
          method: 'qr',
        });
        playAttendanceSound('success', muted);
        setRecentlyUpdatedRecordId(sessionUpdated.id);
        if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => {
          setRecentlyUpdatedRecordId(null);
        }, 2600);
        pushFeedbackAndFeed({
          ...outcome,
          kind: 'checked-in',
          updatedRecord: sessionUpdated,
          checkedInAt,
          message: isOfflineActive
            ? `${participantName} queued offline for this session.`
            : `${participantName} marked Present for this session.`,
        });
        return;
      }

      if (outcome.kind === 'checked-in' && outcome.updatedRecord) {
        const participantName =
          outcome.participantName || extractParticipantName(outcome.updatedRecord, targetForm);
        const regNo =
          outcome.regNo || extractParticipantRegNo(outcome.updatedRecord, targetForm) || '';
        const checkedInAt = outcome.checkedInAt || new Date().toISOString();

        if (isOfflineActive) {
          setOfflineQueue((prev) =>
            enqueueOfflineCheckIn(prev, {
              recordId: outcome.updatedRecord!.id,
              formId: curFormId,
              sessionId: null,
              status: 'Present',
              method: 'qr',
              checkedInAt,
              participantName,
              regNo,
            })
          );
        } else {
          persistRecord(outcome.updatedRecord);
        }

        latestRef.current.onAttendanceMarked?.({
          recordId: outcome.updatedRecord.id,
          studentName: participantName,
          regNo,
          formId: curFormId,
          formTitle: targetForm?.title || 'Event Form',
          status: 'Present',
          method: 'qr',
        });
        playAttendanceSound('success', muted);
        setRecentlyUpdatedRecordId(outcome.updatedRecord.id);
        if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = window.setTimeout(() => {
          setRecentlyUpdatedRecordId(null);
        }, 2600);
        pushFeedbackAndFeed(outcome);
      } else if (outcome.kind === 'already-present') {
        playAttendanceSound('duplicate', muted);
        pushFeedbackAndFeed(outcome);
      } else {
        playAttendanceSound('error', muted);
        pushFeedbackAndFeed(outcome);
      }
    },
    [pushFeedbackAndFeed]
  );

  const startCameraStream = useCallback(
    async (mode: 'environment' | 'user' = facingMode) => {
      unlockAttendanceAudio();
      setCameraError(null);
      setCameraStarting(true);

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraStarting(false);
        setCameraError(
          'Live camera access is unavailable in this browser. Use Quick Badge Check-In or Upload QR Image below.'
        );
        return;
      }

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: mode },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        streamRef.current = stream;
        const video = videoRef.current;
        if (!video) {
          stream.getTracks().forEach((t) => t.stop());
          streamRef.current = null;
          setCameraStarting(false);
          return;
        }

        video.srcObject = stream;
        video.setAttribute('playsinline', 'true');
        await video.play();

        setScannerActive(true);
        setCameraStarting(false);

        const scanFrame = (timestamp: number) => {
          if (!streamRef.current || !videoRef.current) return;

          if (timestamp - lastDecodeTickRef.current >= 140) {
            lastDecodeTickRef.current = timestamp;
            const v = videoRef.current;
            const c = canvasRef.current;
            if (v.readyState === v.HAVE_ENOUGH_DATA && c && v.videoWidth > 0 && v.videoHeight > 0) {
              const scale = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
              const w = Math.max(1, Math.floor(v.videoWidth * scale));
              const h = Math.max(1, Math.floor(v.videoHeight * scale));
              if (c.width !== w) c.width = w;
              if (c.height !== h) c.height = h;
              const ctx = c.getContext('2d', { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(v, 0, 0, w, h);
                const imgData = ctx.getImageData(0, 0, w, h);
                const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
                  inversionAttempts: 'dontInvert',
                });
                if (decoded?.data) {
                  processScannedPayload(decoded.data, false);
                }
              }
            }
          }

          rafRef.current = requestAnimationFrame(scanFrame);
        };

        rafRef.current = requestAnimationFrame(scanFrame);
      } catch (err) {
        setScannerActive(false);
        setCameraStarting(false);
        const message =
          err instanceof Error && err.name === 'NotAllowedError'
            ? 'Camera permission was denied. Allow camera access or use Quick Badge Check-In / Upload QR Image.'
            : 'No live camera detected on this device. Use Quick Badge Check-In or Upload QR Image below.';
        setCameraError(message);
      }
    },
    [facingMode, processScannedPayload]
  );

  const handleToggleScanner = () => {
    if (scannerActive || cameraStarting) {
      stopCameraStream();
    } else {
      void startCameraStream(facingMode);
    }
  };

  const handleFlipCamera = () => {
    const nextMode: 'environment' | 'user' = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextMode);
    if (scannerActive) {
      void startCameraStream(nextMode);
    }
  };

  const handleQrImageUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    unlockAttendanceAudio();
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxSide = 1200;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        canvas.width = Math.max(1, Math.floor(img.width * scale));
        canvas.height = Math.max(1, Math.floor(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
          inversionAttempts: 'attemptBoth',
        });
        if (decoded?.data) {
          processScannedPayload(decoded.data, true);
        } else {
          playAttendanceSound('error', soundMuted);
          onToast('No QR code was found in that image. Try a clearer crop of the badge.', 'error');
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  };

  const handleQuickBadgeSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualCodeInput.trim();
    if (!trimmed) return;
    unlockAttendanceAudio();
    processScannedPayload(trimmed, true);
    setManualCodeInput('');
  };

  const handleToggleManualAttendance = (record: FormRecord) => {
    unlockAttendanceAudio();
    const current = getRecordSessionAttendance(record, effectiveSessionId);
    const nextStatus = current.status === 'Present' ? 'Absent' : 'Present';
    const nowIso = new Date().toISOString();
    const allIds = multiConfig.sessions.map((s) => s.id);
    const updated = applyRecordSessionAttendance(
      record,
      effectiveSessionId,
      nextStatus,
      'manual',
      nowIso,
      allIds
    );
    const studentName = extractParticipantName(record, activeForm);
    const regNo = extractParticipantRegNo(record, activeForm) || '';

    if (!isOnline || forceOfflineMode) {
      setOfflineQueue((prev) =>
        enqueueOfflineCheckIn(prev, {
          recordId: record.id,
          formId: activeFormId,
          sessionId: effectiveSessionId,
          status: nextStatus,
          method: 'manual',
          checkedInAt: nowIso,
          participantName: studentName,
          regNo,
        })
      );
      onToast(`${studentName} (${nextStatus}) saved to offline check-in queue.`, 'info');
    } else {
      onUpdateRecord(updated);
    }

    onAttendanceMarked?.({
      recordId: record.id,
      studentName,
      regNo,
      formId: activeFormId,
      formTitle: activeForm?.title || 'Event Form',
      status: nextStatus,
      method: 'manual',
    });
    if (nextStatus === 'Present') {
      playAttendanceSound('success', soundMuted);
      setRecentlyUpdatedRecordId(record.id);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        setRecentlyUpdatedRecordId(null);
      }, 1800);
    }
  };

  const handleSaveMultiSessionConfig = (nextConfig: MultiSessionAttendanceConfig) => {
    if (!activeForm || !onUpdateForm) return;
    onUpdateForm({
      ...activeForm,
      attendanceConfig: nextConfig,
    });
    onToast(
      nextConfig.enabled
        ? `Multi-session schedule saved (${nextConfig.sessions.length} sessions · ≥${nextConfig.eligibilityThresholdPct}% threshold).`
        : 'Multi-session mode disabled; switched back to single-session check-in.',
      'success'
    );
  };

  const handleExportMultiSessionCsv = async () => {
    if (!activeForm || formRecords.length === 0) return;
    const csv = buildMultiSessionAttendanceCsv(activeForm, formRecords, settings.refPrefix);
    const slug = activeForm.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40);
    const fileName = `${slug || 'event'}_multisession_attendance_${new Date().toISOString().slice(0, 10)}.csv`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    await saveOrShareBlob(blob, fileName);
    onToast(`Exported multi-session CSV (${formRecords.length} rows).`, 'success');
  };

  const handleMarkAllPresent = () => {
    if (!activeForm || formRecords.length === 0) return;
    unlockAttendanceAudio();
    const nowIso = new Date().toISOString();
    const allIds = multiConfig.sessions.map((s) => s.id);
    const scopeRecords = selectedDepartmentKey
      ? formRecords.filter(
          (r) => departmentSummary.recordDepartmentMap[r.id]?.key === selectedDepartmentKey
        )
      : formRecords;
    const toUpdate = scopeRecords
      .filter((r) => getRecordSessionAttendance(r, effectiveSessionId).status !== 'Present')
      .map((r) =>
        applyRecordSessionAttendance(r, effectiveSessionId, 'Present', 'manual', nowIso, allIds)
      );

    if (toUpdate.length === 0) {
      onToast(
        selectedDepartmentKey
          ? 'All participants in the selected department are already marked Present.'
          : 'All participants in this session are already marked Present.',
        'info'
      );
      return;
    }
    onBulkUpdateRecords(toUpdate);
    playAttendanceSound('success', soundMuted);
    onToast(`Marked ${toUpdate.length} participant(s) Present.`, 'success');
  };

  const handleResetAllAttendance = () => {
    if (!activeForm || formRecords.length === 0) return;
    const allIds = multiConfig.sessions.map((s) => s.id);
    const toReset = formRecords
      .filter((r) => getRecordSessionAttendance(r, effectiveSessionId).status === 'Present')
      .map((r) =>
        applyRecordSessionAttendance(r, effectiveSessionId, 'Absent', 'manual', undefined, allIds)
      );

    setConfirmResetOpen(false);
    if (toReset.length === 0) {
      onToast('Attendance is already cleared for this session.', 'info');
      return;
    }
    onBulkUpdateRecords(toReset);
    onToast(`Reset attendance for ${toReset.length} participant(s).`, 'info');
  };

  const sequenceNumberById = useMemo(() => {
    const map = new Map<string, number>();
    formRecords.forEach((rec, idx) => {
      map.set(rec.id, idx + 1);
    });
    return map;
  }, [formRecords]);

  const attendanceFilterColumns = useMemo<FilterableColumnDef<FormRecord>[]>(() => {
    const cols: FilterableColumnDef<FormRecord>[] = [
      {
        id: 'seq',
        label: '#',
        kind: 'sequence',
        getValue: (rec, idx) => String(sequenceNumberById.get(rec.id) ?? idx + 1),
        getNumericValue: (rec, idx) => sequenceNumberById.get(rec.id) ?? idx + 1,
      },
      {
        id: 'name',
        label: 'Name',
        kind: 'text',
        getValue: (rec) => extractParticipantName(rec, activeForm),
      },
      {
        id: 'regNo',
        label: 'Reg No',
        kind: 'text',
        getValue: (rec) =>
          extractParticipantRegNo(rec, activeForm) ||
          getRecordVerificationCode(rec, settings.refPrefix),
      },
      {
        id: 'department',
        label: 'Department',
        kind: 'department',
        getValue: (rec) => departmentSummary.recordDepartmentMap[rec.id]?.name || '',
      },
      {
        id: 'status',
        label: 'Attendance',
        kind: 'status',
        getValue: (rec) => getRecordSessionAttendance(rec, effectiveSessionId).status,
      },
      {
        id: 'method',
        label: 'Method',
        kind: 'status',
        getValue: (rec) => {
          const att = getRecordSessionAttendance(rec, effectiveSessionId);
          return att.method === 'qr' ? 'QR Scan' : att.method === 'manual' ? 'Manual' : '';
        },
      },
      {
        id: 'checkinDate',
        label: 'Check-In Date',
        kind: 'date',
        getValue: (rec) => {
          const ts = getRecordSessionAttendance(rec, effectiveSessionId).checkedInAt;
          return ts ? new Date(ts).toLocaleDateString() : '';
        },
        getTimestamp: (rec) => {
          const ts = getRecordSessionAttendance(rec, effectiveSessionId).checkedInAt;
          if (!ts) return null;
          const parsed = Date.parse(ts);
          return Number.isNaN(parsed) ? null : parsed;
        },
      },
      {
        id: 'checkinTime',
        label: 'Check-In Time',
        kind: 'time',
        getValue: (rec) => {
          const ts = getRecordSessionAttendance(rec, effectiveSessionId).checkedInAt;
          return ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
        },
        getTimestamp: (rec) => {
          const ts = getRecordSessionAttendance(rec, effectiveSessionId).checkedInAt;
          if (!ts) return null;
          const parsed = Date.parse(ts);
          return Number.isNaN(parsed) ? null : parsed;
        },
      },
    ];

    if (!restrictedMode) {
      cols.push({
        id: 'phone',
        label: 'Phone',
        kind: 'phone',
        getValue: (rec) => preserveExactPhoneString(extractRecordPhone(rec, activeForm)),
      });
      if (activeForm) {
        const coveredLabels = new Set(['name', 'full name', 'reg no', 'registration number', 'phone', 'whatsapp', 'department']);
        for (const f of activeForm.fields) {
          if (coveredLabels.has(f.label.trim().toLowerCase())) continue;
          const samples = formRecords
            .slice(0, 25)
            .map((r) => String(r.data[f.id] ?? '').trim())
            .filter(Boolean);
          cols.push({
            id: `field:${f.id}`,
            label: f.label,
            kind: inferColumnFilterKind(f.type, f.label, samples),
            getValue: (rec) => String(rec.data[f.id] ?? '').trim(),
          });
        }
      }
    }

    return cols;
  }, [
    activeForm,
    formRecords,
    sequenceNumberById,
    departmentSummary.recordDepartmentMap,
    effectiveSessionId,
    restrictedMode,
    settings.refPrefix,
  ]);

  const attendanceUniqueValuesMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const col of attendanceFilterColumns) {
      map.set(col.id, getUniqueColumnValues(formRecords, col));
    }
    return map;
  }, [attendanceFilterColumns, formRecords]);

  const activeColumnFilterCount = useMemo(
    () => countActiveColumnFilters(columnFilters),
    [columnFilters]
  );

  const handleChangeAttendanceColumnFilter = (
    columnId: string,
    nextRule: ColumnFilterRule | null
  ) => {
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

  const filteredRecords = useMemo(() => {
    const deptScopedRecords = selectedDepartmentKey
      ? formRecords.filter(
          (rec) => departmentSummary.recordDepartmentMap[rec.id]?.key === selectedDepartmentKey
        )
      : formRecords;

    const list = restrictedMode
      ? deptScopedRecords.filter((rec) => {
          const att = getRecordSessionAttendance(rec, effectiveSessionId);
          if (attendanceFilter === 'present' && att.status !== 'Present') return false;
          if (attendanceFilter === 'absent' && att.status !== 'Absent') return false;
          const q = searchQuery.trim().toLowerCase();
          if (!q) return true;
          const minimal = projectMinimalAttendanceStudent(
            rec,
            activeForm,
            settings.departmentName,
            settings.refPrefix
          );
          const deptInfo = departmentSummary.recordDepartmentMap[rec.id];
          return [
            minimal.name,
            minimal.regNo,
            minimal.semester,
            minimal.department,
            deptInfo?.name || '',
            deptInfo?.shortCode || '',
            minimal.verificationCode,
          ]
            .join(' ')
            .toLowerCase()
            .includes(q);
        })
      : effectiveSessionId
        ? filterAttendanceRecords(deptScopedRecords, activeForm, {
            search: searchQuery,
            filter: 'all',
            refPrefix: settings.refPrefix,
          }).filter((rec) => {
            const att = getRecordSessionAttendance(rec, effectiveSessionId);
            if (attendanceFilter === 'present') return att.status === 'Present';
            if (attendanceFilter === 'absent') return att.status === 'Absent';
            return true;
          })
        : filterAttendanceRecords(deptScopedRecords, activeForm, {
            search: searchQuery,
            filter: attendanceFilter,
            refPrefix: settings.refPrefix,
          });

    const columnProcessed = applyColumnFiltersAndSort(
      list,
      attendanceFilterColumns,
      columnFilters,
      columnSort
    );
    if (columnSort) {
      return columnProcessed;
    }

    if (sortMode === 'name') {
      return [...columnProcessed].sort((a, b) =>
        extractParticipantName(a, activeForm).localeCompare(extractParticipantName(b, activeForm))
      );
    }
    if (sortMode === 'present-first') {
      return [...columnProcessed].sort((a, b) => {
        const aAtt = getRecordSessionAttendance(a, effectiveSessionId);
        const bAtt = getRecordSessionAttendance(b, effectiveSessionId);
        const aP = aAtt.status === 'Present' ? 0 : 1;
        const bP = bAtt.status === 'Present' ? 0 : 1;
        if (aP !== bP) return aP - bP;
        return (bAtt.checkedInAt || '').localeCompare(aAtt.checkedInAt || '');
      });
    }
    if (sortMode === 'absent-first') {
      return [...columnProcessed].sort((a, b) => {
        const aA = getRecordSessionAttendance(a, effectiveSessionId).status === 'Absent' ? 0 : 1;
        const bA = getRecordSessionAttendance(b, effectiveSessionId).status === 'Absent' ? 0 : 1;
        if (aA !== bA) return aA - bA;
        return extractParticipantName(a, activeForm).localeCompare(
          extractParticipantName(b, activeForm)
        );
      });
    }
    if (attendanceFilter === 'present') {
      return [...columnProcessed].sort((a, b) => {
        const atA = getRecordSessionAttendance(a, effectiveSessionId).checkedInAt || '';
        const atB = getRecordSessionAttendance(b, effectiveSessionId).checkedInAt || '';
        return atB.localeCompare(atA);
      });
    }
    return columnProcessed;
  }, [
    formRecords,
    selectedDepartmentKey,
    departmentSummary.recordDepartmentMap,
    activeForm,
    effectiveSessionId,
    searchQuery,
    attendanceFilter,
    sortMode,
    restrictedMode,
    settings.departmentName,
    settings.refPrefix,
    attendanceFilterColumns,
    columnFilters,
    columnSort,
  ]);

  const exportTargetRecords =
    exportScope === 'filtered' ? filteredRecords : formRecords;

  const handleExportPdf = async () => {
    if (!activeForm || exportTargetRecords.length === 0 || exportingPdf) return;
    setExportingPdf(true);
    try {
      const fileName = await downloadAttendancePdfSheet(activeForm, exportTargetRecords, settings);
      onToast(
        `Attendance PDF downloaded (${exportTargetRecords.length} rows · ${fileName}).`,
        'success'
      );
    } catch {
      onToast('Could not generate the attendance PDF. Please try again.', 'error');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleExportExcel = async () => {
    if (!activeForm || exportTargetRecords.length === 0 || exportingExcel) return;
    setExportingExcel(true);
    try {
      const fileName = await downloadAttendanceExcelSheet(activeForm, exportTargetRecords, settings);
      onToast(
        `Attendance Excel sheet downloaded (${exportTargetRecords.length} rows · ${fileName}).`,
        'success'
      );
    } catch {
      onToast('Could not generate the Excel workbook. Please try again.', 'error');
    } finally {
      setExportingExcel(false);
    }
  };

  const handleExportCsv = async () => {
    if (!activeForm || exportTargetRecords.length === 0) return;
    const csv = buildAttendanceCsv(activeForm, exportTargetRecords, settings.refPrefix);
    const slug = activeForm.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40);
    const scopeTag = exportScope === 'filtered' ? '_filtered' : '';
    const fileName = `${slug || 'event'}_attendance${scopeTag}_${new Date().toISOString().slice(0, 10)}.csv`;
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    await saveOrShareBlob(blob, fileName);
    onToast(`Exported attendance CSV (${exportTargetRecords.length} rows).`, 'success');
  };

  const groupedFilteredRecords = useMemo(
    () => (groupByDepartment ? groupRecordsByDepartment(filteredRecords, activeForm) : []),
    [groupByDepartment, filteredRecords, activeForm]
  );

  const selectedDeptMetric = useMemo(
    () =>
      selectedDepartmentKey
        ? departmentSummary.departments.find((d) => d.key === selectedDepartmentKey) || null
        : null,
    [selectedDepartmentKey, departmentSummary.departments]
  );

  const countByFormId = useMemo(() => {
    const map = new Map<string, { total: number; present: number }>();
    for (const r of records) {
      const entry = map.get(r.formId) || { total: 0, present: 0 };
      entry.total += 1;
      if (getRecordAttendance(r).status === 'Present') entry.present += 1;
      map.set(r.formId, entry);
    }
    return map;
  }, [records]);

  const activeFormIsGoogle = activeForm ? isLinkedGoogleForm(activeForm) : false;
  const exportDisabled = !activeForm || formRecords.length === 0;

  return (
    <div className="space-y-4 sm:space-y-5" data-testid="attendance-page">
      {/* Top Executive Banner + Form Selector + PDF/Excel Download Actions */}
      <section className="bg-luminous-banner rounded-2xl border border-[var(--brand-border)]/80 p-4 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-col 2xl:flex-row 2xl:items-center justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] sm:text-xs font-semibold uppercase tracking-[0.07em] text-[var(--brand-primary)]">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                <UserCheck className="w-3.5 h-3.5 shrink-0" />
                <span>Attendance Check-In Desk</span>
              </span>
              {activeFormIsGoogle && (
                <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold normal-case tracking-normal whitespace-nowrap">
                  <span aria-hidden="true">·</span>
                  <span>Google Form Linked</span>
                </span>
              )}
            </div>
            <h1 className="font-display fluid-hero-title font-bold tracking-tight text-slate-900 leading-tight">
              {restrictedMode ? 'Attendance Check-In Portal' : 'Live Event Attendance'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 max-w-2xl">
              {restrictedMode
                ? 'Scan student QR badges or mark attendance manually. Privacy mode shows Student Name, Registration No, Semester, and Department only.'
                : 'Scan badges continuously hands-free, toggle participants manually, and download official attendance sheets as PDF or Excel.'}
            </p>
          </div>

          {/* Primary Export & Utility Actions */}
          <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 shrink-0">
            {!restrictedMode && (
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="inline-flex p-0.5 rounded-xl bg-slate-100 border border-slate-200/80"
                  role="group"
                  aria-label="Attendance export scope"
                >
                  <button
                    type="button"
                    data-testid="attendance-export-scope-filtered"
                    onClick={() => setExportScope('filtered')}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      exportScope === 'filtered'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Filtered ({filteredRecords.length})
                  </button>
                  <button
                    type="button"
                    data-testid="attendance-export-scope-complete"
                    onClick={() => setExportScope('complete')}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      exportScope === 'complete'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Complete ({formRecords.length})
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void handleExportPdf()}
                  disabled={exportTargetRecords.length === 0 || exportingPdf}
                  aria-label="Download attendance sheet as PDF"
                  data-testid="download-attendance-pdf-btn"
                  className="min-h-[42px] px-3.5 sm:px-4 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shadow-xs transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {exportingPdf ? (
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  ) : (
                    <FileText className="w-4 h-4 shrink-0" />
                  )}
                  <span>{exportingPdf ? 'Building PDF…' : 'PDF'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleExportExcel()}
                  disabled={exportTargetRecords.length === 0 || exportingExcel}
                  aria-label="Download attendance sheet as Excel workbook"
                  data-testid="download-attendance-excel-btn"
                  className="min-h-[42px] px-3.5 sm:px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shadow-xs transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {exportingExcel ? (
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  ) : (
                    <FileSpreadsheet className="w-4 h-4 shrink-0" />
                  )}
                  <span>{exportingExcel ? 'Exporting…' : 'XLSX'}</span>
                </button>
              </div>
            )}

            <div className={`${restrictedMode ? 'flex' : 'grid grid-cols-3 sm:flex'} items-center gap-2`}>
              <button
                type="button"
                onClick={() => {
                  const next = !soundMuted;
                  setSoundMuted(next);
                  if (!next) {
                    unlockAttendanceAudio();
                    playAttendanceSound('success', false);
                  }
                }}
                aria-label={soundMuted ? 'Unmute scan sound' : 'Mute scan sound'}
                aria-pressed={!soundMuted}
                className={`min-h-[40px] px-2.5 sm:px-3 py-2 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors active:scale-[0.98] whitespace-nowrap ${
                  soundMuted
                    ? 'bg-white/90 border-slate-300 text-slate-600 hover:bg-white'
                    : 'bg-white border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:bg-[var(--brand-soft-bg)]'
                }`}
              >
                {soundMuted ? (
                  <VolumeX className="w-4 h-4 shrink-0" />
                ) : (
                  <Volume2 className="w-4 h-4 shrink-0" />
                )}
                <span>{soundMuted ? 'Muted' : 'Sound'}</span>
              </button>

              {onSyncCloud && (
                <button
                  type="button"
                  onClick={onSyncCloud}
                  disabled={isSyncingCloud}
                  aria-label="Sync attendance with live cloud database"
                  className="min-h-[40px] px-2.5 sm:px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors active:scale-[0.98] disabled:opacity-60 whitespace-nowrap"
                >
                  <RefreshCw className={`w-4 h-4 shrink-0 ${isSyncingCloud ? 'animate-spin' : ''}`} />
                  <span>{isSyncingCloud ? 'Syncing…' : 'Sync'}</span>
                </button>
              )}

              {!restrictedMode && (
                <button
                  type="button"
                  onClick={() => void handleExportCsv()}
                  disabled={!activeForm || exportTargetRecords.length === 0}
                  aria-label="Download attendance CSV"
                  title="Download attendance CSV file"
                  data-testid="download-attendance-csv-btn"
                  className="min-h-[40px] px-2.5 sm:px-3 py-2 rounded-xl bg-white/95 border border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors active:scale-[0.98] disabled:opacity-50 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>CSV</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Form Selector Row */}
        <div className="pt-3.5 border-t border-slate-200/75 flex flex-col md:flex-row md:items-center gap-2.5 sm:gap-3">
          <label
            htmlFor="attendance-form-selector"
            className="text-xs font-semibold text-slate-700 shrink-0 flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
            <span>Active Form:</span>
          </label>

          {orderedForms.length > 0 ? (
            <div className="flex-1 min-w-0 max-w-2xl">
              <select
                id="attendance-form-selector"
                aria-label="Select form for attendance"
                value={activeFormId}
                onChange={(e) => onSelectForm(e.target.value)}
                className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-sm font-medium text-slate-900 shadow-2xs focus:border-[var(--brand-primary)] transition-colors"
              >
                {orderedForms.map((form) => {
                  const counts = countByFormId.get(form.id) || { total: 0, present: 0 };
                  const googleTag = isLinkedGoogleForm(form) ? ' · Google Form' : '';
                  return (
                    <option key={form.id} value={form.id}>
                      {form.title} ({counts.present}/{counts.total} Present{googleTag})
                    </option>
                  );
                })}
              </select>
            </div>
          ) : (
            <p className="text-sm text-slate-600">
              No forms available yet. Link a Google Form or create a form in the Forms tab first.
            </p>
          )}

          {activeForm?.venue && (
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-600 min-w-0 md:ml-auto">
              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="truncate">
                <strong className="font-semibold text-slate-800">{activeForm.venue}</strong>
              </span>
            </span>
          )}
        </div>
      </section>

      {/* Multi-Day / Multi-Session Schedule & Offline-First Gate Check-In Queue */}
      {activeForm && (
        <MultiSessionAttendancePanel
          form={activeForm}
          config={multiConfig}
          activeSessionId={effectiveSessionId}
          multiStats={multiStats}
          restrictedMode={restrictedMode}
          onSelectSession={setSelectedSessionId}
          onSaveConfig={onUpdateForm ? handleSaveMultiSessionConfig : undefined}
          onExportMultiSessionCsv={formRecords.length > 0 ? handleExportMultiSessionCsv : undefined}
          isOnline={isOnline}
          forceOfflineMode={forceOfflineMode}
          onToggleForceOfflineMode={setForceOfflineMode}
          offlineQueue={offlineQueue}
          isFlushingQueue={isFlushingQueue}
          onFlushOfflineQueue={() => void handleFlushOfflineQueue()}
        />
      )}

      {/* Executive 4-Card Interactive KPI Quick-Filter Strip (2x2 on mobile, 4-up on tablet/desktop) */}
      <section aria-label="Live attendance summary" className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <button
          type="button"
          data-testid="attendance-stat-total"
          aria-pressed={attendanceFilter === 'all' && !selectedDepartmentKey}
          onClick={() => {
            setAttendanceFilter('all');
            setSelectedDepartmentKey(null);
            setMobileSection('roster');
            onClearExternalFilter?.();
          }}
          className={`rounded-2xl border p-3.5 sm:p-4 shadow-2xs text-left transition-all cursor-pointer group ${
            attendanceFilter === 'all' && !selectedDepartmentKey
              ? 'bg-[var(--brand-soft-bg)]/55 border-[var(--brand-border)] ring-1 ring-[var(--brand-primary)]/25'
              : 'bg-white border-slate-200/90 hover:border-[var(--brand-border)] hover:bg-slate-50/60'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
              Total
            </span>
            <Users className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 flex-wrap">
            <span className="font-display font-mono-tabular fluid-kpi-value font-bold text-slate-900 leading-none">
              {stats.total}
            </span>
            <span className="text-xs text-slate-500">Registered</span>
          </div>
        </button>

        <button
          type="button"
          data-testid="attendance-stat-present"
          aria-pressed={attendanceFilter === 'present'}
          onClick={() => {
            setAttendanceFilter((prev) => (prev === 'present' ? 'all' : 'present'));
            setMobileSection('roster');
          }}
          className={`rounded-2xl border p-3.5 sm:p-4 shadow-2xs text-left transition-all cursor-pointer group ${
            attendanceFilter === 'present'
              ? 'bg-emerald-50/90 border-emerald-400 ring-1 ring-emerald-200'
              : 'bg-white border-slate-200/90 hover:border-emerald-300 hover:bg-emerald-50/35'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-emerald-700 uppercase tracking-wide">
              Present
            </span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 flex-wrap">
            <span className="font-display font-mono-tabular fluid-kpi-value font-bold text-emerald-700 leading-none">
              {stats.present}
            </span>
            <span className="text-[11px] font-mono-tabular text-slate-500 truncate">
              {methodBreakdown.qr} QR · {methodBreakdown.manual} Manual
            </span>
          </div>
        </button>

        <button
          type="button"
          data-testid="attendance-stat-absent"
          aria-pressed={attendanceFilter === 'absent'}
          onClick={() => {
            setAttendanceFilter((prev) => (prev === 'absent' ? 'all' : 'absent'));
            setMobileSection('roster');
          }}
          className={`rounded-2xl border p-3.5 sm:p-4 shadow-2xs text-left transition-all cursor-pointer group ${
            attendanceFilter === 'absent'
              ? 'bg-amber-50/95 border-amber-400 ring-1 ring-amber-200'
              : 'bg-white border-slate-200/90 hover:border-amber-300 hover:bg-amber-50/35'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-amber-700 uppercase tracking-wide">
              Absent
            </span>
            <UserMinus className="w-4 h-4 text-amber-600 shrink-0" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 flex-wrap">
            <span
              className={`font-display font-mono-tabular fluid-kpi-value font-bold leading-none ${
                stats.absent > 0 ? 'text-amber-700' : 'text-slate-400'
              }`}
            >
              {stats.absent}
            </span>
            <span className="text-xs text-slate-500">Remaining</span>
          </div>
        </button>

        <button
          type="button"
          data-testid="attendance-stat-rate"
          aria-pressed={groupByDepartment}
          onClick={() => {
            setGroupByDepartment((prev) => !prev);
            setMobileSection('roster');
          }}
          className={`rounded-2xl border p-3.5 sm:p-4 shadow-2xs flex flex-col justify-between text-left transition-all cursor-pointer group ${
            groupByDepartment
              ? 'bg-sky-50/85 border-sky-400 ring-1 ring-sky-200'
              : 'bg-white border-slate-200/90 hover:border-sky-300 hover:bg-sky-50/30'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
              Check-In Rate
            </span>
            <span className="font-display font-mono-tabular text-base sm:text-lg font-bold text-emerald-700 leading-none">
              {stats.rate}%
            </span>
          </div>
          <div className="mt-2.5 space-y-1">
            <div className="w-full h-2 rounded-sm bg-slate-100 overflow-hidden flex">
              <div
                className="h-full bg-emerald-600 transition-all duration-500 ease-out"
                style={{ width: `${stats.rate}%` }}
              />
              {stats.absent > 0 && stats.total > 0 && (
                <div
                  className="h-full bg-amber-400/85 transition-all duration-500 ease-out"
                  style={{ width: `${Math.max(0, 100 - stats.rate)}%` }}
                />
              )}
            </div>
            <p className="text-[11px] font-mono-tabular text-slate-500">
              {stats.present} of {stats.total} checked in{groupByDepartment ? ' · Grouped' : ''}
            </p>
          </div>
        </button>
      </section>

      {/* Active Quick-View Filter Strip (auto-populated from Dashboard drill-downs or KPI taps) */}
      {(externalFilter?.explanation ||
        attendanceFilter !== 'all' ||
        selectedDepartmentKey !== null ||
        groupByDepartment) && (
        <div
          data-testid="attendance-quick-filter-banner"
          className="rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--brand-text-on-soft)]"
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <UserCheck className="w-4 h-4 shrink-0" />
            <span className="font-semibold">
              {externalFilter?.explanation ||
                [
                  attendanceFilter === 'present'
                    ? 'Present Only'
                    : attendanceFilter === 'absent'
                      ? 'Absent / Remaining Only'
                      : null,
                  selectedDepartmentKey
                    ? `Department: ${
                        departmentSummary.departments.find((d) => d.key === selectedDepartmentKey)
                          ?.name || selectedDepartmentKey
                      }`
                    : null,
                  groupByDepartment ? 'Grouped by Department' : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
            </span>
          </div>
          <button
            type="button"
            data-testid="attendance-reset-quick-filter"
            onClick={() => {
              setAttendanceFilter('all');
              setSelectedDepartmentKey(null);
              setGroupByDepartment(false);
              setSearchQuery('');
              onClearExternalFilter?.();
            }}
            className="min-h-[32px] px-2.5 rounded-lg bg-white border border-[var(--brand-border)] text-[var(--brand-text-on-soft)] font-bold hover:bg-slate-50 transition-colors shrink-0"
          >
            Reset Filter
          </button>
        </div>
      )}

      {/* Unified Department-Wise Attendance Highlights & Breakdown (All Departments on One Page) */}
      {activeForm && formRecords.length > 0 && (
        <DepartmentBreakdownPanel
          variant="attendance"
          summary={departmentSummary}
          scopeLabel={activeForm.title}
          selectedDepartmentKey={selectedDepartmentKey}
          onSelectDepartment={(key) => {
            setSelectedDepartmentKey(key);
            if (key) setMobileSection('roster');
          }}
          groupByDepartment={groupByDepartment}
          onToggleGroupByDepartment={() => {
            setGroupByDepartment((prev) => !prev);
            setMobileSection('roster');
          }}
          onToast={onToast}
        />
      )}

      {/* Mobile & Tablet Quick Section Switcher (keeps Camera Scanner default while letting users jump straight to Roster with 1 tap) */}
      <div
        role="tablist"
        aria-label="Attendance workspace view"
        className="lg:hidden grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-white border border-slate-200/90 shadow-2xs"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mobileSection === 'scanner'}
          onClick={() => setMobileSection('scanner')}
          className={`min-h-[42px] px-3 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 transition-all ${
            mobileSection === 'scanner'
              ? 'bg-[var(--brand-primary)] text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <QrCode className="w-4 h-4 shrink-0" />
          <span>QR Scanner</span>
          {scannerActive && (
            <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={mobileSection === 'roster'}
          onClick={() => setMobileSection('roster')}
          className={`min-h-[42px] px-3 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-2 transition-all ${
            mobileSection === 'roster'
              ? 'bg-[var(--brand-primary)] text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          <Users className="w-4 h-4 shrink-0" />
          <span>
            Participant List{' '}
            <span className="font-mono-tabular opacity-85">
              ({stats.present}/{stats.total})
            </span>
          </span>
        </button>
      </div>

      {/* Responsive Split Workspace: Both visible side-by-side on Desktop; Tab-prioritized on Mobile/Tablet */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN: Continuous Hands-Free QR Scanner + Recent Scans Feed */}
        <section
          aria-label="Continuous QR code scanner"
          className={`lg:col-span-5 lg:sticky lg:top-24 space-y-4 ${
            mobileSection === 'scanner' ? 'block' : 'hidden lg:block'
          }`}
        >
          <div className="rounded-2xl bg-white border border-slate-200/90 shadow-xs overflow-hidden">
            {/* Scanner Header & Controls */}
            <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                    scannerActive
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-[var(--brand-soft-bg)] text-[var(--brand-primary)]'
                  }`}
                >
                  <QrCode className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="font-display text-base font-bold text-slate-900 leading-tight truncate">
                    Continuous QR Scanner
                  </h2>
                  <p className="text-xs text-slate-500 truncate">
                    {scannerActive
                      ? 'Hands-free active · 2.5s duplicate cooldown'
                      : 'Start camera to scan badges back-to-back'}
                  </p>
                </div>
              </div>

              {scannerActive && (
                <button
                  type="button"
                  onClick={handleFlipCamera}
                  aria-label="Switch camera lens"
                  title="Switch front/back camera"
                  className="min-h-[38px] min-w-[38px] p-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors"
                >
                  <SwitchCamera className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Camera Viewport */}
            <div className="p-4 space-y-3.5">
              <div
                className={`relative aspect-[4/3] w-full rounded-2xl overflow-hidden border transition-colors ${
                  scannerActive
                    ? 'bg-slate-900 border-slate-700'
                    : 'bg-[var(--brand-soft-bg)] border-[var(--brand-border)]'
                }`}
              >
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  className={`w-full h-full object-cover transition-opacity duration-300 ${
                    scannerActive ? 'opacity-100' : 'opacity-0 pointer-events-none'
                  }`}
                />
                <canvas ref={canvasRef} className="hidden" />

                {/* Active Viewfinder Frame + Animated Laser Scanline */}
                {scannerActive && (
                  <div className="absolute inset-0 pointer-events-none flex items-center justify-center p-7 sm:p-9">
                    <div
                      className={`relative w-full max-w-[230px] aspect-square transition-transform duration-200 ${
                        lastFeedback?.outcome.kind === 'checked-in' ? 'scale-[1.03]' : ''
                      }`}
                    >
                      <span
                        className={`absolute top-0 left-0 w-7 h-7 border-t-[3px] border-l-[3px] rounded-tl-xl transition-colors duration-200 ${
                          lastFeedback?.outcome.kind === 'checked-in'
                            ? 'border-emerald-400'
                            : lastFeedback?.outcome.kind === 'already-present'
                              ? 'border-amber-400'
                              : lastFeedback?.outcome.kind === 'invalid' ||
                                  lastFeedback?.outcome.kind === 'wrong-form'
                                ? 'border-rose-400'
                                : 'border-sky-300'
                        }`}
                      />
                      <span
                        className={`absolute top-0 right-0 w-7 h-7 border-t-[3px] border-r-[3px] rounded-tr-xl transition-colors duration-200 ${
                          lastFeedback?.outcome.kind === 'checked-in'
                            ? 'border-emerald-400'
                            : lastFeedback?.outcome.kind === 'already-present'
                              ? 'border-amber-400'
                              : lastFeedback?.outcome.kind === 'invalid' ||
                                  lastFeedback?.outcome.kind === 'wrong-form'
                                ? 'border-rose-400'
                                : 'border-sky-300'
                        }`}
                      />
                      <span
                        className={`absolute bottom-0 left-0 w-7 h-7 border-b-[3px] border-l-[3px] rounded-bl-xl transition-colors duration-200 ${
                          lastFeedback?.outcome.kind === 'checked-in'
                            ? 'border-emerald-400'
                            : lastFeedback?.outcome.kind === 'already-present'
                              ? 'border-amber-400'
                              : lastFeedback?.outcome.kind === 'invalid' ||
                                  lastFeedback?.outcome.kind === 'wrong-form'
                                ? 'border-rose-400'
                                : 'border-sky-300'
                        }`}
                      />
                      <span
                        className={`absolute bottom-0 right-0 w-7 h-7 border-b-[3px] border-r-[3px] rounded-br-xl transition-colors duration-200 ${
                          lastFeedback?.outcome.kind === 'checked-in'
                            ? 'border-emerald-400'
                            : lastFeedback?.outcome.kind === 'already-present'
                              ? 'border-amber-400'
                              : lastFeedback?.outcome.kind === 'invalid' ||
                                  lastFeedback?.outcome.kind === 'wrong-form'
                                ? 'border-rose-400'
                                : 'border-sky-300'
                        }`}
                      />

                      <div className="attendance-scan-laser-track overflow-hidden rounded-lg">
                        <div className="attendance-scan-laser-bar">
                          <div className="h-[2.5px] w-full bg-gradient-to-r from-transparent via-emerald-400 to-transparent shadow-[0_0_12px_rgba(52,211,153,0.95)]" />
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Light System-Matched Standby Overlay when Camera is Off */}
                {!scannerActive && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-6 bg-gradient-to-b from-[#F5F9FF] via-[#EEF4FD] to-[#E5EFFC]">
                    <div className="w-14 h-14 rounded-2xl bg-white border border-[var(--brand-border)] shadow-xs flex items-center justify-center text-[var(--brand-primary)] mb-3.5">
                      <Camera className="w-7 h-7" />
                    </div>
                    <p className="font-display text-[15px] font-bold text-slate-900">
                      {cameraStarting ? 'Starting camera…' : 'Scanner Ready for Door Check-In'}
                    </p>
                    <p className="mt-1.5 text-xs text-slate-600 max-w-[260px] leading-relaxed">
                      Tap Start QR Scanner to continuously mark participants Present as they present their verification badge.
                    </p>
                  </div>
                )}

                {/* Instant Animated Check-In Feedback Overlay */}
                {lastFeedback && (
                  <div
                    key={lastFeedback.id}
                    role="status"
                    aria-live="polite"
                    data-testid="attendance-scan-feedback"
                    className={`animate-attendance-pop absolute inset-x-3 bottom-3 rounded-xl px-3.5 py-2.5 shadow-lg border backdrop-blur-md flex items-start gap-2.5 ${
                      lastFeedback.outcome.kind === 'checked-in'
                        ? 'bg-emerald-600/95 border-emerald-400/70 text-white'
                        : lastFeedback.outcome.kind === 'already-present'
                          ? 'bg-amber-500/95 border-amber-300/70 text-slate-950'
                          : 'bg-rose-600/95 border-rose-400/70 text-white'
                    }`}
                  >
                    {lastFeedback.outcome.kind === 'checked-in' ? (
                      <CheckCircle2 className="w-5 h-5 shrink-0 mt-0.5" />
                    ) : lastFeedback.outcome.kind === 'already-present' ? (
                      <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-5 h-5 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold leading-snug truncate">
                        {lastFeedback.outcome.kind === 'checked-in'
                          ? `Checked In · ${lastFeedback.outcome.participantName}`
                          : lastFeedback.outcome.kind === 'already-present'
                            ? `Already Present · ${lastFeedback.outcome.participantName}`
                            : lastFeedback.outcome.kind === 'wrong-form'
                              ? 'Wrong Event Badge'
                              : 'Invalid Verification Badge'}
                      </p>
                      <p
                        className={`text-[11px] leading-snug truncate ${
                          lastFeedback.outcome.kind === 'already-present'
                            ? 'text-slate-900/90'
                            : 'text-white/90'
                        }`}
                      >
                        {lastFeedback.outcome.kind === 'checked-in'
                          ? `${lastFeedback.outcome.regNo || lastFeedback.outcome.verificationCode || 'Verified Badge'} · Ready for next scan`
                          : lastFeedback.outcome.message}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* Camera Error Notice */}
              {cameraError && (
                <div
                  role="alert"
                  className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>{cameraError}</span>
                </div>
              )}

              {/* Primary Start/Stop Scanner + Upload QR Image Buttons */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleToggleScanner}
                  disabled={!activeForm}
                  data-testid="toggle-qr-scanner-btn"
                  className={`flex-1 min-h-[46px] px-4 py-2.5 rounded-xl font-semibold text-sm inline-flex items-center justify-center gap-2 transition-all active:scale-[0.98] disabled:opacity-50 ${
                    scannerActive
                      ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-xs'
                      : 'bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white shadow-xs'
                  }`}
                >
                  {scannerActive ? (
                    <>
                      <CameraOff className="w-4 h-4 shrink-0" />
                      <span>Stop QR Scanner</span>
                    </>
                  ) : (
                    <>
                      <Camera className="w-4 h-4 shrink-0" />
                      <span>{cameraStarting ? 'Starting Camera…' : 'Start QR Scanner'}</span>
                    </>
                  )}
                </button>

                <input
                  ref={uploadInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleQrImageUpload}
                  className="hidden"
                  aria-label="Upload QR badge image"
                />
                <button
                  type="button"
                  onClick={() => uploadInputRef.current?.click()}
                  disabled={!activeForm}
                  aria-label="Scan QR from image file"
                  title="Scan a QR badge screenshot or photo"
                  className="min-h-[46px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all disabled:opacity-50 shrink-0"
                >
                  <ImageUp className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
                  <span className="sm:hidden">Image</span>
                  <span className="hidden sm:inline">Upload QR</span>
                </button>
              </div>

              {/* Quick Badge Code / USB Scanner Input */}
              <form
                onSubmit={handleQuickBadgeSubmit}
                className="pt-2 border-t border-slate-100 space-y-1.5"
              >
                <label
                  htmlFor="quick-badge-code-input"
                  className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide flex items-center gap-1.5"
                >
                  <Keyboard className="w-3.5 h-3.5" />
                  <span>Quick Badge Code / USB Scanner Check-In</span>
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="quick-badge-code-input"
                    type="text"
                    value={manualCodeInput}
                    onChange={(e) => setManualCodeInput(e.target.value)}
                    placeholder="Paste verification code, URL, or Reg No..."
                    disabled={!activeForm}
                    className="flex-1 min-w-0 min-h-[44px] px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[var(--brand-primary)] transition-colors"
                  />
                  <button
                    type="submit"
                    disabled={!activeForm || !manualCodeInput.trim()}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-all active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
                  >
                    Check In
                  </button>
                </div>
              </form>
            </div>
          </div>

          {/* Recent Scan Live Feed */}
          <div className="rounded-2xl bg-white border border-slate-200/90 shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[var(--brand-primary)]" />
                <h3 className="font-display text-sm font-bold text-slate-900">Recent Scans</h3>
                {recentScans.length > 0 && (
                  <span className="text-xs font-mono-tabular text-slate-500">
                    ({recentScans.length})
                  </span>
                )}
              </div>
              {recentScans.length > 0 && (
                <button
                  type="button"
                  onClick={() => setRecentScans([])}
                  className="text-xs font-medium text-slate-500 hover:text-slate-800 transition-colors"
                >
                  Clear
                </button>
              )}
            </div>

            {recentScans.length === 0 ? (
              <div className="px-4 py-5 text-center text-xs text-slate-500">
                Scanned badges will appear here in real time with check-in timestamps.
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 max-h-60 overflow-y-auto" data-testid="recent-scans-feed">
                {recentScans.map((entry) => (
                  <li
                    key={entry.id}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs animate-attendance-pop"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {entry.kind === 'checked-in' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : entry.kind === 'already-present' ? (
                        <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-500 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-900 truncate">{entry.title}</p>
                        <p className="text-[11px] text-slate-500 truncate">{entry.subtitle}</p>
                      </div>
                    </div>
                    <span className="font-mono-tabular text-[11px] text-slate-400 shrink-0">
                      {entry.timeLabel}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* RIGHT COLUMN: Searchable, Filterable & Sortable Participant Attendance Roster */}
        <section
          aria-label="Participant attendance list"
          className={`lg:col-span-7 rounded-2xl bg-white border border-slate-200/90 shadow-xs overflow-hidden ${
            mobileSection === 'roster' ? 'block' : 'hidden lg:block'
          }`}
        >
          {/* Roster Toolbar */}
          <div className="p-4 border-b border-slate-100 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">
                  Participant Roster
                </h2>
                <p className="text-xs text-slate-500">
                  Showing{' '}
                  <span className="font-mono-tabular font-semibold text-slate-700">
                    {filteredRecords.length}
                  </span>{' '}
                  of{' '}
                  <span className="font-mono-tabular font-semibold text-slate-700">
                    {formRecords.length}
                  </span>{' '}
                  registered participants
                </p>
              </div>

              {!restrictedMode && formRecords.length > 0 && (
                <div className="grid grid-cols-[1fr_auto] sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
                  {!confirmResetOpen ? (
                    <>
                      <button
                        type="button"
                        onClick={handleMarkAllPresent}
                        disabled={
                          selectedDeptMetric
                            ? selectedDeptMetric.absent === 0
                            : stats.absent === 0
                        }
                        className="min-h-[42px] sm:min-h-[36px] px-3.5 py-1.5 rounded-xl sm:rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <Check className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {selectedDeptMetric
                            ? `Mark ${selectedDeptMetric.shortCode} Present`
                            : 'Mark All Present'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmResetOpen(true)}
                        disabled={stats.present === 0}
                        className="min-h-[42px] sm:min-h-[36px] px-3.5 py-1.5 rounded-xl sm:rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                        <span>Reset</span>
                      </button>
                    </>
                  ) : (
                    <div className="col-span-2 flex items-center justify-between gap-2 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
                      <span className="text-xs font-semibold text-rose-800">Reset all?</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleResetAllAttendance}
                          className="min-h-[34px] px-3 py-1 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmResetOpen(false)}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-700 hover:text-slate-900 text-xs font-medium"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Search Input + Sort Control */}
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  aria-label="Search participants"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={
                    restrictedMode
                      ? 'Search student name, reg no, semester, or department...'
                      : 'Search name, reg no, phone, email, or code...'
                  }
                  className="w-full min-h-[42px] pl-9 pr-8 py-2 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[var(--brand-primary)] transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear participant search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="relative shrink-0">
                <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  aria-label="Sort participant list"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as RosterSortMode)}
                  className="w-full sm:w-auto min-h-[42px] pl-8 pr-7 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-700 focus:bg-white focus:border-[var(--brand-primary)] transition-colors"
                >
                  <option value="default">Sort: Default</option>
                  <option value="name">Sort: Name (A–Z)</option>
                  <option value="absent-first">Sort: Absent First</option>
                  <option value="present-first">Sort: Present First</option>
                </select>
              </div>
            </div>

            {/* Segmented Filter Tabs */}
            <div
              role="group"
              aria-label="Filter participants by attendance status"
              className="grid grid-cols-3 sm:inline-flex rounded-xl bg-slate-100 p-1 gap-1 w-full sm:w-auto"
            >
              {(
                [
                  { id: 'all', label: 'All', count: stats.total },
                  { id: 'present', label: 'Present', count: stats.present },
                  { id: 'absent', label: 'Absent', count: stats.absent },
                ] as const
              ).map((opt) => {
                const active = attendanceFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setAttendanceFilter(opt.id)}
                    className={`min-h-[40px] sm:min-h-[34px] px-2.5 sm:px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
                      active
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}{' '}
                    <span className="font-mono-tabular text-[11px] opacity-75">
                      ({opt.count})
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Per-Column Filter & Sort Header Bar (every column filterable & sortable) */}
            {formRecords.length > 0 && (
              <div className="pt-2 border-t border-slate-100 space-y-2">
                <div
                  data-testid="attendance-column-filters-bar"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {attendanceFilterColumns.map((col, idx) => (
                    <div
                      key={col.id}
                      className="px-2 py-1 rounded-lg bg-slate-50 border border-slate-200/80"
                    >
                      <ColumnFilterHeader
                        columnId={col.id}
                        label={col.label}
                        kind={col.kind}
                        uniqueValues={attendanceUniqueValuesMap.get(col.id) || []}
                        rule={columnFilters[col.id]}
                        sort={columnSort}
                        onChangeRule={handleChangeAttendanceColumnFilter}
                        onChangeSort={setColumnSort}
                        align={idx >= attendanceFilterColumns.length - 2 ? 'right' : 'left'}
                      />
                    </div>
                  ))}
                  {(activeColumnFilterCount > 0 || columnSort) && (
                    <button
                      type="button"
                      data-testid="attendance-clear-column-filters-btn"
                      onClick={() => {
                        setColumnFilters({});
                        setColumnSort(null);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-semibold hover:bg-rose-100 transition-colors"
                    >
                      Clear Column Filters ({activeColumnFilterCount})
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Empty States */}
          {!activeForm ? (
            <div className="px-6 py-12 text-center space-y-2">
              <FileSpreadsheet className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">No forms in workspace yet</p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Link a Google Form or create an event form in the Forms tab to start tracking attendance.
              </p>
            </div>
          ) : formRecords.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-2">
              <Users className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-800">No participants registered yet</p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Responses synced from {activeForm.title} will appear here automatically ready for check-in.
              </p>
            </div>
          ) : filteredRecords.length === 0 ? (
            <div className="px-6 py-10 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-800">No matching participants</p>
              <p className="text-xs text-slate-500">
                Try clearing your search term or switching the attendance filter.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setAttendanceFilter('all');
                  setSelectedDepartmentKey(null);
                }}
                className="min-h-[38px] px-4 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Clear filters
              </button>
            </div>
          ) : (() => {
            const renderAttendanceRow = (rec: FormRecord, index: number) => {
              const att = getRecordSessionAttendance(rec, effectiveSessionId);
              const isPresent = att.status === 'Present';
              const eligibility = multiConfig.enabled
                ? evaluateParticipantEligibility(rec, activeForm)
                : null;
              const isQueuedOffline = offlineQueue.some(
                (q) => q.recordId === rec.id && (q.sessionId || null) === (effectiveSessionId || null)
              );
              const minimal = projectMinimalAttendanceStudent(
                rec,
                activeForm,
                settings.departmentName,
                settings.refPrefix
              );
              const deptInfo = departmentSummary.recordDepartmentMap[rec.id];
              const name = restrictedMode ? minimal.name : extractParticipantName(rec, activeForm);
              const regNo = restrictedMode
                ? minimal.regNo
                : extractParticipantRegNo(rec, activeForm);
              const email = restrictedMode ? '' : extractRecordEmail(rec);
              const phone = restrictedMode ? '' : extractRecordPhone(rec, activeForm);
              const code = getRecordVerificationCode(rec, settings.refPrefix);
              const isHighlighted = recentlyUpdatedRecordId === rec.id;

              return (
                <li
                  key={rec.id}
                  data-testid={`attendance-row-${rec.id}`}
                  className={`px-3.5 sm:px-4 py-3.5 transition-colors duration-300 ${
                    isHighlighted
                      ? 'bg-emerald-50/95'
                      : isPresent
                        ? 'bg-emerald-50/25 hover:bg-emerald-50/50'
                        : 'bg-white hover:bg-slate-50/80'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <span className="mt-0.5 w-6 h-6 rounded-lg bg-slate-100 text-slate-500 font-mono-tabular text-[11px] font-bold flex items-center justify-center shrink-0">
                        {index + 1}
                      </span>

                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <p className="text-sm font-semibold text-slate-900 break-words leading-snug">
                            {name}
                          </p>
                          <span className="text-xs font-mono-tabular text-slate-500 shrink-0">
                            {regNo || code}
                          </span>
                          {deptInfo && !groupByDepartment && (
                            <span
                              data-testid={`attendance-row-dept-${rec.id}`}
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 shrink-0"
                            >
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="font-mono-tabular text-[var(--brand-primary)]">
                                {deptInfo.shortCode}
                              </span>
                              <span className="text-slate-600 font-medium">{deptInfo.name}</span>
                            </span>
                          )}
                          {eligibility && (
                            <span
                              data-testid={`attendance-row-eligibility-${rec.id}`}
                              className={`text-[11px] font-mono-tabular font-semibold shrink-0 ${
                                eligibility.eligible ? 'text-emerald-700' : 'text-amber-700'
                              }`}
                            >
                              · {eligibility.attendedCount}/{eligibility.totalSessions} ({eligibility.attendancePct}%)
                              {eligibility.eligible ? ' Eligible' : ''}
                            </span>
                          )}
                          {isQueuedOffline && (
                            <span className="text-[11px] font-semibold text-amber-700 shrink-0">
                              · Queued Offline
                            </span>
                          )}
                        </div>

                        {restrictedMode ? (
                          <div
                            data-testid="restricted-student-meta"
                            className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-600"
                          >
                            <span className="inline-flex items-center gap-1">
                              <span className="text-slate-400">Semester:</span>
                              <strong className="font-semibold text-slate-800">{minimal.semester}</strong>
                            </span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="inline-flex items-center gap-1">
                              <span className="text-slate-400">Dept:</span>
                              <strong className="font-semibold text-slate-800">
                                {deptInfo?.name || minimal.department}
                              </strong>
                            </span>
                            {isPresent && (
                              <span className="text-[11px] font-mono-tabular font-semibold text-emerald-700 shrink-0">
                                · {att.method === 'qr' ? 'QR Scanned' : 'Manual'}
                                {att.checkedInAt ? ` · ${formatTimeShort(att.checkedInAt)}` : ''}
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                            {phone && (
                              <span className="max-w-full sm:max-w-[180px] inline-flex">
                                <ParticipantFieldValue
                                  field={{ id: 'whatsapp', label: 'WhatsApp', type: 'phone' }}
                                  value={phone}
                                />
                              </span>
                            )}
                            {email && (
                              <span className="max-w-full sm:max-w-[235px] inline-flex">
                                <ParticipantFieldValue
                                  field={{ id: 'email', label: 'Email', type: 'email' }}
                                  value={email}
                                />
                              </span>
                            )}
                            {isPresent && (
                              <span className="text-[11px] font-mono-tabular font-semibold text-emerald-700 shrink-0">
                                {att.method === 'qr' ? 'QR Scanned' : 'Manual'}
                                {att.checkedInAt ? ` · ${formatTimeShort(att.checkedInAt)}` : ''}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleToggleManualAttendance(rec)}
                      aria-label={
                        isPresent ? `Mark ${name} Absent` : `Mark ${name} Present`
                      }
                      aria-pressed={isPresent}
                      className={`w-full sm:w-auto min-h-[44px] sm:min-h-[40px] sm:min-w-[124px] px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 transition-all duration-200 active:scale-[0.98] ${
                        isPresent
                          ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-2xs'
                          : 'bg-white border border-slate-300 text-slate-700 hover:border-emerald-500 hover:text-emerald-700 hover:bg-emerald-50/60'
                      }`}
                    >
                      {isPresent ? (
                        <>
                          <Check className="w-3.5 h-3.5 shrink-0" />
                          <span>Present</span>
                        </>
                      ) : (
                        <>
                          <UserCheck className="w-3.5 h-3.5 shrink-0" />
                          <span>Mark Present</span>
                        </>
                      )}
                    </button>
                  </div>
                </li>
              );
            };

            if (groupByDepartment && groupedFilteredRecords.length > 0) {
              return (
                <div
                  data-testid="attendance-grouped-by-dept"
                  className="divide-y divide-slate-200"
                >
                  {groupedFilteredRecords.map((group) => (
                    <div key={group.department.key}>
                      <div
                        data-testid={`attendance-dept-section-${group.department.shortCode.toLowerCase()}`}
                        className="px-3.5 sm:px-4 py-2.5 bg-slate-50/95 border-b border-slate-200/80 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-7 h-7 rounded-md border font-mono-tabular text-[10px] font-extrabold flex items-center justify-center shrink-0 ${group.department.colorTokens.codeBgClass}`}
                          >
                            {group.department.shortCode}
                          </span>
                          <h3 className="text-xs sm:text-[13px] font-bold text-slate-900 truncate">
                            {group.department.name}
                          </h3>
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
                            {group.department.attendanceRate}%
                          </span>
                        </div>
                      </div>
                      <ul className="divide-y divide-slate-100">
                        {group.records.map((rec, idx) => renderAttendanceRow(rec, idx))}
                      </ul>
                    </div>
                  ))}
                </div>
              );
            }

            return (
              <ul className="divide-y divide-slate-100" data-testid="attendance-participant-list">
                {filteredRecords.map((rec, index) => renderAttendanceRow(rec, index))}
              </ul>
            );
          })()}
        </section>
      </div>
    </div>
  );
};
