const timeZone = () => process.env.ACADEMY_TIME_ZONE || 'Asia/Kolkata';

async function createSession(db, courseId, { title, heldAt }) {
    const { rows: [row] } = await db.query(`
        INSERT INTO classly.class_sessions (course_id, title, held_at) VALUES ($1, $2, COALESCE($3::timestamptz, now()))
        RETURNING id AS "_id", title, held_at AS "heldAt"
    `, [courseId, title, heldAt]);
    return row;
}

async function listSessions(db, courseId) {
    const { rows } = await db.query(`
        SELECT session.id AS "_id", session.title, session.held_at AS "heldAt",
            count(attendance.status)::int AS marked,
            count(*) FILTER (WHERE attendance.status = 'absent')::int AS absent
        FROM classly.class_sessions AS session LEFT JOIN classly.attendance AS attendance ON attendance.session_id = session.id
        WHERE session.course_id = $1 GROUP BY session.id ORDER BY session.held_at DESC
    `, [courseId]);
    return rows;
}

const findSession = async (db, courseId, sessionId) => (await db.query(
    'SELECT id AS "_id", title, held_at AS "heldAt" FROM classly.class_sessions WHERE id = $1 AND course_id = $2', [sessionId, courseId])).rows[0] ?? null;

// Every enrolled student, with their mark for this session (null until marked).
async function roster(db, courseId, sessionId) {
    const { rows } = await db.query(`
        SELECT account.id AS "_id", account.name, account.email, attendance.status, attendance.alert_status AS "alertStatus",
            enrollment.guardian_email AS "guardianEmail", enrollment.guardian_phone AS "guardianPhone"
        FROM classly.enrollments AS enrollment JOIN classly.users AS account ON account.id = enrollment.student_id
        LEFT JOIN classly.attendance AS attendance ON attendance.session_id = $2 AND attendance.student_id = enrollment.student_id
        WHERE enrollment.course_id = $1 ORDER BY account.name
    `, [courseId, sessionId]);
    return rows;
}

// Marks only students enrolled in the course. Marking someone absent schedules an alert an hour out; changing the mark
// before then cancels it; marking absent again after a cancellation schedules a fresh one. An alert already sent stays sent.
async function mark(db, courseId, sessionId, marks) {
    const { rowCount } = await db.query(`
        INSERT INTO classly.attendance (session_id, student_id, status, alert_status, alert_send_at)
        SELECT $2, mark.student_id, mark.status,
            CASE WHEN mark.status = 'absent' THEN 'pending' ELSE 'none' END,
            CASE WHEN mark.status = 'absent' THEN now() + interval '1 hour' END
        FROM unnest($3::uuid[], $4::text[]) AS mark(student_id, status)
        JOIN classly.enrollments AS enrollment ON enrollment.course_id = $1 AND enrollment.student_id = mark.student_id
        ON CONFLICT (session_id, student_id) DO UPDATE SET
            status = EXCLUDED.status,
            marked_at = now(),
            alert_send_at = CASE WHEN EXCLUDED.status = 'absent' AND attendance.alert_status IN ('none', 'cancelled')
                THEN now() + interval '1 hour' ELSE attendance.alert_send_at END,
            alert_status = CASE
                WHEN EXCLUDED.status = 'absent' THEN CASE WHEN attendance.alert_status IN ('none', 'cancelled') THEN 'pending' ELSE attendance.alert_status END
                WHEN attendance.alert_status = 'pending' THEN 'cancelled'
                ELSE attendance.alert_status END
    `, [courseId, sessionId, marks.map(item => item.studentId), marks.map(item => item.status)]);
    return rowCount;
}

// Attendance is attended (present or late) over the sessions that were marked for the student. Below `threshold` percent is flagged.
async function summary(db, courseId, threshold) {
    const { rows } = await db.query(`
        SELECT account.id AS "_id", account.name, account.email,
            count(attendance.status)::int AS marked,
            count(*) FILTER (WHERE attendance.status IN ('present', 'late'))::int AS attended
        FROM classly.enrollments AS enrollment JOIN classly.users AS account ON account.id = enrollment.student_id
        LEFT JOIN classly.attendance AS attendance ON attendance.student_id = enrollment.student_id
            AND attendance.session_id IN (SELECT id FROM classly.class_sessions WHERE course_id = $1)
        WHERE enrollment.course_id = $1 GROUP BY account.id ORDER BY account.name
    `, [courseId]);
    return rows.map(row => {
        const percent = row.marked ? Math.round(row.attended * 100 / row.marked) : null;
        return { ...row, percent, flagged: percent !== null && percent < threshold };
    });
}

async function mine(db, courseId, studentId) {
    const { rows } = await db.query(`
        SELECT session.id AS "_id", session.title, session.held_at AS "heldAt", attendance.status
        FROM classly.attendance AS attendance JOIN classly.class_sessions AS session ON session.id = attendance.session_id
        WHERE session.course_id = $1 AND attendance.student_id = $2 ORDER BY session.held_at DESC
    `, [courseId, studentId]);
    const attended = rows.filter(row => row.status !== 'absent').length;
    return { sessions: rows, marked: rows.length, attended, percent: rows.length ? Math.round(attended * 100 / rows.length) : null };
}

