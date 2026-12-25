// Checklist P0 acceptance tests (01-07): auth separation, recoverable
// SQLite ledger, reservations + idempotency, unknown-outcome recovery,
// approval-to-delivery, per-agent wallets, trusted merchant directory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { MockChain } from '../src/chain.js';
import { createMerchant } from '../src/merchant.js';
import { XLM_ASSET } from '../src/assets.js';

const ADMIN = 'test-admin';
const AGENT = 'test-agent';

async function startApp(options = {}) {
  const chain = options.chain ?? (await new MockChain().init());
  const app = createApp({
    chain,
    dataFile: options.dataFile ?? null,
    auth: { adminToken: ADMIN, agentTokens: { default: AGENT } },
    now: options.now,
    merchantUrl: options.merchantUrl ?? null,
    fetchImpl: options.fetchImpl,
    policy: options.policy,
  });
  await app.ready;
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, body, token = ADMIN, headers = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { ...app, chain, base, call, close: () => app.server.close() };
}

test('01 auth: no credential 401, agent token on admin ops 403, admin audited', async () => {
  const app = await startApp();
  try {
    assert.equal((await app.call('GET', '/api/state', null, null)).status, 401);
    assert.equal((await app.call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api' }, null)).status, 401);
    assert.equal((await app.call('GET', '/api/state', null, 'wrong-token')).status, 401);

    // Agent credential: can spend + read own budget…
    const budget = await app.call('GET', '/api/agent/budget', null, AGENT);
    assert.equal(budget.status, 200);
    assert.equal(budget.json.agentId, 'default');
    const pay = await app.call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api' }, AGENT);
    assert.equal(pay.status, 200);

    // …but every admin operation is 403, not silently allowed.
    for (const [method, path, body] of [
      ['GET', '/api/state', null],
      ['POST', '/api/policy', { dailyLimitXlm: 999 }],
      ['POST', '/api/agents/default/freeze', { frozen: true }],
      ['POST', '/api/agents/default/unfreeze', {}],
      ['POST', '/api/agents/default/refill', {}],
      ['POST', '/api/agents', { name: 'Sneaky' }],
      ['POST', '/api/merchants', { name: 'x', address: 'G', category: 'api' }],
      ['GET', '/api/audit.csv', null],
      ['GET', '/api/reports/costs', null],
    ]) {
      const r = await app.call(method, path, body, AGENT);
      assert.equal(r.status, 403, `${method} ${path} should be 403 for agent token`);
    }
    const queued = await app.call('POST', '/api/agent/pay', { amountXlm: 10, category: 'api' }, AGENT);
    assert.equal(queued.status, 202);
    assert.equal(
      (await app.call('POST', `/api/approvals/${queued.json.approvalId}/approve`, {}, AGENT)).status,
      403,
    );
    // Agent cannot impersonate another agent.
    assert.equal(
      (await app.call('POST', '/api/agent/pay', { agentId: 'other', amountXlm: 1, category: 'api' }, AGENT)).status,
      403,
    );

    // Admin operations leave actor + timestamp in the audit log.
    await app.call('POST', '/api/policy', { approvalThresholdXlm: 6 });
    const state = await app.call('GET', '/api/state');
    const policyEvent = state.json.audit.find((e) => e.kind === 'policy_updated');
    assert.equal(policyEvent.actor, 'admin');
    assert.ok(policyEvent.at);
  } finally {
    app.close();
  }
});

test('02 migration: JSON state backed up and imported with totals intact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a402-migrate-'));
  const dataFile = join(dir, 'state.json');
  writeFileSync(dataFile, JSON.stringify({
    version: 2,
    agents: [{
      id: 'default', name: 'Agent 1',
      policy: {
        dailyLimitXlm: 50, perTxLimitXlm: 25, approvalThresholdXlm: 5,
        allowedRecipients: [], allowedCategories: ['api', 'compute', 'data', 'tools'],
        expiresAt: null,
      },
      spentTodayXlm: 12.5,
      spentDate: new Date().toISOString().slice(0, 10),
      frozen: false, hotWalletCapXlm: 100, createdAt: new Date().toISOString(),
    }],
    approvals: [{
      id: 'appr-legacy', agentId: 'default', status: 'pending',
      request: { amountXlm: 10, recipient: 'GMERCHANT-MOCK-ACCOUNT', category: 'compute', purpose: 'legacy' },
      reasons: ['above threshold'], createdAt: new Date().toISOString(),
    }],
    audit: [], challenges: {}, usedTxHashes: ['mock-legacy-hash'], seq: 5,
  }));
  const app = await startApp({ dataFile });
  try {
    const state = await app.call('GET', '/api/state');
    assert.equal(state.json.spentTodayXlm, 12.5);
    assert.equal(state.json.approvals.filter((a) => a.status === 'pending').length, 1);
    assert.ok(state.json.ledger.migratedFrom);
    assert.ok(existsSync(state.json.ledger.backupPath)); // pre-migration backup
    assert.ok(existsSync(join(dir, 'state.db')));
    // Replay set migrated too.
    const replay = await app.call('GET', '/api/paid/insight', null, null, { 'X-Payment-Tx': 'mock-legacy-hash' });
    assert.equal(replay.status, 409);
  } finally {
    app.close();
  }
});

