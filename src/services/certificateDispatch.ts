import type { DeptForm, DeptSettings, FormRecord } from '../types';
import { encodeUtf8ToBase64Url, extractRecordEmail } from '../utils/deptLogic';
import {
  createDefaultCertificateConfig,
  generateCertificateBundle,
  getCertificateId,
  hasUploadedCertificateTemplate,
  MISSING_CERTIFICATE_TEMPLATE_ERROR,
  normalizeCertificateConfig,
} from '../utils/certificateEngine';
import { getWorkspaceAccessToken, sendVerificationEmailViaGmail } from './workspaceAuth';
import { fetchBrevoStatus, sendBrevoSingleEmail } from './brevoClient';
import {
  estimateBase64DecodedBytes,
  sanitizeBrevoTags,
  type BrevoAttachmentInput,
} from '../utils/brevoEmailEngine';

function sanitizeHeader(v: string): string {
  return String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
}

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapB64(b64: string, width = 76): string {
  const clean = b64.replace(/\s+/g, '');
  const lines: string[] = [];
  for (let i = 0; i < clean.length; i += width) {
    lines.push(clean.slice(i, i + width));
  }
  return lines.join('\r\n');
}

function interpolateCertificateTemplate(
  template: string,
  values: {
    participantName: string;
    eventTitle: string;
    certificateId: string;
    departmentName: string;
    universityName: string;
  }
): string {
  return template
    .replace(/\{\{\s*Participant Name\s*\}\}/gi, values.participantName)
    .replace(/\{\{\s*Event Title\s*\}\}/gi, values.eventTitle)
    .replace(/\{\{\s*Certificate ID\s*\}\}/gi, values.certificateId)
    .replace(/\{\{\s*Department\s*\}\}/gi, values.departmentName)
    .replace(/\{\{\s*Organization\s*\}\}/gi, values.universityName);
}

export interface CertificateDispatchResult {
  status: 'Sent' | 'Failed';
  certificateId: string;
  recipientEmail: string;
  channel?: 'brevo' | 'gmail' | 'apps_script' | 'webhook';
  error?: string;
}

/**
 * Generates a participant's high-resolution Certificate (PDF + PNG) and dispatches it
 * through the active organization's configured email connector (Gmail OAuth, Universal
 * Google Apps Script backend, or External HTTPS Webhook).
 */
export async function dispatchParticipantCertificate(params: {
  form: DeptForm;
  record: FormRecord;
  settings: DeptSettings;
  origin?: string;
  overrideEmail?: string;
}): Promise<CertificateDispatchResult> {
  const { form, record, settings, origin, overrideEmail } = params;
  const config = normalizeCertificateConfig(
    form.certificateConfig || createDefaultCertificateConfig(form, settings)
  );

  const configuredEmailCandidate = config.emailFieldId
    ? String(record.data[config.emailFieldId] || '').trim()
    : '';
  const validConfiguredEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(configuredEmailCandidate)
    ? configuredEmailCandidate
    : '';
  const recipientEmail = (
    overrideEmail?.trim() ||
    validConfiguredEmail ||
    extractRecordEmail(record)
  ).trim();

  if (!hasUploadedCertificateTemplate(config)) {
    return {
      status: 'Failed',
      certificateId: getCertificateId(record, settings.refPrefix),
      recipientEmail,
      error: MISSING_CERTIFICATE_TEMPLATE_ERROR,
    };
  }

  const participantName =
    record.data[config.nameFieldId] ||
    record.data.fullName ||
    Object.values(record.data)[0] ||
    'Participant';

  const bundle = await generateCertificateBundle({
    form,
    record,
    settings,
    config,
    origin,
  });

  if (!recipientEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail)) {
    return {
      status: 'Failed',
      certificateId: bundle.certificateId,
      recipientEmail: '',
      error: 'Participant record does not contain a valid email address.',
    };
  }

  const subject = interpolateCertificateTemplate(
    config.emailSubject || `Your Official Certificate — ${form.title}`,
    {
      participantName,
      eventTitle: form.title,
      certificateId: bundle.certificateId,
      departmentName: settings.departmentName,
      universityName: settings.universityName,
    }
  );

  const bodyText = interpolateCertificateTemplate(
    config.emailBody ||
      `Congratulations {{Participant Name}}! Your official certificate ({{Certificate ID}}) for {{Event Title}} is attached.`,
    {
      participantName,
      eventTitle: form.title,
      certificateId: bundle.certificateId,
      departmentName: settings.departmentName,
      universityName: settings.universityName,
    }
  );

  const pngBase64 = bundle.pngDataUrl.replace(/^data:image\/\w+;base64,/, '');
  const accent = settings.accentColor || '#2563EB';
  const htmlBody = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#F8FAFC;font-family:Arial,Helvetica,sans-serif;color:#0F172A;">
    <div style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;overflow:hidden;">
      <div style="background:${escapeHtml(accent)};padding:20px 24px;color:#FFFFFF;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.06em;opacity:0.9;">${escapeHtml(settings.universityName)}</div>
        <div style="font-size:20px;font-weight:700;margin-top:4px;">${escapeHtml(settings.departmentName)}</div>
        <div style="font-size:13px;margin-top:4px;opacity:0.95;">Official Digital Certificate</div>
      </div>
      <div style="padding:24px;font-size:14px;line-height:1.6;color:#1E293B;white-space:pre-line;">
        ${escapeHtml(bodyText)}
        <div style="margin-top:18px;padding:12px 14px;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:10px;font-size:12px;color:#475569;">
          Certificate ID: <strong style="font-family:monospace;color:#0F172A;">${escapeHtml(bundle.certificateId)}</strong><br/>
          Verify online: <a href="${escapeHtml(bundle.verificationUrl)}" style="color:${escapeHtml(accent)};">${escapeHtml(bundle.verificationUrl)}</a>
        </div>
      </div>
    </div>
  </body>
