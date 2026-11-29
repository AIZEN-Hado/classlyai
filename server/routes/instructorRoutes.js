const { routerWithIds } = require('../middleware/http');
const { getPool } = require('../data/pool');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createInstructorController } = require('../controllers/instructorController');

function createInstructorRouter({ getDb = getPool } = {}) {
    const router = routerWithIds('id');
    const { protect, instructorOnly } = createAuthMiddleware(getDb);
    const instructor = createInstructorController({ getDb });
    // Become instructor (available to students)
    router.post('/become', protect, instructor.becomeInstructor);

    // Instructor-only routes
    router.get('/dashboard', protect, instructorOnly, instructor.getInstructorDashboard);
    router.get('/courses', protect, instructorOnly, instructor.getInstructorCourses);
    router.post('/course', protect, instructorOnly, instructor.createMarketplaceCourse);
    router.put('/course/:id', protect, instructorOnly, instructor.updateMarketplaceCourse);
    router.get('/course/:id/sales', protect, instructorOnly, instructor.getCourseSales);
    router.get('/profile', protect, instructorOnly, instructor.getInstructorProfile);
    router.put('/profile', protect, instructorOnly, instructor.updateInstructorProfile);
    router.get('/bank-details', protect, instructorOnly, instructor.getBankDetails);
    router.post('/bank-details', protect, instructorOnly, instructor.saveBankDetails);
    router.get('/earnings', protect, instructorOnly, instructor.getEarnings);

    return router;
}
module.exports = createInstructorRouter();
module.exports.createInstructorRouter = createInstructorRouter;
