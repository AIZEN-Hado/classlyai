const model = require('../../ml/runtime');

const abstention = 'I couldn’t find an answer in the published lessons for this course.';
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const words = value => new Set((value.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []));
let running = false;

async function answerQuestion(question, lessons, runtime = model) {
    if (!lessons.length) return { content: abstention, citations: [] };
    if (running) throw Object.assign(new Error('The local tutor is busy. Try again shortly.'), { status: 429 });
    const terms = words(question);
    const candidates = lessons.flatMap(lesson => Array.from(sentences.segment(lesson.description), ({ segment }) => ({
        lectureId: lesson.id, title: lesson.title, quote: segment.trim()
    }))).filter(item => item.quote.length >= 20 && item.quote.length <= 1200);
    const overlap = value => [...words(value)].filter(word => terms.has(word)).length;
    const selected = candidates.map(item => ({ ...item, overlap: overlap(item.quote) }))
        .sort((a, b) => b.overlap - a.overlap).slice(0, 24);
    if (!selected.length) return { content: abstention, citations: [] };

    running = true;
    try {
        const [scores, metadata] = await Promise.all([
            runtime.score('reranker', selected.map(item => [question, item.quote])),
            runtime.metadata('reranker')
        ]);
        const best = scores.indexOf(Math.max(...scores));
        if (best < 0 || scores[best] < metadata.threshold) return { content: abstention, citations: [] };
        const { lectureId, title, quote } = selected[best];
        return { content: quote, citations: [{ lectureId, title, quote }] };
    } finally {
        running = false;
    }
}

module.exports = { answerQuestion };
