const asyncHandler = require('express-async-handler');
const policy = require('../auth/policy');
const { isId, loadAccess } = require('../data/access');
const quizzes = require('../data/quizzes');
const activities = require('../data/activities');
const { notifyCourseStudents } = require('../data/notifications');
const { getPool } = require('../data/pool');
const { judgeShortAnswers } = require('../services/answerGrader');

const maxQuestions = 100;
const maxAnswerLength = 2000;

function fail(res, status, message) {
    res.status(status);
    throw new Error(message);
}

function text(res, value, label, max, required = false) {
    if (typeof value !== 'string' || value.includes('\0') || value.trim().length > max || (required && !value.trim())) {
        fail(res, 400, `${label} must be ${required ? 'nonempty ' : ''}text of up to ${max} characters`);
    }
    return value.trim();
}

function questionList(res, value) {
    if (!Array.isArray(value) || value.length === 0 || value.length > maxQuestions) {
        fail(res, 400, `Provide between 1 and ${maxQuestions} questions`);
    }
    return value.map(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) fail(res, 400, 'Invalid quiz question');
        const { questionType = 'mcq', correctAnswer, points = 1 } = item;
        const questionText = text(res, item.questionText, 'Question', 2000, true);
        if (typeof points !== 'number' || !Number.isFinite(points) || points < 0.01 || points > 9999.99 ||
            Math.abs(points * 100 - Math.round(points * 100)) > 1e-7) {
            fail(res, 400, 'Points must be between 0.01 and 9999.99 with at most two decimals');
        }

        let options = [];
        let solution = correctAnswer;
        switch (questionType) {
            case 'mcq':
                if (!Array.isArray(item.options) || item.options.length < 2 || item.options.length > 20 ||
                    !Number.isInteger(correctAnswer) || correctAnswer < 0 || correctAnswer >= item.options.length) {
                    fail(res, 400, 'Multiple choice questions need 2 to 20 options and a valid correct option index');
                }
                options = item.options.map(option => text(res, option, 'Option', 500, true));
                break;
            case 'true-false':
                if (typeof correctAnswer !== 'boolean') fail(res, 400, 'True or false questions need a boolean answer');
                break;
            case 'short-answer':
                solution = text(res, correctAnswer, 'Correct answer', maxAnswerLength, true);
                break;
            default:
                fail(res, 400, 'Invalid question type');
        }
        return { questionText, questionType, options, correctAnswer: solution, points };
    });
}

function readQuiz(res, body, creating = false) {
    const patch = creating ? {
        description: '', passingScore: 70, timeLimit: 0, attemptsAllowed: -1, isRequired: false, isActive: true, section: null
    } : {};
    if (body.title !== undefined || creating) patch.title = text(res, body.title, 'Title', 200, true);
    if (body.description !== undefined) patch.description = text(res, body.description, 'Description', 5000);
    if (body.questions !== undefined || creating) patch.questions = questionList(res, body.questions);
    if (body.sectionId !== undefined) {
        if (body.sectionId !== null && !isId(body.sectionId)) fail(res, 400, 'Invalid section ID');
        patch.section = body.sectionId;
    }
    for (const [field, min, max] of [['passingScore', 0, 100], ['timeLimit', 0, 2_147_483_647], ['attemptsAllowed', 1, 2_147_483_647]]) {
        const value = body[field];
        if (value === undefined) continue;
        if (!(field === 'attemptsAllowed' && value === -1) && (!Number.isInteger(value) || value < min || value > max)) {
            fail(res, 400, `Invalid ${field}`);
        }
        patch[field] = value;
    }
    for (const field of ['isRequired', 'isActive']) {
        if (body[field] === undefined) continue;
        if (typeof body[field] !== 'boolean') fail(res, 400, `Invalid ${field}`);
        patch[field] = body[field];
    }
    if (!Object.keys(patch).length) fail(res, 400, 'Provide quiz fields to update');
    return patch;
}

