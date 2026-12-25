import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/server.js';
import { MockChain } from '../src/chain.js';
import { createMerchant } from '../src/merchant.js';
import { Ledger } from '../src/ledger.js';
import { XLM_ASSET } from '../src/assets.js';
import { Allowance402Client } from '../sdk/src/index.ts';

// Guide 04, managed purchases: user-confirmed task authorizations.
// Daily budget 5 XLM; the user confirms per-purchase cap 0.6 / total cap
// (varies) for one task at the demo merchant. The agent only references
// the authorization id — caps, merchant/resource/asset, validity window
// and cumulative total are enforced server-side in the reservation
// transaction. Legacy purchases (no authorizationId) are unchanged.

const MCP_SERVER = fileURLToPath(new URL('../mcp/server.js', import.meta.url));

async function makeApp({ policy = {}, priceMinor = 5_000_000 } = {}) {
  const chain = await new MockChain().init();
  const merchant = createMerchant({
    chain, recipient: chain.accounts.merchant, priceMinor, asset: XLM_ASSET,
  });
  await new Promise((r) => merchant.server.listen(0, '127.0.0.1', r));
  const merchantUrl = `http://127.0.0.1:${merchant.server.address().port}`;
  let clock = Date.now();
  const app = createApp({
    chain, merchantUrl,
    auth: { adminToken: 'test-admin', agentTokens: { default: 'test-agent' } },
    policy: {
      dailyLimitXlm: 5, perTxLimitXlm: 5, approvalThresholdXlm: 1,
      monthlyLimitXlm: 100, ...policy,
    },
    now: () => new Date(clock),
  });
  await app.ready;
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, body, token = 'test-agent') => {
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
  const createAuth = async (overrides = {}) => {
    const r = await call('POST', '/api/authorizations', {
      agentId: 'default', taskId: 'research', authorizer: 'yin',
      merchantAddress: chain.accounts.merchant, resource: '/insight',
      perPurchaseCapMinor: 6_000_000, totalCapMinor: 20_000_000,
      expiresInHours: 24, ...overrides,
    }, 'test-admin');
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.authorization;
  };
  return {
    chain, merchant, ledger: app.ledger, call, base, createAuth,
    advanceClock: (ms) => { clock += ms; },
    buy: (body) => call('POST', '/api/agent/buy-api', body),
    pay: (body) => call('POST', '/api/agent/pay', {
      category: 'api', purpose: 'managed payment',
      recipient: chain.accounts.merchant, resource: '/insight', ...body,
    }),
    usage: (id) => app.ledger.authorizationUsage(id),
    close: () => { app.server.close(); merchant.server.close(); app.ledger.close(); },
  };
}

test('04 managed: quote 0.5 and exactly 0.6 under per-purchase cap 0.6 continue; order traces authorization id/version/authorizer', async () => {
  const app = await makeApp();
  try {
    const auth = await app.createAuth();
    assert.equal(auth.version, 1);
    assert.equal(auth.authorizer, 'yin');
    assert.equal(auth.perPurchaseCap, '0.6');
    assert.equal(auth.remaining, '2');

    const r1 = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-05' });
    assert.equal(r1.status, 200, JSON.stringify(r1.json));
    assert.equal(r1.json.status, 'delivered');
    assert.equal(r1.json.authorizationId, auth.id);
    assert.equal(r1.json.authorizationVersion, 1);
    assert.equal(r1.json.authorization.authorizer, 'yin');
    assert.equal(r1.json.authorization.taskId, 'research');
    assert.equal(r1.json.taskId, 'research', 'task defaults from authorization');
    assert.match(r1.json.authorization.decisionReasons.join(' '), /strictest limit wins/);
    assert.equal(r1.json.authorization.limits.effectiveCapMinor, 6_000_000);

    app.merchant.state.priceMinor = 6_000_000; // exactly at the cap
    const r2 = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-06' });
    assert.equal(r2.status, 200, JSON.stringify(r2.json));
    assert.equal(r2.json.status, 'delivered');
    assert.equal(app.chain.payments.size, 2);
    assert.equal(app.usage(auth.id).usedMinor, 11_000_000);

    const listed = await app.call('GET', `/api/authorizations/${auth.id}`, null, 'test-admin');
    assert.equal(listed.json.authorization.used, '1.1');
    assert.equal(listed.json.authorization.remaining, '0.9');
    const state = await app.call('GET', '/api/state', null, 'test-admin');
    assert.equal(state.json.authorizations[0].id, auth.id);
    assert.equal(state.json.authorizations[0].remainingMinor, 9_000_000);
  } finally { app.close(); }
});

