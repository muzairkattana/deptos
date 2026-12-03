import React, { useEffect, useRef } from 'react';
import type { CertificateConfig, DeptForm, DeptSettings, FormRecord } from '../types';
import {
  renderCertificateToCanvas,
  resolveParticipantNameForRecord,
} from '../utils/certificateEngine';

interface CertificateGalleryPreviewProps {
  form: DeptForm;
  records: FormRecord[];
  settings: DeptSettings;
  config: CertificateConfig;
  activeIndex: number;
  onSelectIndex: (index: number) => void;
}

const MiniCertCard: React.FC<{
  form: DeptForm;
  record: FormRecord;
  index: number;
  settings: DeptSettings;
  config: CertificateConfig;
  isSelected: boolean;
  onSelect: () => void;
}> = ({ form, record, index, settings, config, isSelected, onSelect }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const name = resolveParticipantNameForRecord(record, config, index);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active || !canvasRef.current) return;
      renderCertificateToCanvas(canvasRef.current, {
        form,
        record,
        settings,
        config,
        origin: typeof window !== 'undefined' ? window.location.origin : undefined,
        showBoundingGuides: false,
      }).catch(() => {});
    }, index * 25);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [form, record, settings, config, index]);

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`group text-left rounded-xl border overflow-hidden bg-white transition-all ${
        isSelected
          ? 'border-[var(--brand-primary)] ring-2 ring-[var(--brand-primary)]/20'
          : 'border-slate-200 hover:border-slate-300'
      }`}
    >
      <div className="bg-slate-100 p-1.5">
        <canvas
          ref={canvasRef}
          className="block w-full h-auto rounded-md bg-white shadow-2xs"
        />
      </div>
      <div className="px-2.5 py-2 flex items-center justify-between gap-2 border-t border-slate-100">
        <span className="text-[11px] font-semibold text-slate-800 truncate">{name}</span>
        <span className="text-[10px] font-mono-tabular text-slate-500 shrink-0">
          #{index + 1}
        </span>
      </div>
    </button>
  );
};

export const CertificateGalleryPreview: React.FC<CertificateGalleryPreviewProps> = ({
  form,
  records,
  settings,
  config,
  activeIndex,
  onSelectIndex,
}) => {
  if (records.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-5 text-center text-xs text-slate-500">
        No registered participants yet. Once participants register, their live certificate previews
        appear here side by side.
      </div>
    );
  }

  // Show up to 6 diverse participants (including longest name if beyond first 6)
  const sampleIndices: number[] = [];
  const limit = Math.min(6, records.length);
  for (let i = 0; i < limit; i += 1) {
    sampleIndices.push(i);
  }
  if (records.length > 6) {
    let longestIdx = 0;
    let longestLen = 0;
    records.forEach((rec, idx) => {
      const n = resolveParticipantNameForRecord(rec, config, idx);
      if (n.length > longestLen) {
        longestLen = n.length;
        longestIdx = idx;
      }
    });
    if (!sampleIndices.includes(longestIdx)) {
      sampleIndices[sampleIndices.length - 1] = longestIdx;
    }
  }

  return (
    <div
      data-testid="certificate-gallery-grid"
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
    >
      {sampleIndices.map((idx) => {
        const rec = records[idx];
        if (!rec) return null;
        return (
          <MiniCertCard
            key={rec.id}
            form={form}
            record={rec}
            index={idx}
            settings={settings}
            config={config}
            isSelected={idx === activeIndex}
            onSelect={() => onSelectIndex(idx)}
          />
        );
      })}
    </div>
  );
};
