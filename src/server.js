'use strict';

const express = require('express');
const { trace, SpanStatusCode } = require('@opentelemetry/api');
const logger = require('./logger');
const {
  ordersCounter,
  orderFailuresCounter,
  checkoutDurationHistogram,
  inventoryCheckDurationHistogram,
  paymentDurationHistogram,
} = require('./metrics');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const tracer = trace.getTracer('shopping-api');

// In-memory "catalog" so the demo has believable data without a real DB.
const PRODUCTS = [
  { id: 'p1', name: 'Wireless Headphones', price: 59.99, stock: 42 },
  { id: 'p2', name: 'Mechanical Keyboard', price: 89.5, stock: 17 },
  { id: 'p3', name: 'USB-C Hub', price: 24.0, stock: 103 },
  { id: 'p4', name: 'Standing Desk Mat', price: 34.25, stock: 8 },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Simple request logging middleware (correlates with trace via logger.js)
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.info('request completed', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      duration_ms: Date.now() - start,
    });
  });
  next();
});

// --- Health check ---
app.get('/health', (req, res) => {
  res.json({ status: 'ok', uptime_s: process.uptime() });
});

// --- Fast endpoints ---
app.get('/api/products', async (req, res) => {
  await sleep(10 + Math.random() * 20); // trivial "DB" latency
  res.json({ products: PRODUCTS });
});

app.get('/api/products/:id', async (req, res) => {
  await sleep(5 + Math.random() * 15);
  const product = PRODUCTS.find((p) => p.id === req.params.id);
  if (!product) {
    logger.warn('product not found', { productId: req.params.id });
    return res.status(404).json({ error: 'Product not found' });
  }
  res.json({ product });
});

app.post('/api/cart', async (req, res) => {
  const { productId, quantity = 1 } = req.body || {};
  const span = trace.getActiveSpan();
  if (span) {
    span.setAttribute('app.product_id', productId);
    span.setAttribute('app.quantity', quantity);
  }
  await sleep(5 + Math.random() * 10);
  const product = PRODUCTS.find((p) => p.id === productId);
  if (!product) {
    return res.status(400).json({ error: 'Unknown productId' });
  }
  res.status(201).json({ cartItem: { productId, quantity, subtotal: product.price * quantity } });
});

// --- Sub-operations used by the deliberately slow /api/checkout endpoint ---

async function checkInventory(items) {
  return tracer.startActiveSpan('inventory.check', async (span) => {
    const start = Date.now();
    span.setAttribute('app.items_count', items.length);
    try {
      // Normally fast: a cache/index lookup per item.
      await sleep(15 + Math.random() * 35);
      const allInStock = items.every((item) => {
        const product = PRODUCTS.find((p) => p.id === item.productId);
        return product && product.stock >= item.quantity;
      });
      span.setAttribute('app.all_in_stock', allInStock);
      span.setStatus({ code: SpanStatusCode.OK });
      return allInStock;
    } finally {
      const duration = Date.now() - start;
      inventoryCheckDurationHistogram.record(duration);
      span.setAttribute('app.duration_ms', duration);
      span.end();
    }
  });
}

/**
 * This is the "deliberately slow operation" in the project scenario:
 * the external payment provider call. Most of the time it's fast, but it
 * intermittently (or when forced via ?slow=true) takes ~2.5-3.5s, which is
 * exactly the kind of latency the observability stack should surface.
 */
async function processPayment(order, forceSlow) {
  return tracer.startActiveSpan('payment.process', async (span) => {
    const start = Date.now();
    span.setAttribute('app.payment_provider', 'MockPay');
    span.setAttribute('app.order_total', order.total);

    const isSlow = forceSlow || Math.random() < 0.3; // ~30% of organic traffic is slow
    span.setAttribute('app.simulated_slow_path', isSlow);

    try {
      if (isSlow) {
        // Simulate a slow upstream payment gateway / retry-with-backoff.
        span.addEvent('payment_gateway.retry', { attempt: 1 });
        await sleep(2500 + Math.random() * 1000);
        span.addEvent('payment_gateway.confirmed');
      } else {
        await sleep(40 + Math.random() * 60);
      }

      // Rare simulated failure, to exercise error traces/logs too.
      if (Math.random() < 0.05) {
        throw new Error('Payment gateway declined the transaction');
      }

      span.setStatus({ code: SpanStatusCode.OK });
      return { success: true, transactionId: `txn_${Date.now()}` };
    } catch (err) {
      span.recordException(err);
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      throw err;
    } finally {
      const duration = Date.now() - start;
      paymentDurationHistogram.record(duration);
      span.setAttribute('app.duration_ms', duration);
      span.end();
    }
  });
}

// --- The deliberately slow REST endpoint: POST /api/checkout ("Buy Now") ---
app.post('/api/checkout', async (req, res) => {
  const span = trace.getActiveSpan();
  const { items = [{ productId: 'p1', quantity: 1 }], userId = 'anonymous', slow } = req.body || {};
  const forceSlow = slow === true || req.query.slow === 'true';

  const start = Date.now();
  const orderId = `order_${Date.now()}`;

  if (span) {
    span.setAttribute('app.order_id', orderId);
    span.setAttribute('app.user_id', userId);
    span.setAttribute('app.items_count', items.length);
  }

  const total = items.reduce((sum, item) => {
    const product = PRODUCTS.find((p) => p.id === item.productId);
    return sum + (product ? product.price * item.quantity : 0);
  }, 0);

  logger.info('checkout started', { orderId, userId, itemsCount: items.length, total });

  try {
    const inStock = await checkInventory(items);
    if (!inStock) {
      orderFailuresCounter.add(1, { reason: 'out_of_stock' });
      logger.warn('checkout failed: out of stock', { orderId });
      return res.status(409).json({ error: 'One or more items are out of stock' });
    }

    const order = { orderId, userId, items, total };
    const payment = await processPayment(order, forceSlow);

    ordersCounter.add(1, { payment_provider: 'MockPay' });
    const durationMs = Date.now() - start;
    checkoutDurationHistogram.record(durationMs);
    if (span) span.setAttribute('app.duration_ms', durationMs);

    logger.info('checkout completed', { orderId, durationMs, transactionId: payment.transactionId });

    res.status(201).json({
      orderId,
      total,
      transactionId: payment.transactionId,
      durationMs,
    });
  } catch (err) {
    orderFailuresCounter.add(1, { reason: 'payment_failed' });
    const durationMs = Date.now() - start;
    checkoutDurationHistogram.record(durationMs);
    logger.error('checkout failed: payment error', { orderId, error: err.message, durationMs });
    res.status(502).json({ error: 'Payment processing failed', orderId });
  }
});

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.listen(PORT, () => {
  logger.info(`shopping-api listening on port ${PORT}`);
});
