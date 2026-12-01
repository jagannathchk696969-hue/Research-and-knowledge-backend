import axios from 'axios';
import { env, isBrevoConfigured } from '../config/env.js';

const BREVO_EMAIL_URL = 'https://api.brevo.com/v3/smtp/email';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Sends a transactional email via Brevo API.
 * Gracefully skips when BREVO_API_KEY is not configured so core auth/research flows never fail.
 */
async function sendTransactionalEmail({ toEmail, toName, subject, htmlContent }) {
  if (!isBrevoConfigured()) {
    return { sent: false, reason: 'BREVO_API_KEY not configured' };
  }

  try {
    const response = await axios.post(
      BREVO_EMAIL_URL,
      {
        sender: {
          name: env.BREVO_SENDER_NAME,
          email: env.BREVO_SENDER_EMAIL,
        },
        to: [{ email: toEmail, name: toName || toEmail }],
        subject,
        htmlContent,
      },
      {
        timeout: 10000,
        headers: {
          'api-key': env.BREVO_API_KEY,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
      }
    );
    return { sent: true, messageId: response.data?.messageId || null };
  } catch (err) {
    console.warn('[Brevo Email Warning]', err.response?.data || err.message);
    return { sent: false, reason: err.message };
  }
}

export async function sendWelcomeEmail({ email, fullName }) {
  return sendTransactionalEmail({
    toEmail: email,
    toName: fullName,
    subject: 'Welcome to ResearchX AI — Your Autonomous Research Workspace',
    htmlContent: `
      <div style="font-family: Inter, Arial, sans-serif; color: #0f172a; max-width: 580px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #2563eb; margin-bottom: 12px;">Welcome to ResearchX AI, ${escapeHtml(fullName)}!</h2>
        <p style="line-height: 1.6;">Research Smarter. Discover Faster. Make Better Decisions.</p>
        <p style="line-height: 1.6;">Your multi-agent research workspace is ready. Start a research session, upload PDF documents, inspect live agent verification logs, and export citation-backed reports.</p>
        <p style="margin-top: 24px;"><a href="${escapeHtml(env.FRONTEND_URL)}/dashboard" style="background: #2563eb; color: #ffffff; padding: 10px 18px; border-radius: 8px; text-decoration: none; font-weight: 600;">Open Dashboard</a></p>
      </div>
    `,
  });
}

export async function sendPasswordResetEmail({ email, fullName, resetUrl }) {
  return sendTransactionalEmail({
    toEmail: email,
    toName: fullName,
    subject: 'Reset your ResearchX AI password',
    htmlContent: `
      <div style="font-family: Inter, Arial, sans-serif; color: #0f172a; max-width: 580px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #2563eb;">Password Reset Request</h2>
        <p style="line-height: 1.6;">Hi ${escapeHtml(fullName)}, we received a request to reset your ResearchX AI password. This link expires in 30 minutes.</p>
        <p style="margin: 24px 0;"><a href="${escapeHtml(resetUrl)}" style="background: #2563eb; color: #ffffff; padding: 10px 18px; border-radius: 8px; text-decoration: none; font-weight: 600;">Reset Password</a></p>
        <p style="font-size: 13px; color: #64748b;">If you did not request this reset, you can safely ignore this email.</p>
      </div>
    `,
  });
}

export async function sendResearchCompletedEmail({ email, fullName, reportTitle, sessionId }) {
  return sendTransactionalEmail({
    toEmail: email,
    toName: fullName,
    subject: `Research Report Ready: ${reportTitle}`,
    htmlContent: `
      <div style="font-family: Inter, Arial, sans-serif; color: #0f172a; max-width: 580px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #2563eb;">Your Research Report is Complete</h2>
        <p style="line-height: 1.6;">Hi ${escapeHtml(fullName)},</p>
        <p style="line-height: 1.6;">Our five-agent pipeline has finished verifying evidence and compiling your report: <strong>${escapeHtml(reportTitle)}</strong>.</p>
        <p style="margin: 24px 0;"><a href="${escapeHtml(env.FRONTEND_URL)}/reports/${escapeHtml(sessionId)}" style="background: #7c3aed; color: #ffffff; padding: 10px 18px; border-radius: 8px; text-decoration: none; font-weight: 600;">View Research Report</a></p>
      </div>
    `,
  });
}

