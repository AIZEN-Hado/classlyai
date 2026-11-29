const express = require('express');
const router = express.Router();
const { createCourseCoreRouter } = require('./courseCoreRoutes');

// Courses, sections, lectures, enrolment and co-teachers run on PostgreSQL.
router.use(createCourseCoreRouter());

// Streaming and the AI toggles still use the old handlers until the AI replacement.
const {
    getLectureTelegram,
    toggleStudentAI,
    toggleAIBlockStudent
} = require('../controllers/courseController');
const { protect } = require('../middleware/authMiddleware');

router.get('/lectures/:id/telegram', protect, getLectureTelegram);
router.put('/:id/toggle-student-ai', protect, toggleStudentAI);
router.put('/:id/ai-block/:studentId', protect, toggleAIBlockStudent);

module.exports = router;
