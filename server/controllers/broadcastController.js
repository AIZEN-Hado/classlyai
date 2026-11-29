const asyncHandler = require('express-async-handler');
const { getPool } = require('../data/pool');
const { loadAccess } = require('../data/access');
const broadcasts = require('../data/broadcasts');
const { notifyCourseStudents } = require('../data/notifications');
const { priorities } = require('./notificationController');
const { fail, text, pageParams, audit } = require('../middleware/http');
const policy = require('../auth/policy');

function read(res, body, creating = false) {
    const priority = body.priority ?? (creating ? 'normal' : null);
    const isActive = body.isActive;
    if (priority !== null && !priorities.includes(priority)) fail(res, 400, 'Invalid priority');
    if (isActive !== undefined && typeof isActive !== 'boolean') fail(res, 400, 'Invalid active status');
    return {
        title: text(res, body.title, 'title', 200, { required: creating || body.title !== undefined, fallback: null }),
        message: text(res, body.message, 'message', 5000, { required: creating || body.message !== undefined, fallback: null }),
        priority, isActive
    };
}

function createBroadcastController({ getDb = getPool } = {}) {
    async function courseAccess(req, res, id = req.params.courseId) {
        const access = await loadAccess(getDb(), req.user, id);
        if (!access || !policy.canReadCourse(access, access.course)) fail(res, 404, 'Course not found');
        if (!policy.can.readBroadcasts(access)) fail(res, 403, 'Course membership is required');
        return access;
    }

    const createBroadcast = asyncHandler(async (req, res) => {
        const access = await courseAccess(req, res);
        if (!policy.can.postBroadcast(access)) fail(res, 403, 'Not authorized to post announcements');
        const db = getDb();
        const course = access.course.id;
        const row = await broadcasts.save(db, { course, author: req.user.id, ...read(res, req.body ?? {}, true) });
        if (access.course.notifyNewBroadcast && policy.canReadCourse({}, access.course)) {
            notifyCourseStudents(db, course, { title: `Announcement: ${row.title}`, message: row.message.slice(0, 150),
                type: 'broadcast', priority: row.priority, link: `/course/${course}?tab=announcements` })
                .catch(error => console.error('Announcement notification failed.', error.code ?? error.name));
        }
        audit(res, 'Broadcast Created', course);
        res.status(201).json(row);
    });

    const list = active => asyncHandler(async (req, res) => {
        const access = await courseAccess(req, res);
        if (!active && !policy.can.postBroadcast(access)) fail(res, 403, 'Not authorized to manage announcements');
        res.json(await broadcasts.list(getDb(), access.course.id, active || !policy.can.manageContent(access), pageParams(req, res, 5)));
    });

    const change = deleting => asyncHandler(async (req, res) => {
        const db = getDb();
        const id = req.params.id;
        const row = await broadcasts.find(db, id);
        if (!row) fail(res, 404, 'Announcement not found');
        const access = await courseAccess(req, res, row.course);
        if (!policy.can.editBroadcast(access, row.authorId === req.user.id)) fail(res, 403, 'Not authorized to change this announcement');
        audit(res, deleting ? 'Broadcast Deleted' : 'Broadcast Updated', row.course);
        if (deleting) {
            if (!(await db.query('DELETE FROM classly.broadcasts WHERE id = $1', [id])).rowCount) fail(res, 404, 'Announcement not found');
            return res.json({ id, message: 'Broadcast deleted' });
        }
        const saved = await broadcasts.save(db, { id, ...read(res, req.body ?? {}) });
        if (!saved) fail(res, 404, 'Announcement not found');
        res.json(saved);
    });

    const checkBroadcastPermission = asyncHandler(async (req, res) => {
        const access = await courseAccess(req, res);
        res.json({ canBroadcast: policy.can.postBroadcast(access), isOwner: policy.can.ownCourse(access),
            isTeacher: Boolean(access.teacher), allowStudentBroadcasts: access.course.allowStudentBroadcasts });
    });
    const markBroadcastsAsRead = asyncHandler(async (req, res) => {
        const access = await courseAccess(req, res);
        await broadcasts.markRead(getDb(), access.course.id, req.user.id);
        res.locals.activity = { skip: true };
        res.json({ success: true });
    });
    const getUnreadCount = asyncHandler(async (req, res) => {
        const access = await courseAccess(req, res);
        res.json(await broadcasts.unread(getDb(), access.course.id, req.user.id));
    });
    const toggleStudentBroadcasts = asyncHandler(async (req, res) => {
        const access = await courseAccess(req, res);
        if (!policy.can.ownCourse(access)) fail(res, 403, 'Not authorized to change course settings');
        const { rows: [row] } = await getDb().query(`
            UPDATE classly.courses SET allow_student_broadcasts = NOT allow_student_broadcasts
            WHERE id = $1 RETURNING allow_student_broadcasts AS "allowStudentBroadcasts"
        `, [access.course.id]);
        if (!row) fail(res, 404, 'Course not found');
        audit(res, 'Broadcast Settings Updated', access.course.id);
        res.json(row);
    });
    return { createBroadcast, getCourseBroadcasts: list(false), getActiveBroadcasts: list(true), updateBroadcast: change(false),
        deleteBroadcast: change(true), checkBroadcastPermission, markBroadcastsAsRead, getUnreadCount, toggleStudentBroadcasts };
}

module.exports = { createBroadcastController };
