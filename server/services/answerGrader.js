const model = require('../../ml/runtime');

// The fine-tuned grader only ever adds credit to a short answer that does not match the key exactly. It is held to a
// stricter bar (0.90) than its training threshold (0.50): on a spot check, a negated answer scored 0.70 while correct
// paraphrases scored 0.94 or more. Any failure leaves the answer on the exact-match result.
const minimumScore = 0.9;
const timeoutMs = 20_000;

async function judgeShortAnswers(pairs, runtime = model) {
    const none = pairs.map(() => false);
    if (!pairs.length || process.env.SHORT_ANSWER_MODEL === 'off') return none;
    let timer;
    try {
        const scores = await Promise.race([
            runtime.score('grader', pairs),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The answer grader timed out.')), timeoutMs); })
        ]);
        return pairs.map((_, index) => scores[index] >= minimumScore);
    } catch (error) {
        console.error(`Short-answer grader unavailable, using exact matching: ${error.message}`);
        return none;
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { judgeShortAnswers, minimumScore };
