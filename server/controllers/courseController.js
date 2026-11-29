const asyncHandler = require('express-async-handler');
const Course = require('../models/Course');
const Lecture = require('../models/Lecture');
const User = require('../models/User');
const Progress = require('../models/Progress');
const Activity = require('../models/Activity');
const QuizAttempt = require('../models/QuizAttempt');
const Quiz = require('../models/Quiz');
const CourseTeacher = require('../models/CourseTeacher');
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

// @desc    Get course analytics
// @route   GET /api/courses/:id/analytics
// @access  Private (Admin or Course Owner/Teacher)
const getCourseAnalytics = asyncHandler(async (req, res) => {
    const courseId = req.params.id;

    // Get course with sections and lectures
    const course = await Course.findById(courseId).populate({
        path: 'sections.lectures',
        select: 'title number'
    });

    if (!course) {
        res.status(404);
        throw new Error('Course not found');
    }

    // Calculate total lectures
    const totalLectures = course.sections?.reduce((acc, sec) => acc + (sec.lectures?.length || 0), 0) || 0;

    // Get all progress records for this course
    const progresses = await Progress.find({ course: courseId })
        .populate('student', 'name email');

    const totalStudents = progresses.length;

    // Calculate completion statistics
    let totalCompletedLectures = 0;
    let studentsCompleted = 0;
    const studentProgressData = [];
    const lectureCompletionMap = {};

    // Initialize lecture completion map
    course.sections?.forEach(section => {
        section.lectures?.forEach(lecture => {
            lectureCompletionMap[lecture._id.toString()] = {
                title: lecture.title,
                number: lecture.number,
                completedCount: 0,
                sectionTitle: section.title
            };
        });
    });

    progresses.forEach(progress => {
        const completedCount = progress.completedLectures?.filter(
            l => l.status === course.completedStatus || l.status === 'Completed'
        ).length || 0;

        totalCompletedLectures += completedCount;

        if (totalLectures > 0 && completedCount === totalLectures) {
            studentsCompleted++;
        }

        // Track per-student progress
        studentProgressData.push({
            studentId: progress.student?._id,
            studentName: progress.student?.name,
            completedLectures: completedCount,
            progressPercent: totalLectures > 0 ? Math.round((completedCount / totalLectures) * 100) : 0,
            enrolledAt: progress.createdAt
        });

        // Track per-lecture completion
        progress.completedLectures?.forEach(cl => {
            if ((cl.status === course.completedStatus || cl.status === 'Completed') && cl.lecture) {
                const lectureId = cl.lecture.toString();
                if (lectureCompletionMap[lectureId]) {
                    lectureCompletionMap[lectureId].completedCount++;
                }
            }
        });
    });

    // Calculate average progress
    const averageProgress = totalStudents > 0 && totalLectures > 0
        ? Math.round((totalCompletedLectures / (totalStudents * totalLectures)) * 100)
        : 0;

    // Get activity data for the last 30 days
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const activities = await Activity.find({
        course: courseId,
        createdAt: { $gte: thirtyDaysAgo }
    }).sort({ createdAt: 1 });

    // Group activities by date
    const dailyActivityMap = {};
    activities.forEach(act => {
        const dateStr = act.createdAt.toISOString().split('T')[0];
        if (!dailyActivityMap[dateStr]) {
            dailyActivityMap[dateStr] = { total: 0, completed: 0 };
        }
        dailyActivityMap[dateStr].total++;
        if (act.action === 'Completed') {
            dailyActivityMap[dateStr].completed++;
        }
    });

    // Generate last 30 days array
    const dailyActivity = [];
    for (let i = 29; i >= 0; i--) {
        const date = new Date();
        date.setDate(date.getDate() - i);
        const dateStr = date.toISOString().split('T')[0];
        dailyActivity.push({
            date: dateStr,
            total: dailyActivityMap[dateStr]?.total || 0,
            completed: dailyActivityMap[dateStr]?.completed || 0
        });
    }

    // Get recent enrollments (last 7 days)
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const recentEnrollments = progresses.filter(p => new Date(p.createdAt) >= sevenDaysAgo).length;

    // Sort lectures by completion rate
    const lectureStats = Object.values(lectureCompletionMap)
        .map(l => ({
            ...l,
            completionRate: totalStudents > 0 ? Math.round((l.completedCount / totalStudents) * 100) : 0
        }))
        .sort((a, b) => b.completionRate - a.completionRate);

    // Progress distribution (0-25%, 25-50%, 50-75%, 75-100%)
    const progressDistribution = {
        '0-25': 0,
        '25-50': 0,
        '50-75': 0,
        '75-100': 0
    };

    studentProgressData.forEach(s => {
        if (s.progressPercent <= 25) progressDistribution['0-25']++;
        else if (s.progressPercent <= 50) progressDistribution['25-50']++;
        else if (s.progressPercent <= 75) progressDistribution['50-75']++;
        else progressDistribution['75-100']++;
    });

    // Section-wise progress
    const sectionStats = course.sections?.map(section => {
        const sectionLectureIds = section.lectures?.map(l => l._id.toString()) || [];
        let sectionCompletedTotal = 0;

        progresses.forEach(progress => {
            const sectionCompleted = progress.completedLectures?.filter(cl =>
                (cl.status === course.completedStatus || cl.status === 'Completed') &&
                cl.lecture && sectionLectureIds.includes(cl.lecture.toString())
            ).length || 0;
            sectionCompletedTotal += sectionCompleted;
        });

        const sectionTotalPossible = sectionLectureIds.length * totalStudents;
        return {
            title: section.title,
            lectureCount: sectionLectureIds.length,
            averageCompletion: sectionTotalPossible > 0
                ? Math.round((sectionCompletedTotal / sectionTotalPossible) * 100)
                : 0
        };
    }) || [];

    res.status(200).json({
        courseTitle: course.title,
        overview: {
            totalStudents,
            totalLectures,
            studentsCompleted,
            averageProgress,
            recentEnrollments
        },
        progressDistribution,
        dailyActivity,
        lectureStats,
        sectionStats,
        topStudents: studentProgressData.sort((a, b) => b.progressPercent - a.progressPercent).slice(0, 5),
        recentActivity: activities.slice(-10).reverse().map(a => ({
            action: a.action,
            details: a.details,
            createdAt: a.createdAt
        }))
    });
});

