import type {
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  FormRecord,
  WorkspacePersistedData,
} from '../types';
import {
  createDefaultCertificateFields,
  DEFAULT_CERT_PRIMARY_TEXT_COLOR,
} from '../utils/certificateEngine';

export const DEFAULT_UNIVERSITY_LOGO_PATH = '/assets/aistudio/small_logo_3a03b7a5.png';
export const DEFAULT_DEPARTMENT_LOGO_PATH =
  '/assets/aistudio/Logo_Design_with_Separate_Icons__4__8045dc34.png';

export const DEFAULT_LOGO_DATA_URL = DEFAULT_DEPARTMENT_LOGO_PATH;

export const PRIMARY_WORKSPACE_ID = 'ws-primary';
export const DEMO_WORKSPACE_ID = 'ws-demo-horizon';

export function createDefaultSettings(params?: {
  universityName?: string;
  universityShortName?: string;
  departmentName?: string;
  adminName?: string;
  adminEmail?: string;
  tagline?: string;
  address?: string;
  accentColor?: string;
  universityLogoDataUrl?: string;
  logoDataUrl?: string;
}): DeptSettings {
  const universityName =
    params?.universityName?.trim() || 'University of Engineering and Technology Mardan';
  const departmentName =
    params?.departmentName?.trim() || `${universityName} — University Portal`;
  const adminName = params?.adminName?.trim() || 'Administrator';
  const refCode =
    universityName
      .split(/\s+/)
      .map((w) => w[0] || '')
      .join('')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 5) || 'DEPT';

  return {
    departmentName,
    universityName,
    universityShortName: params?.universityShortName?.trim() || 'UETMEvents',
    tagline: params?.tagline?.trim() || 'Live Departmental Forms & Records',
    address: params?.address?.trim() || '',
    adminName,
    adminTitle: 'Department Coordinator',
    hodName: '',
    hodTitle: `Head, ${departmentName}`,
    refPrefix: `${refCode}/${new Date().getFullYear()}`,
    universityLogoDataUrl: params?.universityLogoDataUrl || DEFAULT_UNIVERSITY_LOGO_PATH,
    logoDataUrl: params?.logoDataUrl || DEFAULT_UNIVERSITY_LOGO_PATH,
    officialStampDataUrl: '',
    authorizedSignatureDataUrl: '',
    autoMatchThemeToLogo: true,
    extractedLogoColor: params?.accentColor || '#1B3B8C',
    appsScriptUrl: '',
    externalConnectorType: 'none',
    externalEndpointUrl: '',
    externalAuthHeader: '',
    enableMapsConnector: false,
    enableContactsSync: true,
    enableChatDispatch: true,
    enableDriveAutoBackup: false,
    highThinkingDefault: true,
    voiceLanguage: 'Auto-Detect',
    defaultPostSignature: `Regards,\n${departmentName} — ${universityName}`,
    aiConciseness: 'balanced',
    autoDuplicateCheck: true,
    adminPin: '',
    pinLockEnabled: false,
    tableDensity: 'comfortable',
    defaultLandingTab: 'home',
    accentColor: params?.accentColor || '#2563EB',
    members: params?.adminEmail
      ? [
          {
            id: `mem-${Date.now()}`,
            name: adminName,
            email: params.adminEmail,
            role: 'Admin',
            addedAt: new Date().toISOString(),
          },
        ]
      : [],
  };
}

export const DEFAULT_SETTINGS: DeptSettings = createDefaultSettings();

export function createEmptyWorkspaceData(
  workspaceId = PRIMARY_WORKSPACE_ID
): WorkspacePersistedData {
  return {
    workspaceId,
    forms: [],
    records: [],
    contacts: [],
    notes: [],
    settings: createDefaultSettings(),
    updatedAt: new Date().toISOString(),
  };
}

export function isLegacySampleId(id: string | undefined): boolean {
  if (!id) return false;
  return (
    id.startsWith('form-demo-') ||
    id.startsWith('rec-demo-') ||
    id.startsWith('cnt-demo-') ||
    id.startsWith('note-demo-')
  );
}

/**
 * Strips any pre-loaded dummy/sample forms, records, contacts, notes, and fake demo branding
 * from previously cached local workspaces so the live production system stays 100% clean.
 */
