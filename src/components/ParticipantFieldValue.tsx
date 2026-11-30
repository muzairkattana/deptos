import React from 'react';
import { Mail, MessageSquare } from 'lucide-react';
import type { FormField } from '../types';
import {
  buildParticipantMailtoUrl,
  buildWhatsAppChatUrl,
  isEmailFormField,
  isEmailValue,
  isLikelyPhoneValue,
  isPhoneFormField,
} from '../utils/deptLogic';

interface ParticipantFieldValueProps {
  field: Pick<FormField, 'id' | 'label' | 'type'>;
  value?: string;
  className?: string;
}

const NON_PHONE_FIELD_RE =
  /\b(reg|registration|roll|cnic|seat|room|semester|cgpa|gpa|fee|amount|age|year|id)\b/i;

export const ParticipantFieldValue: React.FC<ParticipantFieldValueProps> = ({
  field,
  value,
  className = '',
}) => {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return <>—</>;

  const fieldText = `${field.id} ${field.label}`;
  const isNonPhoneField = field.type !== 'phone' && NON_PHONE_FIELD_RE.test(fieldText);

  if (!isNonPhoneField && (isPhoneFormField(field) || isLikelyPhoneValue(trimmed))) {
    const waUrl = buildWhatsAppChatUrl(trimmed);
    if (waUrl) {
      return (
        <a
          href={waUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={`Open WhatsApp chat with ${trimmed}`}
          className={`inline-flex items-center gap-1 text-emerald-700 hover:text-emerald-800 hover:underline font-mono-tabular max-w-full ${className}`}
        >
          <MessageSquare className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{trimmed}</span>
        </a>
      );
    }
  }

  if (isEmailFormField(field) || isEmailValue(trimmed)) {
    const mailtoUrl = buildParticipantMailtoUrl(trimmed);
    if (mailtoUrl) {
      return (
        <a
          href={mailtoUrl}
          onClick={(e) => e.stopPropagation()}
          title={`Send email to ${trimmed}`}
          className={`inline-flex items-center gap-1 text-[var(--brand-primary)] hover:underline max-w-full ${className}`}
        >
          <Mail className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{trimmed}</span>
        </a>
      );
    }
  }

  return <>{trimmed}</>;
};
