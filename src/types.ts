export type TabId =
  | 'university'
  | 'home'
  | 'forms'
  | 'records'
  | 'attendance'
  | 'queries'
  | 'tools'
  | 'logs'
  | 'settings';

export type WorkspaceRole = 'Admin' | 'Coordinator' | 'Viewer';

export type FieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'email'
  | 'phone'
  | 'dropdown'
  | 'radio'
  | 'checkbox'
  | 'date'
  | 'time'
  | 'datetime'
  | 'url'
  | 'rating'
  | 'file'
  | 'location';

export interface FormField {
  id: string;
  label: string;
  type: FieldType;
  required: boolean;
  placeholder?: string;
  options?: string[];
}

export type AnnouncementTone = 'formal' | 'friendly' | 'urgent';

export type FormLifecycleStatus = 'Active' | 'Paused' | 'Closed' | 'Draft';

export type CertificateFieldKey =
  | 'participantName'
  | 'regNo'
  | 'eventTitle'
  | 'dateIssued'
  | 'certificateId';

export type CertificateFontFamily =
  | '"Cormorant Garamond", Georgia, serif'
  | '"Playfair Display", Georgia, serif'
  | '"Great Vibes", cursive'
  | '"Cinzel", Georgia, serif'
  | 'Georgia, serif'
  | '"Plus Jakarta Sans", sans-serif'
  | '"DM Sans", sans-serif'
  | '"JetBrains Mono", monospace';

export type CertificateTextTransform = 'original' | 'title' | 'upper' | 'lower';

export type CertificateFileNamePattern = 'name' | 'reg_name' | 'index_name' | 'name_certid';

export interface CertificateDetectedNameSlot {
  x: number;
  y: number;
  maxWidth: number;
  fontSize: number;
  method: 'underline' | 'blank-band' | 'center-fallback';
  confidence: 'high' | 'medium' | 'low';
  clearHeightPct: number;
  lineY?: number;
  bandTopPct?: number;
  bandBottomPct?: number;
}

export interface CertificateFieldLayout {
  key: CertificateFieldKey;
  label: string;
  enabled: boolean;
  /** Horizontal center/anchor position as percentage (0-100) of certificate width */
  x: number;
  /** Vertical anchor position as percentage (0-100) of certificate height */
  y: number;
  /** Maximum bounding box width as percentage (10-95) of certificate width */
  maxWidth: number;
  /** Base font size in px on 1600px reference canvas */
  fontSize: number;
  fontFamily: CertificateFontFamily;
  fontWeight: '400' | '600' | '700' | '800';
  color: string;
  align: 'left' | 'center' | 'right';
  italic?: boolean;
  textTransform?: CertificateTextTransform;
  letterSpacing?: number;
  prefix?: string;
  suffix?: string;
}

export interface CertificateCustomLayer {
  id: string;
  label: string;
  sourceType: 'formField' | 'staticText';
  formFieldId?: string;
  staticText?: string;
  enabled: boolean;
  x: number;
  y: number;
  maxWidth: number;
  fontSize: number;
  fontFamily: CertificateFontFamily;
  fontWeight: '400' | '600' | '700' | '800';
  color: string;
  align: 'left' | 'center' | 'right';
  italic?: boolean;
  textTransform?: CertificateTextTransform;
  letterSpacing?: number;
  prefix?: string;
  suffix?: string;
}

export interface CertificateMediaOverlay {
  enabled: boolean;
  x: number;
  y: number;
  /** Width as percentage of canvas width (6-32) */
  widthPct: number;
  opacity?: number;
}

export type SeminarClaimVerificationMode = 'open' | 'pin' | 'roster';

export type CertificateFormMode = 'standard' | 'registered_qr' | 'walkin_form';

export type CertificateEligibilityMode =
  | 'all'
  | 'verified'
  | 'present'
  | 'paid'
  | 'present_and_paid';

