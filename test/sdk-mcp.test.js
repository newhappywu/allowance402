import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Allowance402Client, Allowance402Error } from '../sdk/src/index.ts';

const TOKEN = 'test-agent-token';
const MCP_SERVER = fileURLToPath(new URL('../mcp/server.js', import.meta.url));

let server;
let base;
let client;
let lastPayBody = null;
let orderPolls = 0;

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

before(async () => {
  server = createServer((req, res) => {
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
          agentId: 'agent-1',
          name: 'test-agent',
          frozen: false,
          walletMode: 'custodial',
          asset: 'XLM',
          dailyLimit: 10,
          spentToday: 1.5,
          reservedToday: 0.5,
          remainingToday: 8,
          monthlyLimit: 100,
          spentThisMonth: 20,
          remainingThisMonth: 80,
          approvalThreshold: 1,
          perTxLimit: 5,
          balances: [{ asset: 'XLM', amount: 42 }],
        });
      }
      if (req.method === 'POST' && url === '/api/agent/quote') {
        return json(res, 200, {
          quote: {
            merchantId: body.merchantId ?? 'merchant-1',
            resource: body.resource ?? '/paid/data',
            priceMinor: 500000,
            amount: 0.05,
            asset: { code: 'XLM', issuer: null, decimals: 7, network: 'testnet' },
            recipient: 'GRECIPIENT',
            memo: 'quote-1',
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          },
        });
      }
      if (req.method === 'POST' && url === '/api/agent/pay') {
        lastPayBody = body;
        if (body.category === 'blocked') {
          return json(res, 403, {
            decision: 'denied',
            orderId: 'order-denied',
            reasons: ['category not allowed'],
          });
        }
        if ((body.amount ?? 0) >= 1) {
          return json(res, 202, {
            decision: 'needs_approval',
            orderId: 'order-pending',
            approvalId: 'approval-1',
            reasons: ['amount above approval threshold'],
          });
        }
        return json(res, 200, {
          decision: 'approved',
          orderId: 'order-settled',
          hash: 'abc123',
          explorerUrl: 'https://stellar.expert/explorer/testnet/tx/abc123',
        });
      }
      if (req.method === 'POST' && url === '/api/agent/buy-api') {
        return json(res, 200, {
          decision: 'approved',
          orderId: 'order-delivered',
          payment: { hash: 'def456' },
          apiResponse: { data: { answer: 42 } },
        });
      }
      const orderMatch = url.match(/^\/api\/orders\/(.+)$/);
      if (req.method === 'GET' && orderMatch) {
        const id = decodeURIComponent(orderMatch[1]);
        let status = 'settled';
        if (id === 'order-pending') {
          orderPolls += 1;
          status = orderPolls >= 3 ? 'delivered' : 'pending_approval';
        } else if (id === 'order-stuck') {
          status = 'pending_approval';
        } else if (id === 'order-delivered') {
          status = 'delivered';
        }
        return json(res, 200, {
          order: {
            id,
            status,
            amountMinor: 500000,
            asset: 'XLM',
            recipient: 'GRECIPIENT',
            category: 'api',
            purpose: 'test',
            taskId: 'task-1',
            hash: 'abc123',
            explorerUrl: 'https://stellar.expert/explorer/testnet/tx/abc123',
            approvalId: 'approval-1',
            delivery: status === 'delivered' ? { answer: 42 } : null,
            reasons: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        });
      }
      return json(res, 404, { error: 'not found' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  client = new Allowance402Client({ baseUrl: base, agentToken: TOKEN });
});

after(() => server.close());

test('SDK getBudget returns budget fields', async () => {
  const budget = await client.getBudget();
  assert.equal(budget.agentId, 'agent-1');
  assert.equal(budget.asset, 'XLM');
  assert.equal(budget.remainingToday, 8);
  assert.equal(budget.approvalThreshold, 1);
});

test('SDK getQuote unwraps the quote', async () => {
  const quote = await client.getQuote();
  assert.equal(quote.merchantId, 'merchant-1');
  assert.equal(quote.amount, 0.05);
  assert.equal(quote.asset.code, 'XLM');
});

test('SDK requestPayment returns 202 needs_approval and auto-generates idempotencyKey', async () => {
  const result = await client.requestPayment({
    amount: 2,
    recipient: 'GRECIPIENT',
    category: 'api',
    purpose: 'big purchase',
  });
  assert.equal(result.decision, 'needs_approval');
  assert.equal(result.orderId, 'order-pending');
  assert.equal(result.approvalId, 'approval-1');
  assert.ok(lastPayBody.idempotencyKey, 'idempotencyKey should be auto-generated');
});

test('SDK requestPayment returns 403 denied as a normal result', async () => {
  const result = await client.requestPayment({
    amount: 0.1,
    category: 'blocked',
    purpose: 'nope',
    idempotencyKey: 'fixed-key',
  });
  assert.equal(result.decision, 'denied');
  assert.deepEqual(result.reasons, ['category not allowed']);
  assert.equal(lastPayBody.idempotencyKey, 'fixed-key');
});

test('SDK throws Allowance402Error on non-business HTTP errors', async () => {
  const bad = new Allowance402Client({ baseUrl: base, agentToken: 'wrong' });
  await assert.rejects(
    () => bad.getBudget(),
    (err) => err instanceof Allowance402Error && err.status === 401,
  );
});

test('SDK buyApi returns payment and apiResponse data', async () => {
  const result = await client.buyApi({ taskId: 'task-1' });
  assert.equal(result.decision, 'approved');
  assert.equal(result.payment.hash, 'def456');
  assert.deepEqual(result.apiResponse.data, { answer: 42 });
});

test('SDK getOrderResult unwraps the order', async () => {
  const order = await client.getOrderResult('order-delivered');
  assert.equal(order.id, 'order-delivered');
  assert.equal(order.status, 'delivered');
});

test('SDK waitForOrder polls until a terminal status', async () => {
  orderPolls = 0;
  const order = await client.waitForOrder('order-pending', {
    intervalMs: 10,
    timeoutMs: 5000,
  });
  assert.equal(order.status, 'delivered');
  assert.ok(orderPolls >= 3);
});

test('SDK waitForOrder times out on a stuck order', async () => {
  await assert.rejects(
    () => client.waitForOrder('order-stuck', { intervalMs: 10, timeoutMs: 60 }),
    /Timed out/,
  );
});

/** Spawn the MCP server and return a tiny JSON-RPC client over stdio. */
function startMcp(env) {
  const child = spawn(process.execPath, [MCP_SERVER], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiters = new Map();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const waiter = waiters.get(msg.id);
      if (waiter) {
        waiters.delete(msg.id);
        waiter(msg);
      }
    }
  });
  let nextId = 1;
  return {
    child,
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`MCP timeout: ${method}`)), 5000);
        waiters.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    stop() {
      child.stdin.end();
      child.kill();
    },
  };
}

