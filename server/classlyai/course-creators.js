// By default anyone with an account may create a course, as in any classroom app. List addresses to limit it to them.
function creatorList(env = process.env) {
    const raw = env.CLASSLYAI_COURSE_CREATORS;
    if (raw === undefined || !raw.trim()) return ['*'];
    return raw.split(',').map(address => address.trim().toLowerCase()).filter(Boolean);
}

function canCreateCourses(email, env = process.env) {
    const list = creatorList(env);
    return list.includes('*') || list.includes(String(email).toLowerCase());
}

module.exports = { canCreateCourses, creatorList };