export function stripLegacySampleData(data: WorkspacePersistedData): WorkspacePersistedData {
  const cleanRecords = (data.records || []).filter(
    (r) => !r.isSample && !isLegacySampleId(r.id) && !isLegacySampleId(r.formId)
  );
  const formIdsWithRecords = new Set(cleanRecords.map((r) => r.formId));
  const cleanForms = (data.forms || []).filter((f) => {
    if (f.isSample || isLegacySampleId(f.id)) return false;
    // Remove untouched auto-created system default welcome form (only when it has 0 real submissions)
    const isAutoWelcomeForm =
      f.id.endsWith('-welcome') &&
      f.title.trim() === 'General Event & Program Registration' &&
      !formIdsWithRecords.has(f.id);
    if (isAutoWelcomeForm) return false;
    return true;
  });
  const cleanContacts = (data.contacts || []).filter(
    (c) => !c.isSample && !isLegacySampleId(c.id)
  );
  const cleanNotes = (data.notes || []).filter((n) => !n.isSample && !isLegacySampleId(n.id));

  const rawSettings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  const isLegacyDemoBranding =
    rawSettings.universityName === 'Horizon Institute of Technology' ||
    rawSettings.adminName === 'Amina Farooq';
  const normalizedUniversityName =
    !rawSettings.universityName?.trim() ||
    rawSettings.universityName.trim() === 'University Operations Portal'
      ? DEFAULT_SETTINGS.universityName
      : rawSettings.universityName;
  const normalizedDepartmentName =
    !rawSettings.departmentName?.trim() ||
    rawSettings.departmentName.trim() === 'Department Administration'
      ? DEFAULT_SETTINGS.departmentName
      : rawSettings.departmentName;

  const cleanSettings: DeptSettings = isLegacyDemoBranding
    ? {
        ...createDefaultSettings({
          accentColor: rawSettings.accentColor,
          universityLogoDataUrl: rawSettings.universityLogoDataUrl,
          logoDataUrl: rawSettings.logoDataUrl,
        }),
        pinHash: rawSettings.pinHash,
        pinSalt: rawSettings.pinSalt,
        pinLockEnabled: rawSettings.pinLockEnabled,
        biometricCredentialId: rawSettings.biometricCredentialId,
        biometricLockEnabled: rawSettings.biometricLockEnabled,
        biometricEnrolledAt: rawSettings.biometricEnrolledAt,
        autoLockOnLaunch: rawSettings.autoLockOnLaunch,
        tableDensity: rawSettings.tableDensity,
        defaultLandingTab: rawSettings.defaultLandingTab,
      }
    : {
        ...rawSettings,
        universityName: normalizedUniversityName,
        departmentName: normalizedDepartmentName,
        members: (rawSettings.members || []).filter(
          (m) => !m.id.startsWith('mem-demo-') && !m.email.endsWith('@horizon-demo.edu')
        ),
      };

  return {
    ...data,
    forms: cleanForms,
    records: cleanRecords,
    contacts: cleanContacts,
    notes: cleanNotes,
    settings: cleanSettings,
  };
}

