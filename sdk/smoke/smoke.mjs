/**
 * Runtime smoke test for the *installed* allowance402-sdk package.
 *
 * Run it from a directory where the packed tarball was installed
 * (`npm install allowance402-sdk-0.3.0.tgz`), not from the repo:
 *
 *   cp sdk/smoke/smoke.mjs /tmp/sdk-smoke/ && cd /tmp/sdk-smoke
 *   npm init -y && npm pkg set type=module
 *   npm install /path/to/allowance402-sdk-0.3.0.tgz
 *   node smoke.mjs
 *
 * It talks to a local mock Allowance402 server (same contract as
 * test/sdk-mcp.test.js): budget, quote, buy-api, order lookup, delivery
 * retry, needs_approval / denied business results, and a 401 error.
 * No real funds, no network beyond 127.0.0.1, testnet semantics only.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Allowance402Client, Allowance402Error } from 'allowance402-sdk';

const TOKEN = 'smoke-agent-token';
let lastBuyBody = null;

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      return json(res, 401, { error: 'unauthorized' });
    }
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const url = req.url;

    if (req.method === 'GET' && url === '/api/agent/budget') {
      return json(res, 200, {
        agentId: 'agent-1', name: 'smoke-agent', frozen: false,
        walletMode: 'custodial', asset: 'XLM', dailyLimit: 10,
        spentToday: 1.5, reservedToday: 0.5, remainingToday: 8,
        monthlyLimit: 100, spentThisMonth: 20, remainingThisMonth: 80,
        approvalThreshold: 1, perTxLimit: 5,
        balances: [{ asset: 'XLM', amount: 42 }],
      });
    }
    if (req.method === 'POST' && url === '/api/agent/quote') {
      return json(res, 200, {
        quote: {
          merchantId: body.merchantId ?? 'merchant-1',
          resource: body.resource ?? '/paid/data',
          priceMinor: 500000, amount: 0.05,
          asset: { code: 'XLM', issuer: null, decimals: 7, network: 'testnet' },
          recipient: 'GRECIPIENT', memo: 'quote-1',
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        },
      });
    }
    if (req.method === 'POST' && url === '/api/agent/buy-api') {
      lastBuyBody = body;
      return json(res, 200, {
        decision: 'approved', status: 'delivered', orderId: 'order-delivered',
        payment: { hash: 'def456' }, apiResponse: { data: { answer: 42 } },
      });
    }
    if (req.method === 'POST' && url === '/api/agent/pay') {
      if (body.category === 'blocked') {
        return json(res, 403, {
          decision: 'denied', orderId: 'order-denied',
          reasons: ['category not allowed'],
        });
      }
      if ((body.amount ?? 0) >= 1) {
        return json(res, 202, {
          decision: 'needs_approval', orderId: 'order-pending',
          approvalId: 'approval-1',
          reasons: ['amount above approval threshold'],
        });
      }
      return json(res, 200, {
        decision: 'approved', status: 'settled', orderId: 'order-settled',
        hash: 'abc123',
      });
    }
    if (req.method === 'POST' && url === '/api/orders/order-delivered/deliver') {
      return json(res, 200, {
        decision: 'approved', status: 'delivered', orderId: 'order-delivered',
        delivery: { answer: 42 }, apiResponse: { data: { answer: 42 } },
        payment: { hash: 'def456' },
      });
    }
    const orderMatch = url.match(/^\/api\/orders\/(.+)$/);
    if (req.method === 'GET' && orderMatch) {
      const id = decodeURIComponent(orderMatch[1]);
      return json(res, 200, {
        order: {
          id, status: 'delivered', amountMinor: 500000, asset: 'XLM',
          recipient: 'GRECIPIENT', category: 'api', purpose: 'smoke',
          hash: 'def456', delivery: { answer: 42 }, reasons: [],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      });
    }
    return json(res, 404, { error: 'not found' });
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

try {
  const client = new Allowance402Client({ baseUrl, agentToken: TOKEN });

  const budget = await client.getBudget();
  assert.equal(budget.agentId, 'agent-1');
  assert.equal(budget.remainingToday, 8);
  console.log('smoke: getBudget ok (remainingToday=8 XLM)');

  const quote = await client.getQuote();
  assert.equal(quote.amount, 0.05);
  assert.equal(quote.priceMinor, 500000);
  assert.equal(quote.asset.code, 'XLM');
  console.log('smoke: getQuote ok (0.05 XLM / 500000 stroops)');

  const bought = await client.buyApi({ taskId: 'smoke-task' });
  assert.equal(bought.decision, 'approved');
  assert.deepEqual(bought.apiResponse.data, { answer: 42 });
  assert.ok(lastBuyBody.idempotencyKey, 'buyApi auto-generates idempotencyKey');
  console.log('smoke: buyApi ok (approved, data delivered, idempotencyKey set)');

  const order = await client.getOrderResult(bought.orderId);
  assert.equal(order.status, 'delivered');
  assert.equal(order.amountMinor, 500000);
  console.log('smoke: getOrderResult ok (delivered)');

  const redelivered = await client.retryDelivery(bought.orderId);
  assert.equal(redelivered.status, 'delivered');
  assert.deepEqual(redelivered.delivery, { answer: 42 });
  console.log('smoke: retryDelivery ok (delivered, no second payment)');

  const pending = await client.requestPayment({
    amount: 2, recipient: 'GRECIPIENT', category: 'api', purpose: 'big purchase',
  });
  assert.equal(pending.decision, 'needs_approval');
  assert.equal(pending.approvalId, 'approval-1');

  const denied = await client.requestPayment({
    amount: 0.1, category: 'blocked', purpose: 'nope',
    idempotencyKey: 'smoke-fixed-key',
  });
  assert.equal(denied.decision, 'denied');
  console.log('smoke: needs_approval / denied returned as business results');

  const bad = new Allowance402Client({ baseUrl, agentToken: 'wrong' });
  await assert.rejects(
    () => bad.getBudget(),
    (err) => err instanceof Allowance402Error && err.status === 401,
  );
  console.log('smoke: 401 throws Allowance402Error');

  console.log('SMOKE PASS allowance402-sdk');
} finally {
  server.close();
}