async function grade(res, submitted, quiz, judge) {
    const seen = new Set();
    const graded = submitted.map(entry => {
        const index = entry?.questionIndex;
        if (!Number.isInteger(index) || index < 0 || index >= quiz.questions.length || seen.has(index)) {
            fail(res, 400, 'Each answer must identify a different question in this quiz');
        }
        seen.add(index);
        const question = quiz.questions[index];
        let answer = entry.answer;
        switch (question.questionType) {
            case 'mcq':
                if (!Number.isInteger(answer) || answer < 0 || answer >= question.options.length) fail(res, 400, 'Invalid option index');
                break;
            case 'true-false':
                if (typeof answer !== 'boolean') fail(res, 400, 'Invalid true or false answer');
                break;
            case 'short-answer':
                answer = text(res, answer, 'Answer', maxAnswerLength);
                break;
        }
        const isCorrect = question.questionType === 'short-answer'
            ? answer.toLowerCase() === question.correctAnswer.trim().toLowerCase()
            : answer === question.correctAnswer;
        return { questionIndex: index, answer, isCorrect, pointsEarned: isCorrect ? question.points : 0 };
    });
    // Short answers that miss the key exactly get a second look from the local grader, which can only add credit.
    const retry = graded.filter(answer => !answer.isCorrect && quiz.questions[answer.questionIndex].questionType === 'short-answer' && answer.answer);
    const credited = await judge(retry.map(answer => [quiz.questions[answer.questionIndex].correctAnswer, answer.answer]));
    retry.forEach((answer, position) => {
        if (!credited[position]) return;
        answer.isCorrect = true;
        answer.pointsEarned = quiz.questions[answer.questionIndex].points;
    });
    const cents = graded.reduce((sum, answer) => sum + Math.round(answer.pointsEarned * 100), 0);
    const totalCents = Math.round(quiz.totalPoints * 100);
    const percentage = totalCents ? Math.round(100 * cents / totalCents) : 0;
    return { graded, score: cents / 100, percentage, passed: totalCents > 0 && percentage >= quiz.passingScore };
}

