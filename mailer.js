'use strict';
const nodemailer = require('nodemailer');
const { db, now } = require('./db');

const OWNER_EMAIL = process.env.OWNER_EMAIL || 'owner@example.com';
const SMTP = process.env.SMTP_HOST ? {
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 587),
  secure: String(process.env.SMTP_SECURE || '') === 'true',
  auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined
} : null;

let transport = null;
if (SMTP) transport = nodemailer.createTransport(SMTP);

function wrap(title, rows) {
  const trs = rows.map(([k, v]) =>
    `<tr><td style="padding:10px 14px;color:#8b93a1;font-size:13px;border-bottom:1px solid #eceff3">${k}</td>
     <td style="padding:10px 14px;color:#12161c;font-size:14px;font-weight:600;border-bottom:1px solid #eceff3">${v}</td></tr>`).join('');
  return `<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#f4f6f9;padding:24px">
    <div style="max-width:560px;margin:0 auto;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e6eaf0">
      <div style="background:#0d1117;padding:20px 24px;color:#f2c14e;font-weight:700;font-size:16px">أوتو ستار · معرض السيارات</div>
      <div style="padding:22px 24px">
        <h2 style="margin:0 0 14px;color:#12161c;font-size:19px">${title}</h2>
        <table style="width:100%;border-collapse:collapse">${trs}</table>
        <p style="color:#8b93a1;font-size:12px;margin:18px 0 0">الإيميل ده إشعار تلقائي من الموقع. لو مش انت اللي عملت الحركة دي، غيّر كلمة السر فورًا.</p>
      </div>
    </div></div>`;
}

async function sendMail({ subject, title, rows, text }) {
  const html = wrap(title, rows);
  const body = text || rows.map(([k, v]) => `${k}: ${v}`).join('\n');
  let status = 'demo';
  if (transport) {
    try {
      await transport.sendMail({
        from: process.env.MAIL_FROM || 'AutoStar <no-reply@autostar.local>',
        to: OWNER_EMAIL, subject, text: body, html
      });
      status = 'sent';
    } catch (e) {
      status = 'failed';
      console.error('[mail] send failed:', e.message);
    }
  }
  db.prepare('INSERT INTO mail_outbox (to_addr,subject,text_body,html_body,status,created_at) VALUES (?,?,?,?,?,?)')
    .run(OWNER_EMAIL, subject, body, html, status, now());
  return status;
}

module.exports = { sendMail, OWNER_EMAIL, mailEnabled: () => Boolean(transport) };
