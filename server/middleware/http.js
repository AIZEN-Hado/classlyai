const express = require('express');
const { isId } = require('../data/access');

function fail(res, status, message) {
    res.status(status);
    throw new Error(message);
}

function text(res, value, label, max, { required = false, fallback = '' } = {}) {
    if (value === undefined && !required) return fallback;
    if (typeof value !== 'string' || value.includes('\0') || value.trim().length > max || (required && !value.trim())) {
        fail(res, 400, `Invalid ${label}`);
    }
    return value.trim();
}

function number(res, value, label, min, max, integer = false) {
    const result = typeof value === 'number' || (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value)) ? Number(value) : NaN;
    if (!Number.isFinite(result) || result < min || result > max || (integer && !Number.isInteger(result))) fail(res, 400, `Invalid ${label}`);
    return result;
}

function uuid(res, value, label) {
    if (!isId(value)) fail(res, 400, `Invalid ${label}`);
    return value;
}

function pageParams(req, res, defaultLimit = 10) {
    const page = number(res, req.query.page ?? 1, 'page', 1, 2_147_483_647, true);
    const limit = number(res, req.query.limit ?? defaultLimit, 'limit', 1, 100, true);
    return { page, limit, offset: (page - 1) * limit };
}

function routerWithIds(...names) {
    const router = express.Router();
    for (const name of names) router.param(name, (_req, res, next, value) => {
        if (isId(value)) return next();
        res.status(404).json({ message: 'Not found' });
    });
    return router;
}

function audit(res, action, course) {
    res.locals.activity = { action, details: action, course, data: null };
}

module.exports = { fail, text, number, uuid, pageParams, routerWithIds, audit };
