const asyncHandler = require('express-async-handler');
const policy = require('../auth/policy');
const { loadAccess } = require('../data/access');
const activities = require('../data/activities');
const comments = require('../data/comments');
const courses = require('../data/courses');
const curriculum = require('../data/curriculum');
const enrollments = require('../data/enrollments');
const progress = require('../data/progress');
const users = require('../data/users');
const { getPool } = require('../data/pool');

function createProgressController({ getDb = getPool } = {}) {
    const fail = (res, status, message) => {
        res.status(status);
        throw new Error(message);
    };
    const clearlyLogged = res => { res.locals.activity = { skip: true }; };

    // The lecture and the caller's standing in its course. Staff may read; only enrolled students may record progress.
    async function openLecture(req, res, { mustBeEnrolled }) {
        const found = await curriculum.getLecture(getDb(), req.params.id);
        const access = found && await loadAccess(getDb(), req.user, found.lecture.course);
        if (!found || !access || !policy.canReadCourse(access, access.course)) fail(res, 404, 'Lecture not found');
        if (mustBeEnrolled && !access.enrolled) fail(res, 404, 'Not enrolled in this course');
        const denial = policy.lectureDenial(access, found.lecture, found.section);
        if (denial) fail(res, 403, denial);
        return { lecture: found.lecture, access };
    }

    const updateLectureProgress = asyncHandler(async (req, res) => {
        const { lecture, access } = await openLecture(req, res, { mustBeEnrolled: true });
        const { status, notes } = req.body ?? {};
        if (status !== undefined && (typeof status !== 'string' || !(await courses.statusLabels(getDb(), access.course.id)).includes(status))) {
            fail(res, 400, 'That status is not one of this course\'s statuses.');
        }
        if (notes !== undefined && (typeof notes !== 'string' || notes.length > 10_000 || notes.includes('\0'))) fail(res, 400, 'Notes can be up to 10,000 characters.');

        const common = { courseId: access.course.id, studentId: req.user.id, lectureId: lecture._id };
        const { previousStatus, previousNotes } = await progress.setLectureProgress(getDb(), { ...common, status, notes, completedStatus: access.course.completedStatus });

        if (status && status !== previousStatus) {
            const action = status === access.course.completedStatus ? 'Completed' : previousStatus === 'Not Started' ? 'Started' : 'In Progress';
            await activities.record(getDb(), { ...common, userId: req.user.id, action, method: req.method, url: req.originalUrl, details: `Updated status to ${status} for ${lecture.title}` });
        }
        if (notes !== undefined && notes !== previousNotes) {
            // The note itself is not copied into the log: it is the student's own, and the log is visible to more people.
            await activities.record(getDb(), { ...common, userId: req.user.id, action: 'Note Updated', method: req.method, url: req.originalUrl, details: `Updated notes for ${lecture.title}` });
        }
        clearlyLogged(res);
        res.json({ _id: access.course.id, course: access.course.id, student: req.user.id, completedLectures: await progress.entries(getDb(), access.course.id, req.user.id) });
    });

    const toggleLectureRevision = asyncHandler(async (req, res) => {
        const { lecture, access } = await openLecture(req, res, { mustBeEnrolled: true });
        const markedForRevision = await progress.toggleRevision(getDb(), { courseId: access.course.id, studentId: req.user.id, lectureId: lecture._id });
        await activities.record(getDb(), {
            userId: req.user.id, courseId: access.course.id, lectureId: lecture._id, method: req.method, url: req.originalUrl,
            action: markedForRevision ? 'Marked for Revision' : 'Removed from Revision',
            details: `${markedForRevision ? 'Marked' : 'Removed'} "${lecture.title}" ${markedForRevision ? 'for' : 'from'} revision`
        });
        clearlyLogged(res);
        res.json({ markedForRevision });
    });

    const getMyProgress = asyncHandler(async (req, res) => {
        const mine = await progress.mine(getDb(), req.params.id, req.user.id);
        res.json(mine ?? { enrolled: false, completedLectures: [] });
    });

    const getCourseProgresses = asyncHandler(async (req, res) => {
        const keyword = typeof req.query.keyword === 'string' ? req.query.keyword.trim().slice(0, 100) : '';
        const page = Number.parseInt(req.query.page, 10);
        const limit = Math.min(Number.parseInt(req.query.limit, 10), 100);
        const paged = page >= 1 && limit >= 1;
        const { list, total } = await progress.courseProgresses(getDb(), req.course.id, paged ? { keyword, page, limit } : { keyword });
        res.json(paged ? { progresses: list, page, pages: Math.ceil(total / limit), total } : list);
    });

    const getStudentActivity = asyncHandler(async (req, res) => {
        const student = await users.findById(getDb(), req.params.studentId);
        if (!student || !(await enrollments.isEnrolled(getDb(), req.course.id, student.id))) fail(res, 404, 'Student not found');
        const page = Math.max(Number.parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 15, 1), 100);
        const { activities: items, total } = await activities.listForUser(getDb(), req.course.id, student.id, { page, limit });
        res.json({ student: { _id: student.id, name: student.name, email: student.email, role: student.role }, activities: items, page, pages: Math.ceil(total / limit), total });
    });

    // Classmates can see each other's progress only when the instructor turned it on, and only as names.
    async function peerAccess(req, res) {
        const access = await loadAccess(getDb(), req.user, req.params.id);
        if (!access) fail(res, 404, 'Course not found');
        if (!access.course.allowPeerProgress) fail(res, 403, 'Peer progress viewing is not enabled for this course');
        if (!access.enrolled) fail(res, 403, 'You are not enrolled in this course');
        return access;
    }

    const getPeerStudentList = asyncHandler(async (req, res) => {
        const access = await peerAccess(req, res);
        const keyword = typeof req.query.keyword === 'string' ? req.query.keyword.trim().slice(0, 100) : '';
        const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 50);
        res.json(await enrollments.listStudents(getDb(), access.course.id, { keyword, limit, forPeers: true }));
    });

    const getPeerStudentProgress = asyncHandler(async (req, res) => {
        const access = await peerAccess(req, res);
        const found = await users.findById(getDb(), req.params.studentId);
        if (!found || !(await enrollments.isEnrolled(getDb(), access.course.id, found.id))) fail(res, 404, 'Student is not enrolled');
        const peer = { _id: found.id, name: found.name };

        const course = await courses.structure(getDb(), access.course.id);
        const done = new Map((await progress.entries(getDb(), access.course.id, peer._id)).map(entry => [entry.lecture, entry]));
        const completedStatus = course.completedStatus || 'Completed';
        let totalLectures = 0;
        let completedLectures = 0;
        const sections = course.sections.filter(section => section.isPublic).map((section, sectionIndex) => {
            const lectures = section.lectures.filter(lecture => lecture.isPublic).map((lecture, lectureIndex) => {
                totalLectures++;
                const entry = done.get(lecture._id);
                const status = entry ? entry.status : 'Not Started';
                if (status === completedStatus) completedLectures++;
                return { _id: lecture._id, title: lecture.title, number: lecture.number || lectureIndex + 1, status, statusDate: entry?.statusDate ?? null };
            });
            const completedCount = lectures.filter(lecture => lecture.status === completedStatus).length;
            return {
                _id: section._id, title: section.title, sectionNumber: sectionIndex + 1, lectures, completedCount, totalCount: lectures.length,
                progressPercent: lectures.length ? Math.round((completedCount / lectures.length) * 100) : 0
            };
        });
        res.json({
            student: peer,
            course: { _id: course._id, title: course.title, lectureStatuses: course.lectureStatuses },
            progress: { completedLectures, totalLectures, progressPercent: totalLectures ? Math.round((completedLectures / totalLectures) * 100) : 0 },
            sections
        });
    });

    const getUserStats = asyncHandler(async (req, res) => {
        res.json(await progress.stats(getDb(), req.user.id));
    });

    // Comments follow the lecture's visibility: anyone who may open it may read them; staff and enrolled students may write.
    const addComment = asyncHandler(async (req, res) => {
        const { lecture, access } = await openLecture(req, res, { mustBeEnrolled: false });
        if (!policy.can.viewAsStaff(access) && !access.enrolled) fail(res, 403, 'You must be enrolled to comment');
        const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
        if (!content || content.length > 2000 || content.includes('\0')) fail(res, 400, 'Write a comment of up to 2,000 characters.');

        const comment = await comments.add(getDb(), { courseId: access.course.id, lectureId: lecture._id, userId: req.user.id, content });
        await activities.record(getDb(), { userId: req.user.id, courseId: access.course.id, lectureId: lecture._id, action: 'Comment', method: req.method, url: req.originalUrl, details: content });
        clearlyLogged(res);
        res.status(201).json(comment);
    });

    const getLectureComments = asyncHandler(async (req, res) => {
        const { lecture } = await openLecture(req, res, { mustBeEnrolled: false });
        res.json(await comments.list(getDb(), lecture._id));
    });

    return { updateLectureProgress, toggleLectureRevision, getMyProgress, getCourseProgresses, getStudentActivity, getPeerStudentList, getPeerStudentProgress, getUserStats, addComment, getLectureComments };
}

module.exports = { createProgressController };
