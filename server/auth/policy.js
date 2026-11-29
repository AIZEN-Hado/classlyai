// Who may do what, in one place. Routes and controllers ask here instead of comparing roles themselves.
const roles = ['admin', 'instructor', 'student'];

const isStudent = user => user?.role === 'student';
const isAdmin = user => user?.role === 'admin';
// Instructors sell courses and run coupons and payouts; admins may do everything an instructor may.
const isInstructor = user => user?.role === 'instructor' || isAdmin(user);

// --- Course access -----------------------------------------------------------------------------------------------
// An access describes one person's standing in one course:
//   { isAdmin, isOwner, teacher: { manage_content, manage_students, full_access, manage_teachers } | null, enrolled }

const permissionNames = ['manage_content', 'manage_students', 'full_access', 'manage_teachers'];
const allPermissions = Object.freeze({ manage_content: true, manage_students: true, full_access: true, manage_teachers: true });
const noPermissions = Object.freeze({ manage_content: false, manage_students: false, full_access: false, manage_teachers: false });

// Admins and the course owner may do everything. A co-teacher holds the permissions they were given, and full_access means all.
function permissionsOf({ isAdmin: admin, isOwner, teacher }) {
    if (admin || isOwner) return allPermissions;
    if (!teacher) return noPermissions;
    if (teacher.full_access) return allPermissions;
    return Object.fromEntries(permissionNames.map(name => [name, Boolean(teacher[name])]));
}

const isStaff = access => access.isAdmin || access.isOwner || Boolean(access.teacher);
const can = {
    manageCourse: access => permissionsOf(access).full_access,
    manageContent: access => permissionsOf(access).manage_content,
    manageStudents: access => permissionsOf(access).manage_students,
    manageTeachers: access => permissionsOf(access).manage_teachers,
    viewAsStaff: isStaff,
    readLearnerAnalytics: access => access.enrolled && canReadCourse(access, access.course),
    readResources: access => isStaff(access) || (access.enrolled && canReadCourse(access, access.course)),
    editResource: (access, isUploader) => can.manageContent(access) || (isUploader && can.readResources(access)),
    readQuizzes: access => isStaff(access) || (access.enrolled && isPublished(access.course)),
    takeQuiz: (access, quiz) => access.enrolled && quizVisibleToLearners(access.course, quiz),
    readQuizAttempt: (access, ownAttempt) => ownAttempt || permissionsOf(access).manage_students,
    readReviews: access => isStaff(access) || (isPublished(access.course) && (access.course.isMarketplace || access.enrolled)),
    createReview: (access, purchased) => isPublished(access.course) && !access.isOwner && !access.teacher &&
        (access.course.isMarketplace ? purchased : access.enrolled),
    editReview: (user, authorId) => user.id === authorId,
    deleteReview: (user, authorId) => can.editReview(user, authorId) || isAdmin(user),
    ownCourse: access => access.isAdmin || access.isOwner,
    buyCourse: access => listedCourse(access.course) && !access.isOwner,
    readInvoice: (user, purchase) => isAdmin(user) || user.id === purchase.userId || user.id === purchase.instructorId,
    readBroadcasts: access => isStaff(access) || (isPublished(access.course) && access.enrolled),
    postBroadcast: access => can.manageContent(access) || (access.enrolled && isPublished(access.course) && access.course.allowStudentBroadcasts),
    editBroadcast: (access, own) => can.manageContent(access) || (own && can.postBroadcast(access)),
    useTutor: (access, blocked) => !blocked && isPublished(access.course) && access.course.allowStudentAI && access.enrolled
};

// Only the owner and admins may hand out full access or the right to manage teachers, so a teacher cannot promote themselves.
const canGrantSensitivePermissions = access => access.isAdmin || access.isOwner;

// What a person sees when they open a course.
//   staff see everything; students see the published, visible items; people who are not enrolled see only previews.
function visibleCurriculum(access, sections) {
    if (isStaff(access)) return sections;
    return sections
        .filter(section => section.isPublic)
        .map(section => ({ ...section, lectures: section.lectures.filter(lecture => lecture.isPublic && (access.enrolled || lecture.isPreview)) }))
        .filter(section => section.lectures.length > 0 || access.enrolled);
}

const isPublished = course => course.status === 'Published' && !course.isAdminBlocked;
const listedCourse = course => Boolean(course?.isMarketplace) && isPublished(course);
const canReadCourse = (access, course) => isStaff(access) || isPublished(course);
const quizVisibleToLearners = (course, quiz) => isPublished(course) && quiz.isActive && quiz.sectionVisible;

function resourceUploaderRole(access) {
    if (can.manageContent(access)) return 'teacher';
    if (access.enrolled && canReadCourse(access, access.course) && access.course.allowStudentUploads) return 'student';
    return null;
}

// Null when this person may open the lecture, otherwise the reason they may not.
function lectureDenial(access, lecture, section) {
    if (isStaff(access)) return null;
    if (!lecture.isPublic || !section?.isPublic) return 'This lecture is not available';
    if (!lecture.isPreview && !access.enrolled) return 'You must be enrolled to view this lecture';
    return null;
}

module.exports = {
    roles, isStudent, isAdmin, isInstructor, permissionNames, allPermissions, noPermissions,
    permissionsOf, can, canGrantSensitivePermissions, visibleCurriculum, canReadCourse, lectureDenial, resourceUploaderRole, quizVisibleToLearners, listedCourse
};
