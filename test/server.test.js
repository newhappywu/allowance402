import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MockChain } from '../src/chain.js';

let server;
let base;
let chain;

before(async () => {
  chain = await new MockChain().init();
  ({ server } = createApp({ chain, auth: { adminToken: 'test-admin', agentTokens: { default: 'test-agent' } } }));
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

async function call(method, path, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-admin', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

test('dashboard loads', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Allowance402/);
});

test('small payment auto-approves and moves mock funds', async () => {
  const r = await call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api' });
  assert.equal(r.status, 200);
  assert.equal(r.json.decision, 'approved');
  assert.ok(r.json.hash.startsWith('mock-'));
});

test('large payment queues for approval, owner approval executes it', async () => {
  const r = await call('POST', '/api/agent/pay', { amountXlm: 10, category: 'compute' });
  assert.equal(r.status, 202);
  assert.equal(r.json.decision, 'needs_approval');
  const ok = await call('POST', `/api/approvals/${r.json.approvalId}/approve`);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.status, 'approved');
  assert.ok(ok.json.hash);
  // Approving twice must not double-pay; the duplicate returns the
  // original outcome instead of executing again (checklist 03).
  const again = await call('POST', `/api/approvals/${r.json.approvalId}/approve`);
  assert.equal(again.status, 200);
  assert.equal(again.json.duplicate, true);
  assert.equal(again.json.hash, ok.json.hash);
});

test('owner can reject a queued payment', async () => {
  const r = await call('POST', '/api/agent/pay', { amountXlm: 10, category: 'compute' });
  const rejected = await call('POST', `/api/approvals/${r.json.approvalId}/reject`);
  assert.equal(rejected.json.status, 'rejected');
});

test('payment above per-tx hard limit is denied', async () => {
  const r = await call('POST', '/api/agent/pay', { amountXlm: 100, category: 'api' });
  assert.equal(r.status, 403);
  assert.equal(r.json.decision, 'denied');
});

test('paid API: 402 challenge, pay, retry 200, replay rejected', async () => {
  const challengeRes = await call('GET', '/api/paid/insight');
  assert.equal(challengeRes.status, 402);
  const { priceXlm, recipient, memo } = challengeRes.json;
  assert.ok(priceXlm > 0 && recipient && memo);

  const { hash } = await chain.pay({ amountXlm: priceXlm, destination: recipient, memo });
  const ok = await call('GET', '/api/paid/insight', null, { 'X-Payment-Tx': hash });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.data.insight);

  const replay = await call('GET', '/api/paid/insight', null, { 'X-Payment-Tx': hash });
  assert.equal(replay.status, 409);
});

test('paid API rejects a tx with the wrong memo', async () => {
  await call('GET', '/api/paid/insight'); // open a challenge
  const { hash } = await chain.pay({
    amountXlm: 0.5,
    destination: chain.accounts.merchant,
    memo: 'a402-wrongmemo',
  });
  const r = await call('GET', '/api/paid/insight', null, { 'X-Payment-Tx': hash });
  assert.equal(r.status, 402);
});

test('agent buy-api runs the full 402 flow', async () => {
  const r = await call('POST', '/api/agent/buy-api');
  assert.equal(r.status, 200);
  assert.equal(r.json.decision, 'approved');
  assert.ok(r.json.payment.hash);
  assert.ok(r.json.apiResponse.data.insight);
});

test('state exposes policy, spent total and audit log', async () => {
  const r = await call('GET', '/api/state');
  assert.equal(r.status, 200);
  assert.equal(r.json.mode, 'mock');
  assert.ok(r.json.spentTodayXlm > 0);
  assert.ok(r.json.audit.length > 0);
});
