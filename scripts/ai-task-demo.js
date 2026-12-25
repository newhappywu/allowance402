#!/usr/bin/env node
// Guide 05: research-assistant task over MCP on Stellar testnet.
//
// Task: "Within a 5 XLM/day budget and at most 0.6 XLM for this purchase,
// buy one timestamped dataset and give me one conclusion with its source."
// The assistant (this MCP client, tool choices and reasons printed) runs:
//   get_budget -> get_quote -> buy_api (purchase contract, guide 04)
// Scenario 1: merchant reprices 0.5 -> 0.7 between quote and buy; the
//   contract denies it (0.1 above the authorized maximum), nothing is
//   reserved or paid. Price restored to 0.5: purchase delivered, the
//   assistant states a conclusion citing the delivered sample data.
// Scenario 2: payment succeeds but delivery is interrupted (merchant
//   returns 503 once, simulated outage); retry_delivery recovers the data
//   with exactly one transaction hash.
// Data is a FIXED SAMPLE dataset, labelled as such in the payload — not
// live market data. Asset is XLM (testnet); no stablecoin claim.
// Output: docs/ai-task-demo.md + docs/ai-task-demo.mp4 (rendered terminal
// session). Secrets/tokens are never printed and the log is scanned for
// them before anything is written.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTestnet } from './setup-testnet.js';
import { createApp } from '../src/server.js';
import { createMerchant } from '../src/merchant.js';
import { XLM_ASSET } from '../src/assets.js';
import { agentTokensFromEnv } from '../src/auth.js';

const lines = [];
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (s = '') => { const line = s ? `[${stamp()}] ${s}` : ''; console.log(line); lines.push(line); };
const short = (h) => (h ? `${h.slice(0, 12)}...${h.slice(-6)}` : 'none');

const { chain, env } = await setupTestnet();
if (chain.mode !== 'testnet') {
  console.error('ABORT: chain is not testnet; refusing to fake the demo.');
  process.exit(1);
}

// Independent merchant HTTP service: own port, verifies settlement on
// Horizon, shares no ledger with the wallet server. It is started by this
// script (same process) only so repricing / the delivery outage can be
// simulated deterministically; both simulations are labelled in the log.
const merchant = createMerchant({
  chain,
  recipient: chain.accounts.merchant,
  priceMinor: 5_000_000, // 0.5 XLM
  asset: XLM_ASSET,
  resource: '/insight',
  data: () => ({
    dataset: 'fixed sample data (not live)',
    sample: true,
    generatedAt: new Date().toISOString(),
    source: 'allowance402 independent merchant (testnet sample data)',
    metric: { name: 'sample settlement latency', valueSeconds: 5, feeStroops: 100 },
    insight:
      'Stellar settles in ~5 seconds for a fraction of a cent, which makes ' +
      'per-request agent payments practical where card rails are not.',
  }),
});
await new Promise((r) => merchant.server.listen(0, '127.0.0.1', r));
const merchantUrl = `http://127.0.0.1:${merchant.server.address().port}`;

