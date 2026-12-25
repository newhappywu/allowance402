// Scripted end-to-end demo against Stellar testnet — one command verifies
// the headline features with real testnet transactions:
//   1. auth separation       -> no token 401, agent token on admin route 403
//   2. small agent payment   -> auto-approved, real tx (idempotency key)
//   3. idempotent retry      -> same order, no second payment
//   4. large payment         -> approval queue, owner approves, real tx
//   5. paid API via independent merchant -> 402 -> pay -> delivery
//   6. replay tx hash        -> rejected by merchant
//   7. second agent          -> own wallet/policy/token, pays independently
//   8. kill switch           -> frozen agent denied, unfreeze restores
//   9. allowance refill      -> owner tops wallet back up to cap, real tx
//  10. stablecoin payment    -> testnet USD (bound issuer) to merchant
//  11. SDK purchase          -> TypeScript SDK with agent token only
//  12. cost report + CSVs    -> by agent/task/merchant, ledger export
//  13. restart persistence   -> SQLite ledger survives, totals reconcile
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTestnet } from './setup-testnet.js';
import { createApp } from '../src/server.js';
import { createMerchant } from '../src/merchant.js';
import { XLM_ASSET, usdAsset } from '../src/assets.js';
import { agentTokensFromEnv } from '../src/auth.js';
import { Allowance402Client } from '../sdk/src/index.ts';

const { chain, env } = await setupTestnet();
const dir = mkdtempSync(join(tmpdir(), 'a402-demo-'));
const dataFile = join(dir, 'ledger.db');
const envPath = join(dir, '.env');
const adminToken = env.ADMIN_TOKEN;
const agentToken = env.AGENT_TOKEN;

// Independent merchant process (separate HTTP server, own challenge store).
const merchant = createMerchant({
  chain,
  recipient: chain.accounts.merchant,
  priceMinor: 5_000_000,
  asset: XLM_ASSET,
});
await new Promise((resolve) => merchant.server.listen(0, '127.0.0.1', resolve));
const merchantUrl = `http://127.0.0.1:${merchant.server.address().port}`;

async function boot() {
  const app = createApp({
    chain,
    dataFile,
    envPath,
    merchantUrl,
    auth: { adminToken, agentTokens: agentTokensFromEnv(env) },
  });
  await app.ready;
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  return { ...app, base: `http://127.0.0.1:${app.server.address().port}` };
}

let { server, base } = await boot();
console.log(`\nDemo server: ${base} (chain: ${chain.mode}, merchant: ${merchantUrl})`);
console.log(`Ledger: ${dataFile}\n`);

async function call(method, path, body, token = adminToken, headers = {}) {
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
}
const step = (n, text) => console.log(`\n${n}) ${text}`);
const show = (r) => console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json));

