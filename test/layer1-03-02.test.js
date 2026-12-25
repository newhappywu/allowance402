import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/server.js';
import { MockChain } from '../src/chain.js';

// Competition guide layer 1: 03 cross-period reservation attribution,
// 02 exact minor-unit budget display + reconciliation rows.

async function makeApp({ policy = {}, startClock = '2026-12-24T12:00:00Z', dataFile = null, chain = null } = {}) {
  chain = chain ?? await new MockChain().init();
  let clock = new Date(startClock);
  const app = createApp({
    chain,
    dataFile,
    now: () => clock,
    auth: { adminToken: 'test-admin', agentTokens: { default: 'test-agent' } },
    policy: {
      dailyLimitXlm: 10, perTxLimitXlm: 10, approvalThresholdXlm: 5,
      monthlyLimitXlm: 100, ...policy,
    },
  });
  await app.ready;
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const call = async (method, path, body, token = 'test-admin') => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return {
    chain, ledger: app.ledger, call, base,
    setClock: (iso) => { clock = new Date(iso); },
    budget: () => call('GET', '/api/agent/budget', null, 'test-agent'),
    close: () => { app.server.close(); app.ledger.close(); },
  };
}

const pay7 = (app) => app.call('POST', '/api/agent/pay', { amountXlm: 7, category: 'api' }, 'test-agent');

/** Pause chain.pay until release() is called; optionally fail instead. */
function gateChain(chain, failWith = null) {
  const origPay = chain.pay.bind(chain);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const state = { called: false };
  chain.pay = async (args) => {
    state.called = true;
    await gate;
    if (failWith) throw failWith;
    return origPay(args);
  };
  return { state, release: () => release() };
}

