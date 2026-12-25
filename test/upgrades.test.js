import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { MockChain } from '../src/chain.js';
import { Ledger } from '../src/ledger.js';
import { auditToCsv, AUDIT_CSV_COLUMNS } from '../src/audit-csv.js';

async function startApp(options = {}) {
  const chain = options.chain ?? (await new MockChain().init());
  const { server, state } = createApp({ chain, dataFile: options.dataFile ?? null, auth: { adminToken: 'test-admin', agentTokens: { default: 'test-agent' } } });
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-admin', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, headers: res.headers, json: await res.json().catch(() => ({})) };
  };
  return { server, state, chain, base, call, close: () => server.close() };
}

test('multi-agent: independent policies, counters and caps', async () => {
  const app = await startApp();
  try {
    const created = await app.call('POST', '/api/agents', {
      name: 'Research bot',
      hotWalletCapXlm: 40,
      policy: { dailyLimitXlm: 10, perTxLimitXlm: 8, approvalThresholdXlm: 2 },
    });
    assert.equal(created.status, 201);
    const bot = created.json.agent;
    assert.equal(bot.hotWalletCapXlm, 40);
    assert.equal(bot.policy.dailyLimitXlm, 10);

    // Duplicate names and unknown agents are rejected, not silently merged.
    assert.equal((await app.call('POST', '/api/agents', { name: 'research bot' })).status, 409);
    assert.equal(
      (await app.call('POST', '/api/agent/pay', { agentId: 'nope', amountXlm: 1 })).status,
      404,
    );

    // Bot pays 1 XLM (auto-approved under its own 2 XLM threshold)…
    const pay = await app.call('POST', '/api/agent/pay', {
      agentId: bot.id, amountXlm: 1, category: 'data',
    });
    assert.equal(pay.json.decision, 'approved');
    // …but 9 XLM breaks the bot's per-tx hard cap even though the default
    // agent's cap is 25 XLM.
    const denied = await app.call('POST', '/api/agent/pay', {
      agentId: bot.id, amountXlm: 9, category: 'data',
    });
    assert.equal(denied.status, 403);

    const state = await app.call('GET', '/api/state');
    assert.equal(state.json.agents.length, 2);
    const botState = state.json.agents.find((a) => a.id === bot.id);
    assert.equal(botState.spentTodayXlm, 1);
    assert.equal(state.json.spentTodayXlm, 0); // default agent untouched
  } finally {
    app.close();
  }
});

test('kill switch: frozen agent cannot pay, queue, buy API, or be approved', async () => {
  const app = await startApp();
  try {
    // Queue a large payment first, then freeze.
    const queued = await app.call('POST', '/api/agent/pay', { amountXlm: 10, category: 'compute' });
    assert.equal(queued.status, 202);

    const frozen = await app.call('POST', '/api/agents/default/freeze', { frozen: true });
    assert.equal(frozen.json.frozen, true);

    const pay = await app.call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api' });
    assert.equal(pay.status, 403);
    assert.match(pay.json.reasons[0], /kill switch/);

    const buy = await app.call('POST', '/api/agent/buy-api', {});
    assert.equal(buy.status, 403);

    // Even owner approval cannot execute a frozen agent's queued payment.
    const approve = await app.call('POST', `/api/approvals/${queued.json.approvalId}/approve`);
    assert.equal(approve.status, 403);
    assert.equal(approve.json.status, 'blocked');

    // Unfreeze releases the queue: the same approval can now execute.
    await app.call('POST', '/api/agents/default/unfreeze');
    const ok = await app.call('POST', `/api/approvals/${queued.json.approvalId}/approve`);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.status, 'approved');

    const kinds = (await app.call('GET', '/api/state')).json.audit.map((e) => e.kind);
    assert.ok(kinds.includes('agent_frozen'));
    assert.ok(kinds.includes('agent_unfrozen'));
  } finally {
    app.close();
  }
});

test('refill: tops hot wallet up to cap, never beyond, no-op at cap', async () => {
  const app = await startApp();
  try {
    // Mock hot wallet starts exactly at the 100 XLM cap.
    const noop = await app.call('POST', '/api/agents/default/refill', {});
    assert.equal(noop.json.refilledXlm, 0);

    await app.call('POST', '/api/agent/pay', { amountXlm: 3, category: 'api' });
    assert.equal(await app.chain.balance(app.chain.accounts.agent), 97);

    // Asking for more than the headroom is clamped to the cap.
    const refill = await app.call('POST', '/api/agents/default/refill', { amountXlm: 50 });
    assert.equal(refill.status, 200);
    assert.equal(refill.json.refilledXlm, 3);
    assert.ok(refill.json.hash);
    assert.equal(await app.chain.balance(app.chain.accounts.agent), 100);

    const kinds = (await app.call('GET', '/api/state')).json.audit.map((e) => e.kind);
    assert.ok(kinds.includes('refill'));
  } finally {
    app.close();
  }
});

