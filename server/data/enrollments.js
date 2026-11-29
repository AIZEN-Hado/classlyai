const escapeLike = text => text.replace(/[\\%_]/g, character => `\\${character}`);

// False when the person was already enrolled.
async function enroll(db, courseId, studentId, { email = '', phone = '' } = {}) {
    const { rowCount } = await db.query(
        'INSERT INTO classly.enrollments (course_id, student_id, guardian_email, guardian_phone) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
        [courseId, studentId, email, phone]);
    return rowCount > 0;
}

// Removing an enrolment also removes that student's progress in the course (the foreign key cascades).
const remove = async (db, courseId, studentId) => (await db.query('DELETE FROM classly.enrollments WHERE course_id = $1 AND student_id = $2', [courseId, studentId])).rowCount > 0;

// `forPeers` is for a classmate looking at the class: names only, matched on names only, never email addresses.
async function listStudents(db, courseId, { keyword, limit, forPeers = false }) {
    const pattern = keyword ? `%${escapeLike(keyword)}%` : null;
    const { rows } = await db.query(`
        SELECT account.id AS "_id", account.name${forPeers ? '' : ', account.email'}
        FROM classly.enrollments AS enrollment JOIN classly.users AS account ON account.id = enrollment.student_id
        WHERE enrollment.course_id = $1 AND ($2::text IS NULL OR account.name ILIKE $2${forPeers ? '' : ' OR account.email ILIKE $2'})
        ORDER BY enrollment.created_at LIMIT $3
    `, [courseId, pattern, limit]);
    return rows;
}

const isEnrolled = async (db, courseId, studentId) => (await db.query('SELECT 1 FROM classly.enrollments WHERE course_id = $1 AND student_id = $2', [courseId, studentId])).rowCount > 0;

module.exports = { enroll, remove, listStudents, isEnrolled };
