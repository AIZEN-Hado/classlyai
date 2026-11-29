const express = require('express');
const multer = require('multer');
const policy = require('../auth/policy');
const { isId } = require('../data/access');
const { getPool } = require('../data/pool');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createCourseAccess } = require('../middleware/courseAccess');
const { createResourceController } = require('../controllers/resourceController');

const allowedTypes = new Set([
    'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain', 'text/csv', 'application/csv', 'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]);
const upload = multer({
    storage: multer.memoryStorage(),
    // Busboy rejects files that reach its threshold, so the first rejected byte is past 10 MiB.
    limits: { fileSize: 10 * 1024 * 1024 + 1, files: 1, fields: 6, fieldSize: 20 * 1024 },
    fileFilter: (_req, file, callback) => {
        if (!allowedTypes.has(file.mimetype)) return callback(new Error('Unsupported resource file type'));
        callback(null, true);
    }
}).single('file');

function parseUpload(req, res, next) {
    if (!policy.resourceUploaderRole(req.access)) return res.status(403).json({ message: 'Not authorized to upload resources for this course' });
    upload(req, res, error => {
        if (!error) return next();
        if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ message: 'Resource files must be at most 10 MB' });
        res.status(400).json({ message: 'Invalid upload or unsupported resource file type' });
    });
}

function createResourceRouter({ getDb = getPool } = {}) {
    const router = express.Router();
    const { protect } = createAuthMiddleware(getDb);
    const { loadCourseAccess, verifyCourseContentPermission } = createCourseAccess(getDb);
    const resources = createResourceController({ getDb });

    for (const name of ['courseId', 'resourceId', 'lectureId']) {
        router.param(name, (_req, res, next, value) => (isId(value) ? next() : res.status(404).json({ message: 'Not found' })));
    }

    function readResources(req, res, next) {
        if (!policy.can.readResources(req.access)) return res.status(403).json({ message: 'Not authorized to access resources for this course' });
        next();
    }

    router.put('/:courseId/toggle-student-uploads', protect, verifyCourseContentPermission, resources.toggleStudentUploads);
    router.post('/:courseId', protect, loadCourseAccess, parseUpload, resources.uploadResource);
    router.use('/:courseId', protect, loadCourseAccess, readResources);
    router.get('/:courseId/lecture/:lectureId', resources.getResourcesByLecture);
    router.get('/:courseId/counts', resources.getCourseResourceCounts);
    router.get('/:courseId', resources.getResources);
    router.get('/:courseId/:resourceId/download', resources.downloadResource);
    router.get('/:courseId/:resourceId/view', resources.viewResource);
    router.put('/:courseId/:resourceId', resources.updateResource);
    router.delete('/:courseId/:resourceId', resources.deleteResource);
    return router;
}

module.exports = createResourceRouter();
module.exports.createResourceRouter = createResourceRouter;
