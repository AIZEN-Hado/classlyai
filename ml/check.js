// Proves the shipped models still load and still score the locked blind set as recorded in README.md.
// Run: npm install --prefix ml && npm run check --prefix ml
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { metadata, score } = require('./runtime');

const expected = { exact: 35, falseFullCredit: 2, cases: 40 };

(async () => {
    const file = readFileSync(join(__dirname, 'blind.jsonl'), 'utf8');
    const lockedHash = readFileSync(join(__dirname, 'blind.sha256'), 'utf8').split(/\s+/)[0];
    const hash = createHash('sha256').update(file).digest('hex');
    if (hash !== lockedHash) throw new Error('blind.jsonl no longer matches blind.sha256: the test set was edited after it was locked.');

    const cases = file.trim().split('\n').map(line => JSON.parse(line));
    const { points: criteria, threshold } = await metadata('grader');
    let exact = 0;
    let falseFullCredit = 0;
    for (const { answer, points } of cases) {
        const scores = await score('grader', criteria.map(criterion => [criterion, answer]));
        const predicted = scores.filter(value => value >= threshold).length;
        const truth = points.reduce((total, value) => total + value, 0);
        if (predicted === truth) exact++;
        if (predicted === criteria.length && truth < criteria.length) falseFullCredit++;
    }

    const rerank = await score('reranker', [
        ['What recognizes a retried request?', 'Use an idempotency key to recognize a retried request and return the original result.'],
        ['What recognizes a retried request?', 'Indexes let a database locate records efficiently.'],
    ]);
    const reranker = await metadata('reranker');

    console.log(`blind set locked: yes (${cases.length} cases)`);
    console.log(`grader exact score: ${exact}/${cases.length} (recorded ${expected.exact}), false full credit: ${falseFullCredit} (recorded ${expected.falseFullCredit})`);
    console.log(`reranker: relevant ${rerank[0].toFixed(3)} vs unrelated ${rerank[1].toFixed(3)}, threshold ${reranker.threshold}`);
    if (cases.length !== expected.cases || exact !== expected.exact || falseFullCredit !== expected.falseFullCredit || rerank[0] <= rerank[1]) {
        throw new Error('The models do not reproduce the recorded results.');
    }
    console.log('ok');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
