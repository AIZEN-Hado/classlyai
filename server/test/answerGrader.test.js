const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { judgeShortAnswers } = require('../services/answerGrader');

const pairs = [['key one', 'answer one'], ['key two', 'answer two'], ['key three', 'answer three']];

test('only scores of 0.90 or more earn credit', async () => {
    const verdicts = await judgeShortAnswers(pairs, { score: async () => [0.95, 0.7, 0.9] });
    assert.deepEqual(verdicts, [true, false, true]);
});

test('a failing model leaves every answer on exact matching', async () => {
    const original = console.error;
    console.error = () => {};
    try {
        assert.deepEqual(await judgeShortAnswers(pairs, { score: async () => { throw new Error('no model'); } }), [false, false, false]);
    } finally {
        console.error = original;
    }
});

test('nothing to grade skips the model, and SHORT_ANSWER_MODEL=off disables it', async () => {
    const runtime = { score: async () => { throw new Error('must not be called'); } };
    assert.deepEqual(await judgeShortAnswers([], runtime), []);
    process.env.SHORT_ANSWER_MODEL = 'off';
    try {
        assert.deepEqual(await judgeShortAnswers(pairs, runtime), [false, false, false]);
    } finally {
        delete process.env.SHORT_ANSWER_MODEL;
    }
});

test('the shipped grader credits a paraphrase, not a wrong or negated answer', { skip: !existsSync(join(__dirname, '../../ml/node_modules')) }, async () => {
    const key = 'Plants convert light energy into chemical energy stored as glucose.';
    const verdicts = await judgeShortAnswers([
        [key, 'Plants use sunlight to make sugar, storing the energy as glucose.'],
        [key, 'Plants breathe in oxygen and release carbon dioxide.'],
        [key, 'Plants do not convert light energy into chemical energy.']
    ]);
    assert.deepEqual(verdicts, [true, false, false]);
});
