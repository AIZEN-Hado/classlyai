const { routerWithIds } = require('../middleware/http');
const { getPool } = require('../data/pool');
const { createAuthMiddleware } = require('../middleware/authMiddleware');
const { createCouponController } = require('../controllers/couponController');

function createCouponRouter({ getDb = getPool } = {}) {
    const router = routerWithIds('id', 'courseId');
    const { protect, instructorOnly } = createAuthMiddleware(getDb);
    const coupons = createCouponController({ getDb });
    router.post('/validate', protect, coupons.validateCoupon);
    router.use(protect, instructorOnly);
    router.post('/', coupons.createCoupon);
    router.get('/course/:courseId', coupons.getCourseCoupons);
    router.put('/:id', coupons.updateCoupon);
    router.delete('/:id', coupons.deleteCoupon);
    return router;
}
module.exports = createCouponRouter();
module.exports.createCouponRouter = createCouponRouter;
