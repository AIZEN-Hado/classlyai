const { createHash, randomBytes } = require('node:crypto');

// Session tokens are 32 random bytes. Only their SHA-256 is stored, so a leaked database cannot be replayed as sessions.
const sessionDays = 30;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

const newToken = () => randomBytes(32).toString('base64url');
const hashToken = token => createHash('sha256').update(token).digest('hex');

module.exports = { sessionDays, tokenPattern, newToken, hashToken };