function createQuizController({ getDb = getPool, judge = judgeShortAnswers } = {}) {
    async function courseAccess(db, req, res, courseId) {
        const access = await loadAccess(db, req.user, courseId);
        if (!access) fail(res, 404, 'Course not found');
        return access;
    }

    async function findQuiz(db, res, id, options) {
        const quiz = await quizzes.get(db, id, options);
        if (!quiz) fail(res, 404, 'Quiz not found');
        return quiz;
    }

    function requireContent(res, access) {
        if (!policy.can.manageContent(access)) fail(res, 403, 'Not authorized to manage quizzes for this course');
    }

    async function validateSection(db, res, courseId, sectionId) {
        if (sectionId && !await quizzes.sectionInCourse(db, courseId, sectionId)) {
            fail(res, 400, 'Section not found in this course');
        }
    }

    function requireReadable(res, access) {
        if (!policy.canReadCourse(access, access.course)) fail(res, 404, 'Course not found');
        if (!policy.can.readQuizzes(access)) fail(res, 403, 'Not authorized to view quizzes for this course');
    }

    function requireTake(res, access, quiz) {
        requireReadable(res, access);
        if (!policy.quizVisibleToLearners(access.course, quiz)) fail(res, 404, 'Quiz not found');
        if (!policy.can.takeQuiz(access, quiz)) fail(res, 403, 'You must be enrolled to take the quiz');
    }

    function auditChange(res, quiz, action) {
        res.locals.activity = { course: quiz.course, action, details: action, data: null };
    }

    function auditAttempt(db, req, quiz, action) {
        return activities.record(db, {
            userId: req.user.id, studentId: req.user.id, courseId: quiz.course, action, method: req.method,
            url: `/api/quizzes/${quiz._id}${req.path.endsWith('/start') ? '/start' : '/submit'}`, details: action
        });
    }

    function notify(access, quiz) {
        if (!access.course.notifyNewQuiz || !policy.quizVisibleToLearners(access.course, quiz)) return;
        notifyCourseStudents(getDb(), quiz.course, {
            title: `New Quiz: ${quiz.title}`,
            message: `A new quiz "${quiz.title}" is available in "${access.course.title}"`,
            type: 'quiz',
            link: `/course/${quiz.course}?tab=quizzes`
        }).catch(error => console.error('Could not notify students.', error.code ?? error.name));
    }

    const createQuiz = asyncHandler(async (req, res) => {
        const body = req.body ?? {};
        if (!isId(body.courseId)) fail(res, 400, 'A valid course ID is required');
        const db = getDb();
        const access = await courseAccess(db, req, res, body.courseId);
        requireContent(res, access);
        const patch = readQuiz(res, body, true);
        const quiz = await quizzes.transaction(db, async client => {
            await validateSection(client, res, access.course.id, patch.section);
            return quizzes.create(client, access.course.id, req.user.id, patch);
        });
        auditChange(res, quiz, 'Quiz Created');
        notify(access, quiz);
        res.status(201).json(quizzes.present(quiz, true));
    });

    const getCourseQuizzes = asyncHandler(async (req, res) => {
        const db = getDb();
        const access = await courseAccess(db, req, res, req.params.courseId);
        requireReadable(res, access);
        res.json(await quizzes.list(db, access.course.id, req.user.id, {
            staff: policy.can.viewAsStaff(access),
            keys: policy.can.manageContent(access)
        }));
    });

    const getQuiz = asyncHandler(async (req, res) => {
        const db = getDb();
        const quiz = await findQuiz(db, res, req.params.id);
        const access = await courseAccess(db, req, res, quiz.course);
        requireReadable(res, access);
        if (!policy.can.viewAsStaff(access)) requireTake(res, access, quiz);
        const keys = policy.can.manageContent(access);
        res.json(quizzes.present(keys ? await findQuiz(db, res, quiz._id, { keys }) : quiz, keys));
    });

    const updateQuiz = asyncHandler(async (req, res) => {
        const quiz = await quizzes.transaction(getDb(), async db => {
            await quizzes.lockQuiz(db, req.params.id, true);
            const current = await findQuiz(db, res, req.params.id);
            const access = await courseAccess(db, req, res, current.course);
            requireContent(res, access);
            const patch = readQuiz(res, req.body ?? {});
            await validateSection(db, res, current.course, patch.section);
            return quizzes.update(db, current._id, patch);
        });
        auditChange(res, quiz, 'Quiz Updated');
        res.json(quizzes.present(quiz, true));
    });

    const deleteQuiz = asyncHandler(async (req, res) => {
        const db = getDb();
        const quiz = await findQuiz(db, res, req.params.id);
        requireContent(res, await courseAccess(db, req, res, quiz.course));
        if (!await quizzes.remove(db, quiz._id)) fail(res, 404, 'Quiz not found');
        auditChange(res, quiz, 'Quiz Deleted');
        res.json({ message: 'Quiz deleted successfully' });
    });

    async function taking(req, res, action) {
        res.locals.activity = { skip: true };
        return quizzes.transaction(getDb(), async db => {
            await quizzes.lockQuiz(db, req.params.id);
            const quiz = await findQuiz(db, res, req.params.id, { keys: true });
            const access = await courseAccess(db, req, res, quiz.course);
            requireTake(res, access, quiz);
            if (!await quizzes.lockEnrollment(db, quiz.course, req.user.id)) fail(res, 403, 'You must be enrolled to take the quiz');
            return action(db, quizzes.present(quiz, true));
        });
    }

    async function timeOut(db, req, quiz, attempt) {
        await quizzes.finish(db, { attemptId: attempt._id, status: 'timed-out', completedAt: attempt.serverTime });
        await auditAttempt(db, req, quiz, 'Quiz Timed Out');
    }

    const startQuizAttempt = asyncHandler(async (req, res) => {
        const outcome = await taking(req, res, async (db, quiz) => {
            const open = await quizzes.openAttempt(db, quiz._id, req.user.id);
            if (open) {
                if (!open.overdue) {
                    const { snapshot, serverTime, overdue, ...attempt } = open;
                    return { created: false, attempt: { ...attempt, answers: [] }, quiz: quizzes.present(snapshot ?? quiz) };
                }
                await timeOut(db, req, quiz, open);
            }
            if (quiz.attemptsAllowed > 0 && await quizzes.attemptsUsed(db, quiz._id, req.user.id) >= quiz.attemptsAllowed) {
                return { limit: quiz.attemptsAllowed };
            }
            if (!quiz.questions.length) return { empty: true };

            const attempt = await quizzes.start(db, quiz, req.user.id);
            await auditAttempt(db, req, quiz, 'Quiz Started');
            return { created: true, attempt, quiz: quizzes.present(quiz) };
        });
        if (outcome.limit) fail(res, 400, `Maximum attempts (${outcome.limit}) reached for this quiz`);
        if (outcome.empty) fail(res, 409, 'This quiz has no questions');
        const { created, attempt, quiz } = outcome;
        res.status(created ? 201 : 200).json({ attempt, quiz });
    });

    const submitQuizAttempt = asyncHandler(async (req, res) => {
        const { attemptId, answers } = req.body ?? {};
        if (!isId(attemptId)) fail(res, 400, 'A valid attempt ID is required');
        if (!Array.isArray(answers) || answers.length > maxQuestions) fail(res, 400, 'Provide a valid answers list');
        const outcome = await taking(req, res, async (db, quiz) => {
            const open = await quizzes.forSubmission(db, attemptId, quiz._id, req.user.id);
            if (!open) fail(res, 404, 'Attempt not found');
            if (open.status === 'timed-out') return null;
            if (open.status !== 'in-progress') fail(res, 409, 'This attempt has already been submitted');
            if (open.overdue) {
                await timeOut(db, req, quiz, open);
                return null;
            }

            const snapshot = open.snapshot ?? quiz;
            const marked = await grade(res, answers, snapshot, judge);
            const attempt = await quizzes.finish(db, {
                attemptId, status: 'completed', completedAt: open.serverTime, ...marked
            });
            await auditAttempt(db, req, quiz, 'Quiz Submitted');
            return { attempt, quiz: snapshot, result: {
                score: attempt.score, totalPoints: attempt.totalPoints, percentage: attempt.percentage,
                passed: attempt.passed, passingScore: snapshot.passingScore
            } };
        });
        if (!outcome) return res.status(400).json({ message: 'Time limit exceeded', code: 'QUIZ_TIMED_OUT' });
        res.json(outcome);
    });

    const getAttemptResult = asyncHandler(async (req, res) => {
        const db = getDb();
        const row = await quizzes.findAttempt(db, req.params.attemptId);
        if (!row) fail(res, 404, 'Attempt not found');
        const { snapshot, quiz: quizId, ...attempt } = row;
        const access = await courseAccess(db, req, res, attempt.course);
        if (!policy.can.readQuizAttempt(access, attempt.student === req.user.id)) fail(res, 403, 'Not authorized to view this attempt');
        const keys = attempt.status === 'completed';
        const quiz = snapshot ?? await findQuiz(db, res, quizId, { keys });
        res.json({ ...attempt, quiz: quizzes.present(quiz, keys) });
    });

    const getMyAttempts = asyncHandler(async (req, res) => {
        const db = getDb();
        const quiz = await findQuiz(db, res, req.params.id);
        requireTake(res, await courseAccess(db, req, res, quiz.course), quiz);
        res.json(await quizzes.mine(db, quiz._id, req.user.id));
    });

    const getQuizAnalytics = asyncHandler(async (req, res) => {
        const db = getDb();
        const quiz = await findQuiz(db, res, req.params.id);
        const access = await courseAccess(db, req, res, quiz.course);
        if (!policy.can.viewAsStaff(access)) fail(res, 403, 'Not authorized to view quiz analytics');
        res.json(await quizzes.analytics(db, quiz, policy.can.manageStudents(access)));
    });

    return { createQuiz, getCourseQuizzes, getQuiz, updateQuiz, deleteQuiz, startQuizAttempt,
        submitQuizAttempt, getAttemptResult, getMyAttempts, getQuizAnalytics };
}

module.exports = { createQuizController };
