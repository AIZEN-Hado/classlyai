const asyncHandler = require('express-async-handler');
const { getPool } = require('../data/pool');
const { loadAccess } = require('../data/access');
const policy = require('../auth/policy');
const tutor = require('../data/tutor');
const { answerQuestion } = require('../services/tutorService');
const { fail, text, uuid } = require('../middleware/http');

function createStudentAiController({ getDb = getPool, answer = answerQuestion } = {}) {
    async function courseAccess(db, req, res, id) {
        const access = await loadAccess(db, req.user, id);
        if (!access || !policy.canReadCourse(access, access.course)) fail(res, 404, 'Course not found');
        const blocked = await tutor.blocked(db, access.course.id, req.user.id);
        return { access, blocked };
    }

    async function requireTutor(db, req, res, id) {
        const { access, blocked } = await courseAccess(db, req, res, id);
        if (!policy.can.useTutor(access, blocked)) fail(res, 403, 'The local tutor is unavailable for this course');
        return access.course;
    }

    async function own(req, res) {
        const row = await tutor.find(getDb(), req.params.id, req.user.id);
        if (!row) fail(res, 404, 'Conversation not found');
        return row;
    }

    const getCourseAIStatus = asyncHandler(async (req, res) => {
        const { access, blocked } = await courseAccess(getDb(), req, res, req.params.courseId);
        res.json({ available: policy.can.useTutor(access, blocked), isBlocked: blocked, allowStudentAI: access.course.allowStudentAI });
    });

    const createConversation = asyncHandler(async (req, res) => {
        const body = req.body ?? {};
        const db = getDb();
        const course = await requireTutor(db, req, res, uuid(res, body.courseId, 'course'));
        const title = text(res, body.title, 'title', 100) || 'New conversation';
        res.locals.activity = { skip: true };
        res.status(201).json(await tutor.create(db, req.user.id, course.id, title));
    });

    const getConversations = asyncHandler(async (req, res) => {
        const courseId = req.query.courseId === undefined ? null : uuid(res, req.query.courseId, 'course');
        res.json(await tutor.list(getDb(), req.user.id, courseId));
    });

    const getConversation = asyncHandler(async (req, res) => {
        const row = await own(req, res);
        res.json({ ...row, messages: await tutor.messages(getDb(), row._id) });
    });

    const renameConversation = asyncHandler(async (req, res) => {
        const title = text(res, req.body?.title, 'title', 100, { required: true });
        const { rowCount } = await getDb().query('UPDATE classly.conversations SET title = $3, title_edited = true WHERE id = $1 AND user_id = $2',
            [req.params.id, req.user.id, title]);
        if (!rowCount) fail(res, 404, 'Conversation not found');
        res.locals.activity = { skip: true };
        res.json({ title });
    });

    const deleteConversation = asyncHandler(async (req, res) => {
        const { rowCount } = await getDb().query('DELETE FROM classly.conversations WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
        if (!rowCount) fail(res, 404, 'Conversation not found');
        res.locals.activity = { skip: true };
        res.json({ message: 'Conversation deleted' });
    });

    const sendMessage = asyncHandler(async (req, res) => {
        const question = text(res, req.body?.message, 'message', 2000, { required: true });
        const row = await own(req, res);
        const db = getDb();
        await requireTutor(db, req, res, row.course);
        const result = await answer(question, await tutor.passages(db, row.course, question));
        const saved = await tutor.append(db, { id: row._id, userId: req.user.id, question, answer: result, checkAccess: async (client, id) => {
            await requireTutor(client, req, res, id);
            for (const citation of result.citations) {
                const { rowCount } = await client.query(`
                    SELECT 1 FROM classly.lectures AS lecture JOIN classly.sections AS section ON section.id = lecture.section_id
                    WHERE lecture.id = $1 AND lecture.course_id = $2 AND lecture.is_public AND section.is_public
                        AND strpos(lecture.description, $3) > 0
                `, [citation.lectureId, id, citation.quote]);
                if (!rowCount) fail(res, 409, 'The source lesson changed. Ask again.');
            }
        } });
        if (!saved) fail(res, 404, 'Conversation not found');
        res.locals.activity = { skip: true };
        res.json(saved);
    });

    return { getCourseAIStatus, createConversation, getConversations, getConversation, renameConversation, deleteConversation, sendMessage };
}

module.exports = { createStudentAiController };
