const { isId } = require('../data/access');
const activities = require('../data/activities');
const { getPool } = require('../data/pool');

// Keys that must never reach the audit trail, wherever they appear in a request body.
const secretKeys = new Set(['password', 'currentpassword', 'newpassword', 'token', 'code', 'apikey', 'accountnumber', 'ifsccode', 'upiid', 'paypalemail', 'stripeaccountid']);
const redact = value => {
    if (Array.isArray(value)) return value.map(redact);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'sections' && !secretKeys.has(key.toLowerCase())).map(([key, inner]) => [key, redact(inner)]));
};

const id = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const named = title => (title ? `: ${title}` : '');

// What each request means, in the order the checks apply. A route that records its own entry sets res.locals.activity.skip.
function describe(url, method, body) {
    const is = pattern => new RegExp(pattern, 'i').test(url);
    const rules = [
        [() => url.includes('/auth/google'), 'Login', 'User logged in via Google'],
        [() => url.includes('/impersonate'), 'Impersonated', `Admin logged in as ${body.email || 'a user'}`],
        [() => url.includes('/login'), 'Login', 'User logged in'],
        [() => url.includes('/register'), 'Registered', 'User registered'],
        [() => url.includes('/logout'), 'Logout', 'User signed out'],
        [() => url.includes('/updatepassword'), 'Password Updated', 'User updated password'],
        [() => url.includes('/auth/profile'), 'Profile Updated', 'Updated profile information'],
        [() => url.includes('/enroll') && method === 'DELETE', 'Unenrolled', 'Student removed from course'],
        [() => url.includes('/enroll'), 'Enrolled', 'Enrolled in course'],
        [() => is(`/lectures/${id}$`) && method === 'PUT', 'Lecture Updated', `Updated lecture${named(body.title)}`],
        [() => is(`/lectures/${id}$`) && method === 'DELETE', 'Lecture Deleted', 'Deleted a lecture'],
        [() => is(`/sections/${id}/lectures`), 'Lecture Added', `Added new lecture${named(body.title)}`],
        [() => is(`/sections/${id}$`) && method === 'PUT', 'Section Updated', `Updated section${named(body.title)}`],
        [() => is(`/sections/${id}$`) && method === 'DELETE', 'Section Deleted', 'Deleted a section'],
        [() => is('/sections$') && method === 'POST', 'Section Added', `Added new section${named(body.title)}`],
        [() => is(`/courses/${id}$`) && method === 'PUT', 'Course Updated', 'Updated course settings'],
        [() => is(`/courses/${id}$`) && method === 'DELETE', 'Course Deleted', 'Deleted a course'],
        [() => is('/courses$') && method === 'POST', 'Course Created', `Created new course${named(body.title)}`],
        [() => url.includes('/teachers/leave'), 'Teacher Left', 'Left the course as teacher'],
        [() => url.includes('/teachers') && method === 'POST', 'Teacher Added', 'Added a teacher to the course'],
        [() => url.includes('/teachers') && method === 'DELETE', 'Teacher Removed', 'Removed a teacher from the course'],
        [() => url.includes('/teachers') && method === 'PUT', 'Teacher Updated', 'Updated teacher permissions']
    ];
    const match = rules.find(([test]) => test());
    return match ? { action: match[1], details: match[2] } : { action: method, details: `${method} action performed` };
}

// Writes one audit entry for each successful request that changes something. Failed requests are not recorded: they did not happen.
function createActivityLogger(getDb) {
    return (req, res, next) => {
        res.on('finish', async () => {
            try {
                if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) || res.statusCode >= 400) return;
                const user = req.user || res.locals.user;
                if (!user || res.locals.activity?.skip) return;

                const body = redact(req.body && typeof req.body === 'object' ? req.body : {});
                const url = req.originalUrl;
                const { action, details } = describe(url, req.method, body);
                const override = res.locals.activity ?? {};
                const lectureId = override.lecture ?? url.match(new RegExp(`/lectures/(${id})`, 'i'))?.[1] ?? null;
                const courseCandidates = [override.course, url.match(new RegExp(`/courses/(?!lectures)(${id})`, 'i'))?.[1]];
                await activities.record(getDb(), {
                    userId: user.id, courseId: courseCandidates.find(isId) ?? null, lectureId,
                    action: override.action ?? action, method: req.method, url, data: body, details: override.details ?? details
                });
            } catch (error) {
                console.error('Activity logger failed.', error.code ?? error.message);
            }
        });
        next();
    };
}

module.exports = createActivityLogger(getPool);
module.exports.createActivityLogger = createActivityLogger;
module.exports.redact = redact;