test('02 recovery: corrupt ledger pauses payments until backup restored + reconciled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a402-recover-'));
  const dataFile = join(dir, 'state.json');
  const backup = join(dir, 'backup.json');
  const legacy = {
    version: 2,
    agents: [{
      id: 'default', name: 'Agent 1',
      policy: {
        dailyLimitXlm: 50, perTxLimitXlm: 25, approvalThresholdXlm: 5,
        allowedRecipients: [], allowedCategories: ['api'], expiresAt: null,
      },
      spentTodayXlm: 3, spentDate: new Date().toISOString().slice(0, 10),
      frozen: false, hotWalletCapXlm: 100, createdAt: new Date().toISOString(),
    }],
    approvals: [], audit: [], challenges: {}, usedTxHashes: [], seq: 1,
  };
  writeFileSync(backup, JSON.stringify(legacy));
  writeFileSync(dataFile, '{corrupt');
  const app = await startApp({ dataFile });
  try {
    assert.equal((await app.call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api' }, AGENT)).status, 503);
    const recovered = await app.call('POST', '/api/admin/ledger/recover', { backupPath: backup });
    assert.equal(recovered.status, 200);
    assert.equal(recovered.json.ok, true);
    assert.equal(recovered.json.agents[0].settledTodayMinor, 30_000_000);
    // Payments work again after recovery + reconciliation.
    const pay = await app.call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api' }, AGENT);
    assert.equal(pay.status, 200);
    assert.ok(readdirSync(dir).some((f) => f.includes('corrupt'))); // evidence quarantined
  } finally {
    app.close();
  }
});

test('03 concurrency: remaining 10, two concurrent 7s — at most one passes', async () => {
  const app = await startApp({
    policy: { dailyLimitXlm: 10, perTxLimitXlm: 10, approvalThresholdXlm: 10, monthlyLimitXlm: 100 },
  });
  try {
    const [a, b] = await Promise.all([
      app.call('POST', '/api/agent/pay', { amountXlm: 7, category: 'api', idempotencyKey: 'race-a' }, AGENT),
      app.call('POST', '/api/agent/pay', { amountXlm: 7, category: 'api', idempotencyKey: 'race-b' }, AGENT),
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 403]);
    const budget = await app.call('GET', '/api/agent/budget', null, AGENT);
    assert.equal(budget.json.spentToday, 7);
    assert.equal(budget.json.remainingToday, 3);
  } finally {
    app.close();
  }
});