// @desc    Get detailed progress of a specific student for a course (section/lecture breakdown)
// @route   GET /api/courses/:id/progress/:studentId
// @access  Private (Admin or Course Owner/Teacher with manage_students)
const getStudentProgressDetail = asyncHandler(async (req, res) => {
    const { id, studentId } = req.params;

    // Get the course with sections and populated lectures
    const course = await Course.findById(id).populate({
        path: 'sections.lectures',
        select: 'title number duration'
    });

    if (!course) {
        res.status(404);
        throw new Error('Course not found');
    }

    // Get the student info
    const student = await User.findById(studentId).select('name email');
    if (!student) {
        res.status(404);
        throw new Error('Student not found');
    }

    // Check if student is enrolled
    const progress = await Progress.findOne({ course: id, student: studentId });
    if (!progress) {
        res.status(404);
        throw new Error('Student is not enrolled in this course');
    }

    // Create a map of lecture progress for quick lookup
    const lectureProgressMap = new Map();
    progress.completedLectures.forEach(lp => {
        lectureProgressMap.set(lp.lecture.toString(), {
            status: lp.status,
            completedAt: lp.completedAt,
            notes: lp.notes
        });
    });

    // Build the structured response
    let totalLectures = 0;
    let completedLectures = 0;
    const completedStatus = course.completedStatus || 'Completed';

    const sectionsProgress = course.sections.map((section, sectionIndex) => {
        const lecturesProgress = section.lectures.map((lecture, lectureIndex) => {
            totalLectures++;
            const lectureProgress = lectureProgressMap.get(lecture._id.toString());
            const status = lectureProgress ? lectureProgress.status : 'Not Started';

            if (status === completedStatus) {
                completedLectures++;
            }

            return {
                _id: lecture._id,
                title: lecture.title,
                number: lecture.number || lectureIndex + 1,
                duration: lecture.duration,
                status: status,
                statusDate: lectureProgress ? lectureProgress.completedAt : null,
                notes: lectureProgress ? lectureProgress.notes : ''
            };
        });

        // Calculate section progress
        const sectionCompleted = lecturesProgress.filter(l => l.status === completedStatus).length;
        const sectionTotal = lecturesProgress.length;
        const sectionPercent = sectionTotal > 0 ? Math.round((sectionCompleted / sectionTotal) * 100) : 0;

        return {
            _id: section._id,
            title: section.title,
            sectionNumber: sectionIndex + 1,
            lectures: lecturesProgress,
            completedCount: sectionCompleted,
            totalCount: sectionTotal,
            progressPercent: sectionPercent
        };
    });

    const overallPercent = totalLectures > 0 ? Math.round((completedLectures / totalLectures) * 100) : 0;

    res.status(200).json({
        student: {
            _id: student._id,
            name: student.name,
            email: student.email
        },
        course: {
            _id: course._id,
            title: course.title,
            lectureStatuses: course.lectureStatuses
        },
        progress: {
            completedLectures,
            totalLectures,
            progressPercent: overallPercent
        },
        sections: sectionsProgress,
        enrolledAt: progress.createdAt
    });
});