export interface CertificateConfig {
  enabled: boolean;
  autoSendOnSubmit: boolean;
  /** Explicit certificate workflow mode: standard (Entry Pass), registered_qr (Type 1), or walkin_form (Type 2) */
  certificateFormMode?: CertificateFormMode;
  /** Eligibility gate for Type 1 Registered Student QR downloads */
  eligibilityMode?: CertificateEligibilityMode;
  /** Optional linked registration form ID when Type 1 QR certificate claims pull records from another form */
  registeredSourceFormId?: string;
  /** Auto-download Certificate PDF+PNG when a registered student scans their personal QR pass */
  autoDownloadOnPersonalQr?: boolean;
  /** Offers a 1-tap combined PDF + PNG ZIP bundle (ideal for mobile browsers) */
  enableZipDownload?: boolean;
  /** Automatically email the certificate when an admin/staff marks a participant Present */
  autoEmailOnPresent?: boolean;
  /** Automatically email the certificate when an admin marks a participant Verified */
  autoEmailOnVerified?: boolean;
  /** Automatically queue and retry failed certificate emails with exponential backoff */
  autoRetryFailedEmails?: boolean;
  /** Enables streamlined Seminar Certificate Claim mode (instant PDF+PNG auto-download + auto-email, no Verification Badge override) */
  instantClaimMode?: boolean;
  /** Per-form anti-abuse verification mode chosen by admin: Open, Event PIN, or Roster Match */
  claimVerificationMode?: SeminarClaimVerificationMode;
  /** Auto-downloads personalized seminar certificate in PDF upon participant submission */
  autoDownloadPdf?: boolean;
  /** Auto-downloads personalized seminar certificate in PNG upon participant submission */
  autoDownloadPng?: boolean;
  /** Controls email attachment payload: personalized PDF + verification link (recommended for large halls) or PDF + PNG */
  emailAttachmentFormat?: 'pdf' | 'both';
  /** Requires participants to enter the seminar hall PIN code before claiming their certificate */
  requireAccessPin?: boolean;
  /** Short 4-8 character seminar hall PIN displayed on projector/announced in hall */
  accessPin?: string;
  /** Optional source form ID whose registered/checked-in attendees populate the allowed roster */
  rosterSourceFormId?: string;
  /** When syncing from a source form, restrict roster strictly to checked-in (Present) attendees */
  rosterCheckedInOnly?: boolean;
  /** Privacy-safe per-form salted hashes of authorized emails / registration numbers (no raw PII in public form docs) */
  rosterAllowedHashes?: string[];
  /** Human-readable count of unique authorized roster entries */
  rosterAllowedCount?: number;
  /** Displays live closing countdown timer on the public participant claim page */
  showCountdownOnPublicForm?: boolean;
  /** Strictly binds this certificate template to a single form ID so it never leaks to other forms */
  ownerFormId?: string;
  templateDataUrl: string;
  templateFileName?: string;
  templateWidth?: number;
  templateHeight?: number;
  uploadedAt?: string;
  /** ISO timestamp recorded when saved online so reloads and cross-device sessions restore it */
  savedOnlineAt?: string;
  /** ISO timestamp recorded only when the owner explicitly removes the certificate */
  removedAt?: string;
  detectedNameSlot?: CertificateDetectedNameSlot;
  autoMatchTextColor?: boolean;
  detectedPrimaryTextColor?: string;
  detectedInkPalette?: string[];
  fileNamePattern?: CertificateFileNamePattern;
  customLayers?: CertificateCustomLayer[];
  stampOverlay?: CertificateMediaOverlay;
  signatureOverlay?: CertificateMediaOverlay;
  nameFieldId: string;
  regFieldId: string;
  emailFieldId: string;
  emailSubject: string;
  emailBody: string;
  fields: CertificateFieldLayout[];
}

export type PaymentStatus = 'Unpaid' | 'Paid' | 'Refunded';

export type PaymentMethod =
  | 'Cash'
  | 'EasyPaisa'
  | 'JazzCash'
  | 'Bank Transfer'
  | 'Online / Other';

export interface FormPaymentConfig {
  enabled: boolean;
  amount: number;
  currency: string;
  refundable: boolean;
  instructions?: string;
}

export interface FormQuotaRule {
  name: string;
  limit: number;
}

export interface FormQuotaConfig {
  enabled: boolean;
  enforceDepartment: boolean;
  enforceUniversity: boolean;
  defaultDepartmentLimit: number | null;
  defaultUniversityLimit: number | null;
  departmentRules: FormQuotaRule[];
  universityRules: FormQuotaRule[];
  departmentFieldId?: string;
  universityFieldId?: string;
  fullMessage?: string;
}