async function setGuardian(db, courseId, studentId, { email, phone }) {
    const { rowCount } = await db.query(
        'UPDATE classly.enrollments SET guardian_email = $3, guardian_phone = $4 WHERE course_id = $1 AND student_id = $2',
        [courseId, studentId, email, phone]);
    return rowCount > 0;
}

// Enrols the listed students (matched by account email) and saves their guardian contact in one statement. A student who is
// already enrolled keeps their progress and only gets the contact details that are not blank. `rows` has unique, lower-case emails.
async function importRoster(db, courseId, rows) {
    const { rows: done } = await db.query(`
        WITH input AS (
            SELECT * FROM unnest($2::text[], $3::text[], $4::text[]) AS row(email, guardian_email, guardian_phone)
        ), saved AS (
            INSERT INTO classly.enrollments (course_id, student_id, guardian_email, guardian_phone)
            SELECT $1, account.id, input.guardian_email, input.guardian_phone
            FROM input JOIN classly.users AS account ON account.email = input.email
            ON CONFLICT (course_id, student_id) DO UPDATE SET
                guardian_email = COALESCE(NULLIF(EXCLUDED.guardian_email, ''), enrollments.guardian_email),
                guardian_phone = COALESCE(NULLIF(EXCLUDED.guardian_phone, ''), enrollments.guardian_phone)
            RETURNING student_id, (xmax = 0) AS added
        )
        SELECT account.email, saved.added FROM saved JOIN classly.users AS account ON account.id = saved.student_id
    `, [courseId, rows.map(row => row.email), rows.map(row => row.guardianEmail), rows.map(row => row.guardianPhone)]);
    const found = new Set(done.map(row => row.email));
    return {
        added: done.filter(row => row.added).length,
        updated: done.filter(row => !row.added).length,
        notFound: rows.map(row => row.email).filter(email => !found.has(email))
    };
}

function absenceEmail(row) {
    const when = new Date(row.heldAt).toLocaleString('en-IN', { timeZone: timeZone(), dateStyle: 'medium', timeStyle: 'short' });
    return {
        subject: `${row.studentName} was marked absent: ${row.sessionTitle}`,
        text: `Dear parent or guardian,\n\n${row.studentName} was marked absent from "${row.sessionTitle}" (${row.courseTitle}) on ${when}.\n\n` +
            'If this is a mistake, please contact the academy.\n'
    };
}

// Sends the alerts that are due. Each pass claims its rows by pushing alert_send_at forward, so two passes never send the same
// alert and a crash retries it after `retryMinutes`. After `maxAttempts` failures the alert is marked failed.
async function dueAbsenceAlerts(db, sendMail, { limit = 50, maxAttempts = 3, retryMinutes = 10 } = {}) {
    const { rows } = await db.query(`
        WITH due AS (
            SELECT session_id, student_id FROM classly.attendance
            WHERE alert_status = 'pending' AND alert_send_at <= now() ORDER BY alert_send_at LIMIT $1 FOR UPDATE SKIP LOCKED
        ), claimed AS (
            UPDATE classly.attendance AS attendance
            SET alert_attempts = attendance.alert_attempts + 1, alert_send_at = now() + make_interval(mins => $2)
            FROM due WHERE attendance.session_id = due.session_id AND attendance.student_id = due.student_id
            RETURNING attendance.session_id, attendance.student_id, attendance.alert_attempts
        )
        SELECT claimed.session_id AS "sessionId", claimed.student_id AS "studentId", claimed.alert_attempts AS attempts,
            student.name AS "studentName", student.email AS "studentEmail", NULLIF(enrollment.guardian_email, '') AS "guardianEmail",
            course.title AS "courseTitle", session.title AS "sessionTitle", session.held_at AS "heldAt"
        FROM claimed JOIN classly.class_sessions AS session ON session.id = claimed.session_id
        JOIN classly.courses AS course ON course.id = session.course_id
        JOIN classly.users AS student ON student.id = claimed.student_id
        LEFT JOIN classly.enrollments AS enrollment ON enrollment.course_id = session.course_id AND enrollment.student_id = claimed.student_id
    `, [limit, retryMinutes]);

    let sent = 0;
    for (const row of rows) {
        try {
            await sendMail({ to: row.guardianEmail ?? row.studentEmail, ...absenceEmail(row) });
            await db.query(`UPDATE classly.attendance SET alert_status = 'sent', alert_sent_at = now()
                WHERE session_id = $1 AND student_id = $2 AND alert_status = 'pending'`, [row.sessionId, row.studentId]);
            sent += 1;
        } catch (error) {
            console.error('Absence alert failed.', error.code ?? error.name);
            if (row.attempts >= maxAttempts) {
                await db.query(`UPDATE classly.attendance SET alert_status = 'failed'
                    WHERE session_id = $1 AND student_id = $2 AND alert_status = 'pending'`, [row.sessionId, row.studentId]);
            }
        }
    }
    return { claimed: rows.length, sent };
}

module.exports = { createSession, listSessions, findSession, roster, mark, summary, mine, setGuardian, importRoster, dueAbsenceAlerts, absenceEmail };
