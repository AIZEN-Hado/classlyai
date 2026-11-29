const policy = require('../auth/policy');

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = value => typeof value === 'string' && uuidPattern.test(value);

// The course and one user's standing in it, from a single query. Null when the course does not exist.
async function loadAccess(db, user, courseId) {
    if (!isId(courseId)) return null;
    const { rows: [row] } = await db.query(`
        SELECT course.id, course.owner_id AS "ownerId", course.title, course.status,
            course.is_admin_blocked AS "isAdminBlocked", course.is_marketplace AS "isMarketplace", course.price::float8 AS price, course.currency,
            course.allow_student_broadcasts AS "allowStudentBroadcasts", course.allow_student_uploads AS "allowStudentUploads",
            course.allow_peer_progress AS "allowPeerProgress", course.allow_student_ai AS "allowStudentAI",
            course.notify_new_content AS "notifyNewContent", course.notify_new_broadcast AS "notifyNewBroadcast", course.notify_new_quiz AS "notifyNewQuiz", course.completed_status AS "completedStatus",
            teacher.course_id IS NOT NULL AS "isTeacher", teacher.manage_content, teacher.manage_students, teacher.full_access, teacher.manage_teachers,
            enrollment.student_id IS NOT NULL AS enrolled
        FROM classly.courses AS course
        LEFT JOIN classly.course_teachers AS teacher ON teacher.course_id = course.id AND teacher.teacher_id = $2
        LEFT JOIN classly.enrollments AS enrollment ON enrollment.course_id = course.id AND enrollment.student_id = $2
        WHERE course.id = $1
    `, [courseId, user?.id ?? null]);
    if (!row) return null;

    const { isTeacher, manage_content, manage_students, full_access, manage_teachers, enrolled, ...course } = row;
    return {
        course,
        isAdmin: policy.isAdmin(user),
        isOwner: course.ownerId === user?.id,
        teacher: isTeacher ? { manage_content, manage_students, full_access, manage_teachers } : null,
        enrolled
    };
}

module.exports = { isId, loadAccess };