test('03 idempotency: same key retry and duplicate approval pay exactly once', async () => {
  const app = await startApp();
  try {
    const first = await app.call('POST', '/api/agent/pay',
      { amountXlm: 2, category: 'api', idempotencyKey: 'order-123' }, AGENT);
    const retry = await app.call('POST', '/api/agent/pay',
      { amountXlm: 2, category: 'api', idempotencyKey: 'order-123' }, AGENT);
    assert.equal(first.status, 200);
    assert.equal(retry.json.orderId, first.json.orderId);
    assert.equal(retry.json.hash, first.json.hash);
    assert.equal(app.chain.payments.size, 1);
    // Same key, different details -> conflict, still no payment.
    const conflict = await app.call('POST', '/api/agent/pay',
      { amountXlm: 3, category: 'api', idempotencyKey: 'order-123' }, AGENT);
    assert.equal(conflict.status, 409);
    assert.equal(app.chain.payments.size, 1);

    const queued = await app.call('POST', '/api/agent/pay',
      { amountXlm: 10, category: 'compute', idempotencyKey: 'order-big' }, AGENT);
    const [approve1, approve2] = await Promise.all([
      app.call('POST', `/api/approvals/${queued.json.approvalId}/approve`, {}),
      app.call('POST', `/api/approvals/${queued.json.approvalId}/approve`, {}),
    ]);
    assert.ok([approve1, approve2].every((r) => r.status === 200));
    assert.equal(app.chain.payments.size, 2); // 2 XLM + one 10 XLM, no double
  } finally {
    app.close();
  }
});

test('04 unknown outcome: chain paid but response lost — restart reconciles once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a402-unknown-'));
  const dataFile = join(dir, 'ledger.db');
  const chain = await new MockChain().init();
  const realPay = chain.pay.bind(chain);
  let loseResponse = true;
  chain.pay = async (args) => {
    const result = await realPay(args); // payment lands on chain…
    if (loseResponse) {
      loseResponse = false;
      const err = new Error('socket timeout after submit');
      err.code = 'CHAIN_UNKNOWN';
      throw err; // …but the server never sees the result
    }
    return result;
  };
  const first = await startApp({ chain, dataFile });
  let orderId;
  try {
    const r = await first.call('POST', '/api/agent/pay',
      { amountXlm: 4, category: 'api', idempotencyKey: 'unknown-1' }, AGENT);
    assert.equal(r.status, 202);
    assert.equal(r.json.status, 'unknown');
    orderId = r.json.orderId;
    const budget = await first.call('GET', '/api/agent/budget', null, AGENT);
    assert.equal(budget.json.reservedToday, 4); // budget still held
    assert.equal(budget.json.spentToday, 0);
  } finally {
    first.close();
  }
  // Restart: startup reconciliation finds the payment and settles once.
  const second = await startApp({ chain, dataFile });
  try {
    const order = await second.call('GET', `/api/orders/${orderId}`, null, AGENT);
    assert.equal(order.json.order.status, 'settled');
    assert.ok(order.json.order.hash);
    const budget = await second.call('GET', '/api/agent/budget', null, AGENT);
    assert.equal(budget.json.spentToday, 4);
    assert.equal(budget.json.reservedToday, 0);
    assert.equal(chain.payments.size, 1);
  } finally {
    second.close();
  }
});

test('04 unknown outcome: payment never landed — reservation released, no re-pay', async () => {
  const chain = await new MockChain().init();
  chain.pay = async () => {
    const err = new Error('connection reset before submit');
    err.code = 'CHAIN_UNKNOWN';
    throw err;
  };
  const app = await startApp({ chain });
  try {
    const r = await app.call('POST', '/api/agent/pay',
      { amountXlm: 4, category: 'api', idempotencyKey: 'unknown-2' }, AGENT);
    assert.equal(r.json.status, 'unknown');
    const reconciled = await app.call('POST', `/api/orders/${r.json.orderId}/reconcile`, {}, AGENT);
    assert.equal(reconciled.json.status, 'failed');
    const budget = await app.call('GET', '/api/agent/budget', null, AGENT);
    assert.equal(budget.json.reservedToday, 0);
    assert.equal(chain.payments.size, 0);
  } finally {
    app.close();
  }
});