const dir = mkdtempSync(join(tmpdir(), 'a402-ai-task-'));
const app = createApp({
  chain,
  dataFile: join(dir, 'ledger.db'),
  envPath: join(dir, '.env'),
  merchantUrl,
  auth: { adminToken: env.ADMIN_TOKEN, agentTokens: agentTokensFromEnv(env) },
  policy: { dailyLimitXlm: 5, perTxLimitXlm: 5, approvalThresholdXlm: 1, monthlyLimitXlm: 100 },
});
await app.ready;
await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${app.server.address().port}`;

// --- MCP client over stdio (same protocol an AI client uses) ---------------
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
  const t = setTimeout(() => reject(new Error(`MCP timeout ${method}`)), 90000);
  waiters.set(id, (m) => { clearTimeout(t); resolve(m); });
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
});
const tool = async (name, args = {}) => {
  log(`[MCP tool call] ${name} ${JSON.stringify(args)}`);
  const r = await rpc('tools/call', { name, arguments: args });
  return JSON.parse(r.result.content[0].text);
};

const evidence = {};
try {
  log('=== Allowance402 AI task demo - Stellar TESTNET, asset XLM ===');
  log('[user task] Research assistant: within 5 XLM/day and at most 0.6 XLM');
  log('  for this purchase, buy one timestamped dataset and give one');
  log('  conclusion with its source.');
  const init = await rpc('initialize', {
    protocolVersion: '2024-11-05', capabilities: {},
    clientInfo: { name: 'allowance402-research-assistant-demo', version: '0.3.0' },
  });
  const list = await rpc('tools/list');
  log(`[MCP] server=${init.result.serverInfo.name} tools=${list.result.tools.map((t) => t.name).join(',')}`);

  log('[assistant] First check the budget before spending: get_budget.');
  const budget = await tool('get_budget');
  log(`[tool result] dailyLimit=${budget.dailyLimit} XLM remainingToday=${budget.remainingToday} XLM`);
  log(`  approvalThreshold=${budget.approvalThreshold} XLM frozen=${budget.frozen}`);

  log('[assistant] Then price the dataset: get_quote.');
  const quote = await tool('get_quote');
  log(`[tool result] quote price=${quote.priceMinor / 1e7} XLM asset=${quote.asset.code}` +
    ` network=${quote.asset.network} resource=${quote.resource}`);
  log(`  merchant=${quote.recipient} expiresAt=${quote.expiresAt}`);
  if (quote.priceMinor > 6_000_000) throw new Error('initial quote already over the 0.6 cap');

  const contract = {
    maxAmountMinor: 6_000_000, // 0.6 XLM authorized maximum for THIS purchase
    expectedAsset: { network: quote.asset.network, code: quote.asset.code, issuer: quote.asset.issuer },
    expectedMerchant: quote.recipient,
    resource: quote.resource,
  };
  log('[assistant] 0.5 XLM is within my 0.6 cap. Buying with a purchase');
  log('  contract so a repriced quote cannot exceed the authorization.');

  log('=== Scenario 1a: merchant reprices 0.5 -> 0.7 before the buy ===');
  merchant.state.priceMinor = 7_000_000;
  log('[merchant] price changed to 0.7 XLM (simulated repricing)');
  const denied = await tool('buy_api', { ...contract, idempotencyKey: `ai-task-denied-${Date.now()}` });
  log(`[tool result] decision=${denied.decision} status=${denied.status} order=${denied.orderId}`);
  log(`  reason: ${denied.reasons?.[0]}`);
  log(`  new quote=${denied.quote.priceMinor / 1e7} XLM hash=${short(denied.hash)}`);
  const budgetAfterDeny = await tool('get_budget');
  log(`[tool result] remainingToday=${budgetAfterDeny.remainingToday} XLM (unchanged, nothing reserved/paid)`);
  evidence.denied = denied;
  if (denied.decision !== 'denied' || denied.hash) throw new Error('over-cap purchase was not denied');
  if (budgetAfterDeny.remainingToday !== budget.remainingToday) throw new Error('budget moved on denial');

  log('=== Scenario 1b: price back to 0.5, buy within the contract ===');
  merchant.state.priceMinor = 5_000_000;
  log('[merchant] price restored to 0.5 XLM');
  const bought = await tool('buy_api', { ...contract, idempotencyKey: `ai-task-buy-${Date.now()}` });
  const data = bought.apiResponse?.data ?? bought.delivery;
  log(`[tool result] decision=${bought.decision} status=${bought.status} order=${bought.orderId}`);
  log(`  paid=${bought.amountMinor / 1e7} XLM tx=${bought.hash}`);
  log(`  explorer=${bought.explorerUrl}`);
  log(`[merchant response] dataset="${data.dataset}" generatedAt=${data.generatedAt}`);
  log(`  metric=${data.metric.name}: ${data.metric.valueSeconds}s, fee ${data.metric.feeStroops} stroops`);
  log(`  insight="${data.insight}"`);
  log(`[conclusion] Per-request agent payments are practical on Stellar:`);
  log(`  the purchased sample reports ~${data.metric.valueSeconds}s settlement at a`);
  log(`  ${data.metric.feeStroops}-stroop fee. Source: ${data.source},`);
  log(`  generatedAt=${data.generatedAt} (fixed sample data, not live).`);
  evidence.bought = bought;
  if (bought.status !== 'delivered' || !bought.hash) throw new Error('purchase not delivered');

  log('=== Scenario 2: paid, delivery interrupted, retry_delivery ===');
  merchant.state.failDeliveries = 1;
  log('[merchant] delivery outage simulated: next redemption returns 503');
  const interrupted = await tool('buy_api', { ...contract, idempotencyKey: `ai-task-retry-${Date.now()}` });
  log(`[tool result] status=${interrupted.status} order=${interrupted.orderId}`);
  log(`  paid tx=${interrupted.hash} (payment settled, data not delivered)`);
  if (interrupted.status !== 'paid_pending_delivery' || !interrupted.hash) {
    throw new Error(`expected paid_pending_delivery, got ${interrupted.status}`);
  }
  log('[assistant] Already paid - retry delivery on the same order,');
  log('  never pay again: retry_delivery.');
  const recovered = await tool('retry_delivery', { orderId: interrupted.orderId });
  const finalOrder = await tool('get_order_result', { orderId: interrupted.orderId });
  const recoveredData = recovered.apiResponse?.data ?? recovered.delivery;
  log(`[tool result] status=${recovered.status} tx=${recovered.hash}`);
  log(`  same single hash as before retry: ${recovered.hash === interrupted.hash}`);
  log(`[merchant response] dataset="${recoveredData.dataset}" generatedAt=${recoveredData.generatedAt}`);
  evidence.interrupted = interrupted;
  evidence.recovered = recovered;
  if (recovered.status !== 'delivered' || recovered.hash !== interrupted.hash
      || finalOrder.hash !== interrupted.hash) {
    throw new Error('delivery recovery failed or hash changed');
  }

  const budgetEnd = await tool('get_budget');
  log(`[tool result] remainingToday=${budgetEnd.remainingToday} XLM spentToday=${budgetEnd.spentToday} XLM`);
  log('=== Summary ===');
  log(`denied over cap : order=${denied.orderId} quote=0.7 max=0.6 hash=none`);
  log(`delivered       : order=${bought.orderId} paid=0.5 XLM tx=${short(bought.hash)}`);
  log(`recovered       : order=${interrupted.orderId} paid=0.5 XLM tx=${short(interrupted.hash)} (one hash)`);
  log('[note] Asset is XLM on Stellar testnet. Stablecoin purchase is');
  log('  pending acceptance; XLM is not presented as USDC.');
  log('[note] Dataset is fixed sample data, labelled in the payload.');

  // Desensitization gate: no token/secret values, no Stellar secret keys.
  const session = lines.join('\n');
  const secrets = Object.entries(env)
    .filter(([k, v]) => /(TOKEN|SECRET)/.test(k) && v && v.length >= 8)
    .map(([, v]) => v);
  if (secrets.some((v) => session.includes(v)) || /S[A-Z2-7]{55}/.test(session)) {
    throw new Error('secret material detected in session log; refusing to write demo artifacts');
  }

  const md = `# AI research-assistant task demo (guide 05) — Stellar testnet