test('04 managed: quote rises 0.5 -> 0.7 over cap 0.6: denied, shortfall 0.1, no reservation/payment/usage', async () => {
  const app = await makeApp();
  try {
    const auth = await app.createAuth({ totalCapMinor: 8_000_000 });
    const quote = await app.call('POST', '/api/agent/quote', {});
    assert.equal(quote.json.quote.priceMinor, 5_000_000);
    app.merchant.state.priceMinor = 7_000_000;

    const r = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-rise' });
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.equal(r.json.decision, 'denied');
    assert.ok(!r.json.hash);
    assert.ok(!r.json.approvalId, 'never queued for approval');
    assert.match(r.json.reasons.join(' '),
      /quote 0\.7 XLM is 0\.1 XLM above the user-confirmed per-purchase cap of 0\.6 XLM/);
    assert.equal(r.json.authorizationViolation.code, 'quote_above_authorization_cap');
    assert.equal(r.json.authorizationViolation.overByMinor, 1_000_000);
    assert.equal(r.json.effectiveCapMinor, 6_000_000);
    assert.equal(r.json.quote.priceMinor, 7_000_000, 'fresh quote returned');
    assert.equal(app.chain.payments.size, 0, 'no payment');
    assert.equal(app.ledger.getReservation(r.json.orderId), null, 'no reservation');
    assert.equal(app.usage(auth.id).usedMinor, 0, 'cumulative usage unchanged');
    const budget = await app.call('GET', '/api/agent/budget');
    assert.equal(budget.json.reservedToday, 0);
    assert.equal(budget.json.remainingToday, 5, 'daily budget untouched');
    // Denied order still traces the authorization snapshot.
    const order = app.ledger.getOrder(r.json.orderId);
    assert.equal(order.authorizationId, auth.id);
    assert.equal(order.authorizationVersion, 1);
  } finally { app.close(); }
});

test('04 managed pay: amount 0.5 settles under authorization, 0.7 denied with shortfall', async () => {
  const app = await makeApp();
  try {
    const auth = await app.createAuth();
    const ok = await app.pay({ amountMinor: 5_000_000, authorizationId: auth.id, idempotencyKey: 'ta-pay-ok' });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.status, 'settled');
    assert.equal(ok.json.authorizationId, auth.id);
    const over = await app.pay({ amountMinor: 7_000_000, authorizationId: auth.id, idempotencyKey: 'ta-pay-over' });
    assert.equal(over.status, 403, JSON.stringify(over.json));
    assert.match(over.json.reasons.join(' '), /0\.1 XLM above the user-confirmed per-purchase cap/);
    assert.equal(app.chain.payments.size, 1);
    assert.equal(app.usage(auth.id).usedMinor, 5_000_000);
  } finally { app.close(); }
});

test('04 managed expiry: pending approval blocked + new purchase denied; paid order stays queryable', async () => {
  const app = await makeApp({ policy: { approvalThresholdXlm: 0.1 } });
  try {
    const auth = await app.createAuth({ expiresInHours: 1 / 60 }); // 60s
    const first = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-exp-1' });
    assert.equal(first.status, 202, JSON.stringify(first.json));
    const approved = await app.call(
      'POST', `/api/approvals/${first.json.approvalId}/approve`, {}, 'test-admin');
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    assert.equal(app.chain.payments.size, 1);

    const pending = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-exp-2' });
    assert.equal(pending.status, 202, JSON.stringify(pending.json));
    app.advanceClock(120_000); // authorization expires while queued

    const blocked = await app.call(
      'POST', `/api/approvals/${pending.json.approvalId}/approve`, {}, 'test-admin');
    assert.equal(blocked.status, 403, JSON.stringify(blocked.json));
    assert.equal(blocked.json.status, 'blocked');
    assert.equal(blocked.json.authorizationViolation.code, 'authorization_expired');
    assert.equal(app.ledger.getOrder(pending.json.orderId).status, 'denied');
    assert.equal(app.ledger.getReservation(pending.json.orderId).status, 'released');
    assert.equal(app.chain.payments.size, 1, 'approval did not pay after expiry');
    assert.equal(app.ledger.getAuthorization(auth.id).version, 1, 'approval does not change version');

    const fresh = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-exp-3' });
    assert.equal(fresh.status, 403);
    assert.equal(fresh.json.authorizationViolation.code, 'authorization_expired');

    const paid = await app.call('GET', `/api/orders/${first.json.orderId}`);
    assert.equal(paid.status, 200);
    assert.equal(paid.json.order.status, 'delivered');
    assert.equal(paid.json.order.authorizationId, auth.id);
    assert.equal(app.usage(auth.id).usedMinor, 5_000_000, 'only the paid order counts');
  } finally { app.close(); }
});