export interface LiveQuotaUsageSnapshot {
  total: number;
  byDepartment: Record<string, number>;
  byUniversity: Record<string, number>;
  updatedAt?: string;
}

export interface RecordPaymentInfo {
  status: PaymentStatus;
  amountPaid: number;
  paidAt?: string;
  paymentMethod?: PaymentMethod;
  paymentReference?: string;
  refundAmount?: number;
  refundedAt?: string;
  refundMethod?: PaymentMethod;
  refundReference?: string;
  note?: string;
}

export interface AttendanceSessionDef {
  id: string;
  label: string;
  /** Event session date in YYYY-MM-DD format */
  date: string;
  /** 24-hour start time in HH:MM format (e.g. "09:00") */
  startTime: string;
  /** 24-hour end time in HH:MM format (e.g. "12:00") */
  endTime: string;
  venue?: string;
  /** Counts toward attendance eligibility threshold (defaults to true) */
  required?: boolean;
}

export interface MultiSessionAttendanceConfig {
  enabled: boolean;
  /** Minimum attendance percentage (0-100) required for certificate eligibility */
  eligibilityThresholdPct: number;
  /** When enabled, blocks certificate self-claim/download until participant meets threshold */
  enforceThresholdForCertificate: boolean;
  sessions: AttendanceSessionDef[];
}

export interface DeptForm {
  id: string;
  workspaceId?: string;
  title: string;
  description: string;
  category: string;
  status: FormLifecycleStatus;
  deadline: string;
  openAt?: string;
  closeAt?: string;
  maxResponses?: number | null;
  closedMessage?: string;
  preventDuplicates?: boolean;
  venue: string;
  venueMapUrl?: string;
  venueLatLng?: { lat: number; lng: number };
  createdAt: string;
  fields: FormField[];
  announcements: Record<AnnouncementTone, string>;
  certificateConfig?: CertificateConfig;
  paymentConfig?: FormPaymentConfig;
  quotaConfig?: FormQuotaConfig;
  liveQuotaCounts?: LiveQuotaUsageSnapshot;
  attendanceConfig?: MultiSessionAttendanceConfig;
  googleFormUrl?: string;
  googleSheetUrl?: string;
  googleFormId?: string;
  googleSheetId?: string;
  isSample?: boolean;
}

export type RecordStatus = 'Verified' | 'Pending' | 'Flagged';

export type CertificateDeliveryStatus = 'Sent' | 'Pending' | 'Queued' | 'Failed' | 'Not Enabled';

export interface CertificateRetryJob {
  id: string;
  workspaceId: string;
  formId: string;
  formTitle: string;
  recordId: string;
  participantName: string;
  recipientEmail: string;
  triggerSource: 'claim' | 'present' | 'verified' | 'manual';
  attempts: number;
  maxAttempts: number;
  nextRetryAt: string;
  lastError: string;
  createdAt: string;
  updatedAt: string;
}

export interface RecordAttachment {
  id: string;
  name: string;
  dataUrl: string;
  kind: 'photo' | 'screenshot' | 'document';
  uploadedAt: string;
}

export interface FormRecord {
  id: string;
  formId: string;
  submittedAt: string;
  status: RecordStatus;
  syncState: 'Synced' | 'Local Only' | 'Sync Pending';
  data: Record<string, string>;
  notes?: string;
  attachments?: RecordAttachment[];
  verificationCode?: string;
  lastEmailSentAt?: string;
  lastEmailRecipient?: string;
  certificateStatus?: CertificateDeliveryStatus;
  certificateId?: string;
  certificateSentAt?: string;
  certificateClaimedAt?: string;
  certificateClaimCount?: number;
  certificateError?: string;
  payment?: RecordPaymentInfo;
  externalResponseId?: string;
  source?: 'local' | 'public-link' | 'google-form' | 'scanner';
  isSample?: boolean;
}

export type ContactCategory =
  | 'Faculty'
  | 'Class Rep (CR)'
  | 'Student Committee'
  | 'Admin Staff'
  | 'Executive Cabinet'
  | 'Faculty Advisor'
  | 'Member'
  | 'Volunteer';

