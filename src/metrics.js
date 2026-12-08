'use strict';

/**
 * Custom application metrics (beyond the auto http.server.duration metrics
 * that the auto-instrumentation already emits).
 */

const { metrics } = require('@opentelemetry/api');

const meter = metrics.getMeter('shopping-api', '1.0.0');

const ordersCounter = meter.createCounter('orders.processed', {
  description: 'Number of orders successfully processed',
});

const orderFailuresCounter = meter.createCounter('orders.failed', {
  description: 'Number of orders that failed to process',
});

const checkoutDurationHistogram = meter.createHistogram('checkout.duration', {
  description: 'Duration of the checkout operation',
  unit: 'ms',
});

const inventoryCheckDurationHistogram = meter.createHistogram('inventory_check.duration', {
  description: 'Duration of the inventory check sub-operation',
  unit: 'ms',
});

const paymentDurationHistogram = meter.createHistogram('payment_processing.duration', {
  description: 'Duration of the payment processing sub-operation',
  unit: 'ms',
});

module.exports = {
  ordersCounter,
  orderFailuresCounter,
  checkoutDurationHistogram,
  inventoryCheckDurationHistogram,
  paymentDurationHistogram,
};
