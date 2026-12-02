import React, { useState } from 'react';
import {
  Building2,
  CheckCircle2,
  GraduationCap,
  Plus,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import type { DeptForm, FormField, FormQuotaConfig, FormRecord } from '../types';
import { getCleanFieldOptions } from '../utils/formFieldValidation';
import {
  buildQuotaSummaryRows,
  normalizeFormQuotaConfig,
  normalizeQuotaKey,
  resolveQuotaFieldIds,
} from '../utils/formQuotas';

interface FormQuotaConfigPanelProps {
  form: DeptForm;
  records: FormRecord[];
  readOnly?: boolean;
  /** Hide live student counts when used by privacy-restricted Form Creator role */
  hideUsageCounts?: boolean;
  onUpdateForm: (updated: DeptForm) => void;
  onToast?: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const SUGGESTED_DEPARTMENTS = [
  'Computer Science',
  'Software Engineering',
  'Electrical Engineering',
  'Telecommunication Engineering',
  'Civil Engineering',
  'Mechanical Engineering',
  'English / Humanities',
];

const SUGGESTED_UNIVERSITIES = [
  'UET Mardan',
  'UET Peshawar',
  'Abdul Wali Khan University Mardan (AWKUM)',
  'FAST NUCES Peshawar',
  'IMSciences Peshawar',
  'CECOS University',
  'University of Peshawar',
];

export const FormQuotaConfigPanel: React.FC<FormQuotaConfigPanelProps> = ({
  form,
  records,
  readOnly = false,
  hideUsageCounts = false,
  onUpdateForm,
  onToast,
}) => {
  const cfg = normalizeFormQuotaConfig(form.quotaConfig);
  const { departmentFieldId, universityFieldId } = resolveQuotaFieldIds(form, cfg);

  const [newDeptName, setNewDeptName] = useState('');
  const [newDeptLimit, setNewDeptLimit] = useState('20');
  const [newUniName, setNewUniName] = useState('');
  const [newUniLimit, setNewUniLimit] = useState('20');

  const updateQuotaConfig = (patch: Partial<FormQuotaConfig>) => {
    const nextCfg = normalizeFormQuotaConfig({ ...cfg, ...patch });
    onUpdateForm({
      ...form,
      quotaConfig: nextCfg,
    });
  };

  const handleQuickAddField = (dimension: 'department' | 'university') => {
    if (readOnly) return;
    const isDept = dimension === 'department';
    const newFieldId = isDept
      ? `f_dept_${Date.now().toString(36).slice(-4)}`
      : `f_uni_${Date.now().toString(36).slice(-4)}`;
    const newField: FormField = isDept
      ? {
          id: newFieldId,
          label: 'Department',
          type: 'dropdown',
          required: true,
          options: SUGGESTED_DEPARTMENTS.slice(0, 5),
        }
      : {
          id: newFieldId,
          label: 'University / Institution',
          type: 'dropdown',
          required: true,
          options: SUGGESTED_UNIVERSITIES.slice(0, 5),
        };

    const nextCfg = normalizeFormQuotaConfig({
      ...cfg,
      enabled: true,
      ...(isDept
        ? { enforceDepartment: true, departmentFieldId: newFieldId }
        : { enforceUniversity: true, universityFieldId: newFieldId }),
    });

    onUpdateForm({
      ...form,
      fields: [...form.fields, newField],
      quotaConfig: nextCfg,
    });
    onToast?.(
      `Added required "${newField.label}" field and linked it to seat quotas.`,
      'success'
    );
  };

  const handleAddRule = (dimension: 'department' | 'university') => {
    if (readOnly) return;
    const rawName = (dimension === 'department' ? newDeptName : newUniName).trim();
    const rawLimit = parseInt(dimension === 'department' ? newDeptLimit : newUniLimit, 10);
    if (!rawName) {
      onToast?.(
        `Enter a ${dimension === 'department' ? 'department' : 'university'} name first.`,
        'warning'
      );
      return;
    }
    if (!Number.isFinite(rawLimit) || rawLimit < 1) {
      onToast?.('Enter a valid seat limit (minimum 1).', 'warning');
      return;
    }

    const key = normalizeQuotaKey(rawName);
    const currentList = dimension === 'department' ? cfg.departmentRules : cfg.universityRules;
    const withoutExisting = currentList.filter((r) => normalizeQuotaKey(r.name) !== key);
    const nextList = [...withoutExisting, { name: rawName, limit: Math.min(100_000, rawLimit) }];

    const linkedFieldId = dimension === 'department' ? departmentFieldId : universityFieldId;
    const nextFields = form.fields.map((f) => {
      if (f.id !== linkedFieldId || (f.type !== 'dropdown' && f.type !== 'radio')) {
        return f;
      }
      const existingOpts = getCleanFieldOptions(f.options);
      if (existingOpts.some((opt) => normalizeQuotaKey(opt) === key)) {
        return f;
      }
      return {
        ...f,
        options: [...existingOpts, rawName],
      };
    });

    const nextCfg = normalizeFormQuotaConfig({
      ...cfg,
      ...(dimension === 'department'
        ? { departmentRules: nextList }
        : { universityRules: nextList }),
    });
    onUpdateForm({
      ...form,
      fields: nextFields,
      quotaConfig: nextCfg,
    });

    if (dimension === 'department') {
      setNewDeptName('');
      setNewDeptLimit(String(cfg.defaultDepartmentLimit || 20));
    } else {
      setNewUniName('');
      setNewUniLimit(String(cfg.defaultUniversityLimit || 20));
    }
  };

  const handleRemoveRule = (dimension: 'department' | 'university', name: string) => {
    if (readOnly) return;
    const key = normalizeQuotaKey(name);
    if (dimension === 'department') {
      updateQuotaConfig({
        departmentRules: cfg.departmentRules.filter((r) => normalizeQuotaKey(r.name) !== key),
      });
    } else {
      updateQuotaConfig({
        universityRules: cfg.universityRules.filter((r) => normalizeQuotaKey(r.name) !== key),
      });
    }
  };

  const handleUpdateRuleLimit = (
    dimension: 'department' | 'university',
    name: string,
    nextVal: string
  ) => {
    if (readOnly) return;
    const n = parseInt(nextVal, 10);
    if (!Number.isFinite(n) || n < 1) return;
    const key = normalizeQuotaKey(name);
    if (dimension === 'department') {
      updateQuotaConfig({
        departmentRules: cfg.departmentRules.map((r) =>
          normalizeQuotaKey(r.name) === key ? { ...r, limit: Math.min(100_000, n) } : r
        ),
      });
    } else {
      updateQuotaConfig({
        universityRules: cfg.universityRules.map((r) =>
          normalizeQuotaKey(r.name) === key ? { ...r, limit: Math.min(100_000, n) } : r
        ),
      });
    }
  };

  const deptField = departmentFieldId
    ? form.fields.find((f) => f.id === departmentFieldId)
    : undefined;
  const uniField = universityFieldId
    ? form.fields.find((f) => f.id === universityFieldId)
    : undefined;

  const deptOptionSuggestions =
    deptField && (deptField.type === 'dropdown' || deptField.type === 'radio')
      ? getCleanFieldOptions(deptField.options)
      : SUGGESTED_DEPARTMENTS;

  const uniOptionSuggestions =
    uniField && (uniField.type === 'dropdown' || uniField.type === 'radio')
      ? getCleanFieldOptions(uniField.options)
      : SUGGESTED_UNIVERSITIES;

  const deptRows = hideUsageCounts ? [] : buildQuotaSummaryRows(form, records, 'department');
  const uniRows = hideUsageCounts ? [] : buildQuotaSummaryRows(form, records, 'university');

  const selectableFields = form.fields.filter(
    (f) => f.type === 'dropdown' || f.type === 'radio' || f.type === 'text'
  );

  return (
    <div
      data-testid="form-quota-config-card"
      className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-4"
    >
      {/* Header & Master Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex items-start gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-[var(--brand-soft-bg)] border border-[var(--brand-border)] text-[var(--brand-primary)] flex items-center justify-center shrink-0">
            <Users className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Department &amp; University Seat Quotas (First-Come, First-Served)
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Set maximum seats per Department, per University, or both. Once a department or university fills its quota, new registrations from it close automatically.
            </p>
          </div>
        </div>

        <label className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 cursor-pointer shrink-0 self-start sm:self-center">
          <input
            type="checkbox"
            data-testid="quota-master-toggle"
            disabled={readOnly}
            checked={cfg.enabled}
            onChange={(e) => {
              const enabled = e.target.checked;
              updateQuotaConfig({
                enabled,
                ...(enabled && !cfg.enforceDepartment && !cfg.enforceUniversity
                  ? { enforceDepartment: true, defaultDepartmentLimit: 20 }
                  : {}),
              });
            }}
            className="w-4 h-4 accent-[var(--brand-primary)]"
          />
          <span className="text-xs font-semibold text-slate-800 whitespace-nowrap">
            {cfg.enabled ? 'Quotas Active' : 'Enable Quotas'}
          </span>
        </label>
      </div>

      {cfg.enabled && (
        <div className="space-y-4 pt-1">
          {/* Mode Selector: Department / University / Both */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {/* === Department Quota Column === */}
            <div
              data-testid="quota-department-card"
              className={`rounded-xl border p-3.5 space-y-3 transition-colors ${
                cfg.enforceDepartment
                  ? 'bg-white border-[var(--brand-border)] shadow-2xs'
                  : 'bg-white/60 border-slate-200'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <GraduationCap className="w-4 h-4 text-[var(--brand-primary)]" />
                  <span className="text-xs font-bold text-slate-900">Per-Department Limit</span>
                </div>
                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="quota-enforce-department-toggle"
                    disabled={readOnly}
                    checked={cfg.enforceDepartment}
                    onChange={(e) =>
                      updateQuotaConfig({
                        enforceDepartment: e.target.checked,
                        ...(e.target.checked &&
                        cfg.defaultDepartmentLimit === null &&
                        cfg.departmentRules.length === 0
                          ? { defaultDepartmentLimit: 20 }
                          : {}),
                      })
                    }
                    className="w-3.5 h-3.5 accent-[var(--brand-primary)]"
                  />
                  <span>{cfg.enforceDepartment ? 'On' : 'Off'}</span>
                </label>
              </div>

              {cfg.enforceDepartment && (
                <div className="space-y-3">
                  {/* Linked Field + Quick Add */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="quota-dept-default"
                        className="block text-[11px] font-semibold text-slate-700 mb-1"
                      >
                        Default Limit / Dept
                      </label>
                      <input
                        id="quota-dept-default"
                        data-testid="quota-dept-default-input"
                        type="number"
                        min={1}
                        disabled={readOnly}
                        placeholder="e.g., 20"
                        value={cfg.defaultDepartmentLimit ?? ''}
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          if (!raw) {
                            updateQuotaConfig({ defaultDepartmentLimit: null });
                            return;
                          }
                          const n = parseInt(raw, 10);
                          if (Number.isFinite(n) && n >= 1) {
                            updateQuotaConfig({ defaultDepartmentLimit: n });
                          }
                        }}
                        className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-mono-tabular text-slate-900"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="quota-dept-field"
                        className="block text-[11px] font-semibold text-slate-700 mb-1"
                      >
                        Department Field
                      </label>
                      {selectableFields.length > 0 && departmentFieldId ? (
                        <select
                          id="quota-dept-field"
                          disabled={readOnly}
                          value={departmentFieldId}
                          onChange={(e) =>
                            updateQuotaConfig({ departmentFieldId: e.target.value || undefined })
                          }
                          className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                        >
                          {selectableFields.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <button
                          type="button"
                          data-testid="quota-quick-add-dept-field"
                          disabled={readOnly}
                          onClick={() => handleQuickAddField('department')}
                          className="w-full min-h-[38px] px-2.5 rounded-lg border border-dashed border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] text-[11px] font-semibold inline-flex items-center justify-center gap-1 hover:bg-[var(--brand-primary)] hover:text-white transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add Department Field
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Custom Per-Department Rules */}
                  <div className="space-y-2 pt-1 border-t border-slate-100">
                    <p className="text-[11px] font-semibold text-slate-600">
                      Specific Department Caps (Optional Overrides)
                    </p>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        list="quota-dept-suggestions"
                        data-testid="quota-dept-rule-name"
                        disabled={readOnly}
                        value={newDeptName}
                        onChange={(e) => setNewDeptName(e.target.value)}
                        placeholder="e.g., Computer Science"
                        className="flex-1 min-w-0 min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                      />
                      <datalist id="quota-dept-suggestions">
                        {deptOptionSuggestions.map((opt) => (
                          <option key={opt} value={opt} />
                        ))}
                      </datalist>
                      <input
                        type="number"
                        min={1}
                        data-testid="quota-dept-rule-limit"
                        disabled={readOnly}
                        value={newDeptLimit}
                        onChange={(e) => setNewDeptLimit(e.target.value)}
                        placeholder="Seats"
                        className="w-18 min-h-[36px] rounded-lg border border-slate-200 bg-white px-2 text-xs font-mono-tabular text-slate-900"
                      />
                      <button
                        type="button"
                        data-testid="quota-dept-rule-add-btn"
                        disabled={readOnly}
                        onClick={() => handleAddRule('department')}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add
                      </button>
                    </div>

                    {cfg.departmentRules.length > 0 && (
                      <div className="space-y-1.5">
                        {cfg.departmentRules.map((rule) => (
                          <div
                            key={rule.name}
                            className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs"
                          >
                            <span className="font-medium text-slate-800 truncate">{rule.name}</span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <input
                                type="number"
                                min={1}
                                disabled={readOnly}
                                value={rule.limit}
                                onChange={(e) =>
                                  handleUpdateRuleLimit('department', rule.name, e.target.value)
                                }
                                aria-label={`Seat limit for ${rule.name}`}
                                className="w-16 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-mono-tabular text-slate-900"
                              />
                              <span className="text-[10px] text-slate-500">seats</span>
                              {!readOnly && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveRule('department', rule.name)}
                                  aria-label={`Remove ${rule.name} limit`}
                                  className="w-6 h-6 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* === University Quota Column === */}
            <div
              data-testid="quota-university-card"
              className={`rounded-xl border p-3.5 space-y-3 transition-colors ${
                cfg.enforceUniversity
                  ? 'bg-white border-[var(--brand-border)] shadow-2xs'
                  : 'bg-white/60 border-slate-200'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-[var(--brand-primary)]" />
                  <span className="text-xs font-bold text-slate-900">Per-University Limit</span>
                </div>
                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    data-testid="quota-enforce-university-toggle"
                    disabled={readOnly}
                    checked={cfg.enforceUniversity}
                    onChange={(e) =>
                      updateQuotaConfig({
                        enforceUniversity: e.target.checked,
                        ...(e.target.checked &&
                        cfg.defaultUniversityLimit === null &&
                        cfg.universityRules.length === 0
                          ? { defaultUniversityLimit: 20 }
                          : {}),
                      })
                    }
                    className="w-3.5 h-3.5 accent-[var(--brand-primary)]"
                  />
                  <span>{cfg.enforceUniversity ? 'On' : 'Off'}</span>
                </label>
              </div>

              {cfg.enforceUniversity && (
                <div className="space-y-3">
                  {/* Linked Field + Quick Add */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="quota-uni-default"
                        className="block text-[11px] font-semibold text-slate-700 mb-1"
                      >
                        Default Limit / Univ
                      </label>
                      <input
                        id="quota-uni-default"
                        data-testid="quota-uni-default-input"
                        type="number"
                        min={1}
                        disabled={readOnly}
                        placeholder="e.g., 20"
                        value={cfg.defaultUniversityLimit ?? ''}
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          if (!raw) {
                            updateQuotaConfig({ defaultUniversityLimit: null });
                            return;
                          }
                          const n = parseInt(raw, 10);
                          if (Number.isFinite(n) && n >= 1) {
                            updateQuotaConfig({ defaultUniversityLimit: n });
                          }
                        }}
                        className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-mono-tabular text-slate-900"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="quota-uni-field"
                        className="block text-[11px] font-semibold text-slate-700 mb-1"
                      >
                        University Field
                      </label>
                      {selectableFields.length > 0 && universityFieldId ? (
                        <select
                          id="quota-uni-field"
                          disabled={readOnly}
                          value={universityFieldId}
                          onChange={(e) =>
                            updateQuotaConfig({ universityFieldId: e.target.value || undefined })
                          }
                          className="w-full min-h-[38px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                        >
                          {selectableFields.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <button
                          type="button"
                          data-testid="quota-quick-add-uni-field"
                          disabled={readOnly}
                          onClick={() => handleQuickAddField('university')}
                          className="w-full min-h-[38px] px-2.5 rounded-lg border border-dashed border-[var(--brand-primary)] bg-[var(--brand-soft-bg)] text-[var(--brand-text-on-soft)] text-[11px] font-semibold inline-flex items-center justify-center gap-1 hover:bg-[var(--brand-primary)] hover:text-white transition-colors"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add University Field
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Custom Per-University Rules */}
                  <div className="space-y-2 pt-1 border-t border-slate-100">
                    <p className="text-[11px] font-semibold text-slate-600">
                      Specific University Caps (Optional Overrides)
                    </p>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        list="quota-uni-suggestions"
                        data-testid="quota-uni-rule-name"
                        disabled={readOnly}
                        value={newUniName}
                        onChange={(e) => setNewUniName(e.target.value)}
                        placeholder="e.g., UET Mardan"
                        className="flex-1 min-w-0 min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-900"
                      />
                      <datalist id="quota-uni-suggestions">
                        {uniOptionSuggestions.map((opt) => (
                          <option key={opt} value={opt} />
                        ))}
                      </datalist>
                      <input
                        type="number"
                        min={1}
                        data-testid="quota-uni-rule-limit"
                        disabled={readOnly}
                        value={newUniLimit}
                        onChange={(e) => setNewUniLimit(e.target.value)}
                        placeholder="Seats"
                        className="w-18 min-h-[36px] rounded-lg border border-slate-200 bg-white px-2 text-xs font-mono-tabular text-slate-900"
                      />
                      <button
                        type="button"
                        data-testid="quota-uni-rule-add-btn"
                        disabled={readOnly}
                        onClick={() => handleAddRule('university')}
                        className="min-h-[36px] px-2.5 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-1 shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add
                      </button>
                    </div>

                    {cfg.universityRules.length > 0 && (
                      <div className="space-y-1.5">
                        {cfg.universityRules.map((rule) => (
                          <div
                            key={rule.name}
                            className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs"
                          >
                            <span className="font-medium text-slate-800 truncate">{rule.name}</span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <input
                                type="number"
                                min={1}
                                disabled={readOnly}
                                value={rule.limit}
                                onChange={(e) =>
                                  handleUpdateRuleLimit('university', rule.name, e.target.value)
                                }
                                aria-label={`Seat limit for ${rule.name}`}
                                className="w-16 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-mono-tabular text-slate-900"
                              />
                              <span className="text-[10px] text-slate-500">seats</span>
                              {!readOnly && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveRule('university', rule.name)}
                                  aria-label={`Remove ${rule.name} limit`}
                                  className="w-6 h-6 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 flex items-center justify-center"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Custom Quota Full Message */}
          <div>
            <label
              htmlFor="quota-full-msg"
              className="block text-xs font-semibold text-slate-700 mb-1"
            >
              Custom Quota Full Notice (Optional)
            </label>
            <input
              id="quota-full-msg"
              type="text"
              disabled={readOnly}
              value={cfg.fullMessage || ''}
              onChange={(e) => updateQuotaConfig({ fullMessage: e.target.value })}
              placeholder="Seats for your department/university are full (first-come, first-served)."
              className="w-full min-h-[38px] rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900"
            />
          </div>

          {/* Live Quota Progress Breakdown (Admin Only — hidden in privacy-restricted Form Creator mode) */}
          {!hideUsageCounts && (deptRows.length > 0 || uniRows.length > 0) && (
            <div
              data-testid="quota-live-utilization-panel"
              className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span className="text-xs font-bold text-slate-900">
                    Live Seat Fill Status (First-Come, First-Served)
                  </span>
                </div>
                <span className="text-[11px] text-slate-500">Auto-updates on every registration</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {deptRows.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                      Departments
                    </p>
                    {deptRows.map((row) => {
                      const pct =
                        row.limit && row.limit > 0
                          ? Math.min(100, Math.round((row.used / row.limit) * 100))
                          : 0;
                      return (
                        <div
                          key={`dept-${row.normalizedKey}`}
                          className="rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-2 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-slate-800 truncate">{row.name}</span>
                            <span
                              className={`font-mono-tabular font-bold shrink-0 ${
                                row.full ? 'text-red-600' : 'text-emerald-700'
                              }`}
                            >
                              {row.used}/{row.limit ?? '∞'} {row.full ? '· FULL' : ''}
                            </span>
                          </div>
                          {row.limit && (
                            <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  row.full
                                    ? 'bg-red-500'
                                    : pct >= 80
                                      ? 'bg-amber-500'
                                      : 'bg-[var(--brand-primary)]'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {uniRows.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                      Universities
                    </p>
                    {uniRows.map((row) => {
                      const pct =
                        row.limit && row.limit > 0
                          ? Math.min(100, Math.round((row.used / row.limit) * 100))
                          : 0;
                      return (
                        <div
                          key={`uni-${row.normalizedKey}`}
                          className="rounded-lg border border-slate-100 bg-slate-50/70 px-2.5 py-2 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-slate-800 truncate">{row.name}</span>
                            <span
                              className={`font-mono-tabular font-bold shrink-0 ${
                                row.full ? 'text-red-600' : 'text-emerald-700'
                              }`}
                            >
                              {row.used}/{row.limit ?? '∞'} {row.full ? '· FULL' : ''}
                            </span>
                          </div>
                          {row.limit && (
                            <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all ${
                                  row.full
                                    ? 'bg-red-500'
                                    : pct >= 80
                                      ? 'bg-amber-500'
                                      : 'bg-[var(--brand-primary)]'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {hideUsageCounts && (
            <p className="text-[11px] text-slate-500 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
              First-come, first-served limits are enforced automatically on the public registration link.
            </p>
          )}
        </div>
      )}
    </div>
  );
};
