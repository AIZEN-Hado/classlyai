const express = require('express');
const { createCoursesController } = require('../controllers/coursesController');
const { createCurriculumController } = require('../controllers/curriculumController');
const { createEnrollmentController } = require('../controllers/enrollmentController');
const { createCourseTeacherController } = require('../controllers/courseTeacherController');
const { createAnalyticsController } = require('../controllers/analyticsController');
const { createProgressController } = require('../controllers/progressController');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createCourseAccess } = require('../middleware/courseAccess');
const { isId } = require('../data/access');
const { getPool } = require('../data/pool');
const { createCourseLimiter } = require('../middleware/rateLimiter');

// Courses, their sections and lectures, enrolment and co-teachers. The collaborators can be replaced for tests.
function createCourseCoreRouter({ getDb = getPool, limiters = { createCourseLimiter } } = {}) {
    const router = express.Router();
    const { protect } = createAuthMiddleware(getDb);
    const access = createCourseAccess(getDb);
    const course = createCoursesController({ getDb });
    const curriculum = createCurriculumController({ getDb });
    const enrollment = createEnrollmentController({ getDb });
    const teachers = createCourseTeacherController({ getDb });
    const progress = createProgressController({ getDb });
    const analytics = createAnalyticsController({ getDb });

    // An id that is not a UUID can never match a row, so it is a plain not-found instead of a database error.
    for (const name of ['id', 'courseId', 'sectionId', 'studentId', 'teacherId']) {
        router.param(name, (_req, res, next, value) => (isId(value) ? next() : res.status(404).json({ message: 'Not found' })));
    }

    router.get('/', protect, course.getCourses);
    router.get('/search', protect, course.searchCourses);
    router.get('/my/enrolled', protect, course.getEnrolledCourses);
    router.get('/my/created', protect, course.getCreatedCourses);
    router.post('/', protect, limiters.createCourseLimiter, course.createCourse);

    router.get('/lectures/:id', protect, curriculum.getLecture);
    router.put('/lectures/:id', protect, access.verifyLectureContentPermission, curriculum.updateLecture);
    router.delete('/lectures/:id', protect, access.verifyLectureContentPermission, curriculum.deleteLecture);

    router.put('/lectures/:id/progress', protect, progress.updateLectureProgress);
    router.put('/lectures/:id/toggle-revision', protect, progress.toggleLectureRevision);
    router.get('/lectures/:id/comments', protect, progress.getLectureComments);
    router.post('/lectures/:id/comments', protect, progress.addComment);
    router.get('/my/stats', protect, progress.getUserStats);

    router.get('/:courseId/my-permissions', protect, teachers.getMyPermissions);
    router.get('/:courseId/teachers', protect, access.verifyCourseAccess, teachers.getCourseTeachers);
    router.post('/:courseId/teachers', protect, access.verifyTeacherManagementPermission, teachers.addTeacher);
    router.delete('/:courseId/teachers/leave', protect, teachers.leaveCourse); // before :teacherId
    router.put('/:courseId/teachers/:teacherId', protect, access.verifyTeacherManagementPermission, teachers.updateTeacherPermissions);
    router.delete('/:courseId/teachers/:teacherId', protect, access.verifyTeacherManagementPermission, teachers.removeTeacher);

    router.post('/:id/sections', protect, access.verifyCourseContentPermission, curriculum.addSection);
    router.put('/:id/sections/:sectionId', protect, access.verifyCourseContentPermission, curriculum.updateSection);
    router.delete('/:id/sections/:sectionId', protect, access.verifyCourseContentPermission, curriculum.deleteSection);
    router.post('/:id/sections/:sectionId/lectures', protect, access.verifyCourseContentPermission, curriculum.addLectureToSection);

    router.post('/:id/enroll', protect, access.verifyStudentManagementPermission, enrollment.enrollStudent);
    router.delete('/:id/enroll/:studentId', protect, access.verifyStudentManagementPermission, enrollment.removeStudent);
    router.get('/:id/enrolled-students', protect, access.verifyStudentManagementPermission, enrollment.getEnrolledStudentList);

    router.get('/:id/analytics', protect, access.verifyCourseAccess, analytics.getCourseAnalytics);
    router.get('/:id/progress/:studentId', protect, access.verifyStudentManagementPermission, analytics.getStudentProgressDetail);
    router.get('/:id/my-analytics', protect, access.loadCourseAccess, analytics.getMyAnalytics);

    router.get('/:id/progresses', protect, access.verifyStudentManagementPermission, progress.getCourseProgresses);
    router.get('/:id/activity/:studentId', protect, access.verifyStudentManagementPermission, progress.getStudentActivity);
    router.get('/:id/my-progress', protect, progress.getMyProgress);
    router.get('/:id/peers', protect, progress.getPeerStudentList);
    router.get('/:id/peers/:studentId/progress', protect, progress.getPeerStudentProgress);

    router.get('/:id', protect, access.loadCourseAccess, course.getCourse);
    router.put('/:id', protect, access.verifyCourseOwnership, course.updateCourse);
    router.delete('/:id', protect, access.verifyCourseOwnership, course.deleteCourse);
    return router;
}

module.exports = { createCourseCoreRouter };
