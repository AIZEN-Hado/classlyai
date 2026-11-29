const { routerWithIds } = require('../middleware/http');
const { getPool } = require('../data/pool');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createPurchaseController } = require('../controllers/purchaseController');

function createPurchaseRouter({ getDb = getPool, controller = createPurchaseController({ getDb }) } = {}) {
    const router = routerWithIds('courseId');
    const { protect } = createAuthMiddleware(getDb);
    router.use(protect);
    router.get('/invoice/:invoiceNumber/pdf', controller.downloadInvoicePDF);
    router.get('/invoice/:invoiceNumber', controller.getInvoiceData);
    router.post('/checkout', controller.createCheckoutSession);
    router.get('/my-purchases', controller.getMyPurchases);
    router.get('/verify/:courseId', controller.verifyPurchase);
    router.get('/session/:sessionId', controller.getSessionStatus);
    return router;
}
module.exports = createPurchaseRouter();
module.exports.createPurchaseRouter = createPurchaseRouter;
