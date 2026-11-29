const Stripe = require('stripe');

let client;
function getStripe() {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) return null;
    client ??= new Stripe(key, { timeout: 10_000, maxNetworkRetries: 1 });
    return client;
}

module.exports = { getStripe };
