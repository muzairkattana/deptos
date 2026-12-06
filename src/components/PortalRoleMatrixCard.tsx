import React from 'react';
import { Check, Minus, ShieldCheck } from 'lucide-react';
import {
  PORTAL_ROLE_MATRIX,
  type PortalRoleCapabilities,
  type PortalRoleResponsibility,
} from '../utils/portalGovernance';

interface PortalRoleMatrixCardProps {
  mode: 'matrix' | 'active-scope';
  activeRole?: PortalRoleResponsibility;
  portalContextName?: string;
  brandingLocked?: boolean;
}

const CAPABILITY_COLUMNS: Array<{
  key: keyof PortalRoleCapabilities;
  label: string;
}> = [
  { key: 'manageDepartments', label: 'Departments' },
  { key: 'lockUniversityBranding', label: 'Uni Branding' },
  { key: 'manageForms', label: 'Forms' },
  { key: 'viewFullRecords', label: 'Full Records' },
  { key: 'takeAttendance', label: 'Attendance' },
  { key: 'issueCertificates', label: 'Certificates' },
  { key: 'manageStaff', label: 'Staff Access' },
  { key: 'viewLiveDevices', label: 'Live Devices' },
];

export const PortalRoleMatrixCard: React.FC<PortalRoleMatrixCardProps> = ({
  mode,
  activeRole,
  portalContextName,
  brandingLocked = false,
}) => {
  if (mode === 'active-scope' && activeRole) {
    return (
      <section
        data-testid="active-portal-role-card"
        aria-label="Active portal role and responsibilities"
        className="rounded-2xl bg-white border border-slate-200/90 p-5 sm:p-6 shadow-2xs space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
              <span className="font-semibold text-[var(--brand-text-on-soft)] inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                {activeRole.tierLabel}
              </span>
              <span aria-hidden="true" className="text-slate-400">·</span>
              <span>{activeRole.scopeSummary}</span>
              {portalContextName && (
                <>
                  <span aria-hidden="true" className="text-slate-400">·</span>
                  <span className="font-medium text-slate-700">{portalContextName}</span>
                </>
              )}
            </div>
            <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 mt-1">
              {activeRole.title} Responsibilities
            </h2>
          </div>

          <p className="text-xs font-medium text-slate-600 whitespace-nowrap shrink-0">
            {brandingLocked
              ? 'University branding locked by Super Admin'
              : activeRole.capabilities.lockUniversityBranding
                ? 'Full University Governance'
                : 'Workspace-Scoped Admin'}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 pt-3 border-t border-slate-100">
          {activeRole.responsibilities.map((item) => (
            <div key={item} className="flex items-start gap-2 text-xs text-slate-700 leading-relaxed">
              <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{item}</span>
            </div>
          ))}
        </div>

        <p className="text-xs text-slate-500 pt-2.5 border-t border-slate-100 leading-relaxed">
          <strong className="font-semibold text-slate-700">Privacy &amp; Isolation Boundary:</strong>{' '}
          {activeRole.privacyBoundary}
        </p>
      </section>
    );
  }

  return (
    <section
      data-testid="portal-role-matrix-card"
      aria-label="Portal role and responsibility matrix"
      className="rounded-2xl bg-white border border-slate-200/90 shadow-2xs overflow-hidden"
    >
      <div className="px-4 sm:px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm sm:text-base font-bold text-slate-900">
            3-Tier Portal Role &amp; Responsibility Matrix
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Clear separation of powers and student privacy boundaries across University, Department, and Delegated Staff portals.
          </p>
        </div>
        <p className="text-xs font-mono-tabular font-semibold text-slate-600 whitespace-nowrap shrink-0">
          3 Tiers · {PORTAL_ROLE_MATRIX.length} Portal Roles
        </p>
      </div>

      {/* Desktop Capability Matrix Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[780px]">
          <thead>
            <tr className="border-b border-slate-200/90 bg-slate-50/70 text-[11px] font-semibold text-slate-600">
              <th className="py-3 px-4 sm:px-6 w-[290px]">Portal Role &amp; Privacy Boundary</th>
              {CAPABILITY_COLUMNS.map((col) => (
                <th key={col.key} className="py-3 px-2.5 text-center whitespace-nowrap">
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {PORTAL_ROLE_MATRIX.map((role) => (
              <tr key={role.id} className="hover:bg-slate-50/60 transition-colors">
                <td className="py-3.5 px-4 sm:px-6 align-top">
                  <p className="text-[11px] font-semibold text-[var(--brand-text-on-soft)]">
                    {role.tierLabel}
                  </p>
                  <p className="text-sm font-bold text-slate-900 mt-0.5">{role.title}</p>
                  <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                    {role.privacyBoundary}
                  </p>
                </td>
                {CAPABILITY_COLUMNS.map((col) => {
                  const allowed = role.capabilities[col.key];
                  return (
                    <td key={col.key} className="py-3.5 px-2.5 text-center align-middle">
                      {allowed ? (
                        <span
                          className="inline-flex items-center justify-center gap-1 text-[11px] font-semibold text-emerald-700"
                          title={`${role.title}: Allowed`}
                        >
                          <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span className="sr-only">Allowed</span>
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center justify-center text-slate-300"
                          title={`${role.title}: Restricted`}
                        >
                          <Minus className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span className="sr-only">Restricted</span>
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
};
