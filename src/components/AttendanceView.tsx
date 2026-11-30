import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  Check,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  ImageUp,
  Keyboard,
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
import type { DeptForm, DeptSettings, FormRecord } from '../types';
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
import { ParticipantFieldValue } from './ParticipantFieldValue';

interface AttendanceViewProps {
  forms: DeptForm[];
  records: FormRecord[];
  selectedFormId: string;
  settings: DeptSettings;
  isSyncingCloud?: boolean;
  onSyncCloud?: () => void;
  onSelectForm: (formId: string) => void;
  onUpdateRecord: (updated: FormRecord) => void;
  onBulkUpdateRecords: (updatedRecords: FormRecord[]) => void;
  onToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

interface RecentScanEntry {
  id: string;
  kind: 'checked-in' | 'already-present' | 'wrong-form' | 'invalid';
  title: string;
  subtitle: string;
  timeLabel: string;
}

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
  isSyncingCloud = false,
  onSyncCloud,
  onSelectForm,
  onUpdateRecord,
  onBulkUpdateRecords,
  onToast,
}) => {
  const orderedForms = useMemo(() => sortFormsForAttendance(forms), [forms]);

  const activeForm = useMemo(() => {
    const exact = orderedForms.find((f) => f.id === selectedFormId);
    return exact || orderedForms[0] || null;
  }, [orderedForms, selectedFormId]);

  const activeFormId = activeForm?.id || '';

  const formRecords = useMemo(
    () => (activeFormId ? records.filter((r) => r.formId === activeFormId) : []),
    [records, activeFormId]
  );

  const stats = useMemo(() => computeAttendanceStats(formRecords), [formRecords]);

  // Search & filter state for manual attendance roster
  const [searchQuery, setSearchQuery] = useState('');
  const [attendanceFilter, setAttendanceFilter] = useState<AttendanceFilter>('all');
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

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
    records,
    refPrefix: settings.refPrefix,
    soundMuted,
    onUpdateRecord,
  });
  latestRef.current = {
    activeFormId,
    forms,
    records,
    refPrefix: settings.refPrefix,
    soundMuted,
    onUpdateRecord,
  };

  // Clear reset confirmation and cooldown map when switching forms
  useEffect(() => {
    setConfirmResetOpen(false);
    scanCooldownMapRef.current.clear();
  }, [activeFormId]);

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

      if (outcome.kind === 'checked-in' && outcome.updatedRecord) {
        persistRecord(outcome.updatedRecord);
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

      // Stop any previous stream before switching cameras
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

          // Throttle QR decoding to ~7 fps so mobile devices remain fast and cool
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
    const current = getRecordAttendance(record);
    const nextStatus = current.status === 'Present' ? 'Absent' : 'Present';
    const updated = applyRecordAttendance(record, nextStatus, 'manual');
    onUpdateRecord(updated);
    if (nextStatus === 'Present') {
      playAttendanceSound('success', soundMuted);
      setRecentlyUpdatedRecordId(record.id);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => {
        setRecentlyUpdatedRecordId(null);
      }, 1800);
    }
  };

  const handleMarkAllPresent = () => {
    if (!activeForm || formRecords.length === 0) return;
    unlockAttendanceAudio();
    const nowIso = new Date().toISOString();
    const toUpdate = formRecords
      .filter((r) => getRecordAttendance(r).status !== 'Present')
      .map((r) => applyRecordAttendance(r, 'Present', 'manual', nowIso));

    if (toUpdate.length === 0) {
      onToast('All participants in this form are already marked Present.', 'info');
      return;
    }
    onBulkUpdateRecords(toUpdate);
    playAttendanceSound('success', soundMuted);
    onToast(`Marked ${toUpdate.length} participant(s) Present.`, 'success');
  };

  const handleResetAllAttendance = () => {
    if (!activeForm || formRecords.length === 0) return;
    const toReset = formRecords
      .filter((r) => getRecordAttendance(r).status === 'Present')
      .map((r) => applyRecordAttendance(r, 'Absent', 'manual'));

    setConfirmResetOpen(false);
    if (toReset.length === 0) {
      onToast('Attendance is already cleared for this form.', 'info');
      return;
    }
    onBulkUpdateRecords(toReset);
    onToast(`Reset attendance for ${toReset.length} participant(s).`, 'info');
  };

  const handleExportCsv = async () => {
    if (!activeForm) return;
    const csv = buildAttendanceCsv(activeForm, formRecords, settings.refPrefix);
    const slug = activeForm.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40);
    const fileName = `${slug || 'event'}_attendance_${new Date().toISOString().slice(0, 10)}.csv`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    await saveOrShareBlob(blob, fileName);
    onToast(`Exported attendance sheet (${formRecords.length} rows).`, 'success');
  };

  const filteredRecords = useMemo(() => {
    const list = filterAttendanceRecords(formRecords, activeForm, {
      search: searchQuery,
      filter: attendanceFilter,
      refPrefix: settings.refPrefix,
    });
    // Sort most recently checked-in Present rows first when filtering by Present, otherwise preserve newest registration order
    if (attendanceFilter === 'present') {
      return [...list].sort((a, b) => {
        const atA = getRecordAttendance(a).checkedInAt || '';
        const atB = getRecordAttendance(b).checkedInAt || '';
        return atB.localeCompare(atA);
      });
    }
    return list;
  }, [formRecords, activeForm, searchQuery, attendanceFilter, settings.refPrefix]);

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

  return (
    <div className="space-y-5" data-testid="attendance-page">
      {/* Top Banner + Form Selector */}
      <section className="bg-luminous-banner rounded-2xl border border-[var(--brand-border)]/80 p-4 sm:p-6 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.08em] text-[var(--brand-primary)]">
              <UserCheck className="w-4 h-4 shrink-0" />
              <span>Attendance Check-In Desk</span>
              {activeFormIsGoogle && (
                <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold normal-case tracking-normal ml-1">
                  · Google Form Linked
                </span>
              )}
            </div>
            <h1 className="font-display text-2xl sm:text-[26px] font-bold tracking-tight text-slate-900 leading-tight">
              Live Event Attendance
            </h1>
            <p className="text-sm text-slate-600 max-w-2xl">
              Select a form to run hands-free continuous QR badge scanning with instant audio confirmation or toggle participants manually.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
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
              className={`min-h-[40px] px-3.5 py-2 rounded-xl border text-xs font-semibold inline-flex items-center gap-2 transition-all active:scale-[0.98] ${
                soundMuted
                  ? 'bg-white/85 border-slate-300 text-slate-600 hover:bg-white'
                  : 'bg-white border-[var(--brand-border)] text-[var(--brand-text-on-soft)] hover:bg-[var(--brand-soft-bg)]'
              }`}
            >
              {soundMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              <span>{soundMuted ? 'Sound Muted' : 'Sound On'}</span>
            </button>

            {onSyncCloud && (
              <button
                type="button"
                onClick={onSyncCloud}
                disabled={isSyncingCloud}
                aria-label="Sync attendance with live cloud database"
                className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white border border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50 text-xs font-semibold inline-flex items-center gap-2 transition-all active:scale-[0.98] disabled:opacity-60"
              >
                <RefreshCw className={`w-4 h-4 ${isSyncingCloud ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">{isSyncingCloud ? 'Syncing…' : 'Sync'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleExportCsv()}
              disabled={!activeForm || formRecords.length === 0}
              aria-label="Export attendance CSV"
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-2 shadow-xs transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-4 h-4" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {/* Form Selector Row */}
        <div className="mt-4 pt-4 border-t border-slate-200/75 flex flex-col sm:flex-row sm:items-center gap-3">
          <label
            htmlFor="attendance-form-selector"
            className="text-xs font-semibold text-slate-700 shrink-0 flex items-center gap-1.5"
          >
            <FileSpreadsheet className="w-4 h-4 text-[var(--brand-primary)]" />
            <span>Active Google Form / Event:</span>
          </label>

          {orderedForms.length > 0 ? (
            <div className="flex-1 min-w-0 max-w-xl">
              <select
                id="attendance-form-selector"
                aria-label="Select form for attendance"
                value={activeFormId}
                onChange={(e) => onSelectForm(e.target.value)}
                className="w-full min-h-[42px] px-3.5 py-2 rounded-xl bg-white border border-slate-300 text-sm font-medium text-slate-900 shadow-2xs focus:border-[var(--brand-primary)] transition-colors"
              >
                {orderedForms.map((form) => {
                  const counts = countByFormId.get(form.id) || { total: 0, present: 0 };
                  const googleTag = isLinkedGoogleForm(form) ? ' [Google Form]' : '';
                  return (
                    <option key={form.id} value={form.id}>
                      {form.title}
                      {googleTag} — {counts.present}/{counts.total} Present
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
            <span className="text-xs text-slate-600 truncate sm:ml-auto">
              Venue: <strong className="font-semibold text-slate-800">{activeForm.venue}</strong>
            </span>
          )}
        </div>
      </section>

      {/* Summary Stat Cards + Live Attendance Progress Bar */}
      <section aria-label="Live attendance summary" className="space-y-3">
        <div className="grid grid-cols-3 gap-2.5 sm:gap-4">
          <div
            data-testid="attendance-stat-total"
            className="rounded-2xl bg-white border border-slate-200/90 p-3.5 sm:p-4 shadow-2xs transition-colors"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wide">
                Total
              </span>
              <Users className="w-4 h-4 text-[var(--brand-primary)] shrink-0" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-display font-mono-tabular text-2xl sm:text-3xl font-bold text-slate-900">
                {stats.total}
              </span>
              <span className="hidden sm:inline text-xs text-slate-500">Registered</span>
            </div>
          </div>

          <div
            data-testid="attendance-stat-present"
            className="rounded-2xl bg-white border border-emerald-200/90 p-3.5 sm:p-4 shadow-2xs transition-colors"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] sm:text-xs font-semibold text-emerald-700 uppercase tracking-wide">
                Present
              </span>
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-display font-mono-tabular text-2xl sm:text-3xl font-bold text-emerald-700">
                {stats.present}
              </span>
              <span className="text-xs font-mono-tabular font-semibold text-emerald-600">
                {stats.rate}%
              </span>
            </div>
          </div>

          <div
            data-testid="attendance-stat-absent"
            className="rounded-2xl bg-white border border-slate-200/90 p-3.5 sm:p-4 shadow-2xs transition-colors"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wide">
                Absent
              </span>
              <UserMinus className="w-4 h-4 text-amber-600 shrink-0" />
            </div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="font-display font-mono-tabular text-2xl sm:text-3xl font-bold text-slate-900">
                {stats.absent}
              </span>
              <span className="hidden sm:inline text-xs text-slate-500">Remaining</span>
            </div>
          </div>
        </div>

        {/* Live Check-In Progress Track */}
        <div className="rounded-xl bg-white border border-slate-200/90 px-4 py-2.5 flex items-center gap-3 shadow-2xs">
          <span className="text-xs font-semibold text-slate-600 shrink-0">Check-In Rate</span>
          <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all duration-500 ease-out"
              style={{ width: `${stats.rate}%` }}
            />
          </div>
          <span className="text-xs font-mono-tabular font-bold text-slate-800 shrink-0">
            {stats.present} / {stats.total} ({stats.rate}%)
          </span>
        </div>
      </section>

      {/* Responsive Split Workspace: Camera Scanner FIRST on mobile, Sticky Left on desktop */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN (Top on Mobile): Continuous Hands-Free QR Scanner + Recent Scans Feed */}
        <section
          aria-label="Continuous QR code scanner"
          className="lg:col-span-5 lg:sticky lg:top-24 space-y-4"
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
              <div className="relative aspect-[4/3] w-full rounded-2xl bg-slate-950 overflow-hidden border border-slate-800">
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
                      {/* Corner Brackets */}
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

                      {/* Animated Laser Line */}
                      <div className="attendance-scan-laser-track overflow-hidden rounded-lg">
                        <div className="attendance-scan-laser-bar">
                          <div className="h-[2.5px] w-full bg-gradient-to-r from-transparent via-emerald-400 to-transparent shadow-[0_0_12px_rgba(52,211,153,0.95)]" />
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Standby Overlay when Camera is Off */}
                {!scannerActive && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-6 bg-gradient-to-b from-slate-900 via-slate-900 to-slate-950">
                    <div className="w-14 h-14 rounded-2xl bg-white/10 border border-white/15 flex items-center justify-center text-white mb-3">
                      <Camera className="w-7 h-7" />
                    </div>
                    <p className="text-sm font-semibold text-white">
                      {cameraStarting ? 'Starting camera…' : 'Scanner Ready for Door Check-In'}
                    </p>
                    <p className="mt-1 text-xs text-slate-300 max-w-[260px]">
                      Click Start QR Scanner to continuously mark participants Present as they hold up their verification badge.
                    </p>
                  </div>
                )}

                {/* Instant Animated Check-In Feedback Overlay (Never stops scanner!) */}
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
                  className={`flex-1 min-h-[44px] px-4 py-2.5 rounded-xl font-semibold text-sm inline-flex items-center justify-center gap-2 transition-all active:scale-[0.98] disabled:opacity-50 ${
                    scannerActive
                      ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-xs'
                      : 'bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white shadow-xs'
                  }`}
                >
                  {scannerActive ? (
                    <>
                      <CameraOff className="w-4 h-4" />
                      <span>Stop QR Scanner</span>
                    </>
                  ) : (
                    <>
                      <Camera className="w-4 h-4" />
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
                  className="min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  <ImageUp className="w-4 h-4" />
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
                    className="flex-1 min-w-0 min-h-[40px] px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[var(--brand-primary)] transition-colors"
                  />
                  <button
                    type="submit"
                    disabled={!activeForm || !manualCodeInput.trim()}
                    className="min-h-[40px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-all active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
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

        {/* RIGHT COLUMN (Below Scanner on Mobile): Manual Attendance Participant Roster */}
        <section
          aria-label="Participant attendance list"
          className="lg:col-span-7 rounded-2xl bg-white border border-slate-200/90 shadow-xs overflow-hidden"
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

              {formRecords.length > 0 && (
                <div className="flex items-center gap-2">
                  {!confirmResetOpen ? (
                    <>
                      <button
                        type="button"
                        onClick={handleMarkAllPresent}
                        disabled={stats.absent === 0}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Mark All Present</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmResetOpen(true)}
                        disabled={stats.present === 0}
                        className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Reset</span>
                      </button>
                    </>
                  ) : (
                    <div className="flex items-center gap-1.5 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1">
                      <span className="text-xs font-medium text-rose-800">Reset all?</span>
                      <button
                        type="button"
                        onClick={handleResetAllAttendance}
                        className="px-2 py-1 rounded-md bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmResetOpen(false)}
                        className="px-2 py-1 rounded-md text-slate-600 hover:text-slate-900 text-xs font-medium"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Search Input + Segmented Filter Buttons */}
            <div className="flex flex-col sm:flex-row gap-2.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  aria-label="Search participants"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by name, reg no, email, phone, or code..."
                  className="w-full min-h-[40px] pl-9 pr-8 py-2 rounded-xl bg-slate-50 border border-slate-200 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-[var(--brand-primary)] transition-colors"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear participant search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-0.5"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div
                role="group"
                aria-label="Filter participants by attendance status"
                className="inline-flex rounded-xl bg-slate-100 p-1 shrink-0 self-start sm:self-auto"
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
                      className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-semibold transition-all ${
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
            </div>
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
                }}
                className="min-h-[38px] px-4 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Clear filters
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-slate-100" data-testid="attendance-participant-list">
              {filteredRecords.map((rec) => {
                const att = getRecordAttendance(rec);
                const isPresent = att.status === 'Present';
                const name = extractParticipantName(rec, activeForm);
                const regNo = extractParticipantRegNo(rec, activeForm);
                const email = extractRecordEmail(rec);
                const phone = extractRecordPhone(rec, activeForm);
                const code = getRecordVerificationCode(rec, settings.refPrefix);
                const isHighlighted = recentlyUpdatedRecordId === rec.id;

                return (
                  <li
                    key={rec.id}
                    data-testid={`attendance-row-${rec.id}`}
                    className={`px-4 py-3.5 transition-colors duration-300 ${
                      isHighlighted
                        ? 'bg-emerald-50/90'
                        : isPresent
                          ? 'bg-emerald-50/30 hover:bg-emerald-50/55'
                          : 'bg-white hover:bg-slate-50/80'
                    }`}
                  >
                    <div className="flex items-start sm:items-center justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <span
                          aria-hidden="true"
                          className={`mt-1.5 w-2.5 h-2.5 rounded-full shrink-0 transition-colors ${
                            isPresent ? 'bg-emerald-500' : 'bg-slate-300'
                          }`}
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <p className="text-sm font-semibold text-slate-900 truncate max-w-full">
                              {name}
                            </p>
                            <span className="text-xs font-mono-tabular text-slate-500 shrink-0">
                              {regNo || code}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                            {phone && (
                              <span className="max-w-full sm:max-w-[175px] inline-flex">
                                <ParticipantFieldValue
                                  field={{ id: 'whatsapp', label: 'WhatsApp', type: 'phone' }}
                                  value={phone}
                                />
                              </span>
                            )}
                            {email && (
                              <span className="max-w-full sm:max-w-[230px] inline-flex">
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
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleToggleManualAttendance(rec)}
                        aria-label={
                          isPresent ? `Mark ${name} Absent` : `Mark ${name} Present`
                        }
                        aria-pressed={isPresent}
                        className={`min-h-[40px] min-w-[108px] sm:min-w-[122px] px-3 sm:px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 transition-all duration-200 active:scale-[0.97] ${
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
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
};
