import nodemailer, { type Transporter } from 'nodemailer';

export interface SendMailOptions {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** When true (e.g., temporary passwords / account credentials), the body is NEVER written to logs. */
  sensitive?: boolean;
}

export interface SendMailResult {
  status: 'SENT' | 'DEV_CONSOLE' | 'FAILED';
  sent: boolean;
  effectiveTo: string;
  effectiveSubject: string;
  reason?: string;
}

export function isSmtpConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST?.trim() && (process.env.MAIL_FROM?.trim() || process.env.SMTP_USER?.trim()));
}

let cachedTransporter: Transporter | null = null;
let cachedKey = '';

function getTransporter(): Transporter | null {
  if (!isSmtpConfigured()) return null;
  const host = process.env.SMTP_HOST!.trim();
  const port = Number(process.env.SMTP_PORT) || 587;
  const user = process.env.SMTP_USER?.trim() || '';
  const pass = process.env.SMTP_PASS || '';
  const key = `${host}:${port}:${user}`;
  if (!cachedTransporter || cachedKey !== key) {
    cachedTransporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      ...(user ? { auth: { user, pass } } : {}),
    });
    cachedKey = key;
  }
  return cachedTransporter;
}

export function resolveMailDestination(originalTo: string, originalSubject: string): {
  effectiveTo: string;
  effectiveSubject: string;
  redirected: boolean;
} {
  const redirect = process.env.MAIL_REDIRECT_TO?.trim();
  if (redirect) {
    return {
      effectiveTo: redirect,
      effectiveSubject: `[To: ${originalTo}] ${originalSubject}`,
      redirected: true,
    };
  }
  return {
    effectiveTo: originalTo,
    effectiveSubject: originalSubject,
    redirected: false,
  };
}

/**
 * Shared institutional mailer using Nodemailer.
 * - Honors MAIL_REDIRECT_TO by redirecting all mail to the configured address and tagging the original recipient in the subject.
 * - If SMTP is not configured, logs non-sensitive messages in development only.
 *   Sensitive messages (passwords / credentials) NEVER log their body in any environment.
 */
export async function sendMail(options: SendMailOptions): Promise<SendMailResult> {
  const { effectiveTo, effectiveSubject } = resolveMailDestination(options.to, options.subject);
  const mailFrom = process.env.MAIL_FROM?.trim() || process.env.SMTP_USER?.trim() || 'no-reply@vvce.ac.in';

  const transporter = getTransporter();
  if (!transporter) {
    const isProduction = process.env.NODE_ENV === 'production';
    if (!isProduction) {
      if (options.sensitive) {
        console.log(
          [
            '================ DEV EMAIL (not sent, body redacted) ================',
            `From:    ${mailFrom}`,
            `To:      ${effectiveTo}`,
            `Subject: ${effectiveSubject}`,
            'Body:    [REDACTED — sensitive credential email is never written to logs]',
            '=====================================================================',
          ].join('\n')
        );
      } else {
        console.log(
          [
            '================ DEV EMAIL (not sent) ================',
            `From:    ${mailFrom}`,
            `To:      ${effectiveTo}`,
            `Subject: ${effectiveSubject}`,
            '------------------------------------------------------',
            options.text,
            '======================================================',
          ].join('\n')
        );
      }
    }
    return {
      status: 'DEV_CONSOLE',
      sent: false,
      effectiveTo,
      effectiveSubject,
      reason: 'SMTP not configured',
    };
  }

  try {
    await transporter.sendMail({
      from: mailFrom,
      to: effectiveTo,
      subject: effectiveSubject,
      text: options.text,
      ...(options.html ? { html: options.html } : {}),
    });
    return {
      status: 'SENT',
      sent: true,
      effectiveTo,
      effectiveSubject,
    };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message.slice(0, 220) : 'SMTP delivery failed';
    console.error('SMTP email delivery failed:', reason);
    return {
      status: 'FAILED',
      sent: false,
      effectiveTo,
      effectiveSubject,
      reason,
    };
  }
}

export function buildAccountEmailHtml(params: {
  heading: string;
  recipientName: string;
  intro: string;
  details: Array<{ label: string; value: string }>;
  footerNote: string;
}): string {
  const escape = (v: string) =>
    String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const rows = params.details
    .map(
      (d) =>
        `<tr><td style="padding:8px 12px;color:#64748B;font-size:13px;border-bottom:1px solid #E2E8F0;width:40%;">${escape(
          d.label
        )}</td><td style="padding:8px 12px;color:#0F294A;font-weight:700;font-size:13px;border-bottom:1px solid #E2E8F0;font-family:monospace;">${escape(
          d.value
        )}</td></tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:24px;background:#F1F5F9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <div style="max-width:580px;margin:0 auto;background:#FFFFFF;border-radius:12px;overflow:hidden;border:1px solid #CBD5E1;">
    <div style="background:#0F294A;padding:20px 24px;border-bottom:4px solid #C88A1E;">
      <div style="color:#F5C26B;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;">VVCE SmartCampus · Account Security</div>
      <h1 style="margin:6px 0 0;color:#FFFFFF;font-size:19px;font-weight:700;">${escape(params.heading)}</h1>
    </div>
    <div style="padding:24px;">
      <p style="margin:0 0 12px;color:#1E293B;font-size:14px;">Dear <strong>${escape(params.recipientName)}</strong>,</p>
      <p style="margin:0 0 16px;color:#475569;font-size:14px;line-height:1.5;">${escape(params.intro)}</p>
      <table style="width:100%;border-collapse:collapse;border:1px solid #E2E8F0;border-radius:8px;overflow:hidden;">
        ${rows}
      </table>
      <p style="margin:20px 0 0;color:#64748B;font-size:12px;line-height:1.5;">${escape(params.footerNote)}</p>
    </div>
  </div>
</body>
</html>`;
}
