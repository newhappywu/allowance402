import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { MockChain } from '../src/chain.js';

// v0.3.0 checklist regression tests.

async function makeApp({ policy = {}, startClock = '2026-12-24T12:00:00Z' } = {}) {
  const chain = await new MockChain().init();
  let clock = new Date(startClock);
  const { server, ledger } = createApp({
    chain,
    now: () => clock,
    auth: { adminToken: 'test-admin', agentTokens: { default: 'test-agent' } },
    policy: {
      dailyLimitXlm: 10, perTxLimitXlm: 10, approvalThresholdXlm: 5,
      monthlyLimitXlm: 100, ...policy,
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token = 'test-admin') => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return {
    chain, ledger, call, base,
    setClock: (iso) => { clock = new Date(iso); },
    close: () => server.close(),
  };
}

const pay7 = (app) => app.call('POST', '/api/agent/pay', { amountXlm: 7, category: 'api' }, 'test-agent');

// 01: cross-period approval must not consume another order's budget.
test('01 cross-day: approving yesterday order does not eat today reservation', async () => {
  const app = await makeApp();
  try {
    const yesterday = await pay7(app);
    assert.equal(yesterday.status, 202);
    app.setClock('2026-12-25T12:00:00Z');
    const today = await pay7(app);
    assert.equal(today.status, 202);
    const approveOld = await app.call('POST', `/api/approvals/${yesterday.json.approvalId}/approve`);
    assert.equal(approveOld.status, 403, `expected blocked, got ${JSON.stringify(approveOld.json)}`);
    assert.ok(!approveOld.json.hash);
    // Today's reservation intact: approving today's order succeeds.
    const approveToday = await app.call('POST', `/api/approvals/${today.json.approvalId}/approve`);
    assert.equal(approveToday.status, 200);
    assert.ok(approveToday.json.hash);
  } finally { app.close(); }
});

test('01 cross-month: old month order blocked by current month settled', async () => {
  const app = await makeApp({ policy: { monthlyLimitXlm: 10 } });
  try {
    const dec = await pay7(app);
    assert.equal(dec.status, 202);
    app.setClock('2027-01-15T12:00:00Z');
    const settled = await app.call('POST', '/api/agent/pay', { amountXlm: 4, category: 'api' }, 'test-agent');
    assert.equal(settled.status, 200);
    app.setClock('2027-01-16T12:00:00Z'); // new day, same month: month cap 4+7>10
    const approveOld = await app.call('POST', `/api/approvals/${dec.json.approvalId}/approve`);
    assert.equal(approveOld.status, 403);
    assert.match(JSON.stringify(approveOld.json), /monthly/);
  } finally { app.close(); }
});

test('01 cross-year: Dec order blocked by Jan reservation', async () => {
  const app = await makeApp({ startClock: '2026-12-31T12:00:00Z' });
  try {
    const dec = await pay7(app);
    app.setClock('2027-01-01T12:00:00Z');
    const jan = await pay7(app);
    const approveOld = await app.call('POST', `/api/approvals/${dec.json.approvalId}/approve`);
    assert.equal(approveOld.status, 403);
    const approveNew = await app.call('POST', `/api/approvals/${jan.json.approvalId}/approve`);
    assert.equal(approveNew.status, 200);
  } finally { app.close(); }
});

test('01 same-day: approval within budget still pays; reject releases only own', async () => {
  const app = await makeApp();
  try {
    const a = await pay7(app);
    const rejected = await app.call('POST', `/api/approvals/${a.json.approvalId}/reject`);
    assert.equal(rejected.json.status, 'rejected');
    const b = await pay7(app);
    assert.equal(b.status, 202);
    const ok = await app.call('POST', `/api/approvals/${b.json.approvalId}/approve`);
    assert.equal(ok.status, 200);
    assert.ok(ok.json.hash);
  } finally { app.close(); }
});

test('01 concurrent approvals across days: exactly one pays', async () => {
  const app = await makeApp();
  try {
    const yesterday = await pay7(app);
    app.setClock('2026-12-25T12:00:00Z');
    const today = await pay7(app);
    const [r1, r2] = await Promise.all([
      app.call('POST', `/api/approvals/${yesterday.json.approvalId}/approve`),
      app.call('POST', `/api/approvals/${today.json.approvalId}/approve`),
    ]);
    const paid = [r1, r2].filter((r) => r.json.hash);
    assert.equal(paid.length, 1, JSON.stringify([r1.json, r2.json]));
  } finally { app.close(); }
});

// 02: MCP buy_api + retry_delivery through a real MCP client process.
import { spawn } from 'node:child_process';
function startMcp(env) {
  const child = spawn(process.execPath, ['mcp/server.js'], {
    env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiters = new Map(); let buffer = ''; let nextId = 1;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk; let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim(); buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (waiters.has(msg.id)) { waiters.get(msg.id)(msg); waiters.delete(msg.id); }
    }
  });
  return {
    call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`MCP timeout ${method}`)), 8000);
        waiters.set(id, (m) => { clearTimeout(t); resolve(m); });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    async tool(name, args) {
      const r = await this.call('tools/call', { name, arguments: args });
      return { isError: r.result.isError === true, data: JSON.parse(r.result.content[0].text) };
    },
    stop() { child.stdin.end(); child.kill(); },
  };
}

