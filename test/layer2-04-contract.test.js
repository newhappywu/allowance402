import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/server.js';
import { MockChain } from '../src/chain.js';
import { createMerchant } from '../src/merchant.js';
import { XLM_ASSET } from '../src/assets.js';
import { Allowance402Client } from '../sdk/src/index.ts';

// Competition guide layer 2, task 04: purchase contract (maxAmount).
// Wallet daily limit 5 XLM, per-purchase authorized maximum 0.6 XLM.
// A quote that rises 0.5 -> 0.7 must not reserve or pay, and must say it
// is 0.1 XLM above the authorized maximum. Owner approval cannot raise
// the cap. Legacy clients (no contract fields) behave as before.

const MCP_SERVER = fileURLToPath(new URL('../mcp/server.js', import.meta.url));
const XLM = { network: 'stellar-testnet', code: 'XLM', issuer: null };

async function makeApp({ policy = {}, priceMinor = 5_000_000, quoteTtlMs } = {}) {
  const chain = await new MockChain().init();
  const merchant = createMerchant({
    chain, recipient: chain.accounts.merchant, priceMinor, asset: XLM_ASSET,
    ...(quoteTtlMs !== undefined ? { quoteTtlMs } : {}),
  });
  await new Promise((r) => merchant.server.listen(0, '127.0.0.1', r));
  const merchantUrl = `http://127.0.0.1:${merchant.server.address().port}`;
  const app = createApp({
    chain, merchantUrl,
    auth: { adminToken: 'test-admin', agentTokens: { default: 'test-agent' } },
    policy: {
      dailyLimitXlm: 5, perTxLimitXlm: 5, approvalThresholdXlm: 1,
      monthlyLimitXlm: 100, ...policy,
    },
  });
  await app.ready;
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, body, token = 'test-agent') => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return {
    chain, merchant, ledger: app.ledger, call, base,
    budget: () => call('GET', '/api/agent/budget'),
    buy: (body) => call('POST', '/api/agent/buy-api', body),
    close: () => { app.server.close(); merchant.server.close(); app.ledger.close(); },
  };
}

const contract06 = (app, extra = {}) => ({
  maxAmountMinor: 6_000_000, // 0.6 XLM
  expectedAsset: XLM,
  expectedMerchant: app.chain.accounts.merchant,
  resource: '/insight',
  ...extra,
});

test('04 quote rises 0.5 -> 0.7 over max 0.6: denied, no reservation, no payment, reason + new quote', async () => {
  const app = await makeApp();
  try {
    const quote = await app.call('POST', '/api/agent/quote', {});
    assert.equal(quote.json.quote.priceMinor, 5_000_000); // client saw 0.5
    app.merchant.state.priceMinor = 7_000_000; // merchant reprices to 0.7

    const r = await app.buy(contract06(app, { idempotencyKey: 'c-over' }));
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.equal(r.json.decision, 'denied');
    assert.equal(r.json.status, 'denied');
    assert.ok(!r.json.hash);
    assert.ok(!r.json.approvalId, 'must not queue for approval');
    assert.match(r.json.reasons.join(' '), /0\.1 XLM above this purchase's authorized maximum of 0\.6 XLM/);
    assert.equal(r.json.contractViolation.code, 'quote_above_max_amount');
    assert.equal(r.json.contractViolation.overByMinor, 1_000_000);
    assert.equal(r.json.quote.priceMinor, 7_000_000, 'new quote returned');
    assert.equal(r.json.purchaseContract.maxAmountMinor, 6_000_000);
    assert.equal(app.chain.payments.size, 0, 'no payment');
    assert.equal(app.ledger.getReservation(r.json.orderId), null, 'no reservation');
    const budget = await app.budget();
    assert.equal(budget.json.reservedToday, 0);
    assert.equal(budget.json.remainingToday, 5, 'daily budget untouched');
    // Contract is bound to the (denied) order record.
    const order = app.ledger.getOrder(r.json.orderId);
    assert.equal(order.purchaseContract.maxAmountMinor, 6_000_000);
    assert.equal(order.purchaseContract.expectedAsset.code, 'XLM');
  } finally { app.close(); }
});

test('04 quote exactly at max 0.6 continues under normal policy (auto-approve)', async () => {
  const app = await makeApp({ priceMinor: 6_000_000 });
  try {
    const r = await app.buy(contract06(app, { idempotencyKey: 'c-exact' }));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.status, 'delivered');
    assert.ok(r.json.hash);
    assert.equal(r.json.amountMinor, 6_000_000);
    assert.equal(app.chain.payments.size, 1);
  } finally { app.close(); }
});

