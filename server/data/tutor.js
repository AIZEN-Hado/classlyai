const { transaction } = require('./transaction');

const conversationFields = `id AS "_id", course_id AS course, title, title_edited AS "titleEdited",
    created_at AS "createdAt", updated_at AS "updatedAt"`;
const messageFields = `ordinal::text AS "_id", role, content, citations, created_at AS "createdAt"`;

async function blocked(db, courseId, userId) {
    const { rowCount } = await db.query('SELECT 1 FROM classly.ai_blocked_students WHERE course_id = $1 AND user_id = $2', [courseId, userId]);
    return rowCount > 0;
}

async function list(db, userId, courseId) {
    const { rows } = await db.query(`
        SELECT conversation.id AS "_id", conversation.title, conversation.course_id AS course, conversation.updated_at AS "updatedAt",
            (SELECT count(*)::int FROM classly.conversation_messages WHERE conversation_id = conversation.id) AS "messageCount",
            (SELECT left(content, 100) FROM classly.conversation_messages WHERE conversation_id = conversation.id ORDER BY ordinal DESC LIMIT 1) AS "lastMessage"
        FROM classly.conversations AS conversation WHERE user_id = $1 AND ($2::uuid IS NULL OR course_id = $2)
        ORDER BY conversation.updated_at DESC, conversation.id LIMIT 100
    `, [userId, courseId]);
    return rows;
}

async function create(db, userId, courseId, title) {
    const { rows: [row] } = await db.query(`
        INSERT INTO classly.conversations (user_id, course_id, title) VALUES ($1, $2, $3) RETURNING ${conversationFields}
    `, [userId, courseId, title]);
    return { ...row, messages: [] };
}

async function find(db, id, userId, lock = false) {
    const { rows: [row] } = await db.query(`
        SELECT ${conversationFields} FROM classly.conversations WHERE id = $1 AND user_id = $2 ${lock ? 'FOR UPDATE' : ''}
    `, [id, userId]);
    return row ?? null;
}

async function messages(db, id) {
    const { rows } = await db.query(`
        SELECT ${messageFields} FROM (SELECT * FROM classly.conversation_messages
            WHERE conversation_id = $1 ORDER BY ordinal DESC LIMIT 200) AS recent ORDER BY ordinal
    `, [id]);
    return rows;
}

async function passages(db, courseId, query) {
    const { rows } = await db.query(`
        WITH words AS (
            SELECT to_tsquery('english', string_agg(quote_literal(word), ' | ')) AS query
            FROM unnest(tsvector_to_array(to_tsvector('english', $2))) AS word
        )
        SELECT lecture.id, lecture.title, left(lecture.description, 16000) AS description
        FROM classly.lectures AS lecture JOIN classly.sections AS section ON section.id = lecture.section_id
        CROSS JOIN words
        WHERE lecture.course_id = $1 AND lecture.is_public AND section.is_public
            AND to_tsvector('english', lecture.title || ' ' || lecture.description) @@ words.query
        ORDER BY ts_rank(to_tsvector('english', lecture.title || ' ' || lecture.description), words.query) DESC, lecture.number, lecture.id
        LIMIT 10
    `, [courseId, query]);
    return rows;
}

async function append(db, { id, userId, question, answer, checkAccess }) {
    return transaction(db, async client => {
        const row = await find(client, id, userId, true);
        if (!row) return null;
        await checkAccess(client, row.course);
        const { rows } = await client.query(`
            WITH next AS (SELECT COALESCE(max(ordinal) + 1, 0) AS position FROM classly.conversation_messages WHERE conversation_id = $1)
            INSERT INTO classly.conversation_messages (conversation_id, ordinal, role, content, citations)
            SELECT $1::uuid, position, 'user', $2::text, '[]'::jsonb FROM next UNION ALL
            SELECT $1::uuid, position + 1, 'assistant', $3::text, $4::jsonb FROM next
            RETURNING ${messageFields}
        `, [id, question, answer.content, JSON.stringify(answer.citations)]);
        const userMessage = rows.find(item => item.role === 'user');
        const assistantMessage = rows.find(item => item.role === 'assistant');
        await client.query(`
            UPDATE classly.conversations SET title = CASE WHEN NOT title_edited AND $3::int = 0 THEN left($2, 70) ELSE title END, updated_at = now()
            WHERE id = $1
        `, [id, question, userMessage._id]);
        return { userMessage, assistantMessage, source: 'local' };
    });
}

module.exports = { blocked, list, create, find, messages, passages, append };