// @desc    Get student's own analytics for a course
// @route   GET /api/courses/:id/my-analytics
// @access  Private (enrolled student)
const getMyAnalytics = asyncHandler(async (req, res) => {
    const courseId = req.params.id;
    const studentId = req.user.id;

    // Fetch course with sections populated
    const course = await Course.findById(courseId).populate({
        path: 'sections',
        populate: { path: 'lectures', select: 'title number dueDate' }
    });
    if (!course) {
        res.status(404);
        throw new Error('Course not found');
    }

    const completionLabel = course.completedStatus || 'Completed';

    // Fetch student progress
    const progress = await Progress.findOne({ student: studentId, course: courseId });
    const completedLectures = progress?.completedLectures || [];

    // Build progress map
    const progressMap = {};
    completedLectures.forEach(l => {
        progressMap[l.lecture.toString()] = { status: l.status, completedAt: l.completedAt };
    });

    // Calculate total lectures
    let totalLectures = 0;
    course.sections.forEach(s => { totalLectures += s.lectures.length; });

    const completedCount = completedLectures.filter(l => l.status === completionLabel).length;
    const overallPercent = totalLectures > 0 ? Math.round((completedCount / totalLectures) * 100) : 0;

    // Section-wise progress
    const sectionProgress = course.sections.map(section => {
        const total = section.lectures.length;
        const completed = section.lectures.filter(l => progressMap[l._id.toString()]?.status === completionLabel).length;
        return {
            title: section.title,
            total,
            completed,
            percent: total > 0 ? Math.round((completed / total) * 100) : 0
        };
    });

    // Daily activity (last 30 days) from Activity logs
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const activities = await Activity.find({
        user: studentId,
        course: courseId,
        createdAt: { $gte: thirtyDaysAgo }
    }).sort({ createdAt: 1 });

    // Group by date
    const dailyActivity = {};
    activities.forEach(act => {
        const dateStr = act.createdAt.toISOString().split('T')[0];
        if (!dailyActivity[dateStr]) dailyActivity[dateStr] = 0;
        dailyActivity[dateStr]++;
    });

    // Fill in missing days
    const activityTimeline = [];
    for (let i = 29; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const dateStr = d.toISOString().split('T')[0];
        activityTimeline.push({ date: dateStr, count: dailyActivity[dateStr] || 0 });
    }

    // Completion timeline (when lectures were completed, grouped by date)
    const completionTimeline = {};
    completedLectures.forEach(l => {
        if (l.status === completionLabel && l.completedAt) {
            const dateStr = new Date(l.completedAt).toISOString().split('T')[0];
            if (!completionTimeline[dateStr]) completionTimeline[dateStr] = 0;
            completionTimeline[dateStr]++;
        }
    });

    // Status distribution (how many lectures in each status)
    const statusDistribution = {};
    let notStartedCount = 0;
    course.sections.forEach(section => {
        section.lectures.forEach(lec => {
            const status = progressMap[lec._id.toString()]?.status || 'Not Started';
            if (status === 'Not Started') {
                notStartedCount++;
            } else {
                statusDistribution[status] = (statusDistribution[status] || 0) + 1;
            }
        });
    });
    if (notStartedCount > 0) {
        statusDistribution['Not Started'] = notStartedCount;
    }

    // Late submissions
    let lateCount = 0;
    let onTimeCount = 0;
    course.sections.forEach(section => {
        section.lectures.forEach(lec => {
            if (!lec.dueDate) return;
            const p = progressMap[lec._id.toString()];
            if (p?.status === completionLabel && p.completedAt) {
                if (new Date(p.completedAt) > new Date(lec.dueDate)) {
                    lateCount++;
                } else {
                    onTimeCount++;
                }
            }
        });
    });

    // Quiz performance
    const quizzes = await Quiz.find({ course: courseId, isActive: true }).select('title passingScore');
    const quizAttempts = await QuizAttempt.find({
        course: courseId,
        student: studentId,
        status: { $in: ['completed', 'timed-out'] }
    }).sort({ createdAt: 1 });

    const quizPerformance = quizzes.map(quiz => {
        const attempts = quizAttempts.filter(a => a.quiz.toString() === quiz._id.toString());
        const bestAttempt = attempts.reduce((best, a) => (a.percentage > (best?.percentage || 0) ? a : best), null);
        return {
            title: quiz.title,
            passingScore: quiz.passingScore,
            totalAttempts: attempts.length,
            bestScore: bestAttempt?.percentage || 0,
            passed: bestAttempt?.passed || false,
            scores: attempts.map(a => ({ score: a.percentage, date: a.completedAt || a.createdAt }))
        };
    });

    // Recent activity (last 10)
    const recentActivity = await Activity.find({
        user: studentId,
        course: courseId
    }).sort({ createdAt: -1 }).limit(10).select('action details createdAt');

    res.json({
        courseTitle: course.title,
        overview: {
            totalLectures,
            completedLectures: completedCount,
            overallPercent,
            totalQuizzes: quizzes.length,
            quizzesPassed: quizPerformance.filter(q => q.passed).length
        },
        sectionProgress,
        activityTimeline,
        completionTimeline,
        statusDistribution,
        submissions: { onTime: onTimeCount, late: lateCount },
        quizPerformance,
        recentActivity
    });
});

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
    getCourseAnalytics,
    getStudentProgressDetail,
    getMyAnalytics,
    toggleStudentAI,
    toggleAIBlockStudent
};
