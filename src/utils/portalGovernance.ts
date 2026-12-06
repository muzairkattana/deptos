import type { StaffRoleId, UniversityRegistryState } from '../types';

export type PortalTierId =
  | 'university_admin'
  | 'department_admin'
  | 'staff_attendance'
  | 'staff_form_creator'
  | 'staff_coordinator';

export interface PortalRoleCapabilities {
  manageDepartments: boolean;
  lockUniversityBranding: boolean;
  manageForms: boolean;
  viewFullRecords: boolean;
  takeAttendance: boolean;
  issueCertificates: boolean;
  manageStaff: boolean;
  viewLiveDevices: boolean;
}

export interface PortalRoleResponsibility {
  id: PortalTierId;
  tierLabel: string;
  title: string;
  shortTitle: string;
  scopeSummary: string;
  responsibilities: string[];
  privacyBoundary: string;
  capabilities: PortalRoleCapabilities;
}

export const PORTAL_ROLE_MATRIX: PortalRoleResponsibility[] = [
  {
    id: 'university_admin',
    tierLabel: 'Tier 1 · University',
    title: 'University Super Admin',
    shortTitle: 'University Admin',
    scopeSummary: 'All University & Department Portals',
    responsibilities: [
      'Create, pause, update credentials, or delete any Department Portal',
      'Control official University logo, accent theme, and report letterhead lock',
      'Run University-Wide Central Forms (Convocation, Admissions, Scholarships)',
      'Audit connected devices and revoke compromised portal sessions remotely',
    ],
    privacyBoundary:
      'Full institutional governance with isolated workspaces per department and a separate University Central workspace.',
    capabilities: {
      manageDepartments: true,
      lockUniversityBranding: true,
      manageForms: true,
      viewFullRecords: true,
      takeAttendance: true,
      issueCertificates: true,
      manageStaff: true,
      viewLiveDevices: true,
    },
  },
  {
    id: 'department_admin',
    tierLabel: 'Tier 2 · Department',
    title: 'Department Portal Admin',
    shortTitle: 'Department Admin',
    scopeSummary: 'Assigned Department Workspace Only',
    responsibilities: [
      'Build departmental registration & instant seminar certificate forms with seat quotas',
      'Verify participant records, track fees, export official PDF/Excel sheets, and send emails',
      'Operate QR attendance desks and delegate scoped Staff accounts for events',
      'Monitor staff activity logs and revoke active staff devices within their department',
    ],
    privacyBoundary:
      'Strictly isolated to one department workspace. Cannot access other departments or override locked University branding.',
    capabilities: {
      manageDepartments: false,
      lockUniversityBranding: false,
      manageForms: true,
      viewFullRecords: true,
      takeAttendance: true,
      issueCertificates: true,
      manageStaff: true,
      viewLiveDevices: true,
    },
  },
  {
    id: 'staff_attendance',
    tierLabel: 'Tier 3 · Delegated Staff',
    title: 'Attendance Officer',
    shortTitle: 'Attendance Staff',
    scopeSummary: 'Assigned Event Attendance Only',
    responsibilities: [
      'Scan participant QR verification passes continuously at event check-in gates',
      'Mark manual Present/Absent check-ins with real-time department breakdown counts',
      'View only assigned event forms scoped by the Department Admin',
    ],
    privacyBoundary:
      '4-Field Privacy Shield: Sees Name, Registration No, Semester, and Department only. CNIC, phone, email, payments, and notes stay hidden.',
    capabilities: {
      manageDepartments: false,
      lockUniversityBranding: false,
      manageForms: false,
      viewFullRecords: false,
      takeAttendance: true,
      issueCertificates: false,
      manageStaff: false,
      viewLiveDevices: false,
    },
  },
  {
    id: 'staff_form_creator',
    tierLabel: 'Tier 3 · Delegated Staff',
    title: 'Form Creator',
    shortTitle: 'Form Creator',
    scopeSummary: 'Form Authoring & Share Links Only',
    responsibilities: [
      'Design form questions, seat caps, deadlines, and closed-form notices',
      'Publish shareable links, projector QR codes, and printable posters',
      'Open, pause, or close assigned forms without viewing student responses',
    ],
    privacyBoundary:
      'Zero Student Data Access: Submitted participant tables, contacts, payments, certificates, and admin settings stay completely hidden.',
    capabilities: {
      manageDepartments: false,
      lockUniversityBranding: false,
      manageForms: true,
      viewFullRecords: false,
      takeAttendance: false,
      issueCertificates: false,
      manageStaff: false,
      viewLiveDevices: false,
    },
  },
  {
    id: 'staff_coordinator',
    tierLabel: 'Tier 3 · Delegated Staff',
    title: 'Event Coordinator (Dual Staff)',
    shortTitle: 'Event Coordinator',
    scopeSummary: 'Assigned Event Forms + Gate Check-In',
    responsibilities: [
      'Configure assigned event forms, deadlines, and QR check-in gates together',
      'Run hands-free QR badge check-in and manual attendance toggles during events',
      'All actions are recorded in the Department Audit Log with device metadata',
    ],
    privacyBoundary:
      'Privacy-Protected Dual Mode: Full student responses, CNIC, phone, email, fee records, and workspace settings remain hidden.',
    capabilities: {
      manageDepartments: false,
      lockUniversityBranding: false,
      manageForms: true,
      viewFullRecords: false,
      takeAttendance: true,
      issueCertificates: false,
      manageStaff: false,
      viewLiveDevices: false,
    },
  },
];

export function resolveActivePortalRole(context: {
  isStaffPortal: boolean;
  staffRole?: StaffRoleId | null;
  isDepartmentPortal: boolean;
}): PortalRoleResponsibility {
  if (context.isStaffPortal) {
    if (context.staffRole === 'form_creator') {
      return PORTAL_ROLE_MATRIX.find((r) => r.id === 'staff_form_creator')!;
    }
    if (context.staffRole === 'event_coordinator') {
      return PORTAL_ROLE_MATRIX.find((r) => r.id === 'staff_coordinator')!;
    }
    return PORTAL_ROLE_MATRIX.find((r) => r.id === 'staff_attendance')!;
  }
  if (context.isDepartmentPortal) {
    return PORTAL_ROLE_MATRIX.find((r) => r.id === 'department_admin')!;
  }
  return PORTAL_ROLE_MATRIX.find((r) => r.id === 'university_admin')!;
}

export interface UniversityGovernanceHealth {
  totalDepartments: number;
  activeDepartments: number;
  pausedDepartments: number;
  missingCredentialsCount: number;
  missingCredentialsNames: string[];
  brandingLocked: boolean;
}

export function evaluateUniversityGovernanceHealth(
  registry: UniversityRegistryState
): UniversityGovernanceHealth {
  const departments = registry.departments || [];
  let activeDepartments = 0;
  let pausedDepartments = 0;
  const missingCredentialsNames: string[] = [];

  for (const dept of departments) {
    if (dept.active) activeDepartments += 1;
    else pausedDepartments += 1;

    if (!dept.email?.trim() || !dept.passwordHash?.trim()) {
      missingCredentialsNames.push(dept.departmentName);
    }
  }

  return {
    totalDepartments: departments.length,
    activeDepartments,
    pausedDepartments,
    missingCredentialsCount: missingCredentialsNames.length,
    missingCredentialsNames,
    brandingLocked: Boolean(registry.universityBranding?.lockBrandingForDepartments),
  };
}
