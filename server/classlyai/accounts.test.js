const assert = require('node:assert/strict');
const { test } = require('node:test');
const { canCreateCourses, creatorList } = require('./course-creators');
const { createMailer } = require('./mail');
const { publicUser } = require('./session');

test('anyone may create courses unless addresses are listed, ignoring case and spaces', () => {
    assert.deepEqual(creatorList({}), ['*']);
    assert.deepEqual(creatorList({ CLASSLYAI_COURSE_CREATORS: '   ' }), ['*']);
    assert.equal(canCreateCourses('anyone@example.com', {}), true);
    const env = { CLASSLYAI_COURSE_CREATORS: ' Maya@Example.com , second@example.com ,' };
    assert.equal(canCreateCourses('maya@example.com', env), true);
    assert.equal(canCreateCourses('SECOND@example.com', env), true);
    assert.equal(canCreateCourses('stranger@example.com', env), false);
    assert.equal(canCreateCourses('instructor@classlyai.example', env), false);
});

test('where email works, creating courses needs a confirmed address; where it cannot, it does not', () => {
    process.env.CLASSLYAI_COURSE_CREATORS = 'instructor@classlyai.example';
    const account = { id: 'u', email: 'instructor@classlyai.example', displayName: 'Maya' };
    assert.equal(publicUser({ ...account, emailVerifiedAt: new Date() }).canCreateCourses, true);
    assert.equal(publicUser({ ...account, emailVerifiedAt: null }).canCreateCourses, false);
    assert.equal(publicUser({ ...account, email: 'stranger@example.com', emailVerifiedAt: new Date() }).canCreateCourses, false);
    assert.equal(publicUser({ ...account, emailVerifiedAt: null }).emailVerified, false);
    // Email off: nobody can confirm an address, so the list alone decides.
    assert.equal(publicUser({ ...account, emailVerifiedAt: null }, false).canCreateCourses, true);
    assert.equal(publicUser({ ...account, email: 'stranger@example.com', emailVerifiedAt: null }, false).canCreateCourses, false);
    assert.equal(publicUser(account, false).confirmationRequired, false);
    delete process.env.CLASSLYAI_COURSE_CREATORS;
});

test('the log provider prints the link in development and hides it in production', async t => {
    const lines = [];
    t.mock.method(console, 'info', line => lines.push(line));
    const message = { to: 'a@example.com', subject: 'Confirm', text: 'Open https://x.example/verify-email?token=SECRET' };
    assert.equal(createMailer({}).enabled, true);
    assert.equal(createMailer({ NODE_ENV: 'production' }).enabled, false);
    assert.equal(createMailer({ NODE_ENV: 'production', CLASSLYAI_MAIL_PROVIDER: 'resend', CLASSLYAI_MAIL_API_KEY: 'k', CLASSLYAI_MAIL_FROM: 'a@b.co' }).enabled, true);
    assert.deepEqual(await createMailer({}).send(message), { delivered: false });
    assert.match(lines[0], /token=SECRET/);
    await createMailer({ NODE_ENV: 'production' }).send(message);
    assert.doesNotMatch(lines[1], /SECRET/);
    assert.match(lines[1], /a@example\.com/);
});

test('real providers send the expected request and report failures', async t => {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => { calls.push({ url, options, body: JSON.parse(options.body) }); return { ok: true }; });
    const message = { to: 'a@example.com', subject: 'Hi', text: 'Body' };
    const env = { CLASSLYAI_MAIL_API_KEY: 'key', CLASSLYAI_MAIL_FROM: 'from@example.com' };

    assert.deepEqual(await createMailer({ ...env, CLASSLYAI_MAIL_PROVIDER: 'resend' }).send(message), { delivered: true });
    assert.equal(calls[0].url, 'https://api.resend.com/emails');
    assert.equal(calls[0].options.headers.Authorization, 'Bearer key');
    assert.deepEqual(calls[0].body, { from: 'from@example.com', to: ['a@example.com'], subject: 'Hi', text: 'Body' });

    await createMailer({ ...env, CLASSLYAI_MAIL_PROVIDER: 'sendgrid' }).send(message);
    assert.equal(calls[1].url, 'https://api.sendgrid.com/v3/mail/send');
    assert.equal(calls[1].body.personalizations[0].to[0].email, 'a@example.com');
    assert.equal(calls[1].body.content[0].value, 'Body');

    t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 403, body: null }));
    await assert.rejects(createMailer({ ...env, CLASSLYAI_MAIL_PROVIDER: 'resend' }).send(message), /HTTP 403/);
    assert.throws(() => createMailer({ CLASSLYAI_MAIL_PROVIDER: 'resend' }), /API_KEY/);
    assert.throws(() => createMailer({ CLASSLYAI_MAIL_PROVIDER: 'pigeon' }), /Unknown mail provider/);
});
