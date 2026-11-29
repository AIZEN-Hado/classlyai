const asyncHandler = require('express-async-handler');
const policy = require('../auth/policy');
const courses = require('../data/courses');
const { getPool } = require('../data/pool');

const levels = ['Beginner', 'Intermediate', 'Advanced', ''];
const statuses = ['Draft', 'Published', 'Archived'];
const currencies = ['INR', 'USD'];
const notificationKeys = ['newContent', 'newBroadcast', 'newQuiz', 'dueDateReminder', 'aiAccessChange', 'progressMilestone'];
const textOf = value => (typeof value === 'string' ? value.trim() : '');

function createCoursesController({ getDb = getPool } = {}) {
    const fail = (res, status, message) => {
        res.status(status);
        throw new Error(message);
    };
    const stringList = (res, value, label) => {
        if (!Array.isArray(value) || value.length > 30 || value.some(item => typeof item !== 'string' || item.length > 300 || item.includes('\0'))) {
            fail(res, 400, `${label} must be a list of up to 30 short texts.`);
        }
        return value.map(item => item.trim()).filter(Boolean);
    };

    const createCourse = asyncHandler(async (req, res) => {
        const title = textOf(req.body?.title);
        const description = textOf(req.body?.description);
        if (!title || !description) fail(res, 400, 'Please add all fields');
        if (title.length > 200 || description.length > 5000 || `${title}${description}`.includes('\0')) {
            fail(res, 400, 'Use a title of up to 200 characters and a description of up to 5000.');
        }
        const course = await courses.create(getDb(), req.user.id, { title, description });
        res.status(201).json(courses.toApi(course, { sections: [], lectureStatuses: await getDb().query('SELECT label, color FROM classly.course_statuses WHERE course_id = $1 ORDER BY position', [course.id]).then(result => result.rows) }));
    });

    // Turns the request body into the changes to make, refusing anything malformed. Empty text leaves a field as it was.
    async function readPatch(req, res) {
        const body = req.body ?? {};
        const patch = {};
        const title = textOf(body.title);
        const description = textOf(body.description);
        if (title) {
            if (title.length > 200 || title.includes('\0')) fail(res, 400, 'Use a title of up to 200 characters.');
            patch.title = title;
        }
        if (description) {
            if (description.length > 5000 || description.includes('\0')) fail(res, 400, 'Use a description of up to 5000 characters.');
            patch.description = description;
        }
        if (body.status) {
            if (!statuses.includes(body.status)) fail(res, 400, 'Status must be Draft, Published or Archived.');
            patch.status = body.status;
        }
        if (body.level !== undefined) {
            if (!levels.includes(body.level)) fail(res, 400, 'Level must be Beginner, Intermediate, Advanced or empty.');
            patch.level = body.level;
        }
        if (body.category !== undefined) {
            if (typeof body.category !== 'string' || body.category.length > 100) fail(res, 400, 'Category is too long.');
            patch.category = body.category.trim();
        }
        if (body.thumbnail !== undefined) {
            if (typeof body.thumbnail !== 'string' || body.thumbnail.length > 100_000) fail(res, 400, 'Thumbnail is too large.');
            patch.thumbnail = body.thumbnail.trim();
        }
        for (const [key, label] of [['tags', 'Tags'], ['requirements', 'Requirements'], ['whatYouWillLearn', 'Learning points']]) {
            if (body[key] !== undefined) patch[key] = stringList(res, body[key], label);
        }
        if (body.allowPeerProgress !== undefined) {
            if (typeof body.allowPeerProgress !== 'boolean') fail(res, 400, 'allowPeerProgress must be true or false.');
            patch.allowPeerProgress = body.allowPeerProgress;
        }
        if (body.notificationSettings !== undefined) {
            const settings = body.notificationSettings;
            if (!settings || typeof settings !== 'object' || Object.entries(settings).some(([key, value]) => !notificationKeys.includes(key) || typeof value !== 'boolean')) {
                fail(res, 400, 'Notification settings must be true or false for each known setting.');
            }
            Object.assign(patch, settings);
        }
        for (const key of ['price', 'originalPrice']) {
            if (body[key] === undefined) continue;
            const value = Number(body[key]);
            if (!Number.isFinite(value) || value < 0 || value > 10_000_000) fail(res, 400, 'Prices must be between 0 and 10,000,000.');
            patch[key] = Math.round(value * 100) / 100;
        }
        if (body.currency !== undefined) {
            if (!currencies.includes(body.currency)) fail(res, 400, 'Currency must be INR or USD.');
            patch.currency = body.currency;
        }
        if (body.isMarketplace !== undefined) {
            if (typeof body.isMarketplace !== 'boolean') fail(res, 400, 'isMarketplace must be true or false.');
            patch.isMarketplace = body.isMarketplace;
        }

        let labels;
        if (body.lectureStatuses !== undefined) {
            const list = body.lectureStatuses;
            if (!Array.isArray(list) || list.length < 1 || list.length > 10) fail(res, 400, 'Add between 1 and 10 progress statuses.');
            labels = list.map(entry => ({ label: textOf(entry?.label), color: typeof entry?.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(entry.color) ? entry.color : '#475569' }));
            if (labels.some(entry => !entry.label || entry.label.length > 40) || new Set(labels.map(entry => entry.label)).size !== labels.length) {
                fail(res, 400, 'Each status needs a different label of up to 40 characters.');
            }
        }
        const completed = textOf(body.completedStatus);
        if (completed) {
            const available = labels ? labels.map(entry => entry.label) : await courses.statusLabels(getDb(), req.course.id);
            if (!available.includes(completed)) fail(res, 400, 'The completed status must be one of the course statuses.');
            patch.completedStatus = completed;
        }
        return { patch, labels };
    }

    const updateCourse = asyncHandler(async (req, res) => {
        const { patch, labels } = await readPatch(req, res);
        // Selling a course is for instructors. A student-role owner saving their settings sends the unchanged values back, which is fine.
        const current = await courses.structure(getDb(), req.course.id);
        const changesSales = ['isMarketplace', 'price', 'originalPrice', 'currency'].some(key => key in patch && patch[key] !== current[key]);
        if (changesSales && !policy.isInstructor(req.user)) fail(res, 403, 'Only instructors can sell courses.');

        const row = await courses.update(getDb(), req.course.id, patch, labels);
        res.json(courses.toApi(row, { lectureStatuses: labels ?? current.lectureStatuses }));
    });

    const getCourses = asyncHandler(async (req, res) => {
        res.json(await courses.listForUser(getDb(), req.user.id));
    });

    const getCourse = asyncHandler(async (req, res) => {
        const { access } = req;
        if (!policy.canReadCourse(access, access.course)) fail(res, 404, 'Course not found');
        const course = await courses.structure(getDb(), access.course.id);

        course.sections = policy.visibleCurriculum(access, course.sections);
        course.totalLectures = course.sections.reduce((total, section) => total + section.lectures.length, 0);
        if (access.isAdmin || access.isOwner) {
            course.userRole = access.isAdmin ? 'admin' : 'owner';
        } else if (access.teacher) {
            course.userRole = 'teacher';
            course.permissions = policy.permissionsOf(access);
        } else {
            course.userRole = 'student';
        }
        res.json(course);
    });

    const deleteCourse = asyncHandler(async (req, res) => {
        try {
            await courses.remove(getDb(), req.course.id);
        } catch (error) {
            // Purchases keep a record of what was bought; a course that has been sold is archived, not erased.
            if (error.code === '23001' || error.code === '23503') fail(res, 409, 'This course has purchases and cannot be deleted. Archive it instead.');
            throw error;
        }
        res.json({ id: req.course.id, message: 'Course deleted successfully' });
    });

    const getCreatedCourses = asyncHandler(async (req, res) => {
        res.json(await courses.listCreated(getDb(), req.user.id));
    });

    const getEnrolledCourses = asyncHandler(async (req, res) => {
        res.json(await courses.listEnrolled(getDb(), req.user.id));
    });

    const searchCourses = asyncHandler(async (req, res) => {
        const query = textOf(req.query.q);
        const filter = ['all', 'enrolled', 'created'].includes(req.query.filter) ? req.query.filter : 'all';
        if (!query || query.length > 100) return res.json([]);
        res.json(await courses.search(getDb(), req.user.id, query, filter));
    });

    return { createCourse, updateCourse, getCourses, getCourse, deleteCourse, getCreatedCourses, getEnrolledCourses, searchCourses };
}

module.exports = { createCoursesController };
