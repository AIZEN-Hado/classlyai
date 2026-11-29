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

const access = (overrides = {}) => ({ isAdmin: false, isOwner: false, teacher: null, enrolled: false, ...overrides });
const teacher = permissions => ({ manage_content: false, manage_students: false, full_access: false, manage_teachers: false, ...permissions });

test('admins and owners hold every course permission, teachers only what they were given, full access means all', () => {
    for (const who of [access({ isAdmin: true }), access({ isOwner: true })]) {
        assert.deepEqual(policy.permissionsOf(who), policy.allPermissions);
        assert.ok(policy.can.manageCourse(who) && policy.can.manageContent(who) && policy.can.manageStudents(who) && policy.can.manageTeachers(who));
    }
    const content = access({ teacher: teacher({ manage_content: true }) });
    assert.deepEqual([policy.can.manageContent(content), policy.can.manageStudents(content), policy.can.manageCourse(content), policy.can.manageTeachers(content)], [true, false, false, false]);
    assert.ok(policy.can.viewAsStaff(content));
    const full = access({ teacher: teacher({ full_access: true }) });
    assert.ok(policy.can.manageStudents(full) && policy.can.manageTeachers(full) && policy.can.manageCourse(full));
    for (const outsider of [access(), access({ enrolled: true })]) {
        assert.deepEqual(policy.permissionsOf(outsider), policy.noPermissions);
        assert.equal(policy.can.viewAsStaff(outsider), false);
    }
});

test('only owners and admins hand out full access or the right to manage teachers', () => {
    assert.equal(policy.canGrantSensitivePermissions(access({ isOwner: true })), true);
    assert.equal(policy.canGrantSensitivePermissions(access({ isAdmin: true })), true);
    assert.equal(policy.canGrantSensitivePermissions(access({ teacher: teacher({ manage_teachers: true }) })), false);
});

test('a course shows each person only what they may see, and previews are all a stranger gets', () => {
    const lecture = (id, flags) => ({ id, isPublic: true, isPreview: false, ...flags });
    const sections = [
        { id: 'open', isPublic: true, lectures: [lecture('a', {}), lecture('b', { isPreview: true }), lecture('hidden', { isPublic: false })] },
        { id: 'secret', isPublic: false, lectures: [lecture('c', { isPreview: true })] },
        { id: 'empty-open', isPublic: true, lectures: [lecture('d', { isPublic: false })] }
    ];
    const ids = view => view.map(section => [section.id, section.lectures.map(item => item.id)]);
    assert.equal(policy.visibleCurriculum(access({ isOwner: true }), sections), sections);
    assert.deepEqual(ids(policy.visibleCurriculum(access({ enrolled: true }), sections)), [['open', ['a', 'b']], ['empty-open', []]]);
    assert.deepEqual(ids(policy.visibleCurriculum(access(), sections)), [['open', ['b']]]);
});

test('lectures open to staff always, to the enrolled when visible, and to others only as previews', () => {
    const open = { isPublic: true, isPreview: false };
    const preview = { isPublic: true, isPreview: true };
    const visible = { isPublic: true };
    assert.equal(policy.lectureDenial(access({ isOwner: true }), { isPublic: false }, { isPublic: false }), null);
    assert.equal(policy.lectureDenial(access({ teacher: teacher({}) }), { isPublic: false }, { isPublic: false }), null);
    assert.equal(policy.lectureDenial(access({ enrolled: true }), open, visible), null);
    assert.match(policy.lectureDenial(access({ enrolled: true }), { ...open, isPublic: false }, visible), /not available/);
    assert.match(policy.lectureDenial(access({ enrolled: true }), open, { isPublic: false }), /not available/);
    assert.match(policy.lectureDenial(access(), open, visible), /must be enrolled/);
    assert.equal(policy.lectureDenial(access(), preview, visible), null);
});

test('students can read only published courses that an admin has not blocked', () => {
    assert.equal(policy.canReadCourse(access(), { status: 'Draft' }), false);
    assert.equal(policy.canReadCourse(access(), { status: 'Published', isAdminBlocked: true }), false);
    assert.equal(policy.canReadCourse(access(), { status: 'Published' }), true);
    assert.equal(policy.canReadCourse(access({ isOwner: true }), { status: 'Draft' }), true);
});
