const { routerWithIds } = require('../middleware/http');
const { getPool } = require('../data/pool');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createCourseAccess } = require('../middleware/courseAccess');
const { createAttendanceController } = require('../controllers/attendanceController');

function createAttendanceRouter({ getDb = getPool } = {}) {
    const router = routerWithIds('courseId', 'sessionId', 'studentId');
    const { protect } = createAuthMiddleware(getDb);
    const { loadCourseAccess, verifyCourseAccess, verifyStudentManagementPermission } = createCourseAccess(getDb);
    const controller = createAttendanceController({ getDb });
    router.use(protect);
    // Marking and guardian contact need the manage-students permission; reading the register needs any teacher role on the course.
    router.post('/:courseId/sessions', verifyStudentManagementPermission, controller.createSession);
    router.get('/:courseId/sessions', verifyCourseAccess, controller.listSessions);
    router.get('/:courseId/sessions/:sessionId', verifyCourseAccess, controller.getRoster);
    router.put('/:courseId/sessions/:sessionId/marks', verifyStudentManagementPermission, controller.markAttendance);
    router.put('/:courseId/students/:studentId/guardian', verifyStudentManagementPermission, controller.setGuardian);
    router.post('/:courseId/import', verifyStudentManagementPermission, controller.importStudents);
    router.get('/:courseId/summary',verifyCourseAccess, controller.getSummary);
    router.get('/:courseId/export.csv', verifyCourseAccess, controller.exportCsv);
    router.get('/:courseId/mine', loadCourseAccess, controller.getMine);
    return router;
}
module.exports = createAttendanceRouter();
module.exports.createAttendanceRouter = createAttendanceRouter;