test('MCP server: initialize, tools/list (6 agent tools, no admin), tools/call get_budget', async () => {
  const mcp = startMcp({ ALLOWANCE402_URL: base, AGENT_TOKEN: TOKEN });
  try {
    const init = await mcp.call('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '0.0.1' },
    });
    assert.equal(init.result.serverInfo.name, 'allowance402');
    assert.ok(init.result.capabilities.tools !== undefined);

    mcp.notify('notifications/initialized');

    const ping = await mcp.call('ping');
    assert.deepEqual(ping.result, {});

    const list = await mcp.call('tools/list');
    const names = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['buy_api', 'get_budget', 'get_order_result', 'get_quote', 'request_payment', 'retry_delivery']);
    for (const tool of list.result.tools) {
      assert.ok(tool.inputSchema, `${tool.name} should have an inputSchema`);
      assert.equal(tool.inputSchema.type, 'object');
      assert.doesNotMatch(
        tool.name,
        /approve|freeze|unfreeze|policy|top_?up|admin|owner|set_|update_|delete/i,
        `${tool.name} looks like an admin tool`,
      );
    }

    const call = await mcp.call('tools/call', { name: 'get_budget', arguments: {} });
    assert.notEqual(call.result.isError, true);
    assert.equal(call.result.content[0].type, 'text');
    const budget = JSON.parse(call.result.content[0].text);
    assert.equal(budget.agentId, 'agent-1');
    assert.equal(budget.remainingToday, 8);
  } finally {
    mcp.stop();
  }
});

test('MCP server without AGENT_TOKEN returns isError explaining the config', async () => {
  const mcp = startMcp({ ALLOWANCE402_URL: base, AGENT_TOKEN: '' });
  try {
    await mcp.call('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
    mcp.notify('notifications/initialized');
    const call = await mcp.call('tools/call', { name: 'get_budget', arguments: {} });
    assert.equal(call.result.isError, true);
    assert.match(call.result.content[0].text, /AGENT_TOKEN/);
  } finally {
    mcp.stop();
  }
});