</html>`;

  // Channel 0: Brevo Server Email API (best for reliable high-volume certificate delivery)
  try {
    const brevoStatus = await fetchBrevoStatus();
    if (brevoStatus.configured && brevoStatus.connected) {
      const pdfBytes = estimateBase64DecodedBytes(bundle.pdfBase64);
      const pngBytes = estimateBase64DecodedBytes(pngBase64);
      const attachments: BrevoAttachmentInput[] = [];
      if (pdfBytes > 0 && pdfBytes <= 5_800_000) {
        attachments.push({
          name: `${bundle.fileNameBase}.pdf`,
          content: bundle.pdfBase64,
        });
      }
      // Attach PNG copy only when combined payload stays safely under Brevo's size budget
      if (pngBytes > 0 && pngBytes <= 3_500_000 && pdfBytes + pngBytes <= 6_200_000) {
        attachments.push({
          name: `${bundle.fileNameBase}.png`,
          content: pngBase64,
        });
      }
      // If PDF somehow exceeded 5.8 MB, fall back to PNG if under limit
      if (attachments.length === 0 && pngBytes > 0 && pngBytes <= 5_800_000) {
        attachments.push({
          name: `${bundle.fileNameBase}.png`,
          content: pngBase64,
        });
      }

      const brevoRes = await sendBrevoSingleEmail({
        to: { email: recipientEmail, name: participantName },
        sender: {
          name: settings.departmentName || brevoStatus.defaultSenderName || 'Department Portal',
          email: brevoStatus.defaultSenderEmail || undefined,
        },
        replyTo: brevoStatus.suggestedReplyTo
          ? {
              email: brevoStatus.suggestedReplyTo,
              name: settings.departmentName || brevoStatus.defaultSenderName || undefined,
            }
          : undefined,
        subject,
        htmlContent: htmlBody,
        textContent: bodyText,
        attachments: attachments.length > 0 ? attachments : undefined,
        tags: sanitizeBrevoTags(['certificate', form.category || 'event']),
      });
      if (brevoRes.ok) {
        return {
          status: 'Sent',
          certificateId: bundle.certificateId,
          recipientEmail,
          channel: 'brevo',
        };
      }
      // If Brevo failed and no other connector is active, return Brevo's exact message
      if (!getWorkspaceAccessToken() && !settings.appsScriptUrl?.trim() && settings.externalConnectorType === 'none') {
        return {
          status: 'Failed',
          certificateId: bundle.certificateId,
          recipientEmail,
          error: brevoRes.error || 'Certificate email delivery failed.',
        };
      }
    }
  } catch {
    // Fall through to secondary channels
  }

  // Channel 1: Direct Gmail OAuth (if user signed in with Google Workspace)
  const gmailToken = getWorkspaceAccessToken();
  if (gmailToken) {
    try {
      const boundary = 'orgos_cert_mixed_59210';

      const safePdf = sanitizeHeader(`${bundle.fileNameBase}.pdf`).replace(/"/g, '');
      const safePng = sanitizeHeader(`${bundle.fileNameBase}.png`).replace(/"/g, '');
      const mime = [
        `To: ${sanitizeHeader(recipientEmail)}`,
        `Subject: ${sanitizeHeader(subject)}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/html; charset="UTF-8"',
        'Content-Transfer-Encoding: 8bit',
        '',
        htmlBody,
        '',
        `--${boundary}`,
        `Content-Type: application/pdf; name="${safePdf}"`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${safePdf}"`,
        '',
        wrapB64(bundle.pdfBase64),
        '',
        `--${boundary}`,
        `Content-Type: image/png; name="${safePng}"`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${safePng}"`,
        '',
        wrapB64(pngBase64),
        '',
        `--${boundary}--`,
      ].join('\r\n');

      await sendVerificationEmailViaGmail(encodeUtf8ToBase64Url(mime), gmailToken);
      return {
        status: 'Sent',
        certificateId: bundle.certificateId,
        recipientEmail,
        channel: 'gmail',
      };
    } catch (err) {
      return {
        status: 'Failed',
        certificateId: bundle.certificateId,
        recipientEmail,
        error: err instanceof Error ? err.message : 'Gmail certificate delivery failed.',
      };
    }
  }

  // Channel 2: Universal Google Apps Script Backend URL
  if (settings.appsScriptUrl?.trim()) {
    try {
      const res = await fetch('/api/apps-script-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookUrl: settings.appsScriptUrl.trim(),
          payload: {
            action: 'sendCertificateEmail',
            to: recipientEmail,
            subject,
            body: bodyText,
            certificateId: bundle.certificateId,
            pdfBase64: bundle.pdfBase64,
            pdfFileName: `${bundle.fileNameBase}.pdf`,
            pngBase64,
            pngFileName: `${bundle.fileNameBase}.png`,
            organizationName: settings.universityName,
            departmentName: settings.departmentName,
          },
        }),
      });
      const json = await res.json();
      if (!res.ok || json?.data?.ok === false) {
        throw new Error(json?.error || json?.data?.error || 'Apps Script email dispatch failed.');
      }
      return {
        status: 'Sent',
        certificateId: bundle.certificateId,
        recipientEmail,
        channel: 'apps_script',
      };
    } catch (err) {
      return {
        status: 'Failed',
        certificateId: bundle.certificateId,
        recipientEmail,
        error: err instanceof Error ? err.message : 'Apps Script dispatch failed.',
      };
    }
  }

  // Channel 3: External Webhook / REST Connector
  if (settings.externalConnectorType !== 'none' && settings.externalEndpointUrl?.trim()) {
    try {
      const res = await fetch('/api/connector-proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpointUrl: settings.externalEndpointUrl.trim(),
          authHeader: settings.externalAuthHeader || undefined,
          payload: {
            event: 'send_certificate',
            to: recipientEmail,
            subject,
            body: bodyText,
            certificateId: bundle.certificateId,
            pdfFileName: `${bundle.fileNameBase}.pdf`,
            pdfBase64: bundle.pdfBase64,
            verificationUrl: bundle.verificationUrl,
            organizationName: settings.universityName,
            departmentName: settings.departmentName,
          },
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || 'External connector email dispatch failed.');
      }
      return {
        status: 'Sent',
        certificateId: bundle.certificateId,
        recipientEmail,
        channel: 'webhook',
      };
    } catch (err) {
      return {
        status: 'Failed',
        certificateId: bundle.certificateId,
        recipientEmail,
        error: err instanceof Error ? err.message : 'External webhook dispatch failed.',
      };
    }
  }

  return {
    status: 'Failed',
    certificateId: bundle.certificateId,
    recipientEmail,
    error:
      'No email delivery channel is active. Configure email service, Google Workspace, Apps Script, or a webhook in Settings.',
  };
}
