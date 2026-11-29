const entryColumns = `progress.lecture_id AS lecture, progress.status, progress.notes, progress.completed_at AS "completedAt",
    progress.marked_for_revision AS "markedForRevision", progress.updated_at AS "statusDate"`;

// Records a student's status and/or notes on a lecture. Completion is stamped when the status becomes the course's completed
// status and cleared when it moves away. Returns the earlier status and notes so the caller can describe what changed.
async function setLectureProgress(db, { courseId, studentId, lectureId, status, notes, completedStatus }) {
    const client = await db.connect();
    try {
        await client.query('BEGIN');
        const { rows: [before] } = await client.query('SELECT status, notes FROM classly.lecture_progress WHERE student_id = $1 AND lecture_id = $2 FOR UPDATE', [studentId, lectureId]);
        await client.query(`
            INSERT INTO classly.lecture_progress (course_id, student_id, lecture_id, status, notes, completed_at)
            VALUES ($1, $2, $3, COALESCE($4::text, 'Not Started'), COALESCE($5::text, ''), CASE WHEN $4::text = $6::text THEN now() END)
            ON CONFLICT (student_id, lecture_id) DO UPDATE SET
                status = COALESCE($4::text, classly.lecture_progress.status),
                notes = COALESCE($5::text, classly.lecture_progress.notes),
                completed_at = CASE WHEN COALESCE($4::text, classly.lecture_progress.status) = $6::text
                    THEN COALESCE(classly.lecture_progress.completed_at, now()) ELSE NULL END
        `, [courseId, studentId, lectureId, status ?? null, notes ?? null, completedStatus]);
        await client.query('COMMIT');
        return { previousStatus: before?.status ?? 'Not Started', previousNotes: before?.notes ?? '' };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function toggleRevision(db, { courseId, studentId, lectureId }) {
    const { rows: [row] } = await db.query(`
        INSERT INTO classly.lecture_progress (course_id, student_id, lecture_id, marked_for_revision) VALUES ($1, $2, $3, true)
        ON CONFLICT (student_id, lecture_id) DO UPDATE SET marked_for_revision = NOT classly.lecture_progress.marked_for_revision
        RETURNING marked_for_revision AS "markedForRevision"
    `, [courseId, studentId, lectureId]);
    return row.markedForRevision;
}

async function entries(db, courseId, studentId) {
    const { rows } = await db.query(`SELECT ${entryColumns} FROM classly.lecture_progress AS progress WHERE progress.course_id = $1 AND progress.student_id = $2`, [courseId, studentId]);
    return rows;
}

// The caller's own progress, or null when they are not enrolled.
async function mine(db, courseId, studentId) {
    const { rowCount } = await db.query('SELECT 1 FROM classly.enrollments WHERE course_id = $1 AND student_id = $2', [courseId, studentId]);
    return rowCount ? { _id: courseId, completedLectures: await entries(db, courseId, studentId) } : null;
}

// Every enrolled student with their progress, for the people who teach the course. Personal notes are left out.
async function courseProgresses(db, courseId, { keyword, page, limit }) {
    const pattern = keyword ? `%${keyword.replace(/[\\%_]/g, c => `\\${c}`)}%` : null;
    const where = `enrollment.course_id = $1 AND ($2::text IS NULL OR account.name ILIKE $2 OR account.email ILIKE $2)`;
    const from = `FROM classly.enrollments AS enrollment JOIN classly.users AS account ON account.id = enrollment.student_id`;
    const paged = Number.isInteger(page) && Number.isInteger(limit);
    const { rows: students } = await db.query(`
        SELECT account.id, account.name, account.email, enrollment.created_at AS "createdAt" ${from} WHERE ${where}
        ORDER BY enrollment.created_at ${paged ? 'LIMIT $3 OFFSET $4' : ''}
    `, paged ? [courseId, pattern, limit, limit * (page - 1)] : [courseId, pattern]);
    const { rows: [{ total }] } = await db.query(`SELECT count(*)::integer AS total ${from} WHERE ${where}`, [courseId, pattern]);

    const { rows: progress } = students.length ? await db.query(`
        SELECT progress.student_id AS "studentId", ${entryColumns.replace(/progress\.notes, /, '')}
        FROM classly.lecture_progress AS progress WHERE progress.course_id = $1 AND progress.student_id = ANY($2)
    `, [courseId, students.map(student => student.id)]) : { rows: [] };

    const list = students.map(student => ({
        _id: student.id, course: courseId, createdAt: student.createdAt,
        student: { _id: student.id, name: student.name, email: student.email },
        completedLectures: progress.filter(entry => entry.studentId === student.id).map(({ studentId, ...entry }) => entry)
    }));
    return { list, total };
}

// Completed lectures, the longest and the current run of days with a completion, and completions per day (UTC dates).
async function stats(db, userId) {
    const [{ rows: [{ completed }] }, { rows: days }] = await Promise.all([
        db.query(`SELECT count(*)::integer AS completed FROM classly.lecture_progress AS progress
            JOIN classly.courses AS course ON course.id = progress.course_id AND progress.status = course.completed_status WHERE progress.student_id = $1`, [userId]),
        db.query(`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, count(DISTINCT lecture_id)::integer AS count
            FROM classly.activities WHERE user_id = $1 AND action = 'Completed' AND lecture_id IS NOT NULL GROUP BY 1 ORDER BY 1`, [userId])
    ]);
    const dailyActivity = Object.fromEntries(days.map(({ day, count }) => [day, count]));
    const dates = days.map(({ day }) => day);
    const dayNumber = date => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

    let maxStreak = 0;
    let run = 0;
    dates.forEach((date, index) => {
        run = index > 0 && dayNumber(date) - dayNumber(dates[index - 1]) === 1 ? run + 1 : 1;
        maxStreak = Math.max(maxStreak, run);
    });
    // A streak is current only if the last day with a completion is today or yesterday.
    const today = dayNumber(new Date().toISOString().slice(0, 10));
    let currentStreak = 0;
    if (dates.length && today - dayNumber(dates.at(-1)) <= 1) {
        currentStreak = 1;
        for (let index = dates.length - 1; index > 0 && dayNumber(dates[index]) - dayNumber(dates[index - 1]) === 1; index--) currentStreak++;
    }
    return { totalCompletedLectures: completed, currentStreak, maxStreak, dailyActivity };
}

module.exports = { setLectureProgress, toggleRevision, mine, entries, courseProgresses, stats };
