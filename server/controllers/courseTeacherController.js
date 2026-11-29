const asyncHandler = require('express-async-handler');
const policy = require('../auth/policy');
const teachers = require('../data/teachers');
const users = require('../data/users');
const { loadAccess } = require('../data/access');
const { getPool } = require('../data/pool');

function createCourseTeacherController({ getDb = getPool } = {}) {
    const fail = (res, status, message) => {
        res.status(status);
        throw new Error(message);
    };

    // Whoever holds only "manage teachers" may give content and student rights, but never full access or the right to manage
    // teachers, so a co-teacher cannot raise their own standing or anyone else's above their own.
    function grantable(access, requested, current = policy.noPermissions) {
        const sensitive = policy.canGrantSensitivePermissions(access);
        const pick = name => (requested?.[name] === undefined ? Boolean(current[name]) : Boolean(requested[name]));
        return {
            manage_content: pick('manage_content'),
            manage_students: pick('manage_students'),
            full_access: sensitive ? pick('full_access') : Boolean(current.full_access),
            manage_teachers: sensitive ? pick('manage_teachers') : Boolean(current.manage_teachers)
        };
    }

    const addTeacher = asyncHandler(async (req, res) => {
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        const teacher = email ? await users.findByEmail(getDb(), email) : null;
        if (!teacher) fail(res, 404, 'User not found with this email');
        if (teacher.id === req.course.ownerId) fail(res, 400, 'Course creator already has full access');
        if (await teachers.find(getDb(), req.course.id, teacher.id)) fail(res, 400, 'This user is already a teacher for this course');

        res.status(201).json(await teachers.add(getDb(), req.course.id, teacher.id, req.user.id, grantable(req.access, req.body?.permissions)));
    });

    const getCourseTeachers = asyncHandler(async (req, res) => {
        res.json({ creator: await teachers.owner(getDb(), req.course.id), teachers: await teachers.list(getDb(), req.course.id) });
    });

    const updateTeacherPermissions = asyncHandler(async (req, res) => {
        const existing = await teachers.find(getDb(), req.course.id, req.params.teacherId);
        if (!existing) fail(res, 404, 'Teacher not found for this course');
        res.json(await teachers.setPermissions(getDb(), req.course.id, req.params.teacherId, grantable(req.access, req.body?.permissions, existing.permissions)));
    });

    const removeTeacher = asyncHandler(async (req, res) => {
        if (req.params.teacherId === req.course.ownerId) fail(res, 403, 'Cannot remove the course creator');
        if (!(await teachers.remove(getDb(), req.course.id, req.params.teacherId))) fail(res, 404, 'Teacher not found for this course');
        res.json({ message: 'Teacher removed successfully', teacherId: req.params.teacherId });
    });

    const leaveCourse = asyncHandler(async (req, res) => {
        if (!(await teachers.remove(getDb(), req.params.courseId, req.user.id))) fail(res, 404, 'You are not a teacher for this course');
        res.json({ message: 'You have left the course successfully' });
    });

    const getMyPermissions = asyncHandler(async (req, res) => {
        const access = await loadAccess(getDb(), req.user, req.params.courseId);
        if (!access) fail(res, 404, 'Course not found');
        res.json({
            isAdmin: access.isAdmin,
            isCreator: !access.isAdmin && access.isOwner,
            isTeacher: !access.isAdmin && !access.isOwner && Boolean(access.teacher),
            permissions: policy.permissionsOf(access)
        });
    });

    return { addTeacher, getCourseTeachers, updateTeacherPermissions, removeTeacher, leaveCourse, getMyPermissions };
}

module.exports = { createCourseTeacherController };
