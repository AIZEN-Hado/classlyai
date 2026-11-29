const asyncHandler = require('express-async-handler');
const policy = require('../auth/policy');
const analytics = require('../data/analytics');
const { getPool } = require('../data/pool');

function createAnalyticsController({ getDb = getPool } = {}) {
    const getCourseAnalytics = asyncHandler(async (req, res) => {
        res.json(await analytics.courseAnalytics(getDb(), req.course));
    });

    const getStudentProgressDetail = asyncHandler(async (req, res) => {
        const detail = await analytics.studentProgressDetail(getDb(), req.course, req.params.studentId);
        if (!detail) {
            res.status(404);
            throw new Error('Student is not enrolled in this course');
        }
        res.json(detail);
    });

    const getMyAnalytics = asyncHandler(async (req, res) => {
        if (!policy.can.readLearnerAnalytics(req.access)) {
            res.status(404);
            throw new Error('Enrollment not found');
        }
        res.json(await analytics.myAnalytics(getDb(), req.course, req.user.id, policy.can.viewAsStaff(req.access)));
    });

    return { getCourseAnalytics, getStudentProgressDetail, getMyAnalytics };
}

module.exports = { createAnalyticsController };