test('persistence: policy, spent, approvals, audit and replay set survive restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a402-'));
  const dataFile = join(dir, 'state.json');

  const first = await startApp({ dataFile });
  let approvalId;
  let paidHash;
  try {
    await first.call('POST', '/api/policy', { dailyLimitXlm: 42, perTxLimitXlm: 20, approvalThresholdXlm: 4 });
    await first.call('POST', '/api/agents', { name: 'Ops bot', hotWalletCapXlm: 30 });
    await first.call('POST', '/api/agent/pay', { amountXlm: 2, category: 'api' });
    const queued = await first.call('POST', '/api/agent/pay', { amountXlm: 10, category: 'compute' });
    approvalId = queued.json.approvalId;
    const buy = await first.call('POST', '/api/agent/buy-api', {});
    paidHash = buy.json.payment.hash;
  } finally {
    first.close();
  }
  assert.ok(existsSync(dataFile.replace(/\.json$/, '.db'))); // SQLite ledger

  // Fresh process, fresh chain: everything must come back from disk.
  const second = await startApp({ dataFile });
  try {
    const state = await second.call('GET', '/api/state');
    assert.equal(state.json.persistent, true);
    assert.equal(state.json.policy.dailyLimitXlm, 42);
    assert.equal(state.json.spentTodayXlm, 2.5); // 2 XLM pay + 0.5 XLM paid API
    assert.equal(state.json.agents.length, 2);
    assert.ok(state.json.audit.length >= 4);
    const pending = state.json.approvals.find((a) => a.id === approvalId);
    assert.equal(pending.status, 'pending');

    // Replay protection also survived: the redeemed hash stays redeemed.
    const replay = await second.call('GET', '/api/paid/insight', null, { 'X-Payment-Tx': paidHash });
    assert.equal(replay.status, 409);
  } finally {
    second.close();
  }
});

test('ledger: corrupt legacy state triggers read-only mode, payments pause', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a402-corrupt-'));
  const dataFile = join(dir, 'state.json');
  writeFileSync(dataFile, '{not json');
  const ledger = new Ledger(dataFile);
  assert.equal(ledger.readOnly, true);
  assert.equal(existsSync(dataFile), true); // left in place for recovery
  ledger.close();

  const app = await startApp({ dataFile });
  try {
    const state = await app.call('GET', '/api/state');
    assert.equal(state.json.ledger.readOnly, true);
    const pay = await app.call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api' });
    assert.equal(pay.status, 503); // payments paused, not silently reset
  } finally {
    app.close();
  }
});

test('audit CSV export: header, escaping, download headers', async () => {
  const csv = auditToCsv([
    {
      id: 'evt-2', at: '2026-12-25T00:00:00Z', kind: 'payment', agentId: 'default',
      agentName: 'Agent 1', amountXlm: 1, recipient: 'GABC', category: 'api',
      purpose: 'data, "premium" tier', via: 'auto-approved', hash: 'abc',
      explorerUrl: 'https://example.test/tx/abc', reasons: ['within policy'],
    },
  ]);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], AUDIT_CSV_COLUMNS.join(','));
  assert.match(lines[1], /"data, ""premium"" tier"/);

  const app = await startApp();
  try {
    await app.call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api', purpose: 'csv check' });
    const res = await fetch(`${app.base}/api/audit.csv`, { headers: { Authorization: 'Bearer test-admin' } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match(res.headers.get('content-disposition'), /allowance402-audit\.csv/);
    const text = await res.text();
    assert.match(text, /^id,at,kind,agentId,agentName,/);
    assert.match(text, /payment,default,Agent 1,1,/);
    assert.match(text, /csv check/);
  } finally {
    app.close();
  }
});

test('state file on disk contains no secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'a402-nosecret-'));
  const dataFile = join(dir, 'state.json');
  const app = await startApp({ dataFile });
  try {
    await app.call('POST', '/api/agent/pay', { amountXlm: 1, category: 'api' });
  } finally {
    app.close();
  }
  const raw = readFileSync(dataFile.replace(/\.json$/, '.db'), 'utf8');
  assert.doesNotMatch(raw, /SECRET|S[A-Z2-7]{55}/);
});