export interface DeptContact {
  id: string;
  name: string;
  role: string;
  category: ContactCategory;
  semester?: string;
  section?: string;
  whatsapp: string;
  email: string;
  chatHandle?: string;
  isSample?: boolean;
}

export type NoteColor = 'white' | 'sage' | 'amber' | 'sky' | 'rose';

export interface NoteChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

export interface DeptNote {
  id: string;
  title: string;
  content: string;
  color: NoteColor;
  pinned: boolean;
  dueDate?: string;
  checklist: NoteChecklistItem[];
  updatedAt: string;
  isSample?: boolean;
}

export interface GroundedPlace {
  title: string;
  uri: string;
  reviewSnippets?: string[];
  lat?: number;
  lng?: number;
}

export interface WorkspaceMember {
  id: string;
  name: string;
  email: string;
  role: WorkspaceRole;
  addedAt: string;
}

export type ExternalConnectorType =
  | 'none'
  | 'apps_script'
  | 'webhook'
  | 'firebase_rest'
  | 'supabase_rest';

export type StaffRoleId =
  | 'attendance_officer'
  | 'form_creator'
  | 'event_coordinator';

export interface StaffAccount {
  id: string;
  name: string;
  username: string;
  role: StaffRoleId;
  passcodeHash: string;
  passcodeSalt: string;
  assignedFormIds: string[];
  active: boolean;
  createdAt: string;
  lastLoginAt?: string;
}

export interface StaffSession {
  token: string;
  sessionId?: string;
  staffId: string;
  name: string;
  username: string;
  role: StaffRoleId;
  assignedFormIds: string[];
  openedAt: string;
  portalName: string;
  accessId?: string;
  portalKey?: string;
}

export type StaffDeviceType = 'mobile' | 'tablet' | 'desktop';

export interface StaffDeviceTelemetry {
  deviceLabel: string;
  deviceType: StaffDeviceType;
  osName: string;
  browserName: string;
  browserVersion?: string;
  ipAddress: string;
  batteryLevel: number | null;
  batteryCharging: boolean | null;
  networkType?: string;
  networkDownlinkMbps?: number | null;
  networkRttMs?: number | null;
  onlineStatus?: boolean;
  screenResolution?: string;
  physicalScreen?: string;
  orientation?: string;
  cpuCores?: number | null;
  deviceMemoryGb?: number | null;
  touchPoints?: number;
  appMode?: 'PWA Installed' | 'Web Browser';
  timezone?: string;
  language?: string;
  platform?: string;
  userAgent?: string;
}

export interface StaffActiveDevice extends StaffDeviceTelemetry {
  sessionId: string;
  staffId: string;
  staffName: string;
  staffUsername: string;
  staffRole: StaffRoleId;
  portalName: string;
  signedInAt: string;
  lastSeenAt: string;
  status?: 'online' | 'offline';
  source?: 'server' | 'cloud' | 'local';
}

export type PortalAccessTier = 'university' | 'department' | 'staff';

export interface PortalActiveDevice extends StaffDeviceTelemetry {
  sessionId: string;
  portalTier: PortalAccessTier;
  actorId: string;
  actorName: string;
  actorIdentifier: string;
  roleLabel: string;
  portalName: string;
  departmentId?: string;
  departmentName?: string;
  workspaceId?: string;
  signedInAt: string;
  lastSeenAt: string;
  status?: 'online' | 'offline';
  source?: 'server' | 'cloud' | 'local';
  isCurrentDevice?: boolean;
  canRevoke?: boolean;
}

export type StaffAuditActionType =
  | 'portal_open'
  | 'portal_close'
  | 'force_logout'
  | 'form_create'
  | 'form_edit'
  | 'form_status_change'
  | 'attendance_mark';

export interface StaffAuditLogEntry {
  id: string;
  timestamp: string;
  actorId: string;
  actorName: string;
  actorUsername: string;
  actorRole: StaffRoleId | 'admin' | 'university_admin' | 'department_admin';
  portal: string;
  portalTier?: PortalAccessTier;
  workspaceId?: string;
  departmentName?: string;
  action: StaffAuditActionType;
  summary: string;
  targetId?: string;
  targetName?: string;
  meta?: Record<string, string>;
}