test('04 managed revoke: pending approval blocked + new purchase denied; paid order unaffected; reconfirm of revoked is 409', async () => {
  const app = await makeApp({ policy: { approvalThresholdXlm: 0.1 } });
  try {
    const auth = await app.createAuth();
    const first = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-rev-1' });
    await app.call('POST', `/api/approvals/${first.json.approvalId}/approve`, {}, 'test-admin');
    assert.equal(app.chain.payments.size, 1);

    const pending = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-rev-2' });
    assert.equal(pending.status, 202);
    // Approval presenter exposes the bound authorization.
    const state = await app.call('GET', '/api/state', null, 'test-admin');
    const queued = state.json.approvals.find((a) => a.id === pending.json.approvalId);
    assert.equal(queued.authorizationId, auth.id);
    assert.equal(queued.request.authorization.authorizer, 'yin');

    const revoked = await app.call(
      'POST', `/api/authorizations/${auth.id}/revoke`, {}, 'test-admin');
    assert.equal(revoked.status, 200);
    assert.equal(revoked.json.authorization.status, 'revoked');
    const again = await app.call(
      'POST', `/api/authorizations/${auth.id}/revoke`, {}, 'test-admin');
    assert.equal(again.json.alreadyRevoked, true, 'revoke is idempotent');

    const blocked = await app.call(
      'POST', `/api/approvals/${pending.json.approvalId}/approve`, {}, 'test-admin');
    assert.equal(blocked.status, 403, JSON.stringify(blocked.json));
    assert.equal(blocked.json.status, 'blocked');
    assert.equal(blocked.json.authorizationViolation.code, 'authorization_revoked');
    assert.equal(app.ledger.getReservation(pending.json.orderId).status, 'released');
    assert.equal(app.chain.payments.size, 1);

    const fresh = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-rev-3' });
    assert.equal(fresh.status, 403);
    assert.equal(fresh.json.authorizationViolation.code, 'authorization_revoked');

    const paid = await app.call('GET', `/api/orders/${first.json.orderId}`);
    assert.equal(paid.json.order.status, 'delivered');

    const reconfirm = await app.call(
      'POST', `/api/authorizations/${auth.id}/reconfirm`,
      { perPurchaseCapMinor: 9_000_000 }, 'test-admin');
    assert.equal(reconfirm.status, 409, 'revoked authorization cannot be reconfirmed');

    const audit = app.ledger.listAudit();
    const entry = audit.find((e) => e.kind === 'authorization_revoked');
    assert.equal(entry.actor, 'admin');
    assert.ok(entry.at);
  } finally { app.close(); }
});

test('04 managed total cap 0.8: two concurrent 0.5 purchases, at most one proceeds, ledger never over total', async () => {
  const app = await makeApp();
  try {
    const auth = await app.createAuth({ totalCapMinor: 8_000_000 });
    const [a, b] = await Promise.all([
      app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-total-a' }),
      app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-total-b' }),
    ]);
    const statuses = [a.json.status, b.json.status].sort();
    assert.deepEqual(statuses, ['delivered', 'denied'], JSON.stringify([a.json, b.json]));
    const denied = [a, b].find((r) => r.json.status === 'denied');
    assert.equal(denied.json.authorizationViolation.code, 'authorization_total_cap_exceeded');
    assert.equal(denied.json.authorizationViolation.shortfallMinor, 2_000_000);
    assert.match(denied.json.reasons.join(' '), /remaining task authorization total/);
    assert.equal(app.ledger.getReservation(denied.json.orderId), null);
    assert.equal(app.chain.payments.size, 1);
    assert.equal(app.usage(auth.id).usedMinor, 5_000_000);
    assert.ok(app.usage(auth.id).usedMinor <= 8_000_000);

    const third = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-total-c' });
    assert.equal(third.status, 403);
    assert.equal(app.usage(auth.id).usedMinor, 5_000_000);
  } finally { app.close(); }
});

test('04 managed delivery retry after revoke + expiry: delivered once, one hash, total counted once', async () => {
  const app = await makeApp();
  try {
    const auth = await app.createAuth({ totalCapMinor: 8_000_000, expiresInHours: 1 / 60 });
    app.merchant.state.failDeliveries = 1;
    const r = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-retry' });
    assert.equal(r.status, 502, JSON.stringify(r.json));
    assert.equal(r.json.status, 'paid_pending_delivery');
    assert.ok(r.json.hash);
    assert.equal(app.usage(auth.id).usedMinor, 5_000_000);

    await app.call('POST', `/api/authorizations/${auth.id}/revoke`, {}, 'test-admin');
    app.advanceClock(120_000); // also expired
    const delivered = await app.call('POST', `/api/orders/${r.json.orderId}/deliver`, {});
    assert.equal(delivered.status, 200, JSON.stringify(delivered.json));
    assert.equal(delivered.json.status, 'delivered');
    assert.equal(delivered.json.hash, r.json.hash, 'exactly one transaction hash');
    assert.equal(delivered.json.authorizationId, auth.id);
    assert.equal(app.chain.payments.size, 1, 'retry never re-pays');
    assert.equal(app.usage(auth.id).usedMinor, 5_000_000, 'total counted exactly once');
  } finally { app.close(); }
});

