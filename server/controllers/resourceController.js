const asyncHandler = require('express-async-handler');
const policy = require('../auth/policy');
const { isId } = require('../data/access');
const resources = require('../data/resources');
const { getPool } = require('../data/pool');

function fail(res, status, message) {
    res.status(status);
    throw new Error(message);
}

function readText(res, value, name, max) {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value.includes('\0') || value.trim().length > max) {
        fail(res, 400, `${name} must be text of up to ${max} characters`);
    }
    return value.trim();
}

function readUrl(res, value) {
    const text = readText(res, value, 'URL', 2048);
    if (!text) return null;
    let url;
    try {
        url = new URL(text);
    } catch {
        fail(res, 400, 'Resource URL must be an HTTP or HTTPS link');
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !/^https?:\/\//i.test(text) || /[\x00-\x20\x7f]/.test(text)) {
        fail(res, 400, 'Resource URL must be an HTTP or HTTPS link');
    }
    return url.href;
}

function createResourceController({ getDb = getPool } = {}) {
    async function linkTarget(req, res, body, showHidden) {
        const { linkedType = 'course', sectionId = null, lectureId = null } = body;
        if (!['course', 'section', 'lecture'].includes(linkedType)) fail(res, 400, 'Invalid resource link type');
        if (linkedType === 'course') {
            if (sectionId !== null || lectureId !== null) fail(res, 400, 'A course resource cannot link to a section or lecture');
            return { linkedType, sectionId: null, lectureId: null };
        }
        if ((sectionId !== null && !isId(sectionId)) || (lectureId !== null && !isId(lectureId)) ||
            (linkedType === 'section' && (!sectionId || lectureId)) || (linkedType === 'lecture' && !lectureId)) {
            fail(res, 400, 'Provide a valid section or lecture for this resource');
        }
        if (!await resources.target(getDb(), req.course.id, { sectionId, lectureId }, showHidden)) {
            fail(res, 404, 'Resource target not found');
        }
        return { linkedType, sectionId: linkedType === 'section' ? sectionId : null, lectureId };
    }

    function audit(res, courseId, action, lectureId) {
        res.locals.activity = { course: courseId, lecture: lectureId, action, details: action, data: null };
    }

    const uploadResource = asyncHandler(async (req, res) => {
        const role = policy.resourceUploaderRole(req.access);
        if (!role) fail(res, 403, 'Not authorized to upload resources for this course');

        const body = req.body ?? {};
        const title = readText(res, body.title, 'Title', 200);
        const description = readText(res, body.description, 'Description', 5000) ?? '';
        const url = readUrl(res, body.url);
        const file = req.file;
        if (Boolean(url) === Boolean(file)) fail(res, 400, 'Provide either a file or a URL');
        const fileName = file ? readText(res, file.originalname, 'File name', 255) : null;
        if (file && (!file.size || !fileName || /[\x00-\x1f\x7f]/.test(fileName))) fail(res, 400, 'Invalid or empty file');
        const type = file?.mimetype;
        const fileType = url ? 'link' : type === 'application/pdf' ? 'pdf' : type.startsWith('image/') ? 'image' : 'document';
        const target = await linkTarget(req, res, body, role === 'teacher');
        const courseId = req.course.id;

        let resource;
        try {
            resource = await resources.create(getDb(), {
                courseId, userId: req.user.id, title: title || fileName || 'Shared Link', description, fileType,
                fileData: file?.buffer.toString('base64') ?? null, mimeType: type ?? null, fileName,
                fileSize: file?.size ?? null, url, role, ...target
            });
        } catch (error) {
            if (error.code === '23503') fail(res, 404, 'Resource target not found');
            throw error;
        }
        if (!resource) fail(res, 403, 'Not authorized to upload resources for this course');
        audit(res, courseId, 'Resource Uploaded', resource.lectureId);
        res.status(201).json(resource);
    });

    const getResources = asyncHandler(async (req, res) => {
        const resourcesList = await resources.list(getDb(), req.course.id, policy.can.viewAsStaff(req.access));
        res.json({ resources: resourcesList, allowStudentUploads: req.course.allowStudentUploads, isTeacher: policy.can.manageContent(req.access) });
    });

    const getResourcesByLecture = asyncHandler(async (req, res) => {
        const { lectureId } = req.params;
        const showHidden = policy.can.viewAsStaff(req.access);
        if (!await resources.target(getDb(), req.course.id, { sectionId: null, lectureId }, showHidden)) {
            fail(res, 404, 'Lecture not found');
        }
        res.json({ resources: await resources.list(getDb(), req.course.id, showHidden, lectureId) });
    });

    const getCourseResourceCounts = asyncHandler(async (req, res) => {
        res.json({ counts: await resources.counts(getDb(), req.course.id, policy.can.viewAsStaff(req.access)) });
    });

    async function find(req, res, withFile = false) {
        const row = await resources.find(getDb(), req.course.id, req.params.resourceId, policy.can.viewAsStaff(req.access), withFile);
        if (!row) fail(res, 404, 'Resource not found');
        return row;
    }

    const sendFile = inline => asyncHandler(async (req, res) => {
        const resource = await find(req, res, true);
        if (!resource.fileData) fail(res, 400, 'No file data available');
        res.attachment(resource.fileName);
        if (inline) res.set('Content-Disposition', res.get('Content-Disposition').replace(/^attachment/, 'inline'));
        res.set({
            'Content-Type': resource.mimeType,
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': 'sandbox',
            'Cache-Control': 'private, no-store'
        });
        res.send(Buffer.from(resource.fileData, 'base64'));
    });

    const updateResource = asyncHandler(async (req, res) => {
        const current = await find(req, res);
        if (!policy.can.editResource(req.access, current.uploadedBy === req.user.id)) fail(res, 403, 'Not authorized to edit this resource');
        const title = readText(res, req.body?.title, 'Title', 200);
        const description = readText(res, req.body?.description, 'Description', 5000);
        if (title === '' || (title === undefined && description === undefined)) fail(res, 400, 'Provide a title or description');
        const resource = await resources.update(getDb(), req.course.id, req.params.resourceId, { title, description });
        if (!resource) fail(res, 404, 'Resource not found');
        audit(res, req.course.id, 'Resource Updated', resource.lectureId);
        res.json({ resource, message: 'Resource updated successfully' });
    });

    const deleteResource = asyncHandler(async (req, res) => {
        const current = await find(req, res);
        if (!policy.can.editResource(req.access, current.uploadedBy === req.user.id)) fail(res, 403, 'Not authorized to delete this resource');
        if (!await resources.remove(getDb(), req.course.id, req.params.resourceId)) fail(res, 404, 'Resource not found');
        audit(res, req.course.id, 'Resource Deleted', current.lectureId);
        res.json({ message: 'Resource deleted' });
    });

    const toggleStudentUploads = asyncHandler(async (req, res) => {
        const result = await resources.toggleStudentUploads(getDb(), req.course.id);
        if (!result) fail(res, 404, 'Course not found');
        audit(res, req.course.id, 'Student Uploads Toggled');
        res.json(result);
    });

    return {
        uploadResource, getResources, getResourcesByLecture, getCourseResourceCounts, downloadResource: sendFile(false),
        viewResource: sendFile(true), updateResource, deleteResource, toggleStudentUploads
    };
}

module.exports = { createResourceController };
