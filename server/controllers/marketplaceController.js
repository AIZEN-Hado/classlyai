const asyncHandler = require('express-async-handler');
const catalog = require('../data/marketplace');
const courses = require('../data/courses');
const reviews = require('../data/reviews');
const policy = require('../auth/policy');
const { getPool } = require('../data/pool');
const { fail, text, number, pageParams } = require('../middleware/http');

function createMarketplaceController({ getDb = getPool } = {}) {
    const browse = required => asyncHandler(async (req, res) => {
        const query = req.query;
        const read = (field, max) => query[field] === undefined ? null : number(res, query[field], field, 0, max);
        const minPrice = read('minPrice', 10_000_000);
        const maxPrice = read('maxPrice', 10_000_000);
        if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) fail(res, 400, 'Invalid price range');
        res.json(await catalog.list(getDb(), {
            ...pageParams(req, res, 12), category: text(res, query.category, 'category', 100) || null,
            level: text(res, query.level, 'level', 30) || null, minPrice, maxPrice, minRating: read('minRating', 5),
            keyword: text(res, query.q, 'search query', 200, { required }), sortBy: text(res, query.sortBy, 'sort', 30)
        }));
    });
    const getMarketplaceCourse = asyncHandler(async (req, res) => {
        const db = getDb();
        const [course, instructor] = await Promise.all([courses.structure(db, req.params.id), catalog.instructor(db, req.params.id)]);
        if (!instructor || !policy.listedCourse(course)) fail(res, 404, 'Course not found');
        const list = await reviews.list(db, course._id);
        const sections = course.sections.filter(section => section.isPublic).map(section => ({
            _id: section._id, title: section.title, isPublic: true,
            lectures: section.lectures.filter(lecture => lecture.isPublic).map(lecture => ({
                _id: lecture._id, title: lecture.title, number: lecture.number, isPublic: true,
                isPreview: lecture.isPreview, description: lecture.isPreview ? lecture.description : undefined
            }))
        }));
        const { _id, title, description, thumbnail, previewVideo, price, originalPrice, currency,
            category, level, requirements, whatYouWillLearn, language, totalDuration, tags, rating, enrollmentCount, updatedAt } = course;
        const totalLectures = sections.reduce((sum, section) => sum + section.lectures.length, 0);
        res.json({ course: { _id, title, description, thumbnail, previewVideo, price, originalPrice, currency,
            category, level, requirements, whatYouWillLearn, language, totalDuration, tags, rating, enrollmentCount,
            sections, updatedAt, user: instructor }, reviews: list.reviews, totalLectures, instructor });
    });
    const getCategories = asyncHandler(async (_req, res) => res.json(await catalog.categories(getDb())));
    return { getMarketplaceCourses: browse(false), searchMarketplace: browse(true), getMarketplaceCourse, getCategories };
}

module.exports = { createMarketplaceController };
