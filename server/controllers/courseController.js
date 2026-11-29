const asyncHandler = require('express-async-handler');
const { getPool } = require('../data/pool');
const { loadAccess } = require('../data/access');
const { transaction } = require('../data/transaction');
const { fail, audit } = require('../middleware/http');
const policy = require('../auth/policy');

function createCourseTutorController({ getDb = getPool } = {}) {
    async function owner(db, req, res) {
        const access = await loadAccess(db, req.user, req.params.id);
        if (!access) fail(res, 404, 'Course not found');
        if (!policy.can.ownCourse(access)) fail(res, 403, 'Not authorized to manage the tutor');
        return access.course.id;
    }

    const toggleStudentAI = asyncHandler(async (req, res) => {
        const db = getDb();
        const id = await owner(db, req, res);
        const { rows: [row] } = await db.query(`
            UPDATE classly.courses SET allow_student_ai = NOT allow_student_ai WHERE id = $1 RETURNING allow_student_ai AS "allowStudentAI"
        `, [id]);
        if (!row) fail(res, 404, 'Course not found');
        audit(res, row.allowStudentAI ? 'Student AI Enabled' : 'Student AI Disabled', id);
        res.json(row);
    });

    const toggleAIBlockStudent = asyncHandler(async (req, res) => {
        const id = await transaction(getDb(), async db => {
            const courseId = await owner(db, req, res);
            const studentId = req.params.studentId;
            const { rowCount } = await db.query('SELECT 1 FROM classly.enrollments WHERE course_id = $1 AND student_id = $2 FOR UPDATE',
                [courseId, studentId]);
            if (!rowCount) fail(res, 404, 'Enrollment not found');
            const removed = await db.query('DELETE FROM classly.ai_blocked_students WHERE course_id = $1 AND user_id = $2', [courseId, studentId]);
            const isBlocked = removed.rowCount === 0;
            if (isBlocked) await db.query('INSERT INTO classly.ai_blocked_students (course_id, user_id) VALUES ($1, $2)', [courseId, studentId]);
            return { courseId, isBlocked };
        });
        audit(res, id.isBlocked ? 'Student AI Blocked' : 'Student AI Unblocked', id.courseId);
        res.json({ isBlocked: id.isBlocked, blocked: id.isBlocked });
    });

    return { toggleStudentAI, toggleAIBlockStudent };
}

module.exports = { createCourseTutorController };
