const num = value => (value === null || value === undefined ? value : Number(value));
const escapeLike = text => text.replace(/[\\%_]/g, character => `\\${character}`);

const courseColumns = `course.id, course.owner_id AS "ownerId", course.title, course.description, course.status, course.completed_status AS "completedStatus",
    course.allow_student_broadcasts AS "allowStudentBroadcasts", course.allow_peer_progress AS "allowPeerProgress",
    course.allow_student_uploads AS "allowStudentUploads", course.allow_student_ai AS "allowStudentAI",
    course.notify_new_content AS "newContent", course.notify_new_broadcast AS "newBroadcast", course.notify_new_quiz AS "newQuiz",
    course.notify_due_date_reminder AS "dueDateReminder", course.notify_ai_access_change AS "aiAccessChange", course.notify_progress_milestone AS "progressMilestone",
    course.is_marketplace AS "isMarketplace", course.price, course.currency, course.original_price AS "originalPrice", course.thumbnail,
    course.preview_video AS "previewVideo", course.category, course.level, course.requirements, course.what_you_will_learn AS "whatYouWillLearn",
    course.language, course.total_duration AS "totalDuration", course.tags, course.is_admin_blocked AS "isAdminBlocked",
    course.admin_block_reason AS "adminBlockReason", course.created_at AS "createdAt", course.updated_at AS "updatedAt"`;

// The course as the client reads it: `_id`, `user` for the owner, nested notification settings and rating.
function toApi(row, extras = {}) {
    return {
        _id: row.id, id: row.id, title: row.title, description: row.description, status: row.status, completedStatus: row.completedStatus,
        user: row.ownerId,
        allowStudentBroadcasts: row.allowStudentBroadcasts, allowPeerProgress: row.allowPeerProgress,
        allowStudentUploads: row.allowStudentUploads, allowStudentAI: row.allowStudentAI,
        notificationSettings: {
            newContent: row.newContent, newBroadcast: row.newBroadcast, newQuiz: row.newQuiz,
            dueDateReminder: row.dueDateReminder, aiAccessChange: row.aiAccessChange, progressMilestone: row.progressMilestone
        },
        isMarketplace: row.isMarketplace, price: num(row.price), currency: row.currency, originalPrice: num(row.originalPrice),
        thumbnail: row.thumbnail, previewVideo: row.previewVideo, category: row.category, level: row.level,
        requirements: row.requirements, whatYouWillLearn: row.whatYouWillLearn, language: row.language, totalDuration: row.totalDuration,
        tags: row.tags, isAdminBlocked: row.isAdminBlocked, adminBlockReason: row.adminBlockReason, createdAt: row.createdAt, updatedAt: row.updatedAt,
        ...extras
    };
}

const lectureToApi = row => ({
    _id: row.id, id: row.id, title: row.title, number: row.number, course: row.courseId, resourceUrl: row.resourceUrl, description: row.description,
    dueDate: row.dueDate, status: row.status, isPreview: row.isPreview, isPublic: row.isPublic, importance: row.importance,
    createdAt: row.createdAt, updatedAt: row.updatedAt
});

async function create(db, ownerId, { title, description }) {
    const { rows: [row] } = await db.query(`
        WITH created AS (INSERT INTO classly.courses (owner_id, title, description) VALUES ($1, $2, $3) RETURNING *)
        SELECT ${courseColumns} FROM created AS course
    `, [ownerId, title, description]);
    return row;
}

