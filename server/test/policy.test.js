const assert = require('node:assert/strict');
const { test } = require('node:test');
const policy = require('../auth/policy');
const { hashToken, newToken, tokenPattern } = require('../auth/tokens');

test('admins may do what instructors may, students may do neither', () => {
    assert.equal(policy.isAdmin({ role: 'admin' }), true);
    assert.equal(policy.isAdmin({ role: 'instructor' }), false);
    assert.equal(policy.isInstructor({ role: 'instructor' }), true);
    assert.equal(policy.isInstructor({ role: 'admin' }), true);
    assert.equal(policy.isInstructor({ role: 'student' }), false);
    assert.equal(policy.isInstructor(undefined), false);
    assert.deepEqual(policy.selfAssignableRoles, ['student']);
});

test('session tokens are long, random, well-formed, and stored only as a hash', () => {
    const a = newToken();
    const b = newToken();
    assert.notEqual(a, b);
    assert.match(a, tokenPattern);
    assert.match(hashToken(a), /^[0-9a-f]{64}$/);
    assert.notEqual(hashToken(a), a);
    assert.equal(hashToken(a), hashToken(a));
});
