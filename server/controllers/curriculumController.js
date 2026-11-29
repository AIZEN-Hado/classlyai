const asyncHandler = require('express-async-handler');
const policy = require('../auth/policy');
const { loadAccess } = require('../data/access');
const courses = require('../data/courses');
const curriculum = require('../data/curriculum');
const { notifyCourseStudents } = require('../data/notifications');
const { getPool } = require('../data/pool');

const sectionImportance = ['Optional', 'Normal', 'Important', 'Very Important', ''];
const lectureImportance = ['None', ...sectionImportance];
const textOf = value => (typeof value === 'string' ? value.trim() : '');

function createCurriculumController({ getDb = getPool } = {}) {
    const fail = (res, status, message) => {
        res.status(status);
        throw new Error(message);
    };
    const flag = (res, body, key) => {
        if (body[key] === undefined) return undefined;
        if (typeof body[key] !== 'boolean') fail(res, 400, `${key} must be true or false.`);
        return body[key];
    };
    const optionalText = (res, body, key, limit) => {
        if (body[key] === undefined) return undefined;
        if (typeof body[key] !== 'string' || body[key].length > limit || body[key].includes('\0')) fail(res, 400, `${key} is too long.`);
        return body[key].trim();
    };
    const without = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

    function readSection(res, body, { requireTitle }) {
        const title = textOf(body.title);
        if (requireTitle && !title) fail(res, 400, 'Please add a section title.');
        if (title.length > 200 || title.includes('\0')) fail(res, 400, 'Use a title of up to 200 characters.');
        if (body.importance !== undefined && !sectionImportance.includes(body.importance)) fail(res, 400, 'Importance is not one of the allowed values.');
        return without({ title: title || undefined, isPublic: flag(res, body, 'isPublic'), isPreview: flag(res, body, 'isPreview'), importance: body.importance });
    }

    function readLecture(res, body, { creating }) {
        const title = textOf(body.title);
        if (creating && !title) fail(res, 400, 'Please add a lecture title.');
        if (title.length > 300 || title.includes('\0')) fail(res, 400, 'Use a title of up to 300 characters.');
        if (body.importance !== undefined && !lectureImportance.includes(body.importance)) fail(res, 400, 'Importance is not one of the allowed values.');
        let number;
        if (body.number !== undefined && body.number !== null && body.number !== '') {
            number = Number(body.number);
            if (!Number.isInteger(number) || number < 0 || number > 100_000) fail(res, 400, 'The lecture number must be a whole number.');
        }
        let dueDate;
        if (body.dueDate !== undefined) {
            if (body.dueDate === null || body.dueDate === '') {
                dueDate = null;
            } else {
                dueDate = new Date(body.dueDate);
                if (Number.isNaN(dueDate.getTime())) fail(res, 400, 'The due date is not a valid date.');
            }
        }
        return without({
            title: title || undefined, number, dueDate, importance: body.importance,
            resourceUrl: optionalText(res, body, 'resourceUrl', 2000), description: optionalText(res, body, 'description', 10_000), status: optionalText(res, body, 'status', 50),
            isPublic: flag(res, body, 'isPublic'), isPreview: flag(res, body, 'isPreview')
        });
    }

    const announce = (req, details) => {
        if (!req.access.course.notifyNewContent) return;
        notifyCourseStudents(getDb(), req.access.course.id, { ...details, type: 'new_content' }).catch(error => console.error('Could not notify students.', error.code ?? error.name));
    };

    const structure = courseId => courses.structure(getDb(), courseId);

    const addSection = asyncHandler(async (req, res) => {
        const fields = readSection(res, req.body ?? {}, { requireTitle: true });
        await curriculum.addSection(getDb(), req.course.id, fields);
        announce(req, { title: `New Section: ${fields.title}`, message: `A new section "${fields.title}" was added to "${req.course.title}"`, link: `/course/${req.course.id}` });
        res.status(201).json(await structure(req.course.id));
    });

    const updateSection = asyncHandler(async (req, res) => {
        const fields = readSection(res, req.body ?? {}, { requireTitle: false });
        if (!(await curriculum.updateSection(getDb(), req.course.id, req.params.sectionId, fields))) fail(res, 404, 'Section not found');
        res.json(await structure(req.course.id));
    });

    const deleteSection = asyncHandler(async (req, res) => {
        if (!(await curriculum.removeSection(getDb(), req.course.id, req.params.sectionId))) fail(res, 404, 'Section not found');
        res.json({ id: req.params.sectionId });
    });

    const addLectureToSection = asyncHandler(async (req, res) => {
        const fields = readLecture(res, req.body ?? {}, { creating: true });
        const lecture = await curriculum.addLecture(getDb(), req.course.id, req.params.sectionId, fields);
        if (!lecture) fail(res, 404, 'Section not found');
        announce(req, { title: `New Lecture: ${lecture.title}`, message: `A new lecture "${lecture.title}" was added to "${req.course.title}"`, link: `/course/${req.course.id}/lecture/${lecture._id}` });
        res.status(201).json(lecture);
    });

    const updateLecture = asyncHandler(async (req, res) => {
        res.json(await curriculum.updateLecture(getDb(), req.lecture._id, readLecture(res, req.body ?? {}, { creating: false })));
    });

    const deleteLecture = asyncHandler(async (req, res) => {
        await curriculum.removeLecture(getDb(), req.lecture._id);
        res.json({ id: req.lecture._id });
    });

    // Opening one lecture applies the same visibility rules as the course page, so a lecture's link is never handed out early.
    const getLecture = asyncHandler(async (req, res) => {
        const found = await curriculum.getLecture(getDb(), req.params.id);
        if (!found) fail(res, 404, 'Lecture not found');
        const access = await loadAccess(getDb(), req.user, found.lecture.course);
        if (!policy.canReadCourse(access, access.course)) fail(res, 404, 'Lecture not found');
        const denial = policy.lectureDenial(access, found.lecture, found.section);
        if (denial) fail(res, 403, denial);
        res.json(found.lecture);
    });

    return { addSection, updateSection, deleteSection, addLectureToSection, updateLecture, deleteLecture, getLecture };
}

module.exports = { createCurriculumController };
