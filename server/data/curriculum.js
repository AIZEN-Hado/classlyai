const { lectureToApi } = require('./courses');

const lectureColumns = `lecture.id, lecture.course_id AS "courseId", lecture.section_id AS "sectionId", lecture.title, lecture.number,
    lecture.resource_url AS "resourceUrl", lecture.description, lecture.due_date AS "dueDate", lecture.status, lecture.is_preview AS "isPreview",
    lecture.is_public AS "isPublic", lecture.importance, lecture.created_at AS "createdAt", lecture.updated_at AS "updatedAt"`;

// Two people adding at once can pick the same next position; the unique constraint refuses one, which then tries again.
async function retryOnConflict(work) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await work();
        } catch (error) {
            if (error.code !== '23505' || attempt >= 3) throw error;
        }
    }
}

const addSection = (db, courseId, { title, isPublic, isPreview, importance }) => retryOnConflict(async () => {
    const { rows: [row] } = await db.query(`
        INSERT INTO classly.sections (course_id, position, title, is_public, is_preview, importance)
        SELECT $1, COALESCE(max(position) + 1, 0), $2, $3, $4, $5 FROM classly.sections WHERE course_id = $1
        RETURNING id
    `, [courseId, title, isPublic ?? false, isPreview ?? false, importance ?? '']);
    return row.id;
});

const sectionFields = { title: 'title', isPublic: 'is_public', isPreview: 'is_preview', importance: 'importance' };

async function updateSection(db, courseId, sectionId, patch) {
    const entries = Object.entries(patch).filter(([key]) => sectionFields[key]);
    if (!entries.length) {
        return (await db.query('SELECT id FROM classly.sections WHERE id = $1 AND course_id = $2', [sectionId, courseId])).rowCount > 0;
    }
    const sets = entries.map(([key], index) => `${sectionFields[key]} = $${index + 3}`).join(', ');
    const { rowCount } = await db.query(`UPDATE classly.sections SET ${sets} WHERE id = $1 AND course_id = $2`, [sectionId, courseId, ...entries.map(([, value]) => value)]);
    return rowCount > 0;
}

const removeSection = async (db, courseId, sectionId) =>
    (await db.query('DELETE FROM classly.sections WHERE id = $1 AND course_id = $2', [sectionId, courseId])).rowCount > 0;

// The new lecture, or null when the section is not in that course.
const addLecture = (db, courseId, sectionId, fields) => retryOnConflict(async () => {
    const { rows: [row] } = await db.query(`
        INSERT INTO classly.lectures (course_id, section_id, position, number, title, resource_url, description, due_date, status, is_public, is_preview, importance)
        SELECT $1, $2,
            COALESCE((SELECT max(position) + 1 FROM classly.lectures WHERE section_id = $2), 0),
            COALESCE($3::integer, (SELECT COALESCE(max(number), 0) + 1 FROM classly.lectures WHERE course_id = $1)),
            $4, $5, $6, $7, $8, $9, $10, $11
        WHERE EXISTS (SELECT 1 FROM classly.sections WHERE id = $2 AND course_id = $1)
        RETURNING id
    `, [courseId, sectionId, fields.number ?? null, fields.title, fields.resourceUrl ?? '', fields.description ?? '', fields.dueDate ?? null,
        fields.status ?? 'Pending', fields.isPublic ?? false, fields.isPreview ?? false, fields.importance ?? '']);
    return row ? getLecture(db, row.id).then(found => found.lecture) : null;
});

// A lecture with the section it sits in, or null.
async function getLecture(db, lectureId) {
    const { rows: [row] } = await db.query(`
        SELECT ${lectureColumns}, section.is_public AS "sectionIsPublic"
        FROM classly.lectures AS lecture JOIN classly.sections AS section ON section.id = lecture.section_id WHERE lecture.id = $1
    `, [lectureId]);
    if (!row) return null;
    const { sectionIsPublic, ...lecture } = row;
    return { lecture: lectureToApi(lecture), section: { id: lecture.sectionId, isPublic: sectionIsPublic } };
}

const lectureFields = {
    title: 'title', resourceUrl: 'resource_url', description: 'description', dueDate: 'due_date', status: 'status',
    isPublic: 'is_public', isPreview: 'is_preview', importance: 'importance', number: 'number'
};

async function updateLecture(db, lectureId, patch) {
    const entries = Object.entries(patch).filter(([key]) => lectureFields[key]);
    if (entries.length) {
        const sets = entries.map(([key], index) => `${lectureFields[key]} = $${index + 2}`).join(', ');
        await db.query(`UPDATE classly.lectures SET ${sets} WHERE id = $1`, [lectureId, ...entries.map(([, value]) => value)]);
    }
    return (await getLecture(db, lectureId))?.lecture ?? null;
}

const removeLecture = async (db, lectureId) => (await db.query('DELETE FROM classly.lectures WHERE id = $1', [lectureId])).rowCount > 0;

module.exports = { addSection, updateSection, removeSection, addLecture, getLecture, updateLecture, removeLecture };
