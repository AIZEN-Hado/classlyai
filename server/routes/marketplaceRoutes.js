const { routerWithIds } = require('../middleware/http');
const { createMarketplaceController } = require('../controllers/marketplaceController');

function createMarketplaceRouter(options = {}) {
    const router = routerWithIds('id');
    const market = createMarketplaceController(options);
    router.get('/', market.getMarketplaceCourses);
    router.get('/search', market.searchMarketplace);
    router.get('/categories', market.getCategories);
    router.get('/:id', market.getMarketplaceCourse);
    return router;
}

module.exports = createMarketplaceRouter();
module.exports.createMarketplaceRouter = createMarketplaceRouter;