// The whole course: settings, progress labels, and sections with their lectures in order.
async function structure(db, courseId) {
    const [course, statuses, blocked, sections, lectures] = await Promise.all([
        db.query(`SELECT ${courseColumns}, stats.rating_average, stats.rating_count, stats.enrollment_count
            FROM classly.courses AS course JOIN classly.course_stats AS stats ON stats.course_id = course.id WHERE course.id = $1`, [courseId]),
        db.query('SELECT label, color FROM classly.course_statuses WHERE course_id = $1 ORDER BY position', [courseId]),
        db.query('SELECT user_id AS "userId" FROM classly.ai_blocked_students WHERE course_id = $1', [courseId]),
        db.query(`SELECT id, title, is_public AS "isPublic", is_preview AS "isPreview", importance FROM classly.sections WHERE course_id = $1 ORDER BY position`, [courseId]),
        db.query(`SELECT lecture.id, lecture.course_id AS "courseId", lecture.section_id AS "sectionId", lecture.title, lecture.number, lecture.resource_url AS "resourceUrl",
                lecture.description, lecture.due_date AS "dueDate", lecture.status, lecture.is_preview AS "isPreview", lecture.is_public AS "isPublic",
                lecture.importance, lecture.created_at AS "createdAt", lecture.updated_at AS "updatedAt"
            FROM classly.lectures AS lecture JOIN classly.sections AS section ON section.id = lecture.section_id
            WHERE lecture.course_id = $1 ORDER BY section.position, lecture.position`, [courseId])
    ]);
    const [row] = course.rows;
    if (!row) return null;

    const bySection = new Map(sections.rows.map(section => [section.id, []]));
    for (const lecture of lectures.rows) bySection.get(lecture.sectionId).push(lectureToApi(lecture));
    const apiSections = sections.rows.map(section => ({ _id: section.id, id: section.id, title: section.title, isPublic: section.isPublic, isPreview: section.isPreview, importance: section.importance, lectures: bySection.get(section.id) }));
    return toApi(row, {
        lectureStatuses: statuses.rows,
        aiBlockedStudents: blocked.rows.map(entry => entry.userId),
        sections: apiSections,
        totalLectures: lectures.rows.length,
        enrollmentCount: row.enrollment_count,
        rating: { average: Number(row.rating_average), count: row.rating_count }
    });
}

// Column for each field a course update may change.
const updatable = {
    title: 'title', description: 'description', status: 'status', completedStatus: 'completed_status', isMarketplace: 'is_marketplace',
    price: 'price', originalPrice: 'original_price', currency: 'currency', category: 'category', level: 'level', thumbnail: 'thumbnail',
    tags: 'tags', requirements: 'requirements', whatYouWillLearn: 'what_you_will_learn', allowPeerProgress: 'allow_peer_progress',
    language: 'language', previewVideo: 'preview_video',
    newContent: 'notify_new_content', newBroadcast: 'notify_new_broadcast', newQuiz: 'notify_new_quiz',
    dueDateReminder: 'notify_due_date_reminder', aiAccessChange: 'notify_ai_access_change', progressMilestone: 'notify_progress_milestone'
};