export function createBlankWorkspaceData(
  workspaceId: string,
  params: {
    universityName: string;
    departmentName: string;
    adminName: string;
    adminEmail: string;
    tagline?: string;
    address?: string;
    logoDataUrl?: string;
    accentColor?: string;
    includeStarterForm?: boolean;
  }
): WorkspacePersistedData {
  const settings = createDefaultSettings(params);
  if (params.includeStarterForm !== true) {
    return {
      workspaceId,
      forms: [],
      records: [],
      contacts: [],
      notes: [],
      settings,
      updatedAt: new Date().toISOString(),
    };
  }
  const welcomeFormId = `form-${workspaceId.slice(-6)}-welcome`;
  const starterForm: DeptForm = {
    id: welcomeFormId,
    workspaceId,
    title: 'General Event & Program Registration',
    description: `Official online registration form hosted by ${settings.departmentName}, ${settings.universityName}.`,
    category: 'Event Registration',
    status: 'Active',
    deadline: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
    maxResponses: null,
    closedMessage: 'Registrations are currently closed for this event. Thank you for your interest.',
    preventDuplicates: true,
    venue: settings.address || 'Main Auditorium',
    createdAt: new Date().toISOString(),
    fields: [
      { id: 'fullName', label: 'Full Name', type: 'text', required: true, placeholder: 'Participant full name' },
      { id: 'regNo', label: 'ID / Roll No', type: 'text', required: true, placeholder: 'e.g., ID-2026-001' },
      { id: 'email', label: 'Email Address', type: 'email', required: true, placeholder: 'name@organization.org' },
      { id: 'whatsapp', label: 'Phone / WhatsApp', type: 'phone', required: false, placeholder: '+1 555 0100' },
      {
        id: 'semester',
        label: 'Group / Level',
        type: 'dropdown',
        required: false,
        options: ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', 'General'],
      },
    ],
    announcements: {
      formal: `OFFICIAL NOTICE — ${settings.departmentName}, ${settings.universityName}\n\nRegistration is now open for General Event & Program Registration.\nRegister online: {{FORM_URL}}\n\n${settings.defaultPostSignature}`,
      friendly: `Registration is live! Sign up in 30 seconds: {{FORM_URL}}`,
      urgent: `REMINDER — Seats are filling fast! Complete your registration here: {{FORM_URL}}`,
    },
    certificateConfig: {
      enabled: false,
      autoSendOnSubmit: false,
      templateDataUrl: '',
      nameFieldId: 'fullName',
      regFieldId: 'regNo',
      emailFieldId: 'email',
      emailSubject: `Official Certificate — General Event & Program Registration (${settings.departmentName})`,
      emailBody: `Dear {{Participant Name}},\n\nThank you for participating. Your verified certificate ({{Certificate ID}}) is attached.\n\nBest regards,\n${settings.departmentName}`,
      autoMatchTextColor: true,
      detectedPrimaryTextColor: DEFAULT_CERT_PRIMARY_TEXT_COLOR,
      fields: createDefaultCertificateFields(DEFAULT_CERT_PRIMARY_TEXT_COLOR),
    },
  };

  return {
    workspaceId,
    forms: [starterForm],
    records: [],
    contacts: [
      {
        id: `cnt-${Date.now()}`,
        name: settings.adminName,
        role: settings.adminTitle,
        category: 'Admin Staff',
        whatsapp: '',
        email: params.adminEmail,
      },
    ],
    notes: [
      {
        id: `note-${Date.now()}`,
        title: `Welcome to ${settings.departmentName} Workspace`,
        content:
          'Upload your organization logo in Settings to auto-adapt your workspace colors, app icon, PDF letterheads, and certificates.',
        color: 'sage',
        pinned: true,
        updatedAt: new Date().toISOString(),
        checklist: [
          { id: 'ck-init-1', text: 'Upload organization logo & signature in Settings', done: false },
          { id: 'ck-init-2', text: 'Configure certificate template in Forms -> Certificates', done: false },
          { id: 'ck-init-3', text: 'Share your live form link or QR code for instant submissions', done: false },
        ],
      },
    ],
    settings,
    updatedAt: new Date().toISOString(),
  };
}

export const DEMO_LOGO_DATA_URL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 160 160'%3E%3Ccircle cx='80' cy='80' r='76' fill='%230F766E'/%3E%3Ccircle cx='80' cy='80' r='62' fill='none' stroke='%23FFFFFF' stroke-width='3' stroke-opacity='0.4'/%3E%3Cpath d='M48 98V62l32-16 32 16v36l-32 16-32-16z' fill='none' stroke='%23FFFFFF' stroke-width='7' stroke-linejoin='round'/%3E%3Ccircle cx='80' cy='80' r='12' fill='%23FFFFFF'/%3E%3C/svg%3E";