test('02 MCP buy_api auto-delivers; same idempotency key never double-pays', async () => {
  const app = await makeApp();
  const mcp = startMcp({ ALLOWANCE402_URL: app.base, AGENT_TOKEN: 'test-agent' });
  try {
    await mcp.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    const list = await mcp.call('tools/list');
    assert.equal(list.result.tools.length, 6);
    const buy = await mcp.tool('buy_api', { idempotencyKey: 'mcp-buy-1' });
    assert.equal(buy.isError, false, JSON.stringify(buy.data));
    assert.equal(buy.data.status, 'delivered');
    assert.ok(buy.data.hash);
    const again = await mcp.tool('buy_api', { idempotencyKey: 'mcp-buy-1' });
    assert.equal(again.data.orderId, buy.data.orderId);
    const paid = app.ledger.listOrders({}).filter((o) => o.hash);
    assert.equal(paid.length, 1);
    const retry = await mcp.tool('retry_delivery', { orderId: buy.data.orderId });
    assert.equal(retry.data.status, 'delivered');
    assert.equal(app.ledger.listOrders({}).filter((o) => o.hash).length, 1);
  } finally { mcp.stop(); app.close(); }
});

test('02 MCP buy_api needs approval, owner approves, retry_delivery delivers', async () => {
  const app = await makeApp({ policy: { approvalThresholdXlm: 0.1 } });
  const mcp = startMcp({ ALLOWANCE402_URL: app.base, AGENT_TOKEN: 'test-agent' });
  try {
    await mcp.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    const buy = await mcp.tool('buy_api', { idempotencyKey: 'mcp-buy-2' });
    assert.equal(buy.data.decision, 'needs_approval');
    assert.ok(buy.data.orderId && buy.data.approvalId);
    assert.ok(!buy.data.hash);
    const approved = await app.call('POST', `/api/approvals/${buy.data.approvalId}/approve`);
    assert.equal(approved.status, 200);
    const result = await mcp.tool('get_order_result', { orderId: buy.data.orderId });
    assert.equal(result.data.status, 'delivered');
    const retry = await mcp.tool('retry_delivery', { orderId: buy.data.orderId });
    assert.equal(retry.data.status, 'delivered');
    assert.equal(app.ledger.listOrders({}).filter((o) => o.hash).length, 1);
  } finally { mcp.stop(); app.close(); }
});

test('02 MCP buy_api rejected by owner: no payment', async () => {
  const app = await makeApp({ policy: { approvalThresholdXlm: 0.1 } });
  const mcp = startMcp({ ALLOWANCE402_URL: app.base, AGENT_TOKEN: 'test-agent' });
  try {
    await mcp.call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    const buy = await mcp.tool('buy_api', { idempotencyKey: 'mcp-buy-3' });
    const rejected = await app.call('POST', `/api/approvals/${buy.data.approvalId}/reject`);
    assert.equal(rejected.json.status, 'rejected');
    assert.equal(app.ledger.listOrders({}).filter((o) => o.hash).length, 0);
  } finally { mcp.stop(); app.close(); }
});

// 04: actual on-chain fee accounting (fee != 100).
import { parseFeeCharged } from '../src/chain.js';
test('04 parseFeeCharged shared parser', () => {
  assert.equal(parseFeeCharged({ fee_charged: '250' }), 250);
  assert.equal(parseFeeCharged({ fee_charged: 100 }), 100);
  assert.equal(parseFeeCharged({}), null);
  assert.equal(parseFeeCharged({ fee_charged: 'abc' }), null);
});

