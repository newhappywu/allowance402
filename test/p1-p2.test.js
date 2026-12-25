// Checklist P1/P2 acceptance tests (08-11): stablecoin identity/precision,
// SDK against the real server, monthly + per-task budgets across day/month
// boundaries, and cost reports / CSV that reconcile with the ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MockChain } from '../src/chain.js';
import { usdAsset } from '../src/assets.js';
import { Allowance402Client } from '../sdk/src/index.ts';

const ADMIN = 'test-admin';
const AGENT = 'test-agent';
const ISSUER = 'GUSD-ISSUER-MOCK';
const OTHER_ISSUER = 'GUSD-OTHER-ISSUER-MOCK';

async function startApp(options = {}) {
  const chain = options.chain ?? (await new MockChain().init());
  chain.usdIssuer = ISSUER;
  // Fund default agent with testnet USD and register USD merchant binding.
  await chain.issueAsset(null, {
    amountMinor: 1000 * 1e7, asset: usdAsset(ISSUER), destination: chain.accounts.agent,
  });
  const app = createApp({
    chain,
    dataFile: null,
    auth: { adminToken: ADMIN, agentTokens: { default: AGENT } },
    now: options.now,
    policy: options.policy,
  });
  await app.ready;
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, body, token = ADMIN) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  await call('POST', '/api/merchants', {
    name: 'Demo merchant (USD)', address: chain.accounts.merchant,
    category: 'api', service: 'usd-insight', asset: usdAsset(ISSUER),
  });
  return { ...app, chain, base, call, close: () => app.server.close() };
}

test('10 stablecoin: issuer-bound payment settles, budgets tracked per asset', async () => {
  const app = await startApp();
  try {
    const r = await app.call('POST', '/api/agent/pay', {
      amount: '2.5', asset: usdAsset(ISSUER), category: 'api',
      purpose: 'usd purchase', idempotencyKey: 'usd-1',
    }, AGENT);
    assert.equal(r.status, 200);
    assert.equal(r.json.asset.issuer, ISSUER);
    assert.equal(r.json.amountMinor, 25_000_000);
    // XLM budget untouched by USD spend.
    const budget = await app.call('GET', '/api/agent/budget', null, AGENT);
    assert.equal(budget.json.spentToday, 0);
    // Report separates assets and shows network fees.
    const report = await app.call('GET', '/api/reports/costs?groupBy=agent');
    const usd = report.json.groups.find((g) => g.asset === `USD:${ISSUER}`);
    assert.equal(usd.settled, '2.5');
    assert.equal(usd.feesMinor, 100);
  } finally {
    app.close();
  }
});

test('10 stablecoin: same code, different issuer is never mixed or auto-paid', async () => {
  const app = await startApp();
  try {
    // Fund the agent with the impostor asset too — identity still differs.
    await app.chain.issueAsset(null, {
      amountMinor: 100 * 1e7, asset: usdAsset(OTHER_ISSUER),
      destination: app.chain.accounts.agent,
    });
    const r = await app.call('POST', '/api/agent/pay', {
      amount: '2', asset: usdAsset(OTHER_ISSUER), category: 'api',
      idempotencyKey: 'usd-impostor',
    }, AGENT);
    assert.equal(r.status, 202); // merchant directory binds the real issuer
    assert.match(r.json.reasons.join(' '), /asset|trusted merchant/);
    assert.equal(app.chain.payments.size, 0);

    // Settlement verification also rejects the wrong issuer outright.
    const paid = await app.chain.pay({
      amountMinor: 5_000_000, asset: usdAsset(OTHER_ISSUER),
      destination: app.chain.accounts.merchant, memo: 'a402-test',
    });
    const check = await app.chain.verifyPayment({
      hash: paid.hash, amountMinor: 5_000_000, asset: usdAsset(ISSUER),
      destination: app.chain.accounts.merchant, memo: 'a402-test',
    });
    assert.equal(check.ok, false);
    assert.match(check.reasons.join(' '), /asset mismatch|no USD/);
  } finally {
    app.close();
  }
});

test('10 stablecoin: over-precision amounts are rejected, not rounded', async () => {
  const app = await startApp();
  try {
    for (const amount of ['1.00000001', '0.12345678', '1e-8']) {
      const r = await app.call('POST', '/api/agent/pay', {
        amount, asset: usdAsset(ISSUER), category: 'api',
        idempotencyKey: `prec-${amount}`,
      }, AGENT);
      assert.equal(r.status, 400, `${amount} should be rejected`);
    }
    assert.equal(app.chain.payments.size, 0);
  } finally {
    app.close();
  }
});

test('09 SDK against real server: small purchase, approval flow, delivery query', async () => {
  const app = await startApp({
    policy: { approvalThresholdXlm: 0.1, perTxLimitXlm: 25, dailyLimitXlm: 50, monthlyLimitXlm: 500 },
  });
  try {
    const sdk = new Allowance402Client({ baseUrl: app.base, agentToken: AGENT });
    const budget = await sdk.getBudget();
    assert.equal(budget.agentId, 'default');
    const quote = await sdk.getQuote();
    assert.ok(quote.memo && quote.priceMinor > 0);

    // Over the 0.1 threshold: returns a pending approval ID, no delivery yet.
    const pending = await sdk.buyApi({ idempotencyKey: 'sdk-buy-1' });
    assert.equal(pending.decision, 'needs_approval');
    assert.ok(pending.approvalId);

    await app.call('POST', `/api/approvals/${pending.approvalId}/approve`, {});
    const order = await sdk.waitForOrder(pending.orderId, { intervalMs: 50, timeoutMs: 5000 });
    assert.equal(order.status, 'delivered');
    assert.ok(order.delivery.insight);
  } finally {
    app.close();
  }
});

