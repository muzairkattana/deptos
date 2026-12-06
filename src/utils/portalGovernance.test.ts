import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateUniversityGovernanceHealth,
  PORTAL_ROLE_MATRIX,
  resolveActivePortalRole,
} from './portalGovernance';
import { createDefaultUniversityRegistry } from './universityAdmin';
import { DEFAULT_SETTINGS } from '../data/seedData';

test('PORTAL_ROLE_MATRIX defines clear non-overlapping privilege boundaries across all 3 tiers', () => {
  assert.equal(PORTAL_ROLE_MATRIX.length, 5);

  const uni = PORTAL_ROLE_MATRIX.find((r) => r.id === 'university_admin')!;
  const dept = PORTAL_ROLE_MATRIX.find((r) => r.id === 'department_admin')!;
  const att = PORTAL_ROLE_MATRIX.find((r) => r.id === 'staff_attendance')!;
  const creator = PORTAL_ROLE_MATRIX.find((r) => r.id === 'staff_form_creator')!;
  const coord = PORTAL_ROLE_MATRIX.find((r) => r.id === 'staff_coordinator')!;

  assert.equal(uni.capabilities.manageDepartments, true);
  assert.equal(uni.capabilities.lockUniversityBranding, true);

  assert.equal(dept.capabilities.manageDepartments, false);
  assert.equal(dept.capabilities.lockUniversityBranding, false);
  assert.equal(dept.capabilities.viewFullRecords, true);
  assert.equal(dept.capabilities.manageStaff, true);

  // Staff roles must never view full records or manage staff/departments
  for (const staffRole of [att, creator, coord]) {
    assert.equal(staffRole.capabilities.viewFullRecords, false);
    assert.equal(staffRole.capabilities.manageStaff, false);
    assert.equal(staffRole.capabilities.manageDepartments, false);
    assert.equal(staffRole.capabilities.issueCertificates, false);
  }
  assert.equal(att.capabilities.takeAttendance, true);
  assert.equal(att.capabilities.manageForms, false);
  assert.equal(creator.capabilities.manageForms, true);
  assert.equal(creator.capabilities.takeAttendance, false);
  assert.equal(coord.capabilities.manageForms, true);
  assert.equal(coord.capabilities.takeAttendance, true);
});

test('resolveActivePortalRole maps every session context accurately', () => {
  assert.equal(
    resolveActivePortalRole({ isStaffPortal: false, isDepartmentPortal: false }).id,
    'university_admin'
  );
  assert.equal(
    resolveActivePortalRole({ isStaffPortal: false, isDepartmentPortal: true }).id,
    'department_admin'
  );
  assert.equal(
    resolveActivePortalRole({
      isStaffPortal: true,
      staffRole: 'attendance_officer',
      isDepartmentPortal: false,
    }).id,
    'staff_attendance'
  );
  assert.equal(
    resolveActivePortalRole({
      isStaffPortal: true,
      staffRole: 'form_creator',
      isDepartmentPortal: false,
    }).id,
    'staff_form_creator'
  );
  assert.equal(
    resolveActivePortalRole({
      isStaffPortal: true,
      staffRole: 'event_coordinator',
      isDepartmentPortal: false,
    }).id,
    'staff_coordinator'
  );
});

test('evaluateUniversityGovernanceHealth accurately reports active, paused, and missing credential portals', () => {
  const base = createDefaultUniversityRegistry(DEFAULT_SETTINGS);
  const emptyHealth = evaluateUniversityGovernanceHealth(base);
  assert.equal(emptyHealth.totalDepartments, 0);
  assert.equal(emptyHealth.missingCredentialsCount, 0);

  const now = '2026-12-06T10:00:00.000Z';
  const populated = {
    ...base,
    departments: [
      {
        id: 'dept-se',
        workspaceId: 'ws-se',
        departmentName: 'Department of Software Engineering',
        shortCode: 'SE',
        refPrefix: 'UETM-SE/2026',
        hodName: 'Dr. Ali',
        coordinatorName: 'Engr. Bilal',
        email: 'se@uetm.edu.pk',
        passwordHash: 'hash-ok',
        passwordSalt: 'salt-ok',
        credentialVersion: 1,
        active: true,
        logoDataUrl: '',
        allowCustomDepartmentLogo: true,
        isPrimary: false,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'dept-ee',
        workspaceId: 'ws-ee',
        departmentName: 'Department of Electrical Engineering',
        shortCode: 'EE',
        refPrefix: 'UETM-EE/2026',
        hodName: 'Dr. Khan',
        coordinatorName: 'Engr. Sana',
        email: '',
        passwordHash: '',
        passwordSalt: '',
        credentialVersion: 1,
        active: false,
        logoDataUrl: '',
        allowCustomDepartmentLogo: true,
        isPrimary: false,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };

  const health = evaluateUniversityGovernanceHealth(populated);
  assert.equal(health.totalDepartments, 2);
  assert.equal(health.activeDepartments, 1);
  assert.equal(health.pausedDepartments, 1);
  assert.equal(health.missingCredentialsCount, 1);
  assert.deepEqual(health.missingCredentialsNames, ['Department of Electrical Engineering']);
});
