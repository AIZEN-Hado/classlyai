const asyncHandler = require('express-async-handler');
const Course = require('../models/Course');
const Lecture = require('../models/Lecture');
const Progress = require('../models/Progress');
const { canManage, getTeacherPermissions } = require('../middleware/ownershipMiddleware');

// @desc    What the browser needs to play a lecture from the private Telegram channel itself
// @route   GET /api/courses/lectures/:id/telegram
// @access  Private (anyone who can view the lecture receives the bot session)
const getLectureTelegram = asyncHandler(async (req, res) => {
    const lecture = await Lecture.findById(req.params.id);
    const link = /t\.me\/c\/(\d+)\/(\d+)/.exec(lecture?.resourceUrl || '');
    if (!link) {
        res.status(404);
        throw new Error('No Telegram video for this lecture');
    }
    await assertLectureAccess(req, res, lecture);

    // TG_CHANNEL_HASHES="<channelId>:<bot's access hash>,..."
    const pair = (process.env.TG_CHANNEL_HASHES || '').split(',').find((p) => p.startsWith(`${link[1]}:`));
    if (!pair || !process.env.TG_BOT_SESSION) {
        res.status(503);
        throw new Error('Telegram playback is not configured');
    }
    res.status(200).json({
        apiId: Number(process.env.TG_API_ID),
        apiHash: process.env.TG_API_HASH,
        session: process.env.TG_BOT_SESSION,
        channelId: link[1],
        accessHash: pair.split(':')[1],
        messageId: Number(link[2]),
    });
});

// Throws 403/404 unless the user may view this lecture
const assertLectureAccess = async (req, res, lecture) => {
    const userId = req.user?.id || req.user?._id;
    const course = await Course.findById(lecture.course);
    if (!course) {
        res.status(404);
        throw new Error('Course not found');
    }

    const isOwnerOrAdmin = canManage(req.user, course.user);
    const teacherPermissions = await getTeacherPermissions(userId, course._id);
    const isTeacher = !!teacherPermissions;

    // If lecture or its section is hidden, only owner/admin/teacher can access
    if (!isOwnerOrAdmin && !isTeacher) {
        if (!lecture.isPublic) {
            res.status(403);
            throw new Error('This lecture is not available');
        }

        // Check if parent section is hidden
        const section = course.sections.find(s =>
            s.lectures.some(l => l.toString() === lecture._id.toString())
        );
        if (section && !section.isPublic) {
            res.status(403);
            throw new Error('This lecture is not available');
        }

        // Check if lecture is preview-only (for non-enrolled users)
        if (!lecture.isPreview) {
            const progress = await Progress.findOne({ student: userId, course: course._id });
            if (!progress) {
                res.status(403);
                throw new Error('You must be enrolled to view this lecture');
            }
        }
    }
};

// @desc    Toggle AI block for a specific student in a course
// @route   PUT /api/courses/:id/ai-block/:studentId
// @access  Private (course owner/instructor)
const toggleAIBlockStudent = asyncHandler(async (req, res) => {
    const course = await Course.findById(req.params.id);
    if (!course) { res.status(404); throw new Error('Course not found'); }
    if (course.user.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
        res.status(403); throw new Error('Not authorized');
    }
    const studentId = req.params.studentId;
    const isBlocked = course.aiBlockedStudents.some(id => id.toString() === studentId);
    if (isBlocked) {
        course.aiBlockedStudents = course.aiBlockedStudents.filter(id => id.toString() !== studentId);
    } else {
        course.aiBlockedStudents.push(studentId);
    }
    await course.save();

    // Notification trigger: AI access change (single student)
    if (course.notificationSettings?.aiAccessChange) {
        const { notifyUser } = require('./notificationController');
        notifyUser(studentId, {
            courseId: course._id,
            title: !isBlocked ? 'AI Access Blocked' : 'AI Access Restored',
            message: !isBlocked ? `Your AI access has been blocked in "${course.title}"` : `Your AI access has been restored in "${course.title}"`,
            type: 'ai_access',
            link: `/course/${course._id}`
        });
    }

    res.locals.activity = {
        course: course._id,
        action: !isBlocked ? 'Student AI Blocked' : 'Student AI Unblocked',
        details: `${!isBlocked ? 'Blocked' : 'Unblocked'} student AI access in "${course.title}"`
    };
    res.json({ blocked: !isBlocked, studentId });
});

// @desc    Toggle allowStudentAI for a course
// @route   PUT /api/courses/:id/toggle-student-ai
// @access  Private (course owner/instructor)
const toggleStudentAI = asyncHandler(async (req, res) => {
    const course = await Course.findById(req.params.id);
    if (!course) {
        res.status(404);
        throw new Error('Course not found');
    }
    if (course.user.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
        res.status(403);
        throw new Error('Not authorized');
    }
    course.allowStudentAI = !course.allowStudentAI;
    await course.save();

    // Notification trigger: AI access change
    if (course.notificationSettings?.aiAccessChange) {
        const { notifyCourseStudents } = require('./notificationController');
        notifyCourseStudents(course._id, {
            title: course.allowStudentAI ? 'AI Access Enabled' : 'AI Access Disabled',
            message: course.allowStudentAI ? `You can now use the instructor's AI key in "${course.title}"` : `Instructor AI key access has been disabled in "${course.title}"`,
            type: 'ai_access',
            link: `/course/${course._id}`
        });
    }

    res.locals.activity = {
        course: course._id,
        action: course.allowStudentAI ? 'Student AI Enabled' : 'Student AI Disabled',
        details: `${course.allowStudentAI ? 'Enabled' : 'Disabled'} student AI access for "${course.title}"`
    };
    res.json({ allowStudentAI: course.allowStudentAI });
});

module.exports = {
    getLectureTelegram,
    toggleStudentAI,
    toggleAIBlockStudent
};
