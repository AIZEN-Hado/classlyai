const asyncHandler = require('express-async-handler');
const activities = require('../data/activities');
const enrollments = require('../data/enrollments');
const users = require('../data/users');
const { getPool } = require('../data/pool');
const { guardianFrom } = require('./attendanceController');

function createEnrollmentController({ getDb = getPool } = {}) {
    const fail = (res, status, message) => {
        res.status(status);
        throw new Error(message);
    };

    const enrollStudent = asyncHandler(async (req, res) => {
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        const user = email ? await users.findByEmail(getDb(), email) : null;
        if (!user) fail(res, 404, 'User not found');
        const guardian = guardianFrom(res, req.body);
        if (!(await enrollments.enroll(getDb(), req.course.id, user.id, guardian))) fail(res, 400, 'Student already enrolled');

        await activities.record(getDb(), { studentId: user.id, courseId: req.course.id, action: 'Enrolled', details: `Enrolled in ${req.course.title}` });
        res.status(201).json({ course: req.course.id, student: user.id, completedLectures: [], createdAt: new Date() });
    });

    const removeStudent = asyncHandler(async (req, res) => {
        if (!(await enrollments.remove(getDb(), req.course.id, req.params.studentId))) fail(res, 404, 'Student not enrolled');
        res.json({ message: 'Student removed' });
    });

    const getEnrolledStudentList = asyncHandler(async (req, res) => {
        const keyword = typeof req.query.keyword === 'string' ? req.query.keyword.trim().slice(0, 100) : '';
        const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 50);
        res.json(await enrollments.listStudents(getDb(), req.course.id, { keyword, limit }));
    });

    return { enrollStudent, removeStudent, getEnrolledStudentList };
}

module.exports = { createEnrollmentController };