async function waitFor(cond, label) {
  for (let i = 0; i < 200; i += 1) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

// 03 acceptance (reverse timing): yesterday's pending 7, approved today,
// chain receipt paused -> today reserved 7 / available 3, a new 7 is
// denied, success moves it to spent 7 / reserved 0.
test('03 cross-day: approved yesterday order reserves against today while settling', async () => {
  const app = await makeApp();
  const gate = gateChain(app.chain);
  try {
    const yesterday = await pay7(app);
    assert.equal(yesterday.status, 202);
    app.setClock('2026-12-25T12:00:00Z');

    const approvePromise = app.call('POST', `/api/approvals/${yesterday.json.approvalId}/approve`);
    await waitFor(() => gate.state.called, 'chain.pay to be entered');

    const during = await app.budget();
    assert.equal(during.json.reservedToday, 7, JSON.stringify(during.json));
    assert.equal(during.json.remainingToday, 3);
    assert.equal(during.json.spentToday, 0);
    assert.equal(during.json.reservedThisMonth, 7);

    const fresh = await pay7(app);
    assert.equal(fresh.status, 403, `new 7 must not pass, got ${JSON.stringify(fresh.json)}`);
    assert.equal(fresh.json.decision, 'denied');
    assert.ok(!fresh.json.hash);

    gate.release();
    const approved = await approvePromise;
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    assert.ok(approved.json.hash);

    const after = await app.budget();
    assert.equal(after.json.spentToday, 7);
    assert.equal(after.json.reservedToday, 0);
    assert.equal(after.json.remainingToday, 3);
    // Order creation time is preserved; attribution moved to approval day.
    const order = app.ledger.getOrder(yesterday.json.orderId);
    assert.equal(order.createdAt.slice(0, 10), '2026-12-24');
    assert.equal(app.ledger.getReservation(order.id).attributedAt.slice(0, 10), '2026-12-25');
  } finally { gate.release(); app.close(); }
});

// 03 cross-month version: Dec pending, approved in Jan.
test('03 cross-month: approved last-month order reserves against this month', async () => {
  const app = await makeApp({
    startClock: '2026-12-31T12:00:00Z',
    policy: { monthlyLimitXlm: 10 },
  });
  const gate = gateChain(app.chain);
  try {
    const dec = await pay7(app);
    assert.equal(dec.status, 202);
    app.setClock('2027-01-01T12:00:00Z');

    const approvePromise = app.call('POST', `/api/approvals/${dec.json.approvalId}/approve`);
    await waitFor(() => gate.state.called, 'chain.pay to be entered');

    const during = await app.budget();
    assert.equal(during.json.reservedToday, 7, JSON.stringify(during.json));
    assert.equal(during.json.remainingToday, 3);
    assert.equal(during.json.reservedThisMonth, 7);
    assert.equal(during.json.remainingThisMonth, 3);

    const fresh = await pay7(app);
    assert.equal(fresh.status, 403);
    assert.equal(fresh.json.decision, 'denied');

    gate.release();
    const approved = await approvePromise;
    assert.equal(approved.status, 200);
    const after = await app.budget();
    assert.equal(after.json.spentToday, 7);
    assert.equal(after.json.spentThisMonth, 7);
    assert.equal(after.json.reservedThisMonth, 0);
  } finally { gate.release(); app.close(); }
});

// 03: unknown chain outcome keeps the (migrated) reservation; only a
// definitive reconciliation failure releases it.
test('03 unknown outcome holds reservation until reconciliation confirms failure', async () => {
  const app = await makeApp();
  const gate = gateChain(app.chain, new Error('chain timeout'));
  try {
    const yesterday = await pay7(app);
    app.setClock('2026-12-25T12:00:00Z');
    const approvePromise = app.call('POST', `/api/approvals/${yesterday.json.approvalId}/approve`);
    await waitFor(() => gate.state.called, 'chain.pay to be entered');
    assert.equal((await app.budget()).json.reservedToday, 7);
    gate.release();
    const approved = await approvePromise;
    assert.equal(approved.json.status, 'unknown', JSON.stringify(approved.json));
    const held = await app.budget();
    assert.equal(held.json.reservedToday, 7);
    assert.equal(held.json.remainingToday, 3);

    const reconciled = await app.call('POST', `/api/orders/${yesterday.json.orderId}/reconcile`);
    assert.equal(reconciled.json.status, 'failed', JSON.stringify(reconciled.json));
    const freed = await app.budget();
    assert.equal(freed.json.reservedToday, 0);
    assert.equal(freed.json.remainingToday, 10);
  } finally { gate.release(); app.close(); }
});

// 03: a definitive chain failure releases the migrated reservation.
test('03 confirmed chain failure releases reservation', async () => {
  const app = await makeApp();
  const failure = new Error('insufficient balance on chain');
  failure.code = 'CHAIN_FAILED';
  const gate = gateChain(app.chain, failure);
  try {
    const yesterday = await pay7(app);
    app.setClock('2026-12-25T12:00:00Z');
    const approvePromise = app.call('POST', `/api/approvals/${yesterday.json.approvalId}/approve`);
    await waitFor(() => gate.state.called, 'chain.pay to be entered');
    assert.equal((await app.budget()).json.reservedToday, 7);
    gate.release();
    const approved = await approvePromise;
    assert.equal(approved.json.status, 'failed', JSON.stringify(approved.json));
    const after = await app.budget();
    assert.equal(after.json.reservedToday, 0);
    assert.equal(after.json.remainingToday, 10);
  } finally { gate.release(); app.close(); }
});

// 03: attribution survives a restart (same ledger file, unknown outcome
// still pending reconciliation).
test('03 restart: migrated attribution is preserved', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a402-attr-'));
  const dataFile = join(dir, 'ledger.db');
  const chain = await new MockChain().init();
  const app = await makeApp({ dataFile, chain });
  const gate = gateChain(chain, new Error('chain timeout'));
  let orderId;
  try {
    const yesterday = await pay7(app);
    orderId = yesterday.json.orderId;
    app.setClock('2026-12-25T12:00:00Z');
    const approvePromise = app.call('POST', `/api/approvals/${yesterday.json.approvalId}/approve`);
    await waitFor(() => gate.state.called, 'chain.pay to be entered');
    gate.release();
    assert.equal((await approvePromise).json.status, 'unknown');
    assert.equal((await app.budget()).json.reservedToday, 7);
  } finally { gate.release(); app.close(); }

  // Restart on the same ledger; reconciliation still cannot decide.
  chain.lookupPayment = async () => ({ status: 'pending', reasons: ['still unknown in test'] });
  const reopened = await makeApp({ dataFile, chain, startClock: '2026-12-25T12:00:00Z' });
  try {
    const budget = await reopened.budget();
    assert.equal(budget.json.reservedToday, 7, JSON.stringify(budget.json));
    assert.equal(budget.json.remainingToday, 3);
    const order = reopened.ledger.getOrder(orderId);
    assert.equal(order.createdAt.slice(0, 10), '2026-12-24');
    assert.equal(reopened.ledger.getReservation(orderId).attributedAt.slice(0, 10), '2026-12-25');
  } finally { reopened.close(); }
});