test('04 authorization admin API permissions: agent create/revoke/reconfirm 403, no credential 401, agent reads own only', async () => {
  const app = await makeApp();
  try {
    const auth = await app.createAuth();
    const createBody = {
      agentId: 'default', taskId: 'x', merchantAddress: app.chain.accounts.merchant,
      perPurchaseCapMinor: 6_000_000, totalCapMinor: 8_000_000, expiresInHours: 1,
    };
    assert.equal((await app.call('POST', '/api/authorizations', createBody, 'test-agent')).status, 403);
    assert.equal((await app.call('POST', '/api/authorizations', createBody, null)).status, 401);
    assert.equal((await app.call('POST', `/api/authorizations/${auth.id}/revoke`, {}, 'test-agent')).status, 403);
    assert.equal((await app.call('POST', `/api/authorizations/${auth.id}/revoke`, {}, null)).status, 401);
    assert.equal((await app.call('POST', `/api/authorizations/${auth.id}/reconfirm`,
      { perPurchaseCapMinor: 99_000_000 }, 'test-agent')).status, 403,
      'agent cannot raise its own cap');
    assert.equal((await app.call('GET', '/api/authorizations', null, null)).status, 401);
    assert.equal(app.ledger.getAuthorization(auth.id).perPurchaseCapMinor, 6_000_000);
    assert.equal(app.ledger.getAuthorization(auth.id).status, 'active');

    // Second agent: sees none of default's authorizations.
    const created = await app.call('POST', '/api/agents', { name: 'Other bot' }, 'test-admin');
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const otherToken = created.json.agentToken;
    const otherList = await app.call('GET', '/api/authorizations', null, otherToken);
    assert.deepEqual(otherList.json.authorizations, []);
    assert.equal((await app.call('GET', `/api/authorizations/${auth.id}`, null, otherToken)).status, 403);
    const ownList = await app.call('GET', '/api/authorizations', null, 'test-agent');
    assert.equal(ownList.json.authorizations.length, 1);
    assert.equal((await app.call('GET', `/api/authorizations/${auth.id}`, null, 'test-agent')).status, 200);
    const adminList = await app.call('GET', '/api/authorizations', null, 'test-admin');
    assert.equal(adminList.json.authorizations.length, 1);

    const audit = app.ledger.listAudit();
    const createdEntry = audit.find((e) => e.kind === 'authorization_created');
    assert.equal(createdEntry.actor, 'admin');
    assert.equal(createdEntry.authorizer, 'yin');
    assert.ok(createdEntry.at);
  } finally { app.close(); }
});

test('04 authorization create validation: unknown agent, bad caps, bad expiry, incomplete asset; decimal caps convert exactly', async () => {
  const app = await makeApp();
  try {
    const base = {
      agentId: 'default', taskId: 'research',
      merchantAddress: app.chain.accounts.merchant,
      perPurchaseCapMinor: 6_000_000, totalCapMinor: 8_000_000, expiresInHours: 24,
    };
    const bad = [
      { ...base, agentId: 'nope' },
      { ...base, taskId: '' },
      { ...base, merchantAddress: undefined },
      { ...base, perPurchaseCapMinor: 0 },
      { ...base, perPurchaseCapMinor: 0.6 },
      { ...base, perPurchaseCapMinor: undefined, perPurchaseCap: '0.60000001' },
      { ...base, totalCapMinor: -1 },
      { ...base, expiresInHours: undefined, expiresAt: 'not-a-date' },
      { ...base, expiresInHours: undefined, expiresAt: new Date(Date.now() - 1000).toISOString() },
      { ...base, asset: { code: 'USD', network: 'stellar-testnet' } }, // no issuer
      { ...base, asset: { code: 'XLM', issuer: null, network: 'stellar-public' } },
    ];
    for (const body of bad) {
      const r = await app.call('POST', '/api/authorizations', body, 'test-admin');
      assert.equal(r.status, 400, `${JSON.stringify(body)} -> ${JSON.stringify(r.json)}`);
    }
    assert.equal(app.ledger.listAuthorizations().length, 0);

    const decimal = await app.call('POST', '/api/authorizations', {
      agentId: 'default', taskId: 'decimal', authorizer: 'yin',
      merchantAddress: app.chain.accounts.merchant,
      perPurchaseCap: 0.6, totalCap: '0.8', expiresInHours: 2,
    }, 'test-admin');
    assert.equal(decimal.status, 201, JSON.stringify(decimal.json));
    assert.equal(decimal.json.authorization.perPurchaseCapMinor, 6_000_000);
    assert.equal(decimal.json.authorization.totalCapMinor, 8_000_000);
    assert.equal(decimal.json.authorization.asset.code, 'XLM');
    assert.equal(decimal.json.authorization.network, 'stellar-testnet');
  } finally { app.close(); }
});

