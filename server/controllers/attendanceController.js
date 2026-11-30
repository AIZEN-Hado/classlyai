const asyncHandler = require('express-async-handler');
const { getPool } = require('../data/pool');
const policy = require('../auth/policy');
const attendance = require('../data/attendance');
const { fail, text, number, uuid, audit } = require('../middleware/http');

const statuses = ['present', 'absent', 'late'];
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^\+?\d{7,15}$/;
const cleanEmail = value => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const cleanPhone = value => (typeof value === 'string' ? value.replace(/[\s-]/g, '') : '');
const validEmail = email => email.length <= 254 && !email.includes('\0') && emailPattern.test(email);

// Optional guardian contact, as given when a student is enrolled. Blank means none.
function guardianFrom(res, body = {}) {
    const email = cleanEmail(body.guardianEmail);
    if (email && !validEmail(email)) fail(res, 400, 'Enter a valid guardian email address.');
    const phone = cleanPhone(body.guardianPhone);
    if (phone && !phonePattern.test(phone)) fail(res, 400, 'Enter a valid guardian phone number.');
    return { email, phone };
}

// A spreadsheet runs a cell that starts with = + - or @ as a formula, so those are made plain text.
const cell = value => `"${String(value ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;

function createAttendanceController({ getDb = getPool } = {}) {
    async function sessionOf(req, res) {
        const session = await attendance.findSession(getDb(), req.course.id, req.params.sessionId);
        if (!session) fail(res, 404, 'Class session not found');
        return session;
    }

    const createSession = asyncHandler(async (req, res) => {
        const title = text(res, req.body?.title, 'title', 200, { required: true });
        const heldAt = req.body?.heldAt ?? null;
        if (heldAt !== null && (typeof heldAt !== 'string' || Number.isNaN(Date.parse(heldAt)))) fail(res, 400, 'Invalid heldAt');
        const session = await attendance.createSession(getDb(), req.course.id, { title, heldAt });
        audit(res, 'Class Session Created', req.course.id);
        res.status(201).json(session);
    });

    const listSessions = asyncHandler(async (req, res) => res.json(await attendance.listSessions(getDb(), req.course.id)));

    const getRoster = asyncHandler(async (req, res) => {
        const session = await sessionOf(req, res);
        const students = await attendance.roster(getDb(), req.course.id, session._id);
        // Parents' contact details go only to people who may manage students, not to every co-teacher.
        res.json({ session, students: policy.can.manageStudents(req.access) ? students : students.map(({ guardianEmail, guardianPhone, ...student }) => student) });
    });

    const markAttendance = asyncHandler(async (req, res) => {
        const session = await sessionOf(req, res);
        const marks = req.body?.marks;
        if (!Array.isArray(marks) || !marks.length || marks.length > 500) fail(res, 400, 'Send between 1 and 500 marks');
        for (const item of marks) {
            uuid(res, item?.studentId, 'studentId');
            if (!statuses.includes(item.status)) fail(res, 400, 'Status must be present, absent or late');
        }
        const count = await attendance.mark(getDb(), req.course.id, session._id, marks);
        audit(res, 'Attendance Marked', req.course.id);
        res.json({ message: `Marked ${count} student(s)`, count });
    });

    const setGuardian = asyncHandler(async (req, res) => {
        const guardian = guardianFrom(res, req.body);
        if (!(await attendance.setGuardian(getDb(), req.course.id, req.params.studentId, guardian))) fail(res, 404, 'Student not enrolled');
        res.json({ message: 'Guardian contact saved' });
    });

    // A spreadsheet of students: each row enrols the student with that account email and saves their guardian contact.
    // Bad rows are skipped and reported, so one typo does not block the rest.
    const importStudents = asyncHandler(async (req, res) => {
        const rows = req.body?.rows;
        if (!Array.isArray(rows) || !rows.length || rows.length > 500) fail(res, 400, 'Send between 1 and 500 rows');
        const skipped = [];
        const unique = new Map();
        for (const row of rows) {
            const email = cleanEmail(row?.email);
            const guardianEmail = cleanEmail(row?.guardianEmail);
            const guardianPhone = cleanPhone(row?.guardianPhone);
            const reason = !validEmail(email) ? 'Not a valid student email'
                : guardianEmail && !validEmail(guardianEmail) ? 'Not a valid guardian email'
                : guardianPhone && !phonePattern.test(guardianPhone) ? 'Not a valid guardian phone number' : null;
            if (reason) skipped.push({ email: String(row?.email ?? '').slice(0, 254), reason });
            else unique.set(email, { email, guardianEmail, guardianPhone }); // the last row for an email wins
        }
        const result = unique.size ? await attendance.importRoster(getDb(), req.course.id, [...unique.values()]) : { added: 0, updated: 0, notFound: [] };
        audit(res, 'Students Imported', req.course.id);
        res.json({
            added: result.added,
            updated: result.updated,
            skipped: [...skipped, ...result.notFound.map(email => ({ email, reason: 'No account with this email. Ask the student to sign up first.' }))]
        });
    });

    const thresholdOf =(req, res) => (req.query.threshold === undefined ? 75 : number(res, req.query.threshold, 'threshold', 0, 100));

    const getSummary = asyncHandler(async (req, res) => {
        const threshold = thresholdOf(req, res);
        res.json({ threshold, students: await attendance.summary(getDb(), req.course.id, threshold) });
    });

    const exportCsv = asyncHandler(async (req, res) => {
        const rows = await attendance.summary(getDb(), req.course.id, thresholdOf(req, res));
        const lines = [['Name', 'Email', 'Classes marked', 'Attended', 'Attendance %', 'Flagged'].map(cell).join(',')];
        for (const row of rows) lines.push([row.name, row.email, row.marked, row.attended, row.percent ?? '', row.flagged ? 'Yes' : ''].map(cell).join(','));
        res.type('text/csv').attachment('attendance.csv').send(`﻿${lines.join('\r\n')}\r\n`);
    });

    const getMine = asyncHandler(async (req, res) => {
        if (!req.access.enrolled) fail(res, 403, 'You are not enrolled in this course');
        res.json(await attendance.mine(getDb(), req.course.id, req.user.id));
    });

    return { createSession, listSessions, getRoster, markAttendance, setGuardian, importStudents, getSummary, exportCsv, getMine };
}

module.exports = { createAttendanceController, guardianFrom };
