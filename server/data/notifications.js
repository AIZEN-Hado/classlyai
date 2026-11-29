// Tells every student enrolled in a course. A failure here must never fail the request that triggered it, so callers do not await it.
async function notifyCourseStudents(db, courseId, { title, message = '', type, link = '', priority = 'normal' }) {
    await db.query(`
        INSERT INTO classly.notifications (user_id, course_id, title, message, type, link, priority)
        SELECT student_id, $1, $2, $3, $4, $5, $6 FROM classly.enrollments WHERE course_id = $1
    `, [courseId, title, message, type, link, priority]);
}

module.exports = { notifyCourseStudents };