// 03 legacy compat: a pre-attribution ledger (no attributed_at column)
// defaults attribution to the order creation time, then migrates on
// approval as usual.
test('03 legacy ledger without attribution column defaults to creation time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a402-legacy-'));
  const dataFile = join(dir, 'ledger.db');
  const chain = await new MockChain().init();
  const app = await makeApp({ dataFile, chain });
  let approvalId;
  try {
    const yesterday = await pay7(app);
    assert.equal(yesterday.status, 202);
    approvalId = yesterday.json.approvalId;
  } finally { app.close(); }

  const raw = new DatabaseSync(dataFile);
  try { raw.exec('ALTER TABLE reservations DROP COLUMN attributed_at'); } catch { /* pre-fix schema */ }
  raw.close();

  const reopened = await makeApp({ dataFile, chain }); // still 2026-12-24
  try {
    const budget = await reopened.budget();
    assert.equal(budget.json.reservedToday, 7, JSON.stringify(budget.json));
    reopened.setClock('2026-12-25T12:00:00Z');
    const approved = await reopened.call('POST', `/api/approvals/${approvalId}/approve`);
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    const after = await reopened.budget();
    assert.equal(after.json.spentToday, 7);
    assert.equal(after.json.reservedToday, 0);
  } finally { reopened.close(); }
});

// 02: budget display subtracts in stroops, never floats:
// 1.1 - 0.5 - 0.5 must display exactly 0.1.
test('02 budget remaining uses minor-unit subtraction (1.1-0.5-0.5=0.1)', async () => {
  const app = await makeApp({
    policy: { dailyLimitXlm: 1.1, perTxLimitXlm: 1.1, approvalThresholdXlm: 1.1 },
  });
  try {
    for (let i = 0; i < 2; i += 1) {
      const pay = await app.call('POST', '/api/agent/pay', { amountXlm: 0.5, category: 'api' }, 'test-agent');
      assert.equal(pay.status, 200, JSON.stringify(pay.json));
    }
    const budget = await app.budget();
    assert.equal(budget.json.spentToday, 1);
    assert.equal(budget.json.remainingToday, 0.1, JSON.stringify(budget.json));
    assert.equal(String(budget.json.remainingToday), '0.1');
    assert.equal(budget.json.remainingTodayMinor, 1_000_000);
    assert.equal(budget.json.remainingThisMonth, 99);
  } finally { app.close(); }
});

// 02: reconciliation rows read price/fee/status from the final order —
// a non-0.5 price and non-100 fee must pass through untouched, an
// unknown actual fee is 待对账 (never the estimate), and a denied order
// is 不适用. No 5000000 backfill anywhere.
import { reconciliationRow } from '../scripts/reconcile-row.js';

test('02 reconciliation row: non-0.5 price and non-100 actual fee from final order', () => {
  const row = reconciliationRow('A auto', {
    orderId: 'ord-x', amountMinor: 1_234_567, hash: 'abc', status: 'delivered',
    feeMinor: 250, feeEstimatedMinor: 100, feeActualMinor: 250,
  }, { priceMinor: 9_999_999 });
  assert.deepEqual(row, ['A auto', 1_234_567, 'ord-x', 'abc', 'delivered', '250']);
});

test('02 reconciliation row: unknown actual fee shows 待对账, not the estimate', () => {
  const row = reconciliationRow('B approval', {
    orderId: 'ord-y', amountMinor: 7_654_321, hash: 'def', status: 'delivered',
    feeMinor: 100, feeEstimatedMinor: 100, feeActualMinor: null, feeStatus: 'pending_reconcile',
  });
  assert.equal(row[1], 7_654_321);
  assert.equal(row[5], '待对账');
});

test('02 reconciliation row: denied order fee 不适用; missing price never backfilled', () => {
  const denied = reconciliationRow('C denied', {
    orderId: 'ord-z', amountMinor: 3_210_000, hash: null, status: 'denied',
    feeActualMinor: null,
  });
  assert.deepEqual(denied, ['C denied', 3_210_000, 'ord-z', '(none)', 'denied', '不适用']);
  const missing = reconciliationRow('C denied', { orderId: 'ord-w', hash: null, status: 'denied' });
  assert.equal(missing[1], '待对账');
  assert.notEqual(missing[1], 5_000_000);
});
