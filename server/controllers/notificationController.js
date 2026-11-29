const asyncHandler = require('express-async-handler');
const { getPool } = require('../data/pool');
const { isId, loadAccess } = require('../data/access');
const notifications = require('../data/notifications');
const courses = require('../data/courses');
const policy = require('../auth/policy');
const { fail, text, pageParams, audit } = require('../middleware/http');

const priorities = ['normal', 'important', 'urgent'];

function createNotificationController({ getDb = getPool } = {}) {
    async function courseAccess(req, res) {
        const access = await loadAccess(getDb(), req.user, req.params.courseId);
        if (!access) fail(res, 404, 'Course not found');
        return access;
    }

    const getNotifications = asyncHandler(async (req, res) =>
        res.json(await notifications.inbox(getDb(), req.user.id, pageParams(req, res, 20))));

    const getUnreadCount = asyncHandler(async (req, res) => {
        const { rows: [row] } = await getDb().query(
            'SELECT count(*)::int AS count FROM classly.notifications WHERE user_id = $1 AND NOT read', [req.user.id]);
        res.json(row);
    });

    const markAsRead = asyncHandler(async (req, res) => {
        const row = await notifications.markRead(getDb(), req.user.id, req.params.id);
        if (!row) fail(res, 404, 'Notification not found');
        res.json(row);
    });

    const markAllAsRead = asyncHandler(async (req, res) => {
        await getDb().query('UPDATE classly.notifications SET read = true WHERE user_id = $1 AND NOT read', [req.user.id]);
        res.json({ message: 'All notifications marked as read' });
    });

    const deleteNotification = asyncHandler(async (req, res) => {
        const { rowCount } = await getDb().query('DELETE FROM classly.notifications WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
        if (!rowCount) fail(res, 404, 'Notification not found');
        res.json({ message: 'Notification deleted' });
    });

    const sendCustomNotification = asyncHandler(async (req, res) => {
        const access = await courseAccess(req, res);
        if (!policy.can.manageStudents(access)) fail(res, 403, 'Not authorized to notify students');
        const body = req.body ?? {};
        const title = text(res, body.title, 'title', 200, { required: true });
        const message = text(res, body.message, 'message', 3000);
        const priority = body.priority ?? 'normal';
        if (!priorities.includes(priority)) fail(res, 400, 'Invalid notification priority');
        if (body.studentIds !== undefined && (!Array.isArray(body.studentIds) || body.studentIds.length > 500 || !body.studentIds.every(isId))) {
            fail(res, 400, 'Invalid student list');
        }
        const count = await notifications.custom(getDb(), access.course.id, { title, message, priority, studentIds: body.studentIds ?? null });
        audit(res, 'Notification Sent', access.course.id);
        res.json({ message: `Notification sent to ${count} student(s)`, count });
    });

    const updateNotificationSettings = asyncHandler(async (req, res) => {
        const access = await courseAccess(req, res);
        if (!policy.can.manageCourse(access)) fail(res, 403, 'Not authorized to change course settings');
        const allowed = ['newContent', 'newBroadcast', 'newQuiz', 'dueDateReminder', 'aiAccessChange', 'progressMilestone'];
        const patch = Object.entries(req.body ?? {});
        if (!patch.length || patch.some(([key, value]) => !allowed.includes(key) || typeof value !== 'boolean')) {
            fail(res, 400, 'Invalid notification settings');
        }
        const result = await courses.update(getDb(), access.course.id, Object.fromEntries(patch));
        if (!result) fail(res, 404, 'Course not found');
        audit(res, 'Notification Settings Updated', access.course.id);
        res.json({ notificationSettings: courses.toApi(result).notificationSettings });
    });

    return { getNotifications, getUnreadCount, markAsRead, markAllAsRead, deleteNotification, sendCustomNotification, updateNotificationSettings };
}

module.exports = { createNotificationController, priorities };
