const nodemailer = require('nodemailer');

// SMTP settings come from the environment (see .env.example). Returns null when mail is not configured, so the caller can
// leave alerts pending instead of losing them.
function createMailer(env = process.env) {
    if (!env.SMTP_HOST || !env.MAIL_FROM) return null;
    const transport = nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: Number(env.SMTP_PORT ?? 587),
        auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined
    });
    return ({ to, subject, text }) => transport.sendMail({ from: env.MAIL_FROM, to, subject, text });
}

module.exports = { createMailer };
