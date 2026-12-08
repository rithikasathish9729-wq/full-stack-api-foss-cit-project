'use strict';

/**
 * Generates normal and deliberately slow requests against the shopping-api,
 * for the demo: "find the slow trace, explain it using metrics and logs".
 *
 * Usage:
 *   node scripts/generate-load.js            # mixed normal + occasional slow checkout
 *   node scripts/generate-load.js --slow-only
 *   BASE_URL=http://localhost:3000 node scripts/generate-load.js --count 50
 */

const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';

const args = process.argv.slice(2);
const slowOnly = args.includes('--slow-only');
const countArg = args.find((a) => a.startsWith('--count'));
const COUNT = countArg ? parseInt(args[args.indexOf(countArg) + 1] || countArg.split('=')[1], 10) : 30;

const PRODUCT_IDS = ['p1', 'p2', 'p3', 'p4'];

const fetchFn = global.fetch || require('node-fetch');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomItem = (arr) => arr[Math.floor(Math.random() * arr.length)];

async function browseProducts() {
  const res = await fetchFn(`${BASE_URL}/api/products`);
  return res.json();
}

async function addToCart() {
  const res = await fetchFn(`${BASE_URL}/api/cart`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ productId: randomItem(PRODUCT_IDS), quantity: 1 + Math.floor(Math.random() * 3) }),
  });
  return res.json();
}

async function checkout(forceSlow) {
  const start = Date.now();
  const res = await fetchFn(`${BASE_URL}/api/checkout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId: `user_${Math.floor(Math.random() * 1000)}`,
      items: [{ productId: randomItem(PRODUCT_IDS), quantity: 1 }],
      slow: forceSlow,
    }),
  });
  const body = await res.json().catch(() => ({}));
  const wallClockMs = Date.now() - start;
  return { status: res.status, body, wallClockMs };
}

async function main() {
  console.log(`Generating ${COUNT} checkout flows against ${BASE_URL} (slowOnly=${slowOnly})`);

  for (let i = 0; i < COUNT; i++) {
    await browseProducts();
    await addToCart();

    // Roughly 1 in 4 requests is forced slow (simulates the "Buy Now takes 3s" scenario),
    // unless --slow-only was passed.
    const forceSlow = slowOnly || i % 4 === 0;
    const result = await checkout(forceSlow);

    console.log(
      `[${i + 1}/${COUNT}] checkout status=${result.status} wallClock=${result.wallClockMs}ms forcedSlow=${forceSlow}`
    );

    await sleep(300 + Math.random() * 400);
  }

  console.log('Done. Open Grafana at http://localhost:3001 and look at Explore / the dashboard.');
}

main().catch((err) => {
  console.error('Load generator failed:', err);
  process.exit(1);
});
