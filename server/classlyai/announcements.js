const { Router } = require('express');
const { rateLimit } = require('express-rate-limit');

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validateAnnouncement(body) {
    const text = typeof body?.body === 'string' ? body.body.trim() : '';
    return text && text.length <= 1000 && !text.includes('\0') ? text : null;
}

function createAnnouncementsRouter(pool) {
    const router = Router();
    const postLimit = rateLimit({ windowMs: 10 * 60 * 1000, limit: 30, keyGenerator: req => req.user.id, standardHeaders: 'draft-8', legacyHeaders: false, message: { message: 'You have posted several announcements recently. Try again in a few minutes.' } });

    router.param('courseSlug', (_req, res, next, slug) => (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) ? next() : res.status(404).json({ message: 'Course not found.' })));
    router.param('announcementId', (_req, res, next, id) => (uuidPattern.test(id) ? next() : res.status(404).json({ message: 'Announcement not found.' })));

    async function member(req, res, next) {
        const { rows: [row] } = await pool.query(`
            SELECT course.id AS "courseId", membership.role, membership.announcements_seen_at AS "seenAt"
            FROM classlyai.courses AS course
            JOIN classlyai.course_memberships AS membership ON membership.course_id = course.id
                AND membership.user_id = $1 AND membership.revoked_at IS NULL
            WHERE course.slug = $2
        `, [req.user.id, req.params.courseSlug]);
        if (!row) return res.status(404).json({ message: 'Course not found.' });
        req.course = row;
        next();
    }
    const instructorOnly = (req, res, next) => (req.course.role === 'instructor' ? next() : res.status(403).json({ message: 'Only instructors can do that.' }));

    router.get('/:courseSlug/announcements', member, async (req, res) => {
        const { rows } = await pool.query(`
            SELECT announcement.id, announcement.body, announcement.kind, announcement.created_at AS "createdAt",
                author.display_name AS "authorName", lesson.slug AS "lessonSlug"
            FROM classlyai.announcements AS announcement
            JOIN classlyai.users AS author ON author.id = announcement.author_id
            LEFT JOIN classlyai.lessons AS lesson ON lesson.id = announcement.lesson_id
            WHERE announcement.course_id = $1
            ORDER BY announcement.created_at DESC, announcement.id LIMIT 30
        `, [req.course.courseId]);
        res.json({
            role: req.course.role,
            unread: rows.filter(row => new Date(row.createdAt) > new Date(req.course.seenAt)).length,
            announcements: rows
        });
    });

    router.post('/:courseSlug/announcements/seen', member, async (req, res) => {
        await pool.query('UPDATE classlyai.course_memberships SET announcements_seen_at = now() WHERE course_id = $1 AND user_id = $2', [req.course.courseId, req.user.id]);
        res.json({ seen: true });
    });

    router.post('/:courseSlug/announcements', postLimit, member, instructorOnly, async (req, res) => {
        const body = validateAnnouncement(req.body);
        if (!body) return res.status(400).json({ message: 'Write an announcement of up to 1,000 characters.' });
        const { rows: [created] } = await pool.query(`
            INSERT INTO classlyai.announcements (course_id, author_id, body) VALUES ($1, $2, $3)
            RETURNING id, created_at AS "createdAt"
        `, [req.course.courseId, req.user.id, body]);
        res.status(201).json({ announcement: { id: created.id, body, kind: 'manual', createdAt: created.createdAt, authorName: req.user.displayName, lessonSlug: null } });
    });

    router.delete('/:courseSlug/announcements/:announcementId', member, instructorOnly, async (req, res) => {
        const { rowCount } = await pool.query('DELETE FROM classlyai.announcements WHERE id = $1 AND course_id = $2', [req.params.announcementId, req.course.courseId]);
        if (!rowCount) return res.status(404).json({ message: 'Announcement not found.' });
        res.json({ deleted: true });
    });

    return router;
}

module.exports = { createAnnouncementsRouter, validateAnnouncement };