test('11 monthly + task budgets: caps enforced, cross-day/month rollover', async () => {
  let clock = new Date('2026-12-31T12:00:00Z');
  const app = await startApp({
    now: () => clock,
    policy: {
      dailyLimitXlm: 10, perTxLimitXlm: 10, approvalThresholdXlm: 10,
      monthlyLimitXlm: 15, taskLimitXlm: 6,
    },
  });
  try {
    const pay = (amountXlm, taskId, key) => app.call('POST', '/api/agent/pay',
      { amountXlm, category: 'api', taskId, idempotencyKey: key }, AGENT);
    assert.equal((await pay(6, 'task-a', 'm1')).status, 200);
    // Per-task cap: another 1 on task-a would exceed 6.
    const taskDenied = await pay(1, 'task-a', 'm2');
    assert.equal(taskDenied.status, 403);
    assert.match(taskDenied.json.reasons.join(' '), /per-task limit/);
    assert.equal((await pay(4, 'task-b', 'm3')).status, 200); // daily now 10/10
    assert.equal((await pay(1, 'task-b', 'm4')).status, 403); // daily cap

    clock = new Date('2027-01-01T12:00:00Z'); // next day AND next month
    assert.equal((await pay(5, 'task-c', 'm5')).status, 200); // daily+monthly rolled (task caps are lifetime)
    const budget = await app.call('GET', '/api/agent/budget', null, AGENT);
    assert.equal(budget.json.spentToday, 5);
    assert.equal(budget.json.spentThisMonth, 5);
  } finally {
    app.close();
  }
});

test('11 monthly cap binds within the month even across days', async () => {
  let clock = new Date('2026-12-01T12:00:00Z');
  const app = await startApp({
    now: () => clock,
    policy: {
      dailyLimitXlm: 10, perTxLimitXlm: 10, approvalThresholdXlm: 10,
      monthlyLimitXlm: 12, taskLimitXlm: null,
    },
  });
  try {
    const pay = (amountXlm, key) => app.call('POST', '/api/agent/pay',
      { amountXlm, category: 'api', idempotencyKey: key }, AGENT);
    assert.equal((await pay(10, 'mm1')).status, 200);
    clock = new Date('2026-12-02T12:00:00Z');
    const denied = await pay(3, 'mm2'); // 10 + 3 > monthly 12
    assert.equal(denied.status, 403);
    assert.match(denied.json.reasons.join(' '), /monthly limit/);
    assert.equal((await pay(2, 'mm3')).status, 200);
  } finally {
    app.close();
  }
});

test('11 reports + CSV reconcile with ledger; cancelled orders excluded', async () => {
  const app = await startApp({
    policy: { approvalThresholdXlm: 5, perTxLimitXlm: 25, dailyLimitXlm: 50, monthlyLimitXlm: 500 },
  });
  try {
    await app.call('POST', '/api/agent/pay',
      { amountXlm: 2, category: 'api', taskId: 'task-x', idempotencyKey: 'r1' }, AGENT);
    const queued = await app.call('POST', '/api/agent/pay',
      { amountXlm: 10, category: 'compute', taskId: 'task-x', idempotencyKey: 'r2' }, AGENT);
    const rejected = await app.call('POST', '/api/agent/pay',
      { amountXlm: 8, category: 'compute', taskId: 'task-y', idempotencyKey: 'r3' }, AGENT);
    await app.call('POST', `/api/approvals/${rejected.json.approvalId}/reject`, {});

    const byTask = await app.call('GET', '/api/reports/costs?groupBy=task');
    const taskX = byTask.json.groups.find((g) => g.group === 'task-x');
    assert.equal(taskX.settledMinor, 20_000_000); // 2 XLM settled
    assert.equal(taskX.reservedMinor, 100_000_000); // 10 XLM reserved, not double-counted
    const taskY = byTask.json.groups.find((g) => g.group === 'task-y');
    assert.equal(taskY.settledMinor + taskY.reservedMinor, 0); // rejected excluded
    assert.equal(byTask.json.reconcile.ok, true);

    // Ledger CSV: one row per order, amounts match the report totals.
    const csvRes = await fetch(`${app.base}/api/ledger.csv`, {
      headers: { Authorization: `Bearer ${ADMIN}` },
    });
    const lines = (await csvRes.text()).trim().split('\r\n');
    assert.equal(lines.length, 1 + 3);
    const settledRows = lines.slice(1).filter((l) => l.includes(',settled,'));
    assert.equal(settledRows.length, 1);
    assert.match(settledRows[0], /,20000000,2,XLM,/);
    assert.ok(queued.json.orderId);
  } finally {
    app.close();
  }
});