export type AutomationRuleId =
  | 'autoCloseExpiredOrFullForms'
  | 'autoOpenScheduledForms'
  | 'autoVerifyCleanRegistrations'
  | 'autoVerifyOnAttendance'
  | 'autoEmailRegistrationPass'
  | 'autoSendEventReminders'
  | 'autoDispatchEligibleCertificates';

export interface EventAutomationConfig {
  /** Master Autopilot switch — pauses all automated triggers and background sweeps when false */
  enabled: boolean;
  /** Automatically close Active forms whose closeAt/deadline passed or whose seats/quotas are full */
  autoCloseExpiredOrFullForms: boolean;
  /** Automatically activate Draft or Paused forms once their scheduled openAt time arrives */
  autoOpenScheduledForms: boolean;
  /** Automatically promote clean public registrations to Verified on submit */
  autoVerifyCleanRegistrations: boolean;
  /** Keep paid events in Pending until payment is recorded when auto-verifying registrations */
  autoVerifySkipPaidEvents: boolean;
  /** Automatically promote Pending participants to Verified as soon as they are marked Present */
  autoVerifyOnAttendance: boolean;
  /** Automatically email a branded confirmation & QR verification pass link on public registration */
  autoEmailRegistrationPass: boolean;
  /** Automatically send a deduplicated reminder email before an active form's deadline/closeAt */
  autoSendEventReminders: boolean;
  /** Hours before deadline/closeAt to trigger event reminders (clamped 1–168, default 24) */
  reminderLeadHours: number;
  /** Periodically dispatch certificates automatically to eligible unsent participants */
  autoDispatchEligibleCertificates: boolean;
  /** ISO timestamp of last completed automation sweep */
  lastSweepAt?: string;
}

export interface AutomationLogEntry {
  id: string;
  timestamp: string;
  ruleId: AutomationRuleId | 'sweep';
  ruleLabel: string;
  trigger: 'auto' | 'manual' | 'public_submit' | 'attendance';
  formId?: string;
  formTitle?: string;
  affectedCount: number;
  status: 'success' | 'partial' | 'skipped' | 'error';
  summary: string;
}

export interface AutomationSweepSummary {
  executedAt: string;
  formsOpened: number;
  formsClosed: number;
  remindersSent: number;
  remindersFailed: number;
  certificatesSent: number;
  certificatesFailed: number;
  totalActions: number;
}

export interface DeptSettings {
  departmentName: string;
  universityName: string;
  universityShortName?: string;
  tagline: string;
  address: string;
  adminName: string;
  adminTitle: string;
  hodName: string;
  hodTitle: string;
  refPrefix: string;
  universityLogoDataUrl: string;
  logoDataUrl: string;
  officialStampDataUrl: string;
  authorizedSignatureDataUrl: string;
  autoMatchThemeToLogo: boolean;
  extractedLogoColor?: string;
  appsScriptUrl: string;
  externalConnectorType: ExternalConnectorType;
  externalEndpointUrl: string;
  externalAuthHeader?: string;
  enableMapsConnector: boolean;
  enableContactsSync: boolean;
  enableChatDispatch: boolean;
  enableDriveAutoBackup: boolean;
  highThinkingDefault: boolean;
  voiceLanguage: 'Auto-Detect' | 'English' | 'Urdu';
  defaultPostSignature: string;
  aiConciseness: 'concise' | 'balanced' | 'detailed';
  autoDuplicateCheck: boolean;
  adminPin: string;
  pinHash?: string;
  pinSalt?: string;
  pinLockEnabled: boolean;
  biometricLockEnabled?: boolean;
  biometricCredentialId?: string;
  biometricEnrolledAt?: string;
  autoLockOnLaunch?: boolean;
  tableDensity: 'comfortable' | 'compact';
  defaultLandingTab: TabId;
  accentColor: string;
  members: WorkspaceMember[];
  staffAccounts?: StaffAccount[];
  staffAuditLogs?: StaffAuditLogEntry[];
  staffPortalKey?: string;
  universityBrandingLocked?: boolean;
  departmentId?: string;
  portalType?: PortalType;
  societyCategory?: SocietyCategory;
  automation?: EventAutomationConfig;
}

export type PortalType = 'department' | 'society';

export type SocietyCategory =
  | 'Technical'
  | 'Cultural'
  | 'Sports'
  | 'Literary'
  | 'Entrepreneurship'
  | 'Welfare'
  | 'General';

