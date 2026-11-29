const teacherColumns = `teacher.teacher_id AS "teacherId", account.name AS "teacherName", account.email AS "teacherEmail", adder.name AS "addedByName", teacher.added_by AS "addedById",
    teacher.course_id AS "courseId", teacher.manage_content, teacher.manage_students, teacher.full_access, teacher.manage_teachers,
    teacher.created_at AS "createdAt", teacher.updated_at AS "updatedAt"`;
const teacherJoins = `FROM classly.course_teachers AS teacher
    JOIN classly.users AS account ON account.id = teacher.teacher_id
    JOIN classly.users AS adder ON adder.id = teacher.added_by`;

// The co-teacher as the client reads it, with the teacher and the person who added them filled in.
const toApi = row => ({
    _id: row.teacherId, course: row.courseId,
    teacher: { _id: row.teacherId, name: row.teacherName, email: row.teacherEmail },
    addedBy: { _id: row.addedById, name: row.addedByName },
    permissions: { manage_content: row.manage_content, manage_students: row.manage_students, full_access: row.full_access, manage_teachers: row.manage_teachers },
    createdAt: row.createdAt, updatedAt: row.updatedAt
});

async function find(db, courseId, teacherId) {
    const { rows: [row] } = await db.query(`SELECT ${teacherColumns} ${teacherJoins} WHERE teacher.course_id = $1 AND teacher.teacher_id = $2`, [courseId, teacherId]);
    return row ? toApi(row) : null;
}

async function list(db, courseId) {
    const { rows } = await db.query(`SELECT ${teacherColumns} ${teacherJoins} WHERE teacher.course_id = $1 ORDER BY teacher.created_at DESC`, [courseId]);
    return rows.map(toApi);
}

async function add(db, courseId, teacherId, addedBy, permissions) {
    await db.query(`
        INSERT INTO classly.course_teachers (course_id, teacher_id, added_by, manage_content, manage_students, full_access, manage_teachers)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
    `, [courseId, teacherId, addedBy, permissions.manage_content, permissions.manage_students, permissions.full_access, permissions.manage_teachers]);
    return find(db, courseId, teacherId);
}

async function setPermissions(db, courseId, teacherId, permissions) {
    await db.query(`
        UPDATE classly.course_teachers SET manage_content = $3, manage_students = $4, full_access = $5, manage_teachers = $6
        WHERE course_id = $1 AND teacher_id = $2
    `, [courseId, teacherId, permissions.manage_content, permissions.manage_students, permissions.full_access, permissions.manage_teachers]);
    return find(db, courseId, teacherId);
}

const remove = async (db, courseId, teacherId) => (await db.query('DELETE FROM classly.course_teachers WHERE course_id = $1 AND teacher_id = $2', [courseId, teacherId])).rowCount > 0;

async function owner(db, courseId) {
    const { rows: [row] } = await db.query(`SELECT account.id AS "_id", account.name, account.email, true AS "isCreator"
        FROM classly.courses AS course JOIN classly.users AS account ON account.id = course.owner_id WHERE course.id = $1`, [courseId]);
    return row ?? null;
}

module.exports = { find, list, add, setPermissions, remove, owner };
