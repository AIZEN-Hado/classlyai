const express = require('express');
const router = express.Router();
const { createCourseCoreRouter } = require('./courseCoreRoutes');

// Courses, sections, lectures, enrolment and co-teachers run on PostgreSQL.
router.use(createCourseCoreRouter());

// Analytics, streaming and the AI toggles still use the old handlers until they move over (step 3b and the AI replacement).
const {
    getLectureTelegram,
    getCourseAnalytics,
    getStudentProgressDetail,
    getMyAnalytics,
    toggleStudentAI,
    toggleAIBlockStudent
} = require('../controllers/courseController');
const { protect } = require('../middleware/authMiddleware');
const { verifyStudentManagementPermission, verifyCourseAccess } = require('../middleware/ownershipMiddleware');

router.get('/lectures/:id/telegram', protect, getLectureTelegram);
router.get('/:id/progress/:studentId', protect, verifyStudentManagementPermission, getStudentProgressDetail);
router.get('/:id/analytics', protect, verifyCourseAccess, getCourseAnalytics);
router.get('/:id/my-analytics', protect, getMyAnalytics);
router.put('/:id/toggle-student-ai', protect, toggleStudentAI);
router.put('/:id/ai-block/:studentId', protect, toggleAIBlockStudent);

module.exports = router;