Recorded ${new Date().toISOString()} by \`npm run demo:ai-task\`
(\`scripts/ai-task-demo.js\`): an MCP client acting as a research assistant
buys data under a budget on Stellar **testnet** (asset **XLM**; stablecoin
purchase remains pending acceptance and XLM is not presented as USDC).

- **Task:** within 5 XLM/day and at most 0.6 XLM for this purchase, buy one
  timestamped dataset and give one conclusion with its source.
- **Tool selection shown:** \`get_budget\` → \`get_quote\` → \`buy_api\` with a
  purchase contract (\`maxAmountMinor=6000000\`, expected asset/merchant/
  resource from the quote) → \`retry_delivery\` → \`get_order_result\`.
  This is a scripted MCP client with its reasoning printed in the log; it
  proves the protocol flow a model client drives, and is not claimed to be
  an external LLM product integration.
- **Merchant:** independent HTTP service (own port, verifies settlement on
  Horizon, shares no ledger with the wallet server), started by the demo
  script so repricing and the delivery outage can be simulated
  deterministically. Both simulations are labelled in the log.
- **Data:** fixed **sample** dataset, labelled \`fixed sample data (not
  live)\` in the payload, with a \`generatedAt\` timestamp. Not live data.

## Evidence

| scenario | order | result | tx hash |
|---|---|---|---|
| price rises 0.5 → 0.7 over the 0.6 cap | ${denied.orderId} | denied, 0.1 XLM above authorized maximum, budget unchanged | none |
| buy at 0.5 within contract | ${bought.orderId} | delivered | [${bought.hash}](https://stellar.expert/explorer/testnet/tx/${bought.hash}) |
| paid, delivery interrupted (503), \`retry_delivery\` | ${interrupted.orderId} | delivered after retry, **one** hash before and after | [${interrupted.hash}](https://stellar.expert/explorer/testnet/tx/${interrupted.hash}) |

**Conclusion given to the user:** per-request agent payments are practical
on Stellar — the purchased sample reports ~5s settlement at a 100-stroop
fee. Source: ${data.source}, generatedAt=${data.generatedAt} (fixed sample
data, not live).

Video: [ai-task-demo.mp4](ai-task-demo.mp4) — rendered terminal session
(desensitized; no tokens, keys or .env content), generated by
\`scripts/render-terminal-video.py\` from the session below.

## Terminal session

\`\`\`
${session}
\`\`\`
`;
  writeFileSync('docs/ai-task-demo.md', md);
  const sessionFile = join(dir, 'session.txt');
  writeFileSync(sessionFile, `${session}\n`);
  const render = spawnSync('python3', [
    'scripts/render-terminal-video.py', sessionFile,
    'docs/ai-task-demo.mp4', 'Allowance402 AI task demo (testnet, sample data)',
  ], { encoding: 'utf8' });
  if (render.status === 0) {
    console.log(render.stdout.trim());
  } else {
    console.error('Video render failed (session log above is the fallback record):');
    console.error((render.stderr || '').slice(-2000));
    process.exitCode = 1;
  }
  console.log('Wrote docs/ai-task-demo.md');
  console.log(`Hashes: delivered=${bought.hash} recovered=${interrupted.hash}`);
} finally {
  mcp.stdin.end(); mcp.kill();
  merchant.server.close();
  app.server.close();
}