test('04 client maxAmount: higher than user cap does not take effect, lower tightens (effective = min)', async () => {
  const app = await makeApp({ priceMinor: 7_000_000 });
  try {
    const auth = await app.createAuth();
    const higher = await app.buy({
      authorizationId: auth.id, maxAmountMinor: 9_000_000, idempotencyKey: 'ta-client-high',
    });
    assert.equal(higher.status, 403, JSON.stringify(higher.json));
    assert.equal(higher.json.authorizationViolation.code, 'quote_above_authorization_cap');
    assert.equal(higher.json.effectiveCapMinor, 6_000_000);
    assert.match(higher.json.authorization.decisionReasons.join(' '),
      /client maxAmount 0\.9 XLM is above the user-confirmed per-purchase cap 0\.6 XLM; effective cap stays 0\.6/);
    assert.equal(app.chain.payments.size, 0);

    app.merchant.state.priceMinor = 5_000_000;
    const lower = await app.buy({
      authorizationId: auth.id, maxAmountMinor: 4_000_000, idempotencyKey: 'ta-client-low',
    });
    assert.equal(lower.status, 403, JSON.stringify(lower.json));
    assert.equal(lower.json.contractViolation.code, 'quote_above_max_amount');
    assert.equal(lower.json.authorization.effectiveCapMinor, 4_000_000);
    assert.equal(app.chain.payments.size, 0);
    assert.equal(app.usage(auth.id).usedMinor, 0);

    const ok = await app.buy({
      authorizationId: auth.id, maxAmountMinor: 9_000_000, idempotencyKey: 'ta-client-ok',
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.status, 'delivered');
    assert.equal(ok.json.authorization.effectiveCapMinor, 6_000_000);
  } finally { app.close(); }
});

test('04 reconfirm raises cap: version+1, new order uses new cap, old order keeps old version, audit recorded', async () => {
  const app = await makeApp({ priceMinor: 7_000_000 });
  try {
    const auth = await app.createAuth({ totalCapMinor: 8_000_000 });
    const denied = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-reconf-1' });
    assert.equal(denied.status, 403);
    assert.equal(denied.json.authorizationVersion, 1);

    const reconfirmed = await app.call(
      'POST', `/api/authorizations/${auth.id}/reconfirm`,
      { perPurchaseCap: 0.8, totalCap: 1.6, expiresInHours: 48 }, 'test-admin');
    assert.equal(reconfirmed.status, 200, JSON.stringify(reconfirmed.json));
    assert.equal(reconfirmed.json.authorization.version, 2);
    assert.equal(reconfirmed.json.authorization.perPurchaseCapMinor, 8_000_000);
    assert.equal(reconfirmed.json.authorization.confirmedBy, 'admin');
    assert.ok(reconfirmed.json.authorization.confirmedAt);

    const ok = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-reconf-2' });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.status, 'delivered');
    assert.equal(ok.json.authorizationVersion, 2);
    assert.equal(app.ledger.getOrder(denied.json.orderId).authorizationVersion, 1,
      'old order retains the version it was decided under');

    const entry = app.ledger.listAudit().find((e) => e.kind === 'authorization_reconfirmed');
    assert.equal(entry.actor, 'admin');
    assert.equal(entry.previousVersion, 1);
    assert.equal(entry.authorizationVersion, 2);
    assert.ok(entry.at);
  } finally { app.close(); }
});

test('04 approval cannot raise authorization: cap lowered by reconfirm while queued blocks approval, version untouched by approval', async () => {
  const app = await makeApp({ policy: { approvalThresholdXlm: 0.1 } });
  try {
    const auth = await app.createAuth();
    const pending = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-appr-cap' });
    assert.equal(pending.status, 202);
    // User tightens the cap below the queued 0.5 quote.
    await app.call('POST', `/api/authorizations/${auth.id}/reconfirm`,
      { perPurchaseCapMinor: 4_000_000 }, 'test-admin');
    const blocked = await app.call(
      'POST', `/api/approvals/${pending.json.approvalId}/approve`, {}, 'test-admin');
    assert.equal(blocked.status, 403, JSON.stringify(blocked.json));
    assert.equal(blocked.json.status, 'blocked');
    assert.equal(blocked.json.authorizationViolation.code, 'quote_above_authorization_cap');
    assert.equal(app.chain.payments.size, 0);
    assert.equal(app.ledger.getReservation(pending.json.orderId).status, 'released');
    assert.equal(app.ledger.getAuthorization(auth.id).version, 2,
      'approval attempt did not change the authorization version');
  } finally { app.close(); }
});

test('04 mismatch matrix: merchant, asset issuer, task, agent, unknown authorization all denied without payment', async () => {
  const app = await makeApp();
  try {
    const wrongMerchant = await app.createAuth({ merchantAddress: app.chain.accounts.owner });
    let r = await app.buy({ authorizationId: wrongMerchant.id, idempotencyKey: 'ta-mm-1' });
    assert.equal(r.status, 403);
    assert.equal(r.json.authorizationViolation.code, 'authorization_merchant_mismatch');

    const wrongAsset = await app.createAuth({
      asset: {
        code: 'USD', issuer: 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF',
        network: 'stellar-testnet',
      },
    });
    r = await app.buy({ authorizationId: wrongAsset.id, idempotencyKey: 'ta-mm-2' });
    assert.equal(r.status, 403);
    assert.equal(r.json.authorizationViolation.code, 'authorization_asset_mismatch');

    const auth = await app.createAuth();
    r = await app.buy({
      authorizationId: auth.id, taskId: 'other-task', idempotencyKey: 'ta-mm-3',
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.authorizationViolation.code, 'authorization_task_mismatch');

    const created = await app.call('POST', '/api/agents', { name: 'Other bot' }, 'test-admin');
    const otherAuth = await app.createAuth({ agentId: created.json.agent.id });
    r = await app.buy({ authorizationId: otherAuth.id, idempotencyKey: 'ta-mm-4' });
    assert.equal(r.status, 403);
    assert.equal(r.json.authorizationViolation.code, 'authorization_agent_mismatch');

    r = await app.buy({ authorizationId: 'auth-does-not-exist', idempotencyKey: 'ta-mm-5' });
    assert.equal(r.status, 403);
    assert.equal(r.json.authorizationViolation.code, 'authorization_not_found');
    assert.equal(r.json.authorizationId, 'auth-does-not-exist');

    const wrongResource = await app.createAuth({ resource: '/other-data' });
    r = await app.buy({ authorizationId: wrongResource.id, idempotencyKey: 'ta-mm-6' });
    assert.equal(r.status, 403);
    assert.equal(r.json.authorizationViolation.code, 'authorization_resource_mismatch');

    assert.equal(app.chain.payments.size, 0);
  } finally { app.close(); }
});

test('04 simulate with authorizationId: verdict parity, no order/reservation/usage mutation', async () => {
  const app = await makeApp();
  try {
    const auth = await app.createAuth();
    const ordersBefore = app.ledger.listOrders().length;
    const over = await app.call('POST', '/api/agent/simulate', {
      amountMinor: 7_000_000, category: 'api', resource: '/insight',
      recipient: app.chain.accounts.merchant, authorizationId: auth.id,
      maxAmountMinor: 9_000_000,
    });
    assert.equal(over.status, 200, JSON.stringify(over.json));
    assert.equal(over.json.decision, 'denied');
    assert.equal(over.json.authorizationViolation.code, 'quote_above_authorization_cap');
    assert.equal(over.json.effectiveCapMinor, 6_000_000);
    assert.equal(over.json.authorizationVersion, 1);

    const ok = await app.call('POST', '/api/agent/simulate', {
      amountMinor: 5_000_000, category: 'api', resource: '/insight',
      recipient: app.chain.accounts.merchant, authorizationId: auth.id,
    });
    assert.equal(ok.json.decision, 'approved');
    assert.equal(app.ledger.listOrders().length, ordersBefore, 'simulation creates no order');
    assert.equal(app.usage(auth.id).usedMinor, 0);
    assert.equal(app.chain.payments.size, 0);
  } finally { app.close(); }
});

test('04 strictest limit: daily budget remaining below quote denies managed purchase with shortfall, no reservation', async () => {
  const app = await makeApp({
    policy: { dailyLimitXlm: 1, perTxLimitXlm: 1, approvalThresholdXlm: 1 },
    priceMinor: 6_000_000,
  });
  try {
    const legacy = await app.buy({ idempotencyKey: 'ta-daily-legacy' });
    assert.equal(legacy.json.status, 'delivered'); // 0.6 of 1.0 daily used
    app.merchant.state.priceMinor = 5_000_000;
    const auth = await app.createAuth();
    const r = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-daily-managed' });
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.equal(r.json.decision, 'denied');
    assert.match(r.json.reasons.join(' '), /daily/);
    assert.equal(r.json.authorization.limits.dailyRemainingMinor, 4_000_000);
    assert.equal(r.json.authorization.limits.strictestMinor, 4_000_000);
    assert.equal(app.ledger.getReservation(r.json.orderId), null);
    assert.equal(app.usage(auth.id).usedMinor, 0);
    assert.equal(app.chain.payments.size, 1);
  } finally { app.close(); }
});

test('04 legacy free purchase unchanged; idempotency key with different authorizationId is 409', async () => {
  const app = await makeApp({ priceMinor: 7_000_000 });
  try {
    const legacy = await app.buy({ idempotencyKey: 'ta-legacy' });
    assert.equal(legacy.status, 200, JSON.stringify(legacy.json));
    assert.equal(legacy.json.status, 'delivered');
    assert.equal(legacy.json.authorizationId, null);
    assert.equal(legacy.json.authorization, null);

    const auth = await app.createAuth({ perPurchaseCapMinor: 9_000_000 });
    const managed = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-idem' });
    assert.equal(managed.json.status, 'delivered');
    const replay = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-idem' });
    assert.equal(replay.json.orderId, managed.json.orderId);
    assert.equal(replay.json.idempotentReplay, true);
    const conflict = await app.buy({ idempotencyKey: 'ta-idem' });
    assert.equal(conflict.status, 409, 'same key without the authorization is a different purchase');
    assert.equal(app.chain.payments.size, 2, 'no double payment');
    assert.equal(app.usage(auth.id).usedMinor, 7_000_000, 'replay does not re-consume total');
  } finally { app.close(); }
});

test('04 old ledger migration: task_authorizations table + order columns added on open', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a402-ledger-'));
  const file = join(dir, 'ledger.db');
  try {
    const first = new Ledger(file);
    first.close();
    // Simulate a pre-authorization ledger: drop the new table/columns.
    const raw = new DatabaseSync(file);
    raw.exec('DROP TABLE task_authorizations');
    raw.exec('DROP INDEX IF EXISTS idx_orders_authorization');
    raw.exec('ALTER TABLE orders DROP COLUMN authorization_id');
    raw.exec('ALTER TABLE orders DROP COLUMN authorization_version');
    raw.exec('ALTER TABLE orders DROP COLUMN authorization_json');
    raw.close();

    const migrated = new Ledger(file);
    try {
      assert.equal(migrated.readOnly, false);
      assert.deepEqual(migrated.listAuthorizations(), []);
      const cols = migrated.db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
      for (const col of ['authorization_id', 'authorization_version', 'authorization_json']) {
        assert.ok(cols.includes(col), `orders.${col} migrated`);
      }
      migrated.insertAgent({
        id: 'default', name: 'Agent 1',
        policy: { dailyLimitXlm: 5, perTxLimitXlm: 5, approvalThresholdXlm: 1 },
        frozen: false, hotCapMinor: 100_0000000, walletMode: 'independent',
        publicKey: null, createdAt: new Date().toISOString(),
      });
      const auth = migrated.insertAuthorization({
        id: 'auth-migrated', version: 1, authorizer: 'yin', agentId: 'default',
        taskId: 'research', merchantId: null, merchantAddress: 'GMERCHANT',
        resource: '/insight', network: 'stellar-testnet', asset: XLM_ASSET,
        perPurchaseCapMinor: 6_000_000, totalCapMinor: 8_000_000,
        validFrom: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        status: 'active', confirmedBy: 'admin',
        confirmedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      });
      assert.equal(auth.perPurchaseCapMinor, 6_000_000);
      assert.deepEqual(migrated.authorizationUsage(auth.id),
        { settledMinor: 0, reservedMinor: 0, usedMinor: 0 });
    } finally { migrated.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('04 TS SDK buyApi/requestPayment pass authorizationId and surface snapshot/violation', async () => {
  const app = await makeApp({ priceMinor: 7_000_000 });
  try {
    const auth = await app.createAuth();
    const client = new Allowance402Client({ baseUrl: app.base, agentToken: 'test-agent' });
    const denied = await client.buyApi({ authorizationId: auth.id });
    assert.equal(denied.decision, 'denied');
    assert.equal(denied.authorizationViolation.code, 'quote_above_authorization_cap');
    assert.equal(denied.authorizationId, auth.id);
    assert.equal(denied.authorization.authorizer, 'yin');
    app.merchant.state.priceMinor = 5_000_000;
    const ok = await client.buyApi({ authorizationId: auth.id });
    assert.equal(ok.status, 'delivered');
    assert.equal(ok.authorizationVersion, 1);
    const noResource = await client.requestPayment({
      amountMinor: 5_000_000, category: 'api', purpose: 'sdk managed',
      recipient: app.chain.accounts.merchant, authorizationId: auth.id,
    });
    // Authorization binds /insight; naming no resource fails closed.
    assert.equal(noResource.decision, 'denied');
    assert.equal(noResource.authorizationViolation.code, 'authorization_resource_mismatch');
    const paid = await client.requestPayment({
      amountMinor: 5_000_000, category: 'api', purpose: 'sdk managed',
      recipient: app.chain.accounts.merchant, authorizationId: auth.id,
      resource: '/insight',
    });
    assert.equal(paid.status, 'settled');
    assert.equal(paid.authorizationId, auth.id);
  } finally { app.close(); }
});

test('04 MCP buy_api/request_payment expose authorizationId (reference only, still 6 tools) and enforce it', async () => {
  const app = await makeApp({ priceMinor: 7_000_000 });
  const auth = await app.createAuth();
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
    assert.equal(list.result.tools.length, 6, 'tool count unchanged');
    for (const name of ['buy_api', 'request_payment']) {
      const t = list.result.tools.find((x) => x.name === name);
      assert.ok(t.inputSchema.properties.authorizationId, `${name} exposes authorizationId`);
    }
    assert.ok(!list.result.tools.some((t) => /authoriz/i.test(t.name)),
      'no authorization management tool');

    const denied = await tool('buy_api', {
      authorizationId: auth.id, idempotencyKey: 'mcp-ta-over',
    });
    assert.equal(denied.decision, 'denied');
    assert.match(denied.reasons.join(' '), /0\.1 XLM above the user-confirmed per-purchase cap/);
    assert.equal(app.chain.payments.size, 0);

    app.merchant.state.priceMinor = 5_000_000;
    const ok = await tool('buy_api', {
      authorizationId: auth.id, idempotencyKey: 'mcp-ta-ok',
    });
    assert.equal(ok.status, 'delivered');
    assert.equal(ok.authorizationId, auth.id);
    assert.equal(app.chain.payments.size, 1);
  } finally {
    mcp.stdin.end(); mcp.kill(); app.close();
  }
});

test('04 not-yet-valid authorization denied; reconfirm extends an expired authorization back to usable', async () => {
  const app = await makeApp();
  try {
    const now = Date.now();
    const future = await app.createAuth({
      validFrom: new Date(now + 3600_000).toISOString(),
      expiresAt: new Date(now + 7200_000).toISOString(),
      expiresInHours: undefined,
    });
    const early = await app.buy({ authorizationId: future.id, idempotencyKey: 'ta-future' });
    assert.equal(early.status, 403);
    assert.equal(early.json.authorizationViolation.code, 'authorization_not_yet_valid');

    const auth = await app.createAuth({ expiresInHours: 1 / 60 });
    app.advanceClock(120_000);
    const expired = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-ext-1' });
    assert.equal(expired.json.authorizationViolation.code, 'authorization_expired');
    const extended = await app.call(
      'POST', `/api/authorizations/${auth.id}/reconfirm`,
      { expiresInHours: 24 }, 'test-admin');
    assert.equal(extended.status, 200, JSON.stringify(extended.json));
    assert.equal(extended.json.authorization.version, 2);
    const ok = await app.buy({ authorizationId: auth.id, idempotencyKey: 'ta-ext-2' });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.status, 'delivered');
    assert.equal(ok.json.authorizationVersion, 2);

    // merchantId-only creation binds the directory address.
    const merchants = await app.call('GET', '/api/merchants', null, 'test-admin');
    const apiMerchant = merchants.json.merchants.find((m) => m.category === 'api');
    const byId = await app.call('POST', '/api/authorizations', {
      agentId: 'default', taskId: 'by-id', merchantId: apiMerchant.id,
      resource: '/insight', perPurchaseCapMinor: 6_000_000,
      totalCapMinor: 8_000_000, expiresInHours: 24,
    }, 'test-admin');
    assert.equal(byId.status, 201, JSON.stringify(byId.json));
    assert.equal(byId.json.authorization.merchantAddress, app.chain.accounts.merchant);
    assert.equal((await app.call('GET', '/api/authorizations/auth-nope', null, 'test-admin')).status, 404);
  } finally { app.close(); }
});