try {
  step(1, 'Auth separation: no token, then agent token on an admin route…');
  show(await call('GET', '/api/state', null, null));
  show(await call('POST', '/api/agents/default/freeze', { frozen: true }, agentToken));

  step(2, 'Agent pays 1 XLM (auto-approved, idempotency key demo-pay-1)…');
  let r = await call('POST', '/api/agent/pay', {
    amountXlm: 1, category: 'api', purpose: 'demo: small auto-approved payment',
    taskId: 'demo-task', idempotencyKey: 'demo-pay-1',
  }, agentToken);
  show(r);

  step(3, 'Retry the same idempotency key — same order, no second payment…');
  r = await call('POST', '/api/agent/pay', {
    amountXlm: 1, category: 'api', purpose: 'demo: small auto-approved payment',
    taskId: 'demo-task', idempotencyKey: 'demo-pay-1',
  }, agentToken);
  show(r);

  step(4, 'Agent tries 10 XLM (above threshold) -> queue; owner approves…');
  r = await call('POST', '/api/agent/pay', {
    amountXlm: 10, category: 'compute', purpose: 'demo: large payment',
    taskId: 'demo-task', idempotencyKey: 'demo-pay-big',
  }, agentToken);
  show(r);
  r = await call('POST', `/api/approvals/${r.json.approvalId}/approve`, {});
  show(r);

  step(5, 'Agent buys paid API from the independent merchant (402 -> pay -> deliver)…');
  r = await call('POST', '/api/agent/buy-api', { idempotencyKey: 'demo-buy-1', taskId: 'demo-task' }, agentToken);
  show(r);
  const paidHash = r.json?.hash;

  if (paidHash) {
    step(6, 'Replay the same tx hash at the merchant…');
    const replay = await fetch(`${merchantUrl}/insight`, {
      headers: { 'X-Payment-Tx': paidHash },
    });
    console.log(`   -> HTTP ${replay.status}`, JSON.stringify(await replay.json()));
  }

  step(7, 'Create second agent (own wallet + token), it pays 1 XLM…');
  r = await call('POST', '/api/agents', {
    name: 'Research bot', hotWalletCapXlm: 40,
    policy: { dailyLimitXlm: 10, perTxLimitXlm: 8, approvalThresholdXlm: 2, monthlyLimitXlm: 100 },
  });
  const bot = r.json.agent;
  const botToken = r.json.agentToken;
  console.log(`   -> HTTP ${r.status} agent=${bot.id} wallet=${bot.publicKey} mode=${r.json.walletMode}`);
  r = await call('POST', '/api/agent/pay', {
    amountXlm: 1, category: 'data', purpose: 'demo: research bot payment',
    idempotencyKey: 'demo-bot-1',
  }, botToken);
  show(r);

  step(8, 'Kill switch: freeze Research bot, payment denied; unfreeze…');
  await call('POST', `/api/agents/${bot.id}/freeze`, { frozen: true });
  show(await call('POST', '/api/agent/pay', {
    amountXlm: 1, category: 'data', idempotencyKey: 'demo-bot-frozen',
  }, botToken));
  await call('POST', `/api/agents/${bot.id}/unfreeze`, {});
  console.log('   -> unfrozen');

  step(9, 'Owner refills default agent wallet back up to the 100 XLM cap…');
  show(await call('POST', '/api/agents/default/refill', {}));

  if (chain.usdIssuer) {
    step(10, 'Stablecoin: agent pays 2 testnet USD (issuer-bound) to merchant…');
    // Register the USD merchant binding first (trusted directory).
    await call('POST', '/api/merchants', {
      name: 'Demo merchant (USD)', address: chain.accounts.merchant,
      category: 'api', service: 'usd-insight', asset: usdAsset(chain.usdIssuer),
    });
    r = await call('POST', '/api/agent/pay', {
      amount: '2', asset: usdAsset(chain.usdIssuer), category: 'api',
      purpose: 'demo: stablecoin payment', taskId: 'demo-task',
      idempotencyKey: 'demo-usd-1',
    }, agentToken);
    show(r);
  }

  step(11, 'TypeScript SDK purchase with agent token only…');
  const sdk = new Allowance402Client({ baseUrl: base, agentToken });
  const budget = await sdk.getBudget();
  console.log('   budget:', JSON.stringify(budget));
  const sdkResult = await sdk.buyApi({ idempotencyKey: 'demo-sdk-1', taskId: 'demo-task' });
  console.log('   buyApi:', JSON.stringify(sdkResult));

  step(12, 'Cost report by agent + ledger CSV…');
  r = await call('GET', '/api/reports/costs?groupBy=agent');
  console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json.groups));
  const csvRes = await fetch(`${base}/api/ledger.csv`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const csv = await csvRes.text();
  console.log(`   -> ledger CSV HTTP ${csvRes.status}, ${csv.trim().split('\r\n').length} lines`);

  step(13, 'Restart server — SQLite ledger must survive and reconcile…');
  server.close();
  ({ server, base } = await boot());
  const state = await call('GET', '/api/state');
  console.log(
    `   -> agents=${state.json.agents.length}, spentToday=${state.json.spentTodayXlm} XLM, ` +
    `orders=${state.json.orders.length}, audit=${state.json.audit.length}, ` +
    `balances=${JSON.stringify(state.json.balances)}`,
  );
  console.log('\nDemo complete.');
} finally {
  server.close();
  merchant.server.close();
}
