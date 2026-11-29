// Outgoing email. With no provider configured the message is printed to the server log, so links work in development and tests.
// Set CLASSLYAI_MAIL_PROVIDER=resend or sendgrid with CLASSLYAI_MAIL_API_KEY and CLASSLYAI_MAIL_FROM to send for real.
const providers = {
    resend: ({ key, from }, { to, subject, text }) => fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [to], subject, text }),
        signal: AbortSignal.timeout(10_000)
    }),
    sendgrid: ({ key, from }, { to, subject, text }) => fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ personalizations: [{ to: [{ email: to }] }], from: { email: from }, subject, content: [{ type: 'text/plain', value: text }] }),
        signal: AbortSignal.timeout(10_000)
    })
};

function createMailer(env = process.env) {
    const provider = (env.CLASSLYAI_MAIL_PROVIDER || 'log').toLowerCase();
    if (provider !== 'log' && !providers[provider]) throw new Error(`Unknown mail provider: ${provider}`);
    if (provider !== 'log' && (!env.CLASSLYAI_MAIL_API_KEY || !env.CLASSLYAI_MAIL_FROM)) {
        throw new Error('Set CLASSLYAI_MAIL_API_KEY and CLASSLYAI_MAIL_FROM to send email.');
    }

    return {
        provider,
        // Without a provider in production nothing can be delivered, so confirmation and reset links are not offered.
        enabled: provider !== 'log' || env.NODE_ENV !== 'production',
        async send(message) {
            if (provider === 'log') {
                const production = env.NODE_ENV === 'production';
                console.info(production
                    ? `ClasslyAI mail is not configured. Not sent to ${message.to}: ${message.subject}`
                    : `ClasslyAI mail (log provider)\n  to: ${message.to}\n  subject: ${message.subject}\n  ${message.text.replace(/\n/g, '\n  ')}`);
                return { delivered: false };
            }
            const response = await providers[provider]({ key: env.CLASSLYAI_MAIL_API_KEY, from: env.CLASSLYAI_MAIL_FROM }, message);
            if (!response.ok) {
                await response.body?.cancel();
                throw new Error(`Mail provider returned HTTP ${response.status}.`);
            }
            return { delivered: true };
        }
    };
}

module.exports = { createMailer };
