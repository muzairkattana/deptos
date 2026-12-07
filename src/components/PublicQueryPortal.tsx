import React, { useEffect, useState } from 'react';
import { CheckCircle2, Mail, MessageSquare, Phone, Send, ArrowLeft, Loader2, WifiOff } from 'lucide-react';
import { fetchPublicFormFromFirestore } from '../services/firestoreSync';
import { submitPublicStudentQuery } from '../services/formEmailSync';
import { sendBrevoSingleEmail } from '../services/brevoClient';
import { OrgDB } from '../services/orgDb';
import {
  buildBrandedEmailHtml,
  DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH,
  isValidEmailAddress,
} from '../utils/brevoEmailEngine';
import { appendFormReferenceToSubject } from '../utils/formEmailInbox';
import {
  cachePublicFormSnapshot,
  readCachedPublicFormSnapshot,
} from '../utils/offlineSyncEngine';
import { DEFAULT_SETTINGS } from '../data/seedData';
import type { DeptForm, DeptSettings } from '../types';
import { SystemLoadingScreen } from './SystemLoadingScreen';
import { StudioCreditBadge } from './StudioCreditBadge';

interface PublicQueryPortalProps {
  formId: string;
  orgId?: string;
  initialName?: string;
  initialEmail?: string;
}

export const PublicQueryPortal: React.FC<PublicQueryPortalProps> = ({
  formId,
  orgId,
  initialName = '',
  initialEmail = '',
}) => {
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<DeptForm | null>(null);
  const [branding, setBranding] = useState<DeptSettings>(DEFAULT_SETTINGS);
  const [notFoundError, setNotFoundError] = useState('');

  const [studentName, setStudentName] = useState(initialName);
  const [studentEmail, setStudentEmail] = useState(initialEmail);
  const [studentPhone, setStudentPhone] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [submittedRef, setSubmittedRef] = useState<string | null>(null);
  const [submittedOffline, setSubmittedOffline] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        let resolvedForm: DeptForm | null = null;
        let resolvedBranding: Partial<DeptSettings> | undefined;

        try {
          const res = await fetchPublicFormFromFirestore(formId);
          if (res?.form) {
            resolvedForm = res.form;
            resolvedBranding = res.branding;
            cachePublicFormSnapshot(res.form, res.branding);
          }
        } catch {
          // Offline or Firestore unavailable — try local caches below
        }

        if (!resolvedForm) {
          const cached = readCachedPublicFormSnapshot(formId);
          if (cached?.form) {
            resolvedForm = cached.form;
            resolvedBranding = cached.branding;
          }
        }

        if (!resolvedForm) {
          try {
            const localMatch = await OrgDB.findPublicFormAcrossWorkspaces(formId, orgId);
            if (localMatch?.form) {
              resolvedForm = localMatch.form;
              resolvedBranding = localMatch.workspaceData.settings;
              cachePublicFormSnapshot(localMatch.form, localMatch.workspaceData.settings);
            }
          } catch {
            // IndexedDB unavailable
          }
        }

        if (cancelled) return;
        if (resolvedForm) {
          setForm(resolvedForm);
          setBranding({
            ...DEFAULT_SETTINGS,
            ...(resolvedBranding || {}),
            departmentId: orgId || resolvedForm.workspaceId || DEFAULT_SETTINGS.departmentId,
          });
          setSubject(`Query regarding ${resolvedForm.title}`);
        } else {
          setNotFoundError('This form link is no longer active or could not be found.');
        }
      } catch {
        if (!cancelled) {
          setNotFoundError('Unable to load form details right now. Please try again shortly.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [formId, orgId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    if (!form) return;
    if (!studentName.trim()) {
      setErrorMsg('Please enter your full name.');
      return;
    }
    if (!isValidEmailAddress(studentEmail.trim())) {
      setErrorMsg('Please enter a valid email address so the organizer can reply to you.');
      return;
    }
    if (!message.trim() || message.trim().length < 5) {
      setErrorMsg('Please enter your question or message.');
      return;
    }

    setSubmitting(true);
    try {
      let coordinatorEmail = '';
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        try {
          const stRes = await fetch('/api/brevo/status');
          if (stRes.ok) {
            const stData = (await stRes.json()) as {
              defaultSenderEmail?: string;
              suggestedReplyTo?: string;
            };
            coordinatorEmail = (stData.suggestedReplyTo || stData.defaultSenderEmail || '').trim();
          }
        } catch {
          // Non-blocking fallback
        }
      }
      const saveRes = await submitPublicStudentQuery({
        formId: form.id,
        formTitle: form.title,
        workspaceId: orgId || form.workspaceId,
        studentName: studentName.trim(),
        studentEmail: studentEmail.trim().toLowerCase(),
        studentPhone: studentPhone.trim() || undefined,
        coordinatorEmail: coordinatorEmail || '23mdbcs468@uetmardan.edu.pk',
        subject: subject.trim() || `Query regarding ${form.title}`,
        message: message.trim(),
      });

      if (!saveRes.ok) {
        setErrorMsg(saveRes.error);
        setSubmitting(false);
        return;
      }

      // Also notify the coordinator by email when online & a valid coordinator address is configured (non-blocking)
      if (!saveRes.queuedOffline && isValidEmailAddress(coordinatorEmail)) {
        const notifySubject = appendFormReferenceToSubject(
          `New Student Query: ${subject.trim() || form.title}`,
          form.id
        );
        const notifyHtml = buildBrandedEmailHtml({
          subject: notifySubject,
          bodyText: [
            `A student submitted a query for **${form.title}**.`,
            '',
            `Student: ${studentName.trim()}`,
            `Email: ${studentEmail.trim().toLowerCase()}`,
            ...(studentPhone.trim() ? [`Phone/WhatsApp: ${studentPhone.trim()}`] : []),
            '',
            'Message:',
            message.trim(),
            '',
            'You can reply directly to this email or answer inside your Portal Queries Inbox.',
          ].join('\n'),
          settings: branding,
          recipient: {
            id: saveRes.thread.id,
            sourceType: 'contact',
            email: coordinatorEmail,
            name: branding.departmentName,
            regNo: '',
            formId: form.id,
            formTitle: form.title,
            formCategory: form.category || 'General',
            certificateId: '',
            verificationCode: '',
            verificationUrl: '',
            formUrl: `${window.location.origin}/?form=${encodeURIComponent(form.id)}`,
          },
          includeSummaryCard: false,
          includeVerificationBox: false,
          categoryLabel: 'Student Query Alert',
          replyToEmail: studentEmail.trim().toLowerCase(),
          formReferenceId: form.id,
          origin: window.location.origin,
          forDelivery: true,
        });

        void sendBrevoSingleEmail({
          to: { email: coordinatorEmail, name: branding.departmentName },
          replyTo: { email: studentEmail.trim().toLowerCase(), name: studentName.trim() },
          subject: notifySubject,
          htmlContent: notifyHtml,
          textContent: message.trim(),
          formReferenceId: form.id,
          tags: ['student-query', form.id],
        });
      }

      setSubmittedOffline(Boolean(saveRes.queuedOffline));
      setSubmittedRef(saveRes.thread.id);
    } finally {
      setSubmitting(false);
    }
  };

  const logoSrc = branding.universityLogoDataUrl || DEFAULT_EMAIL_UNIVERSITY_LOGO_PATH;

  if (loading) {
    return <SystemLoadingScreen mode="query" settings={branding} />;
  }

  return (
    <div
      data-testid="public-query-portal"
      className="min-h-screen bg-slate-50 py-8 px-4 flex flex-col items-center justify-between gap-6"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-sm overflow-hidden">
        {/* Official Institutional Masthead */}
        <div className="bg-slate-900 px-6 py-5 text-white flex items-center gap-3.5 border-b-4 border-[var(--brand-primary,#1E3A8A)]">
          <img
            src={logoSrc}
            alt={branding.universityName}
            className="w-12 h-12 rounded-full object-contain bg-white p-1 shrink-0"
          />
          <div className="min-w-0">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-300 leading-snug">
              {branding.universityName}
            </div>
            <h1 className="text-[15px] sm:text-base font-bold text-white leading-snug mt-0.5">
              {branding.departmentName}
            </h1>
            <div className="text-xs text-slate-300 mt-0.5">Student Query &amp; Support Desk</div>
          </div>
        </div>

        <div className="p-6">
          {notFoundError || !form ? (
            <div className="py-8 text-center space-y-2">
              <p className="text-sm font-bold text-slate-900">Form Not Available</p>
              <p className="text-xs text-slate-500">{notFoundError}</p>
            </div>
          ) : submittedRef ? (
            <div data-testid="public-query-success" className="py-6 text-center space-y-3">
              <div className="w-12 h-12 rounded-full bg-emerald-50 text-emerald-600 mx-auto flex items-center justify-center">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <h2 className="text-base font-bold text-slate-900">
                {submittedOffline ? 'Query Saved Offline' : 'Query Submitted Successfully'}
              </h2>
              <p className="text-xs text-slate-600 leading-relaxed max-w-sm mx-auto">
                {submittedOffline ? (
                  <>
                    Your question for <strong>{form.title}</strong> is safely stored on your device
                    and will sync automatically to the <strong>{branding.departmentName}</strong>{' '}
                    inbox as soon as your internet reconnects.
                  </>
                ) : (
                  <>
                    Your question for <strong>{form.title}</strong> has been delivered directly to
                    the <strong>{branding.departmentName}</strong> inbox. You will receive a
                    response at <strong>{studentEmail}</strong>.
                  </>
                )}
              </p>
              {submittedOffline && (
                <div className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 border border-amber-200 px-3 py-1.5 text-[11px] font-semibold text-amber-900">
                  <WifiOff className="w-3.5 h-3.5" />
                  Queued for automatic cloud delivery
                </div>
              )}
              <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
                <a
                  href={`/?form=${encodeURIComponent(form.id)}${orgId ? `&org=${encodeURIComponent(orgId)}` : ''}`}
                  className="h-9 px-4 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back to Form
                </a>
                <button
                  type="button"
                  onClick={() => {
                    setSubmittedRef(null);
                    setSubmittedOffline(false);
                    setMessage('');
                  }}
                  className="h-9 px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold"
                >
                  Ask Another Question
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3.5 py-2.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Regarding Program / Form
                </div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">{form.title}</div>
              </div>

              {errorMsg && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
                  {errorMsg}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="pq-name" className="block text-xs font-semibold text-slate-700 mb-1">
                    Full Name <span className="text-rose-600">*</span>
                  </label>
                  <input
                    id="pq-name"
                    type="text"
                    required
                    value={studentName}
                    onChange={(e) => setStudentName(e.target.value)}
                    placeholder="Muhammad Ali"
                    className="w-full h-10 rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="pq-email" className="block text-xs font-semibold text-slate-700 mb-1">
                    Your Email <span className="text-rose-600">*</span>
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="pq-email"
                      type="email"
                      required
                      value={studentEmail}
                      onChange={(e) => setStudentEmail(e.target.value)}
                      placeholder="student@uetmardan.edu.pk"
                      className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-200 text-sm text-slate-900"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="pq-phone" className="block text-xs font-semibold text-slate-700 mb-1">
                    Phone / WhatsApp (Optional)
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="pq-phone"
                      type="tel"
                      value={studentPhone}
                      onChange={(e) => setStudentPhone(e.target.value)}
                      placeholder="0300 1234567"
                      className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-200 text-sm text-slate-900"
                    />
                  </div>
                </div>
                <div>
                  <label htmlFor="pq-subject" className="block text-xs font-semibold text-slate-700 mb-1">
                    Subject
                  </label>
                  <input
                    id="pq-subject"
                    type="text"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    placeholder="Registration or certificate query"
                    className="w-full h-10 rounded-xl border border-slate-200 px-3 text-sm text-slate-900"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="pq-message" className="block text-xs font-semibold text-slate-700 mb-1">
                  Your Question / Message <span className="text-rose-600">*</span>
                </label>
                <div className="relative">
                  <MessageSquare className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                  <textarea
                    id="pq-message"
                    rows={4}
                    required
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="Write your question clearly (include your Registration No. if applicable)..."
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                {submitting ? 'Sending Query...' : 'Submit Query to Organizer'}
              </button>
            </form>
          )}
        </div>

        {/* Institutional & Studio Footer (matches all public forms & portals) */}
        <footer
          data-testid="public-query-footer"
          className="px-6 py-3.5 bg-slate-50/90 border-t border-slate-200/80"
        >
          <StudioCreditBadge context="form" align="center" />
        </footer>
      </div>
    </div>
  );
};
