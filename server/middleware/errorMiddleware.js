function errorHandler(err, _req, res, next) {
    if (res.headersSent) return next(err);
    const suggested = err.statusCode ?? err.status;
    const status = res.statusCode >= 400 ? res.statusCode :
        Number.isInteger(suggested) && suggested >= 400 && suggested <= 599 ? suggested : 500;
    if (status >= 500) console.error('Request failed.', err.code ?? err.name);
    res.status(status).json({ message: status === 500 ? 'Internal server error' : err.message });
}

module.exports = { errorHandler };