export interface UniversityBrandingConfig {
  universityName: string;
  universityShortName?: string;
  /** Editable display name for the all-university portal (defaults to "<University> — University Portal") */
  portalName?: string;
  tagline: string;
  address: string;
  universityLogoDataUrl: string;
  accentColor: string;
  lockBrandingForDepartments: boolean;
  updatedAt: string;
}

export interface DepartmentPortalAccount {
  id: string;
  workspaceId: string;
  departmentName: string;
  shortCode: string;
  refPrefix: string;
  /** Distinguishes Academic Department Portals from Student Society Portals (defaults to 'department') */
  portalType?: PortalType;
  /** Classification category for Society Portals (e.g. Technical, Cultural, Sports) */
  societyCategory?: SocietyCategory;
  hodName: string;
  coordinatorName: string;
  email: string;
  passwordHash: string;
  passwordSalt: string;
  hasCredentials?: boolean;
  credentialVersion: number;
  active: boolean;
  logoDataUrl?: string;
  allowCustomDepartmentLogo: boolean;
  isPrimary?: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
}

export interface DepartmentPortalSession {
  token: string;
  sessionId?: string;
  departmentId: string;
  workspaceId: string;
  departmentName: string;
  shortCode: string;
  portalType?: PortalType;
  societyCategory?: SocietyCategory;
  email: string;
  hodName: string;
  coordinatorName: string;
  credentialVersion: number;
  signedInAt: string;
  accessDocId?: string;
  source?: 'server' | 'cloud' | 'local';
}

export interface UniversityRegistryState {
  universityBranding: UniversityBrandingConfig;
  departments: DepartmentPortalAccount[];
  updatedAt: string;
}

export interface AuthUser {
  id: string;
  fullName: string;
  email: string;
  passwordHash: string;
  passwordSalt: string;
  recoveryCodeHash: string;
  workspaceId: string;
  role: WorkspaceRole;
  createdAt: string;
}

export interface WorkspaceAccount {
  id: string;
  name: string;
  departmentName: string;
  ownerEmail: string;
  isDemo?: boolean;
  createdAt: string;
}

export interface WorkspaceSession {
  userId: string;
  workspaceId: string;
  email: string;
  fullName: string;
  role: WorkspaceRole;
  isDemo?: boolean;
  signedInAt: string;
}

export interface WorkspacePersistedData {
  workspaceId: string;
  forms: DeptForm[];
  records: FormRecord[];
  contacts: DeptContact[];
  notes: DeptNote[];
  settings: DeptSettings;
  updatedAt: string;
}

export interface CopilotAction {
  type:
    | 'create_form'
    | 'update_form_status'
    | 'update_form_limit'
    | 'filter_records'
    | 'add_record'
    | 'verify_records'
    | 'add_note'
    | 'add_contact'
    | 'download_all_certificates'
    | 'navigate';
  label: string;
  payload: Record<string, unknown>;
}

export interface GroundingSource {
  title: string;
  uri: string;
  domain: string;
}

export interface CopilotMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  highThinking?: boolean;
  executedActions?: string[];
  groundingSources?: GroundingSource[];
  usedGoogleSearch?: boolean;
}

export interface ToastItem {
  id: string;
  message: string;
  type: 'success' | 'info' | 'warning' | 'error';
  undoAction?: () => void;
}

export interface AppStateBackup {
  version: number;
  exportedAt: string;
  workspaceName?: string;
  forms: DeptForm[];
  records: FormRecord[];
  contacts: DeptContact[];
  notes: DeptNote[];
  settings: DeptSettings;
}

export interface ExternalRecordFilter {
  formId?: string;
  departmentKey?: string | null;
  certificateFilter?: 'All' | CertificateDeliveryStatus;
  statusFilter?: 'All' | RecordStatus;
  attendanceFilter?: 'All' | 'Present' | 'Absent';
  paymentFilter?: 'All' | PaymentStatus;
  groupByDepartment?: boolean;
  search?: string;
  duplicatesOnly?: boolean;
  explanation?: string;
}

export interface ExternalAttendanceFilter {
  formId?: string | null;
  departmentKey?: string | null;
  attendanceFilter?: 'all' | 'present' | 'absent';
  groupByDepartment?: boolean;
  explanation?: string;
}
