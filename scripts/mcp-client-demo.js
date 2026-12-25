#!/usr/bin/env node
// v0.3.0 checklist 03: real MCP client end-to-end purchase on Stellar testnet.
//
// An MCP client (this script, speaking JSON-RPC over stdio to mcp/server.js,
// the same protocol an AI client uses) buys market data from an independent
// merchant process. Budget: 10 XLM/day, max 1 XLM per purchase, price 0.5.
//   A) auto-approved purchase -> delivered
//   B) owner lowers approval threshold -> needs_approval -> owner approves
//      -> retry_delivery delivers, exactly one payment
//   C) owner lowers daily budget below price -> denied, no payment
// Output: terminal session log + reconciliation table (docs/mcp-e2e-*.md),
// secrets never printed. Asset is XLM; stablecoin MCP purchase is marked
// pending acceptance in the report (merchant quotes XLM).
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTestnet } from './setup-testnet.js';
import { createApp } from '../src/server.js';
import { agentTokensFromEnv } from '../src/auth.js';
import { reconciliationRow } from './reconcile-row.js';

const lines = [];
const log = (s = '') => { console.log(s); lines.push(s); };

const { chain, env } = await setupTestnet();
if (chain.mode !== 'testnet') {
  console.error('ABORT: chain is not testnet; refusing to fake the demo.');
  process.exit(1);
}
const dir = mkdtempSync(join(tmpdir(), 'a402-mcp-e2e-'));
const merchantPort = 4023;
const merchantProc = spawn(process.execPath, ['scripts/merchant.js'], {
  env: { ...process.env, MERCHANT_PORT: String(merchantPort) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
merchantProc.stdout.on('data', (d) => log(`[merchant] ${String(d).trim()}`));
merchantProc.stderr.on('data', (d) => log(`[merchant!] ${String(d).trim()}`));
await new Promise((r) => setTimeout(r, 3000));

const app = createApp({
  chain,
  dataFile: join(dir, 'ledger.db'),
  envPath: join(dir, '.env'),
  merchantUrl: `http://127.0.0.1:${merchantPort}`,
  auth: { adminToken: env.ADMIN_TOKEN, agentTokens: agentTokensFromEnv(env) },
  policy: {
    dailyLimitXlm: 10, perTxLimitXlm: 1, approvalThresholdXlm: 1,
    monthlyLimitXlm: 100,
  },
});
await app.ready;
await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.server.address().port}`;
log(`Allowance402 server: ${base} (chain: ${chain.mode})`);
log(`Independent merchant: http://127.0.0.1:${merchantPort}/insight (0.5 XLM)`);

// --- MCP client over stdio -------------------------------------------------
const mcp = spawn(process.execPath, ['mcp/server.js'], {
  env: { ...process.env, ALLOWANCE402_URL: base, AGENT_TOKEN: env.AGENT_TOKEN },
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
  const t = setTimeout(() => reject(new Error(`MCP timeout ${method}`)), 60000);
  waiters.set(id, (m) => { clearTimeout(t); resolve(m); });
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
});
const tool = async (name, args = {}) => {
  log(`\n[MCP client -> tools/call] ${name} ${JSON.stringify(args)}`);
  const r = await rpc('tools/call', { name, arguments: args });
  const data = JSON.parse(r.result.content[0].text);
  log(`[MCP result] ${JSON.stringify(data, null, 1).slice(0, 1200)}`);
  return data;
};
const admin = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.ADMIN_TOKEN}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  log(`[owner] ${method} ${path} -> HTTP ${res.status} ${JSON.stringify(json).slice(0, 400)}`);
  return { status: res.status, json };
};

const rows = [];
// Reconciliation reads the final order record, not intermediate
// responses or constants (guide 02).
const finalOrder = async (orderId) => {
  const data = await tool('get_order_result', { orderId });
  return data.order ?? data;
};
try {
  const init = await rpc('initialize', {
    protocolVersion: '2024-11-05', capabilities: {},
    clientInfo: { name: 'allowance402-e2e-client', version: '0.3.0' },
  });
  log(`MCP initialize: server=${init.result.serverInfo.name} v${init.result.serverInfo.version}`);
  const list = await rpc('tools/list');
  log(`MCP tools: ${list.result.tools.map((t) => t.name).join(', ')}`);
  log('\n=== Scenario A: budget 10 XLM, max 1/purchase -> auto-approved ===');
  const budgetA = await tool('get_budget');
  const quoteA = await tool('get_quote');
  const buyA = await tool('buy_api', { idempotencyKey: `e2e-a-${Date.now()}` });
  const finalA = await finalOrder(buyA.orderId);
  rows.push(reconciliationRow('A auto', finalA, quoteA));

  log('\n=== Scenario B: owner lowers threshold to 0.1 -> approval -> delivery ===');
  await admin('POST', '/api/agents/default/policy', { approvalThresholdXlm: 0.1 });
  const buyB = await tool('buy_api', { idempotencyKey: `e2e-b-${Date.now()}` });
  if (buyB.decision !== 'needs_approval') throw new Error(`expected needs_approval, got ${JSON.stringify(buyB)}`);
  await admin('POST', `/api/approvals/${buyB.approvalId}/approve`);
  const deliveredB = await tool('retry_delivery', { orderId: buyB.orderId });
  const finalB = await finalOrder(buyB.orderId);
  rows.push(reconciliationRow('B approval', finalB, buyB.challenge ?? null));

  log('\n=== Scenario C: owner lowers daily budget to 1.1 -> over-budget denied ===');
  await admin('POST', '/api/agents/default/policy', { dailyLimitXlm: 1.1 });
  const buyC = await tool('buy_api', { idempotencyKey: `e2e-c-${Date.now()}` });
  const finalC = await finalOrder(buyC.orderId);
  rows.push(reconciliationRow('C denied', finalC));
  const budgetEnd = await tool('get_budget');

  log('\n=== Reconciliation ===');
  log('| scenario | price (minor) | order | tx hash | status | fee actual (stroops) |');
  log('|---|---|---|---|---|---|');
  for (const r of rows) log(`| ${r[0]} | ${r[1]} | ${r[2]} | ${r[3]} | ${r[4]} | ${r[5]} |`);
  log(`Remaining today (XLM): ${budgetEnd.remainingToday} (${budgetEnd.remainingTodayMinor ?? '待对账'} stroops)`);
  log('Asset: XLM on Stellar testnet. Stablecoin MCP purchase: PENDING acceptance (merchant quotes XLM).');

  const okA = finalA.status === 'delivered' && finalA.hash;
  const okB = deliveredB.status === 'delivered' && finalB.status === 'delivered';
  const okC = !finalC.hash && finalC.status === 'denied';
  writeFileSync('docs/mcp-e2e-session.md',
    `# MCP client end-to-end purchase — terminal session (v0.3.0 checklist 03)\n\n` +
    `Recorded ${new Date().toISOString()} against Stellar testnet, independent merchant process, ` +
    `MCP client over stdio. Secrets redacted (none printed).\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n`);
  log(`\nWrote docs/mcp-e2e-session.md`);
  if (!okA || !okB || !okC) { console.error('E2E FAILED', { okA, okB, okC }); process.exitCode = 1; }
  else log('E2E PASSED: auto + approval + denied scenarios verified on testnet.');
} finally {
  mcp.stdin.end(); mcp.kill();
  merchantProc.kill();
  app.server.close();
}
