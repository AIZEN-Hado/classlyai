const columns = `resource.id AS "_id", resource.course_id AS course, resource.title, resource.description,
    resource.file_type AS "fileType", resource.mime_type AS "mimeType", resource.file_name AS "fileName",
    resource.file_size AS "fileSize", resource.url, resource.uploader_role AS "uploaderRole", resource.linked_type AS "linkedType",
    COALESCE(resource.section_id, lecture.section_id) AS "sectionId", resource.lecture_id AS "lectureId",
    resource.created_at AS "createdAt", resource.updated_at AS "updatedAt",
    jsonb_build_object('_id', uploader.id, 'name', uploader.name) AS "uploadedBy"`;

const curriculumJoins = `
    LEFT JOIN classly.lectures AS lecture ON lecture.id = resource.lecture_id
    LEFT JOIN classly.sections AS section ON section.id = COALESCE(resource.section_id, lecture.section_id)
`;
const uploaderJoin = 'JOIN classly.users AS uploader ON uploader.id = resource.uploaded_by';
const visible = `($2::boolean OR resource.linked_type = 'course' OR
    (section.is_public AND (resource.linked_type = 'section' OR lecture.is_public)))`;

const toApi = row => ({ ...row, fileSize: row.fileSize === null ? null : Number(row.fileSize) });

async function target(db, courseId, { sectionId, lectureId }, showHidden) {
    const { rows: [found] } = await db.query(`
        SELECT section.id AS "sectionId" FROM classly.sections AS section
        LEFT JOIN classly.lectures AS lecture ON lecture.section_id = section.id AND lecture.id = $3
        WHERE section.course_id = $1 AND ($2::uuid IS NULL OR section.id = $2)
            AND ($3::uuid IS NULL OR lecture.id IS NOT NULL)
            AND ($4::boolean OR (section.is_public AND ($3 IS NULL OR lecture.is_public)))
    `, [courseId, sectionId, lectureId, showHidden]);
    return found ?? null;
}

async function list(db, courseId, showHidden, lectureId = null) {
    const { rows } = await db.query(`
        SELECT ${columns} FROM classly.resources AS resource ${curriculumJoins} ${uploaderJoin}
        WHERE resource.course_id = $1 AND ${visible} AND ($3::uuid IS NULL OR resource.lecture_id = $3)
        ORDER BY resource.created_at DESC, resource.id
    `, [courseId, showHidden, lectureId]);
    return rows.map(toApi);
}

async function counts(db, courseId, showHidden) {
    const { rows } = await db.query(`
        SELECT resource.lecture_id AS id, count(*)::int AS count
        FROM classly.resources AS resource ${curriculumJoins}
        WHERE resource.course_id = $1 AND resource.lecture_id IS NOT NULL AND ${visible}
        GROUP BY resource.lecture_id
    `, [courseId, showHidden]);
    return Object.fromEntries(rows.map(({ id, count }) => [id, count]));
}

async function find(db, courseId, resourceId, showHidden, withFile = false) {
    const { rows: [row] } = await db.query(`
        SELECT resource.uploaded_by AS "uploadedBy", resource.lecture_id AS "lectureId"
            ${withFile ? ', resource.file_data AS "fileData", resource.mime_type AS "mimeType", resource.file_name AS "fileName"' : ''}
        FROM classly.resources AS resource ${curriculumJoins}
        WHERE resource.course_id = $1 AND ${visible} AND resource.id = $3
    `, [courseId, showHidden, resourceId]);
    return row ?? null;
}

async function create(db, { courseId, userId, title, description, fileType, fileData, mimeType, fileName, fileSize, url, role, linkedType, sectionId, lectureId }) {
    const { rows: [row] } = await db.query(`
        WITH saved AS (
            INSERT INTO classly.resources (course_id, uploaded_by, title, description, file_type, file_data, mime_type,
                file_name, file_size, url, uploader_role, linked_type, section_id, lecture_id)
            SELECT course.id, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
            FROM classly.courses AS course WHERE course.id = $1 AND ($11 = 'teacher' OR (
                course.allow_student_uploads AND EXISTS (
                    SELECT 1 FROM classly.enrollments WHERE course_id = course.id AND student_id = $2
                )
            ))
            RETURNING *
        )
        SELECT ${columns} FROM saved AS resource ${curriculumJoins} ${uploaderJoin}
    `, [courseId, userId, title, description, fileType, fileData, mimeType, fileName, fileSize, url, role, linkedType, sectionId, lectureId]);
    return row ? toApi(row) : null;
}

async function update(db, courseId, resourceId, { title, description }) {
    const { rows: [row] } = await db.query(`
        WITH saved AS (
            UPDATE classly.resources SET title = COALESCE($3, title), description = COALESCE($4, description)
            WHERE course_id = $1 AND id = $2 RETURNING *
        )
        SELECT ${columns} FROM saved AS resource ${curriculumJoins} ${uploaderJoin}
    `, [courseId, resourceId, title, description]);
    return row ? toApi(row) : null;
}

async function remove(db, courseId, resourceId) {
    const { rowCount } = await db.query('DELETE FROM classly.resources WHERE course_id = $1 AND id = $2', [courseId, resourceId]);
    return rowCount > 0;
}

async function toggleStudentUploads(db, courseId) {
    const { rows: [row] } = await db.query(`
        UPDATE classly.courses SET allow_student_uploads = NOT allow_student_uploads
        WHERE id = $1 RETURNING allow_student_uploads AS "allowStudentUploads"
    `, [courseId]);
    return row ?? null;
}

module.exports = { target, list, counts, find, create, update, remove, toggleStudentUploads };