export function createDemoWorkspaceData(): WorkspacePersistedData {
  const settings = createDefaultSettings({
    universityName: 'Horizon Institute of Technology',
    departmentName: 'Department of Computing & Innovation',
    adminName: 'Amina Farooq',
    adminEmail: 'coordinator@horizon-demo.edu',
    tagline: 'Multi-Tenant Academic & Event Automation Demo',
    address: 'Innovation Hall, North Campus',
    accentColor: '#1B3B8C',
    universityLogoDataUrl: DEFAULT_UNIVERSITY_LOGO_PATH,
    logoDataUrl: DEFAULT_DEPARTMENT_LOGO_PATH,
  });
  settings.hodName = 'Dr. Tariq Mehmood';
  settings.hodTitle = 'Dean, Computing & Innovation';
  settings.refPrefix = 'HIT-CI/2026';
  settings.members = [
    {
      id: 'mem-demo-1',
      name: 'Amina Farooq',
      email: 'coordinator@horizon-demo.edu',
      role: 'Admin',
      addedAt: '2026-11-18T09:00:00Z',
    },
    {
      id: 'mem-demo-2',
      name: 'Omar Qasim',
      email: 'omar.qasim@horizon-demo.edu',
      role: 'Coordinator',
      addedAt: '2026-11-19T10:30:00Z',
    },
    {
      id: 'mem-demo-3',
      name: 'Sana Iqbal',
      email: 'sana.iqbal@horizon-demo.edu',
      role: 'Viewer',
      addedAt: '2026-11-20T12:00:00Z',
    },
  ];

  const demoForms: DeptForm[] = [
    {
      id: 'form-demo-ai-summit',
      title: 'Annual Applied AI & Cloud Summit',
      description:
        'Hands-on departmental workshop covering practical LLM workflows, data engineering, and student capstone mentorship.',
      category: 'Workshop & Seminar',
      status: 'Active',
      deadline: '2026-12-18',
      maxResponses: 80,
      closedMessage: 'All 80 summit seats have been filled. Watch for our next workshop announcement!',
      preventDuplicates: true,
      venue: 'Main Innovation Auditorium',
      createdAt: '2026-11-20T09:00:00Z',
      isSample: true,
      fields: [
        { id: 'fullName', label: 'Full Name', type: 'text', required: true, placeholder: 'e.g., Zara Mansoor' },
        { id: 'regNo', label: 'Registration No', type: 'text', required: true, placeholder: 'e.g., CS-2026-042' },
        { id: 'cnic', label: 'CNIC Number', type: 'text', required: false, placeholder: '16101-1234567-1' },
        {
          id: 'department',
          label: 'Department',
          type: 'dropdown',
          required: true,
          options: [
            'Computer Science',
            'Software Engineering',
            'Electrical Engineering',
            'Artificial Intelligence',
            'Civil Engineering',
          ],
        },
        {
          id: 'semester',
          label: 'Semester',
          type: 'dropdown',
          required: true,
          options: ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'],
        },
        { id: 'section', label: 'Section', type: 'radio', required: true, options: ['A', 'B', 'C'] },
        { id: 'whatsapp', label: 'WhatsApp Number', type: 'phone', required: true, placeholder: '+92 300 0000000' },
        { id: 'email', label: 'Email Address', type: 'email', required: true, placeholder: 'student@horizon-demo.edu' },
      ],
      announcements: {
        formal: `OFFICIAL NOTICE — ${settings.departmentName}, ${settings.universityName}\n\nRegistration is open for the Annual Applied AI & Cloud Summit (80 seats).\nVenue: Main Innovation Auditorium\nDeadline: 2026-12-18\n\nRegister online: {{FORM_URL}}\n\n${settings.defaultPostSignature}`,
        friendly: `Seats are open for our Applied AI & Cloud Summit! Grab your spot and auto-generated certificate: {{FORM_URL}}`,
        urgent: `FINAL CALL — Limited seats left for the Applied AI & Cloud Summit. Register before 2026-12-18: {{FORM_URL}}`,
      },
      certificateConfig: {
        enabled: false,
        autoSendOnSubmit: false,
        templateDataUrl: '',
        nameFieldId: 'fullName',
        regFieldId: 'regNo',
        emailFieldId: 'email',
        emailSubject: 'Official Certificate — Annual Applied AI & Cloud Summit',
        emailBody:
          'Congratulations {{Participant Name}}!\n\nYour verified digital certificate ({{Certificate ID}}) for the Annual Applied AI & Cloud Summit is attached.\n\nWarm regards,\nDepartment of Computing & Innovation',
        autoMatchTextColor: true,
        detectedPrimaryTextColor: DEFAULT_CERT_PRIMARY_TEXT_COLOR,
        fields: createDefaultCertificateFields(DEFAULT_CERT_PRIMARY_TEXT_COLOR),
      },
    },
    {
      id: 'form-demo-awards',
      title: 'Excellence & Innovation Award Nominations',
      description:
        'Merit and technical leadership nominations for top student researchers, builders, and community mentors.',
      category: 'Academic Awards',
      status: 'Active',
      deadline: '2026-12-22',
      maxResponses: null,
      closedMessage: 'Nominations for this cycle have closed.',
      preventDuplicates: true,
      venue: 'Committee Room 204',
      createdAt: '2026-11-22T11:30:00Z',
      isSample: true,
      fields: [
        { id: 'fullName', label: 'Nominee Full Name', type: 'text', required: true, placeholder: 'Full legal name' },
        { id: 'regNo', label: 'Registration No', type: 'text', required: true, placeholder: 'CS-2026-018' },
        {
          id: 'semester',
          label: 'Semester',
          type: 'dropdown',
          required: true,
          options: ['4th', '5th', '6th', '7th', '8th'],
        },
        { id: 'cgpa', label: 'Current CGPA', type: 'number', required: true, placeholder: '3.85' },
        {
          id: 'awardTrack',
          label: 'Award Category',
          type: 'dropdown',
          required: true,
          options: ['Academic Merit', 'Open Source & Research', 'Hackathon Leadership', 'Community Service'],
        },
        { id: 'email', label: 'Email Address', type: 'email', required: true, placeholder: 'nominee@horizon-demo.edu' },
      ],
      announcements: {
        formal: `NOMINATIONS OPEN — Excellence & Innovation Awards\n\nSubmit your nomination before 2026-12-22: {{FORM_URL}}\n\n${settings.defaultPostSignature}`,
        friendly: `Nominate a standout peer or yourself for the Excellence & Innovation Awards: {{FORM_URL}}`,
        urgent: `DEADLINE APPROACHING — Excellence & Innovation Award nominations close 2026-12-22: {{FORM_URL}}`,
      },
      certificateConfig: {
        enabled: false,
        autoSendOnSubmit: false,
        templateDataUrl: '',
        nameFieldId: 'fullName',
        regFieldId: 'regNo',
        emailFieldId: 'email',
        emailSubject: 'Award Nomination Certificate',
        emailBody: 'Thank you {{Participant Name}} for your nomination.',
        autoMatchTextColor: true,
        detectedPrimaryTextColor: DEFAULT_CERT_PRIMARY_TEXT_COLOR,
        fields: createDefaultCertificateFields(DEFAULT_CERT_PRIMARY_TEXT_COLOR),
      },
    },
  ];

  const demoRecords: FormRecord[] = [
    {
      id: 'rec-demo-101',
      formId: 'form-demo-ai-summit',
      submittedAt: '2026-11-23T09:14:00Z',
      status: 'Verified',
      syncState: 'Synced',
      certificateStatus: 'Sent',
      certificateId: 'CERT-HIT-CI-2026-MO101-A9K2',
      certificateSentAt: '2026-11-23T09:15:00Z',
      isSample: true,
      data: {
        fullName: 'Zara Mansoor',
        regNo: 'CS-2026-042',
        cnic: '16101-2345678-9',
        department: 'Computer Science',
        semester: '6th',
        section: 'A',
        whatsapp: '+92 300 4112290',
        email: 'zara.mansoor@horizon-demo.edu',
      },
    },
    {
      id: 'rec-demo-102',
      formId: 'form-demo-ai-summit',
      submittedAt: '2026-11-23T10:02:00Z',
      status: 'Pending',
      syncState: 'Synced',
      certificateStatus: 'Pending',
      isSample: true,
      data: {
        fullName: 'Muhammad Abdul Rehman Bin Siddiqui',
        regNo: 'SE-2026-087',
        cnic: '17301-8765432-1',
        department: 'Software Engineering',
        semester: '6th',
        section: 'B',
        whatsapp: '+92 333 9821145',
        email: 'abdul.rehman@horizon-demo.edu',
      },
    },
    {
      id: 'rec-demo-103',
      formId: 'form-demo-ai-summit',
      submittedAt: '2026-11-23T11:45:00Z',
      status: 'Verified',
      syncState: 'Synced',
      certificateStatus: 'Pending',
      isSample: true,
      data: {
        fullName: 'Hina Khalid',
        regNo: 'EE-2026-019',
        cnic: '16102-3456789-2',
        department: 'Electrical Engineering',
        semester: '4th',
        section: 'A',
        whatsapp: '+92 321 7743120',
        email: 'hina.khalid@horizon-demo.edu',
      },
    },
    {
      id: 'rec-demo-104',
      formId: 'form-demo-ai-summit',
      submittedAt: '2026-11-24T08:30:00Z',
      status: 'Flagged',
      syncState: 'Synced',
      certificateStatus: 'Pending',
      isSample: true,
      notes: 'Duplicate email check review',
      data: {
        fullName: 'Zara Mansoor',
        regNo: 'CS-2026-042',
        cnic: '16101-2345678-9',
        department: 'Computer Science',
        semester: '6th',
        section: 'A',
        whatsapp: '+92 300 4112290',
        email: 'zara.mansoor@horizon-demo.edu',
      },
    },
    {
      id: 'rec-demo-105',
      formId: 'form-demo-ai-summit',
      submittedAt: '2026-11-24T09:10:00Z',
      status: 'Verified',
      syncState: 'Synced',
      certificateStatus: 'Pending',
      isSample: true,
      data: {
        fullName: 'Hamza Tariq',
        regNo: 'SE-2026-045',
        cnic: '16101-9988776-5',
        department: 'Software Engineering',
        semester: '4th',
        section: 'A',
        whatsapp: '+92 300 4112299',
        email: 'hamza.tariq@horizon-demo.edu',
      },
    },
    {
      id: 'rec-demo-201',
      formId: 'form-demo-awards',
      submittedAt: '2026-11-24T09:42:00Z',
      status: 'Verified',
      syncState: 'Synced',
      certificateStatus: 'Not Enabled',
      isSample: true,
      data: {
        fullName: 'Danial Javed',
        regNo: 'AI-2026-011',
        semester: '8th',
        cgpa: '3.92',
        awardTrack: 'Open Source & Research',
        email: 'danial.javed@horizon-demo.edu',
      },
    },
  ];

  const demoContacts: DeptContact[] = [
    {
      id: 'cnt-demo-1',
      name: 'Dr. Tariq Mehmood',
      role: 'Dean, Computing & Innovation',
      category: 'Faculty',
      whatsapp: '+923005110001',
      email: 'tariq.mehmood@horizon-demo.edu',
      isSample: true,
    },
    {
      id: 'cnt-demo-2',
      name: 'Zara Mansoor',
      role: 'Class Representative — Semester 6A',
      category: 'Class Rep (CR)',
      semester: '6th',
      section: 'A',
      whatsapp: '+923004112290',
      email: 'zara.mansoor@horizon-demo.edu',
      isSample: true,
    },
    {
      id: 'cnt-demo-3',
      name: 'Omar Qasim',
      role: 'Event Operations Coordinator',
      category: 'Admin Staff',
      whatsapp: '+923215110042',
      email: 'omar.qasim@horizon-demo.edu',
      isSample: true,
    },
  ];

  const demoNotes: DeptNote[] = [
    {
      id: 'note-demo-1',
      title: 'AI & Cloud Summit Readiness',
      content:
        'Confirm auditorium AV setup, verify 80-seat cap enforcement, and send remaining pending certificates after attendance sign-in.',
      color: 'sage',
      pinned: true,
      dueDate: '2026-12-17',
      updatedAt: '2026-11-24T15:00:00Z',
      isSample: true,
      checklist: [
        { id: 'ck-d1', text: 'Verify certificate auto-fit layout for long names', done: true },
        { id: 'ck-d2', text: 'Send all pending participant certificates', done: false },
      ],
    },
  ];

  return {
    workspaceId: DEMO_WORKSPACE_ID,
    forms: demoForms,
    records: demoRecords,
    contacts: demoContacts,
    notes: demoNotes,
    settings,
    updatedAt: new Date().toISOString(),
  };
}