test('04 quote at max 0.6 above approval threshold: approval path, contract bound through delivery', async () => {
  const app = await makeApp({
    priceMinor: 6_000_000, policy: { approvalThresholdXlm: 0.1 },
  });
  try {
    const r = await app.buy(contract06(app, { idempotencyKey: 'c-appr' }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.decision, 'needs_approval');
    assert.equal(app.chain.payments.size, 0, 'no payment before approval');
    const approved = await app.call(
      'POST', `/api/approvals/${r.json.approvalId}/approve`, {}, 'test-admin');
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    const order = await app.call('GET', `/api/orders/${r.json.orderId}`);
    assert.equal(order.json.order.status, 'delivered');
    assert.equal(order.json.order.purchaseContract.maxAmountMinor, 6_000_000);
    assert.equal(app.chain.payments.size, 1);
  } finally { app.close(); }
});

test('04 approval path cannot raise the cap: over-max quote is denied, never queued', async () => {
  const app = await makeApp({
    priceMinor: 7_000_000, policy: { approvalThresholdXlm: 0.1 },
  });
  try {
    const r = await app.buy(contract06(app, { idempotencyKey: 'c-appr-over' }));
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.equal(r.json.decision, 'denied');
    assert.ok(!r.json.approvalId);
    assert.equal(app.ledger.listApprovals().length, 0, 'no approval to approve');
    assert.equal(app.chain.payments.size, 0);
  } finally { app.close(); }
});

test('04 approval re-check: bound order over max is blocked even if owner approves', async () => {
  const app = await makeApp();
  try {
    // Simulate an order that reached the approval queue over its cap
    // (legacy/tampered row): approval must still refuse to pay.
    const order = app.ledger.insertOrder({
      id: 'ord-over-max', idempotencyKey: 'over-max-direct', agentId: 'default',
      kind: 'paid_api', status: 'pending_approval', decision: 'needs_approval',
      amountMinor: 7_000_000, asset: XLM_ASSET,
      recipient: app.chain.accounts.merchant, category: 'api',
      purpose: 'paid API: market insight', memo: 'a402-overmax',
      quote: { resource: '/insight', priceMinor: 7_000_000, asset: XLM_ASSET, recipient: app.chain.accounts.merchant },
      purchaseContract: {
        maxAmountMinor: 6_000_000, expectedAsset: XLM_ASSET,
        merchantId: null, merchantAddress: app.chain.accounts.merchant, resource: '/insight',
      },
      reasons: ['above threshold'], actor: 'agent:default',
      createdAt: new Date().toISOString(),
    });
    app.ledger.insertReservation(order);
    const approval = app.ledger.insertApproval({
      id: 'appr-over-max', orderId: order.id, agentId: 'default',
      reasons: ['above threshold'], createdAt: new Date().toISOString(),
    });
    app.ledger.updateOrder(order.id, { approvalId: approval.id });

    const r = await app.call('POST', `/api/approvals/${approval.id}/approve`, {}, 'test-admin');
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.equal(r.json.status, 'blocked');
    assert.match(r.json.reasons.join(' '), /above this purchase's authorized maximum/);
    assert.equal(app.chain.payments.size, 0, 'owner approval did not pay over the cap');
    assert.equal(app.ledger.getOrder(order.id).status, 'denied');
    assert.equal(app.ledger.getReservation(order.id).status, 'released');
  } finally { app.close(); }
});

test('04 same code, different issuer: denied, no automatic payment', async () => {
  const app = await makeApp();
  try {
    const issuerA = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
    const issuerB = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBWHF';
    app.merchant.state.asset = {
      code: 'USD', issuer: issuerB, decimals: 7, network: 'stellar-testnet',
    };
    const r = await app.buy({
      idempotencyKey: 'c-issuer',
      maxAmountMinor: 6_000_000,
      expectedAsset: { network: 'stellar-testnet', code: 'USD', issuer: issuerA },
      expectedMerchant: app.chain.accounts.merchant,
      resource: '/insight',
    });
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.equal(r.json.contractViolation.code, 'asset_mismatch');
    assert.match(r.json.reasons.join(' '), /different issuer/);
    assert.equal(app.chain.payments.size, 0);
    assert.equal(app.ledger.getReservation(r.json.orderId), null);
  } finally { app.close(); }
});

test('04 expired quote with contract: denied, no automatic payment', async () => {
  const app = await makeApp({ quoteTtlMs: -60_000 });
  try {
    const r = await app.buy(contract06(app, { idempotencyKey: 'c-expired' }));
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.equal(r.json.contractViolation.code, 'quote_expired');
    assert.equal(app.chain.payments.size, 0);
    assert.equal(app.ledger.getReservation(r.json.orderId), null);
  } finally { app.close(); }
});

test('04 merchant/resource mismatch: denied before reservation', async () => {
  const app = await makeApp();
  try {
    const wrongMerchant = await app.buy(contract06(app, {
      idempotencyKey: 'c-merch', expectedMerchant: app.chain.accounts.owner,
    }));
    assert.equal(wrongMerchant.status, 403);
    assert.equal(wrongMerchant.json.contractViolation.code, 'merchant_mismatch');
    const wrongResource = await app.buy(contract06(app, {
      idempotencyKey: 'c-res', resource: '/other-data',
    }));
    assert.equal(wrongResource.status, 403);
    assert.equal(wrongResource.json.contractViolation.code, 'resource_mismatch');
    assert.equal(app.chain.payments.size, 0);
  } finally { app.close(); }
});

test('04 legacy client without contract fields: behaviour unchanged', async () => {
  const app = await makeApp({ priceMinor: 7_000_000 });
  try {
    // Same 0.7 quote that a 0.6 contract denies: no contract -> wallet
    // policy only (daily 5, threshold 1) -> auto-approved and delivered.
    const r = await app.buy({ idempotencyKey: 'c-legacy' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.status, 'delivered');
    assert.equal(r.json.purchaseContract, null);
    assert.equal(app.chain.payments.size, 1);
  } finally { app.close(); }
});

test('04 malformed maxAmountMinor is a 400, not a silent ignore', async () => {
  const app = await makeApp();
  try {
    for (const bad of [0, -1, 0.6, '6000000']) {
      const r = await app.buy({ idempotencyKey: `c-bad-${bad}`, maxAmountMinor: bad });
      assert.equal(r.status, 400, `${bad}: ${JSON.stringify(r.json)}`);
    }
    assert.equal(app.chain.payments.size, 0);
  } finally { app.close(); }
});

test('04 retry_delivery reuses original contract/quote after price rise + delivery outage', async () => {
  const app = await makeApp();
  try {
    app.merchant.state.failDeliveries = 1; // paid, but delivery interrupted
    const r = await app.buy(contract06(app, { idempotencyKey: 'c-retry' }));
    assert.equal(r.status, 502, JSON.stringify(r.json));
    assert.equal(r.json.status, 'paid_pending_delivery');
    assert.ok(r.json.hash);
    app.merchant.state.priceMinor = 9_000_000; // price rises after payment
    const delivered = await app.call('POST', `/api/orders/${r.json.orderId}/deliver`, {});
    assert.equal(delivered.status, 200, JSON.stringify(delivered.json));
    assert.equal(delivered.json.status, 'delivered');
    assert.equal(delivered.json.hash, r.json.hash, 'exactly one transaction hash');
    assert.equal(delivered.json.amountMinor, 5_000_000, 'original price, not the new quote');
    assert.equal(delivered.json.purchaseContract.maxAmountMinor, 6_000_000);
    assert.equal(app.chain.payments.size, 1);
  } finally { app.close(); }
});

test('04 idempotency key reused with a different contract is a 409', async () => {
  const app = await makeApp();
  try {
    const first = await app.buy(contract06(app, { idempotencyKey: 'c-idem' }));
    assert.equal(first.json.status, 'delivered');
    const second = await app.buy(contract06(app, {
      idempotencyKey: 'c-idem', maxAmountMinor: 9_000_000,
    }));
    assert.equal(second.status, 409, JSON.stringify(second.json));
    assert.equal(app.chain.payments.size, 1);
  } finally { app.close(); }
});

test('04 TS SDK buyApi passes the contract and surfaces the violation', async () => {
  const app = await makeApp({ priceMinor: 7_000_000 });
  try {
    const client = new Allowance402Client({ baseUrl: app.base, agentToken: 'test-agent' });
    const denied = await client.buyApi({
      maxAmountMinor: 6_000_000, expectedAsset: XLM,
      expectedMerchant: app.chain.accounts.merchant, resource: '/insight',
    });
    assert.equal(denied.decision, 'denied');
    assert.equal(denied.contractViolation.code, 'quote_above_max_amount');
    assert.equal(denied.contractViolation.overByMinor, 1_000_000);
    assert.equal(denied.quote.priceMinor, 7_000_000);
    app.merchant.state.priceMinor = 5_000_000;
    const ok = await client.buyApi({ maxAmountMinor: 6_000_000, resource: '/insight' });
    assert.equal(ok.decision, 'approved');
    assert.equal(ok.purchaseContract.maxAmountMinor, 6_000_000);
  } finally { app.close(); }
});

test('04 MCP buy_api passes the contract (denied over max, delivered within)', async () => {
  const app = await makeApp({ priceMinor: 7_000_000 });
  const mcp = spawn(process.execPath, [MCP_SERVER], {
    env: { ...process.env, ALLOWANCE402_URL: app.base, AGENT_TOKEN: 'test-agent' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiters = new Map(); let buf = ''; let nextId = 1;
  mcp.stdout.setEncoding('utf8');
  mcp.stdout.on('data', (chunk) => {
    buf += chunk; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (waiters.has(msg.id)) { waiters.get(msg.id)(msg); waiters.delete(msg.id); }
    }
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const t = setTimeout(() => reject(new Error(`MCP timeout ${method}`)), 15000);
    waiters.set(id, (m) => { clearTimeout(t); resolve(m); });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const tool = async (name, args = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    return JSON.parse(r.result.content[0].text);
  };
  try {
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    const list = await rpc('tools/list');
    const buyTool = list.result.tools.find((t) => t.name === 'buy_api');
    assert.ok(buyTool.inputSchema.properties.maxAmountMinor, 'schema exposes maxAmountMinor');
    assert.ok(buyTool.inputSchema.properties.expectedAsset);

    const denied = await tool('buy_api', {
      maxAmountMinor: 6_000_000, expectedAsset: XLM,
      expectedMerchant: app.chain.accounts.merchant, resource: '/insight',
      idempotencyKey: 'mcp-c-over',
    });
    assert.equal(denied.decision, 'denied');
    assert.match(denied.reasons.join(' '), /0\.1 XLM above/);
    assert.equal(app.chain.payments.size, 0);

    app.merchant.state.priceMinor = 5_000_000;
    const ok = await tool('buy_api', {
      maxAmountMinor: 6_000_000, expectedAsset: XLM, resource: '/insight',
      idempotencyKey: 'mcp-c-ok',
    });
    assert.equal(ok.status, 'delivered');
    assert.equal(app.chain.payments.size, 1);
  } finally {
    mcp.stdin.end(); mcp.kill(); app.close();
  }
});

test('05 MCP buy_api delivery interruption returns paid_pending_delivery; retry_delivery recovers, one hash', async () => {
  const app = await makeApp();
  app.merchant.state.failDeliveries = 1;
  const mcp = spawn(process.execPath, [MCP_SERVER], {
    env: { ...process.env, ALLOWANCE402_URL: app.base, AGENT_TOKEN: 'test-agent' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiters = new Map(); let buf = ''; let nextId = 1;
  mcp.stdout.setEncoding('utf8');
  mcp.stdout.on('data', (chunk) => {
    buf += chunk; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (waiters.has(msg.id)) { waiters.get(msg.id)(msg); waiters.delete(msg.id); }
    }
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const t = setTimeout(() => reject(new Error(`MCP timeout ${method}`)), 15000);
    waiters.set(id, (m) => { clearTimeout(t); resolve(m); });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const tool = async (name, args = {}) => {
    const r = await rpc('tools/call', { name, arguments: args });
    assert.ok(!r.result.isError, `${name} should be a business result, got ${r.result.content[0].text}`);
    return JSON.parse(r.result.content[0].text);
  };
  try {
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    const interrupted = await tool('buy_api', {
      maxAmountMinor: 6_000_000, expectedAsset: XLM, resource: '/insight',
      idempotencyKey: 'mcp-delivery-interrupted',
    });
    assert.equal(interrupted.status, 'paid_pending_delivery');
    assert.ok(interrupted.orderId && interrupted.hash);
    const recovered = await tool('retry_delivery', { orderId: interrupted.orderId });
    assert.equal(recovered.status, 'delivered');
    assert.equal(recovered.hash, interrupted.hash, 'exactly one transaction hash');
    assert.equal(app.chain.payments.size, 1);
  } finally {
    mcp.stdin.end(); mcp.kill(); app.close();
  }
});
