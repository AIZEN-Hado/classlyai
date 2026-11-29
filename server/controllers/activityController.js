const asyncHandler = require('express-async-handler');
const activities = require('../data/activities');
const { getPool } = require('../data/pool');

const httpMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'CONNECT', 'OPTIONS', 'TRACE', 'PATCH', 'SYSTEM']);

function invalid(res, message) {
    res.status(400);
    throw new Error(message);
}

function queryText(req, res, key, maxLength) {
    const value = req.query[key] ?? '';
    if (typeof value !== 'string' || value.length > maxLength || value.includes('\0')) {
        invalid(res, `Invalid ${key} filter`);
    }
    return value.trim();
}

function positiveInteger(req, res, key, defaultValue, max) {
    const value = req.query[key];
    if (value === undefined) return defaultValue;
    if (typeof value !== 'string' || !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
        invalid(res, `${key} must be an integer between 1 and ${max}`);
    }
    return Number(value);
}

function readDate(req, res, key) {
    const value = queryText(req, res, key, 10);
    if (!value) return null;
    const date = new Date(`${value}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000') || !Number.isFinite(+date) || !date.toISOString().startsWith(value)) {
        invalid(res, `Invalid ${key} date`);
    }
    return date;
}

function readFilters(req, res) {
    const list = (name, maxLength) => queryText(req, res, name, maxLength).split(',').map(value => value.trim()).filter(Boolean);
    const methods = list('method', 100).map(value => value.toUpperCase());
    if (methods.some(method => !httpMethods.has(method))) invalid(res, 'Invalid HTTP method');
    const actions = list('action', 2048);
    const dateFrom = readDate(req, res, 'dateFrom');
    const dateTo = readDate(req, res, 'dateTo');
    if (dateFrom && dateTo && dateTo < dateFrom) invalid(res, 'The end date must be on or after the start date');
    if (dateTo) dateTo.setUTCDate(dateTo.getUTCDate() + 1);
    return {
        page: positiveInteger(req, res, 'page', 1, 2_147_483_647),
        limit: positiveInteger(req, res, 'limit', 20, 100),
        dateFrom, dateTo,
        methods: methods.length ? methods : null,
        actions: actions.length && !actions.includes('All') ? actions : null,
        search: queryText(req, res, 'search', 200)
    };
}

function createActivityController({ getDb = getPool } = {}) {
    const getGlobalActivities = asyncHandler(async (req, res) => {
        const filters = readFilters(req, res);
        res.json(await activities.feed(getDb(), { ...filters, user: queryText(req, res, 'user', 200) }));
    });

    const getMyActivities = asyncHandler(async (req, res) => {
        res.json(await activities.feed(getDb(), { ...readFilters(req, res), viewerId: req.user.id }));
    });

    return { getGlobalActivities, getMyActivities };
}

module.exports = { createActivityController };