test('05 buy-api approval: 202 with approval ID, approve delivers data', async () => {
  const app = await startApp({
    policy: { approvalThresholdXlm: 0.1, perTxLimitXlm: 25, dailyLimitXlm: 50 },
  });
  try {
    const r = await app.call('POST', '/api/agent/buy-api', { idempotencyKey: 'buy-1' }, AGENT);
    assert.equal(r.status, 202);
    assert.ok(r.json.approvalId);
    assert.ok(r.json.orderId);
    const approved = await app.call('POST', `/api/approvals/${r.json.approvalId}/approve`, {});
    assert.equal(approved.status, 200);
    assert.ok(approved.json.delivery.insight);
    const order = await app.call('GET', `/api/orders/${r.json.orderId}`, null, AGENT);
    assert.equal(order.json.order.status, 'delivered');
  } finally {
    app.close();
  }
});

test('05 buy-api: reject, freeze and expired quote never pay', async () => {
  let clock = new Date('2026-12-25T00:00:00Z');
  const app = await startApp({
    policy: { approvalThresholdXlm: 0.1, perTxLimitXlm: 25, dailyLimitXlm: 50 },
    now: () => clock,
  });
  try {
    const rejected = await app.call('POST', '/api/agent/buy-api', { idempotencyKey: 'buy-rej' }, AGENT);
    await app.call('POST', `/api/approvals/${rejected.json.approvalId}/reject`, {});
    assert.equal(app.chain.payments.size, 0);

    const frozenBuy = await app.call('POST', '/api/agent/buy-api', { idempotencyKey: 'buy-frz' }, AGENT);
    await app.call('POST', '/api/agents/default/freeze', { frozen: true });
    const blocked = await app.call('POST', `/api/approvals/${frozenBuy.json.approvalId}/approve`, {});
    assert.equal(blocked.status, 403);
    assert.equal(app.chain.payments.size, 0);
    await app.call('POST', '/api/agents/default/unfreeze', {});

    const expiring = await app.call('POST', '/api/agent/buy-api', { idempotencyKey: 'buy-exp' }, AGENT);
    clock = new Date(clock.getTime() + 10 * 60 * 1000); // quote TTL is 5 min
    const expired = await app.call('POST', `/api/approvals/${expiring.json.approvalId}/approve`, {});
    assert.equal(expired.status, 410);
    assert.equal(app.chain.payments.size, 0);
  } finally {
    app.close();
  }
});

test('05 paid but delivery fails: re-deliver without paying again', async () => {
  const chain = await new MockChain().init();
  const merchant = createMerchant({
    chain, recipient: chain.accounts.merchant,
    priceMinor: 5_000_000, asset: XLM_ASSET,
  });
  await new Promise((resolve) => merchant.server.listen(0, '127.0.0.1', resolve));
  const merchantUrl = `http://127.0.0.1:${merchant.server.address().port}`;
  let failDelivery = true;
  const fetchImpl = async (url, options) => {
    if (failDelivery && options?.headers?.['X-PAYMENT']) {
      failDelivery = false;
      return new Response(JSON.stringify({ error: 'merchant exploded' }), { status: 500 });
    }
    return fetch(url, options);
  };
  const app = await startApp({ chain, merchantUrl, fetchImpl });
  try {
    const r = await app.call('POST', '/api/agent/buy-api', { idempotencyKey: 'buy-deliver' }, AGENT);
    assert.equal(r.status, 502);
    assert.equal(r.json.status, 'paid_pending_delivery');
    assert.equal(chain.payments.size, 1);
    const delivered = await app.call('POST', `/api/orders/${r.json.orderId}/deliver`, {}, AGENT);
    assert.equal(delivered.status, 200);
    assert.ok(delivered.json.delivery.insight);
    assert.equal(chain.payments.size, 1); // still exactly one payment
  } finally {
    app.close();
    merchant.server.close();
  }
});

