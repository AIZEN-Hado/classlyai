const asyncHandler = require('express-async-handler');
const { randomUUID } = require('node:crypto');
const { getStripe } = require('../config/stripe');
const { getPool } = require('../data/pool');
const { transaction } = require('../data/transaction');
const { loadAccess } = require('../data/access');
const { fail, uuid, audit } = require('../middleware/http');
const { codeOf } = require('./couponController');
const purchases = require('../data/purchases');
const coupons = require('../data/coupons');
const policy = require('../auth/policy');
const { generateInvoicePDF } = require('../services/invoiceService');

const paidEvents = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);
const failedEvents = new Set(['checkout.session.expired', 'checkout.session.async_payment_failed']);

function paymentMatches(purchase, session) {
    return session.payment_status === 'paid' && session.currency === purchase.currency.toLowerCase() &&
        session.amount_total === Math.round(purchase.amount * 100) && typeof session.payment_intent === 'string';
}

function createPurchaseController({ getDb = getPool, stripe = getStripe, webhookSecret = () => process.env.STRIPE_WEBHOOK_SECRET } = {}) {
    const clientUrl = () => (process.env.CLIENT_URL || 'http://localhost:5173').replace(/\/$/, '');
    const success = id => `${clientUrl()}/checkout/success?session_id=${encodeURIComponent(id)}`;

    async function confirmed(db, purchase, session) {
        if (purchase?.status !== 'pending') return;
        if (!paymentMatches(purchase, session)) throw new Error('Stripe payment does not match the order');
        await purchases.complete(db, purchase, session.payment_intent);
    }

    const createCheckoutSession = asyncHandler(async (req, res) => {
        const body = req.body ?? {};
        const courseId = uuid(res, body.courseId, 'course');
        const code = body.couponCode == null || body.couponCode === '' ? null : codeOf(res, body.couponCode);
        const userId = req.user.id;
        const checkout = await transaction(getDb(), async db => {
            await purchases.checkoutLock(db, userId, courseId);
            const access = await loadAccess(db, req.user, courseId);
            if (!access || !policy.listedCourse(access.course)) fail(res, 404, 'Course not found');
            if (!policy.can.buyCourse(access)) fail(res, 403, 'You cannot purchase your own course');
            const course = access.course;

            const existing = await purchases.byUser(db, course.id, userId, true);
            if (existing?.status === 'completed' || existing?.status === 'refunded') fail(res, 409, 'This course already has a purchase');
            if (existing?.status === 'pending') {
                const provider = stripe();
                if (!provider) fail(res, 503, 'Checkout is unavailable');
                const session = await provider.checkout.sessions.retrieve(existing.stripeSessionId);
                if (session.payment_status === 'paid') {
                    await confirmed(db, existing, session);
                    return { sessionId: session.id, url: success(session.id) };
                }
                if (session.status === 'open' && session.url) return { sessionId: session.id, url: session.url };
                if (session.status !== 'expired') fail(res, 409, 'Payment is still processing');
                await purchases.expire(db, existing._id);
            }

            let couponId = null;
            let finalPrice = course.price;
            let discountAmount = 0;
            if (code) {
                const lock = await coupons.byCode(db, course.id, code, true);
                const coupon = lock && await coupons.byCode(db, course.id, code);
                const quote = coupons.quote(coupon, course.price);
                if (!quote) fail(res, 400, 'Coupon is invalid, expired, or fully used');
                ({ finalPrice, discountAmount } = quote);
                couponId = coupon._id;
            }

            const order = { userId, courseId: course.id, instructorId: course.ownerId, currency: course.currency,
                amount: finalPrice, originalPrice: course.price, discountAmount, couponId };
            if (finalPrice === 0) {
                const sessionId = `free_${randomUUID()}`;
                const purchase = await purchases.pending(db, { ...order, sessionId });
                if (!purchase) fail(res, 409, 'Purchase already exists');
                await purchases.complete(db, purchase, '');
                return { sessionId, url: success(sessionId) };
            }

            const provider = stripe();
            if (!provider) fail(res, 503, 'Checkout is unavailable');
            const session = await provider.checkout.sessions.create({
                mode: 'payment', payment_method_types: ['card'], customer_email: req.user.email,
                line_items: [{ price_data: { currency: course.currency.toLowerCase(),
                    product_data: { name: course.title, description: course.title },
                    unit_amount: Math.round(finalPrice * 100) }, quantity: 1 }],
                success_url: `${clientUrl()}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
                cancel_url: `${clientUrl()}/marketplace/course/${course.id}`
            });
            const purchase = await purchases.pending(db, { ...order, sessionId: session.id });
            if (!purchase) fail(res, 409, 'Purchase already exists');
            return { sessionId: session.id, url: session.url };
        });
        audit(res, 'Checkout Started', courseId);
        res.json(checkout);
    });

    const handleStripeWebhook = asyncHandler(async (req, res) => {
        const provider = stripe();
        const secret = webhookSecret();
        if (!provider || !secret) fail(res, 503, 'Payments are unavailable');
        let event;
        try {
            event = provider.webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret);
        } catch {
            fail(res, 400, 'Invalid Stripe signature');
        }
        if (paidEvents.has(event.type) || failedEvents.has(event.type)) {
            await transaction(getDb(), async db => {
                if (!await purchases.recordEvent(db, event.id, event.type)) return;
                const session = event.data.object;
                const purchase = await purchases.bySession(db, session.id, null, true);
                if (!purchase) return;
                if (failedEvents.has(event.type)) await purchases.expire(db, purchase._id);
                else if (session.payment_status === 'paid') await confirmed(db, purchase, session);
            });
        }
        res.json({ received: true });
    });

    const getMyPurchases = asyncHandler(async (req, res) => res.json(await purchases.mine(getDb(), req.user.id)));
    const verifyPurchase = asyncHandler(async (req, res) => {
        const db = getDb();
        const access = await loadAccess(db, req.user, req.params.courseId);
        if (!access) fail(res, 404, 'Course not found');
        if (access.isOwner) return res.json({ hasPurchased: true, isOwner: true });
        if (policy.isAdmin(req.user)) return res.json({ hasPurchased: true, isAdmin: true });
        const purchase = await purchases.byUser(db, access.course.id, req.user.id);
        if (!purchase && !policy.canReadCourse(access, access.course)) fail(res, 404, 'Course not found');
        res.json({ hasPurchased: purchase?.status === 'completed', purchaseDate: purchase?.status === 'completed' ? purchase.purchasedAt : undefined });
    });
    const getSessionStatus = asyncHandler(async (req, res) => {
        const db = getDb();
        const id = req.params.sessionId;
        if (!/^(?:cs_|free_)[a-zA-Z0-9_-]{1,200}$/.test(id)) fail(res, 404, 'Session not found');
        let purchase = await purchases.bySession(db, id, req.user.id);
        if (!purchase) fail(res, 404, 'Session not found');
        const provider = purchase.status === 'pending' && stripe();
        if (provider) {
            try {
                const session = await provider.checkout.sessions.retrieve(id);
                if (session.payment_status === 'paid') {
                    await transaction(db, async client => confirmed(client, await purchases.bySession(client, id, req.user.id, true), session));
                    purchase = await purchases.bySession(db, id, req.user.id);
                }
            } catch (error) {
                console.error('Checkout reconciliation failed.', error.code ?? error.name);
            }
        }
        res.json({ status: purchase.status, course: purchase.course });
    });

    const invoice = pdf => asyncHandler(async (req, res) => {
        const key = req.params.invoiceNumber;
        const purchase = /^INV-\d{4}-\d{5,}$/.test(key) && await purchases.invoice(getDb(), key);
        if (!purchase || !policy.can.readInvoice(req.user, purchase)) fail(res, 404, 'Invoice not found');
        res.set('Cache-Control', 'private, no-store');
        if (pdf) return generateInvoicePDF(purchase, res);
        const { invoiceNumber, invoiceStatus, purchasedAt, user: student, course, instructor, amount, originalPrice,
            discountAmount, currency, stripePaymentIntentId: paymentId } = purchase;
        res.json({ invoiceNumber, invoiceStatus, date: purchasedAt, student, course, instructor, amount,
            originalPrice, discountAmount, currency, paymentId });
    });

    return { createCheckoutSession, handleStripeWebhook, getMyPurchases, verifyPurchase, getSessionStatus,
        getInvoiceData: invoice(false), downloadInvoicePDF: invoice(true) };
}

module.exports = { createPurchaseController };
