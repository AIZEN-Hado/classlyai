const asyncHandler = require('express-async-handler');
const policy = require('../auth/policy');
const { isId, loadAccess } = require('../data/access');
const curriculum = require('../data/curriculum');
const { getPool } = require('../data/pool');

// Course-level authorization as middleware. Each guard loads the person's standing in the course once, asks the policy, and
// leaves the result on `req.access` (and the course row on `req.course`) for the handler.
function createCourseAccess(getDb) {
    const courseIdOf = req => req.params.id || req.params.courseId;

    async function attach(req, res, courseId) {
        const access = await loadAccess(getDb(), req.user, courseId);
        if (!access) {
            res.status(404);
            throw new Error('Course not found');
        }
        req.access = access;
        req.course = access.course;
        return access;
    }

    const guard = (allowed, denied) => asyncHandler(async (req, res, next) => {
        const access = await attach(req, res, courseIdOf(req));
        if (!allowed(access)) {
            res.status(403);
            throw new Error(denied);
        }
        next();
    });

    // A lecture is managed through its course, so the content permission applies to editing and deleting it too.
    const verifyLectureContentPermission = asyncHandler(async (req, res, next) => {
        const found = isId(req.params.id) ? await curriculum.getLecture(getDb(), req.params.id) : null;
        if (!found) {
            res.status(404);
            throw new Error('Lecture not found');
        }
        const access = await attach(req, res, found.lecture.course);
        if (!policy.can.manageContent(access)) {
            res.status(403);
            throw new Error('Not authorized to access this lecture');
        }
        req.lecture = found.lecture;
        next();
    });

    return {
        loadCourseAccess: asyncHandler(async (req, _res, next) => { await attach(req, _res, courseIdOf(req)); next(); }),
        verifyCourseOwnership: guard(policy.can.manageCourse, 'Not authorized to access this course'),
        verifyCourseContentPermission: guard(policy.can.manageContent, 'Not authorized to manage course content'),
        verifyStudentManagementPermission: guard(policy.can.manageStudents, 'Not authorized to manage students'),
        verifyTeacherManagementPermission: guard(policy.can.manageTeachers, 'Not authorized to manage teachers'),
        verifyCourseAccess: guard(policy.can.viewAsStaff, 'Not authorized to access this course'),
        verifyLectureContentPermission
    };
}

module.exports = { createCourseAccess, ...createCourseAccess(getPool) };