test('04 settled order stores estimated vs actual fee; report and CSV agree', async () => {
  const chain = await new MockChain(undefined, { feeActualMinor: 250 }).init();
  const { server } = createApp({
    chain, auth: { adminToken: 'test-admin', agentTokens: { default: 'test-agent' } },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token = 'test-admin') => {
    const res = await fetch(`${base}${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, text: await res.text() };
  };
  try {
    const pay = JSON.parse((await call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api' }, 'test-agent')).text);
    assert.equal(pay.feeEstimatedMinor, 100);
    assert.equal(pay.feeActualMinor, 250);
    assert.equal(pay.feeAsset, 'XLM');
    assert.equal(pay.feeStatus, 'actual');
    const report = JSON.parse((await call('GET', '/api/reports/costs?groupBy=agent')).text);
    const rows = report.rows ?? report.groups ?? report;
    const row = (Array.isArray(rows) ? rows : []).find((r) => r.asset === 'XLM');
    assert.ok(row, JSON.stringify(report).slice(0, 300));
    assert.equal(row.feesActualMinor, 250);
    assert.equal(row.feeAsset, 'XLM');
    const csv = (await call('GET', '/api/ledger.csv')).text;
    assert.match(csv, /feeEstimatedMinor,feeActualMinor,feeAsset,feeStatus/);
    assert.match(csv, /,100,250,XLM,actual,/);
  } finally { server.close(); }
});

// 07: simulate matches submit decision and mutates nothing.
test('07 simulate: decision parity, no order/reservation/balance change', async () => {
  const app = await makeApp();
  try {
    const before = app.ledger.listOrders({}).length;
    const sim = await app.call('POST', '/api/agent/simulate', { amountXlm: 7, category: 'api' }, 'test-agent');
    assert.equal(sim.status, 200);
    assert.equal(sim.json.decision, 'needs_approval');
    assert.equal(sim.json.estimatedFeeMinor, 100);
    assert.equal(app.ledger.listOrders({}).length, before);
    const real = await pay7(app);
    assert.equal(real.json.decision, sim.json.decision);
    // Budget now reserved by real order; simulate same again -> denied (7+7>10)
    const sim2 = await app.call('POST', '/api/agent/simulate', { amountXlm: 7, category: 'api' }, 'test-agent');
    assert.equal(sim2.json.decision, 'denied');
    assert.equal(app.ledger.listOrders({}).length, before + 1);
  } finally { app.close(); }
});

// 10: anomaly alerts replay (normal = no false positives, abnormal hits).
import { evaluateAnomalies } from '../src/anomaly.js';
const mkOrder = (i, over = {}) => ({
  id: `ord-${i}`, agentId: 'default', recipient: 'GMERCH', merchantId: 'm1',
  amountMinor: 5000000, asset: { code: 'XLM', issuer: null }, status: 'delivered',
  createdAt: new Date(Date.UTC(2026, 11, 25, 12, i)).toISOString(), quote: { priceMinor: 5000000 },
  ...over,
});
test('10 anomaly: normal spaced orders produce no alerts', () => {
  const orders = [0, 30, 60, 90].map((m, i) => mkOrder(i, {
    createdAt: new Date(Date.UTC(2026, 11, 25, 12, m)).toISOString(),
    amountMinor: 1000000 * (i + 1),
  }));
  assert.equal(evaluateAnomalies(orders).length, 0);
});
test('10 anomaly: duplicate, quote spike, failure streak hit with reasons', () => {
  const dup = evaluateAnomalies([mkOrder(0), mkOrder(1)]);
  assert.ok(dup.some((a) => a.kind === 'duplicate_purchase' && a.reason));
  const spike = evaluateAnomalies([mkOrder(0), mkOrder(40, { quote: { priceMinor: 20000000 }, amountMinor: 20000000 })]);
  assert.ok(spike.some((a) => a.kind === 'quote_increase'));
  const fails = evaluateAnomalies([0, 1, 2].map((i) => mkOrder(i, { status: 'failed', amountMinor: i + 1 })));
  assert.ok(fails.some((a) => a.kind === 'consecutive_failures'));
});

// 11: task report consistency.
test('11 task report: budget/reserved/settled/available/fees/delivery', async () => {
  const app = await makeApp({ policy: { taskLimitXlm: 10 } });
  try {
    await app.call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api', taskId: 'task-a' }, 'test-agent');
    await app.call('POST', '/api/agent/pay', { amountXlm: 7, category: 'api', taskId: 'task-a' }, 'test-agent');
    const r = await app.call('GET', '/api/reports/tasks');
    const t = r.json.tasks.find((x) => x.taskId === 'task-a');
    assert.ok(t, JSON.stringify(r.json));
    assert.equal(t.settledMinor, 10000000);
    assert.equal(t.reservedMinor, 70000000);
    assert.equal(t.availableMinor, 20000000);
    assert.equal(t.pendingApproval, 1);
    const csv = await fetch(`${app.base}/api/ledger.csv`, { headers: { Authorization: 'Bearer test-admin' } });
    assert.match(await csv.text(), /task-a/);
  } finally { app.close(); }
});