test('06 independent wallets: payment source, refill and freeze are per-agent', async () => {
  const app = await startApp();
  try {
    const created = await app.call('POST', '/api/agents', { name: 'Research bot', hotWalletCapXlm: 40 });
    assert.equal(created.status, 201);
    assert.equal(created.json.walletMode, 'independent');
    assert.ok(created.json.agentToken);
    const bot = created.json.agent;
    assert.notEqual(bot.publicKey, app.chain.accounts.agent);

    const pay = await app.call('POST', '/api/agent/pay',
      { amountXlm: 1, category: 'data' }, created.json.agentToken);
    assert.equal(pay.status, 200);
    const payment = app.chain.payments.get(pay.json.hash);
    assert.equal(payment.from, bot.publicKey); // signed from its own wallet

    const refill = await app.call('POST', `/api/agents/${bot.id}/refill`, {});
    assert.equal(refill.json.destination, bot.publicKey);

    // Freezing the bot does not affect the default agent.
    await app.call('POST', `/api/agents/${bot.id}/freeze`, { frozen: true });
    const defaultPay = await app.call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api' }, AGENT);
    assert.equal(defaultPay.status, 200);
    const botPay = await app.call('POST', '/api/agent/pay',
      { amountXlm: 1, category: 'data' }, created.json.agentToken);
    assert.equal(botPay.status, 403);
  } finally {
    app.close();
  }
});

test('06 shared fallback: labelled shared, total reservations bounded by balance', async () => {
  const chain = await new MockChain().init();
  chain.createAgentWallet = async () => { throw new Error('friendbot unavailable'); };
  chain.walletModeFor = () => 'shared';
  // Shared wallet holds only 15 XLM.
  chain.balances.set(`${chain.accounts.agent}|XLM`, 15 * 1e7);
  const app = await startApp({ chain });
  try {
    const created = await app.call('POST', '/api/agents', { name: 'Shared bot' });
    assert.equal(created.json.walletMode, 'shared');
    assert.match(created.json.walletNote, /shared/);
    const state = await app.call('GET', '/api/state');
    assert.equal(state.json.walletMode, 'shared');

    // Two queued 10 XLM approvals would reserve 20 > 15 balance: second denied.
    const first = await app.call('POST', '/api/agent/pay', { amountXlm: 10, category: 'api' }, AGENT);
    assert.equal(first.status, 202);
    const second = await app.call('POST', '/api/agent/pay',
      { amountXlm: 10, category: 'api' }, created.json.agentToken);
    assert.equal(second.status, 403);
    assert.match(second.json.reasons.join(' '), /shared wallet balance/);
  } finally {
    app.close();
  }
});

test('07 merchant directory: missing/mismatched category and address change queue', async () => {
  const app = await startApp();
  try {
    const missing = await app.call('POST', '/api/agent/pay', { amountXlm: 1 }, AGENT);
    assert.equal(missing.status, 202);
    assert.match(missing.json.reasons.join(' '), /category is missing/);

    const mismatch = await app.call('POST', '/api/agent/pay',
      { amountXlm: 1, category: 'gambling' }, AGENT);
    assert.equal(mismatch.status, 202);
    assert.match(mismatch.json.reasons.join(' '), /does not match trusted merchant|not on the owner allowlist/);

    const merchants = await app.call('GET', '/api/merchants', null, AGENT);
    const apiMerchant = merchants.json.merchants.find((m) => m.category === 'api');
    const moved = await app.call('POST', '/api/agent/pay', {
      amountXlm: 1, category: 'api', merchantId: apiMerchant.id,
      recipient: 'GATTACKER-MOCK-ADDRESS',
    }, AGENT);
    assert.equal(moved.status, 202);
    assert.match(moved.json.reasons.join(' '), /does not match trusted merchant/);

    const unknown = await app.call('POST', '/api/agent/pay', {
      amountXlm: 1, category: 'api', recipient: 'GSTRANGER-MOCK',
    }, AGENT);
    assert.equal(unknown.status, 202);
    assert.match(unknown.json.reasons.join(' '), /trusted merchant directory/);

    assert.equal(app.chain.payments.size, 0); // none auto-paid
    const state = await app.call('GET', '/api/state');
    const queuedReasons = state.json.audit
      .filter((e) => e.kind === 'approval_requested')
      .map((e) => (e.reasons ?? []).join(' '));
    assert.ok(queuedReasons.length >= 4); // audit explains every queueing
  } finally {
    app.close();
  }
});
