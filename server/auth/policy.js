// Who may do what, in one place. Routes and controllers ask here instead of comparing roles themselves.
// Course-level rules (owner, co-teacher permissions, enrolment) join this file as the course data moves over.
const roles = ['admin', 'instructor', 'student'];

const isAdmin = user => user?.role === 'admin';
// Instructors sell courses and run coupons and payouts; admins may do everything an instructor may.
const isInstructor = user => user?.role === 'instructor' || isAdmin(user);
// People choose their own role at sign-up only between these two. Admin is never self-assigned.
const selfAssignableRoles = ['student'];

module.exports = { roles, isAdmin, isInstructor, selfAssignableRoles };