async function update(db, courseId, patch, statuses) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const entries = Object.entries(patch).filter(([key]) => updatable[key]);
        if (entries.length) {
            const sets = entries.map(([key], index) => `${updatable[key]} = $${index + 2}`).join(', ');
            await client.query(`UPDATE classly.courses SET ${sets} WHERE id = $1`, [courseId, ...entries.map(([, value]) => value)]);
        }
        if (statuses) {
            await client.query('DELETE FROM classly.course_statuses WHERE course_id = $1', [courseId]);
            for (const [position, { label, color }] of statuses.entries()) {
                await client.query('INSERT INTO classly.course_statuses (course_id, position, label, color) VALUES ($1, $2, $3, $4)', [courseId, position, label, color]);
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
    const { rows: [row] } = await db.query(`SELECT ${courseColumns} FROM classly.courses AS course WHERE course.id = $1`, [courseId]);
    return row;
}

const statusLabels = async (db, courseId) => (await db.query('SELECT label FROM classly.course_statuses WHERE course_id = $1', [courseId])).rows.map(row => row.label);

const remove = (db, courseId) => db.query('DELETE FROM classly.courses WHERE id = $1', [courseId]);

// Courses a person belongs to in any way: owned, co-taught or enrolled in.
async function listForUser(db, userId) {
    const { rows } = await db.query(`
        SELECT ${courseColumns} FROM classly.courses AS course
        WHERE course.owner_id = $1
            OR EXISTS (SELECT 1 FROM classly.course_teachers WHERE course_id = course.id AND teacher_id = $1)
            OR EXISTS (SELECT 1 FROM classly.enrollments WHERE course_id = course.id AND student_id = $1)
        ORDER BY course.created_at DESC
    `, [userId]);
    return rows.map(row => toApi(row));
}

async function listCreated(db, userId) {
    const { rows } = await db.query(`
        SELECT course.id AS "_id", course.title, course.description, course.status, course.created_at AS "createdAt", course.thumbnail,
            (SELECT count(*) FROM classly.lectures WHERE course_id = course.id)::integer AS "totalLectures",
            (SELECT count(*) FROM classly.sections WHERE course_id = course.id)::integer AS "sectionCount",
            (SELECT count(*) FROM classly.enrollments WHERE course_id = course.id)::integer AS "studentCount",
            CASE WHEN course.owner_id = $1 THEN 'owner' ELSE 'teacher' END AS "userRole",
            teacher.manage_content, teacher.manage_students, teacher.full_access, teacher.manage_teachers
        FROM classly.courses AS course
        LEFT JOIN classly.course_teachers AS teacher ON teacher.course_id = course.id AND teacher.teacher_id = $1
        WHERE course.owner_id = $1 OR teacher.teacher_id IS NOT NULL
        ORDER BY course.created_at DESC
    `, [userId]);
    return rows.map(({ manage_content, manage_students, full_access, manage_teachers, ...course }) => (course.userRole === 'teacher'
        ? { ...course, permissions: { manage_content, manage_students, full_access, manage_teachers } }
        : course));
}

// Published courses a student is enrolled in, with how many visible lectures each has and which they have worked on.
async function listEnrolled(db, userId) {
    const { rows: courses } = await db.query(`
        SELECT course.id AS "_id", course.title, course.description, course.status, course.completed_status AS "completedStatus", course.thumbnail,
            (SELECT count(*) FROM classly.lectures AS lecture JOIN classly.sections AS section ON section.id = lecture.section_id
                WHERE lecture.course_id = course.id AND section.is_public AND lecture.is_public)::integer AS "totalLectures"
        FROM classly.enrollments AS enrollment JOIN classly.courses AS course ON course.id = enrollment.course_id
        WHERE enrollment.student_id = $1 AND course.status = 'Published'
        ORDER BY enrollment.created_at DESC
    `, [userId]);
    if (!courses.length) return [];

    const { rows: progress } = await db.query(`
        SELECT progress.course_id AS "courseId", progress.lecture_id AS lecture, progress.status, progress.notes,
            progress.completed_at AS "completedAt", progress.marked_for_revision AS "markedForRevision"
        FROM classly.lecture_progress AS progress
        JOIN classly.lectures AS lecture ON lecture.id = progress.lecture_id
        JOIN classly.sections AS section ON section.id = lecture.section_id
        WHERE progress.student_id = $1 AND progress.course_id = ANY($2) AND section.is_public AND lecture.is_public
    `, [userId, courses.map(course => course._id)]);
    return courses.map(course => ({
        _id: course._id,
        completedLectures: progress.filter(entry => entry.courseId === course._id).map(({ courseId, ...entry }) => entry),
        course
    }));
}

async function search(db, userId, query, filter) {
    const pattern = `%${escapeLike(query)}%`;
    const results = [];
    if (filter === 'all' || filter === 'enrolled') {
        const { rows } = await db.query(`
            SELECT course.id AS "_id", course.title, 'enrolled' AS type
            FROM classly.enrollments AS enrollment JOIN classly.courses AS course ON course.id = enrollment.course_id
            WHERE enrollment.student_id = $1 AND course.status = 'Published' AND (course.title ILIKE $2 OR course.description ILIKE $2)
            ORDER BY course.title LIMIT 8
        `, [userId, pattern]);
        results.push(...rows);
    }
    if (filter === 'all' || filter === 'created') {
        const { rows } = await db.query(`
            SELECT course.id AS "_id", course.title, 'created' AS type
            FROM classly.courses AS course
            WHERE (course.owner_id = $1 OR EXISTS (SELECT 1 FROM classly.course_teachers WHERE course_id = course.id AND teacher_id = $1))
                AND (course.title ILIKE $2 OR course.description ILIKE $2)
            ORDER BY course.title LIMIT 8
        `, [userId, pattern]);
        results.push(...rows);
    }
    return results.slice(0, 8);
}

module.exports = { escapeLike, toApi, lectureToApi, create, structure, update, statusLabels, remove, listForUser, listCreated, listEnrolled, search };
