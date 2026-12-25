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
//   assistant states a conclusion citing the delivered sourced dataset.
// Scenario 2: payment succeeds but delivery is interrupted (merchant
//   returns 503 once, simulated outage); retry_delivery recovers the data
//   with exactly one transaction hash.
// Data is a sourced dataset (src/fee-dataset.js): actual fees of the most
// recent Stellar testnet transactions, fetched from Horizon at delivery
// time with source URL, timestamp and method in the payload. If Horizon is
// unreachable the payload says available:false and no figures are reported
// or concluded from. Asset is XLM (testnet); no stablecoin claim.
// Output: artifacts/ai-task/<runId>/session.txt + result.json (desensitized,
// gitignored), docs/ai-task-demo.md, and docs/ai-task-demo.mp4 rendered from
// the saved log. Payment and video export are separate steps: --skip-render
// (or SKIP_RENDER=1) runs payments only, and a missing Python/Pillow/FFmpeg
// leaves the previous video untouched and labelled as a previous run; the
// saved log can be rendered later with `npm run render:ai-task -- --run
// <runId>` without any new transaction. Secrets/tokens are never printed
// and the log is scanned for them before anything is written.
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTestnet } from './setup-testnet.js';
import {
  DEMO_HELP, DOCS_VIDEO, VIDEO_TITLE, buildResultRecord, detectRenderDeps,
  formatMissingDeps, makeRunId, parseDemoArgs, renderSessionVideo,
  rerenderCommand, runPaths, videoStatusMarkdown,
} from './render-session-video.js';
import { createApp } from '../src/server.js';
import { createMerchant } from '../src/merchant.js';
import { createFeeDataset } from '../src/fee-dataset.js';
import { XLM_ASSET } from '../src/assets.js';
import { agentTokensFromEnv } from '../src/auth.js';

let demoOpts;
try {
  demoOpts = parseDemoArgs(process.argv.slice(2), process.env);
} catch (err) {
  console.error(`Error: ${err.message}\n\n${DEMO_HELP}`);
  process.exit(2);
}
if (demoOpts.help) {
  console.log(DEMO_HELP);
  process.exit(0);
}
const runId = makeRunId();
const paths = runPaths(runId);
// Preflight the export dependencies BEFORE spending anything, so a first
// run on a fresh machine learns about a missing Python/Pillow/FFmpeg up
// front instead of after the payments. The demo still runs either way:
// the log is saved and can be rendered later with no new transaction.
if (!demoOpts.skipRender) {
  const deps = detectRenderDeps();
  if (!deps.ok) {
    console.error('Note: video export dependencies are not ready yet; the demo');
    console.error('will still run and save its log, but no new video will be');
    console.error('produced this run (any existing docs/ai-task-demo.mp4 stays');
    console.error('labelled as a previous run). Use --skip-render to silence this.');
    console.error(formatMissingDeps(deps, {
      sessionPath: paths.sessionPath, rerender: rerenderCommand(runId),
    }));
  }
}

const lines = [];
const stamp = () => new Date().toISOString().slice(11, 19);
const log = (s = '') => { const line = s ? `[${stamp()}] ${s}` : ''; console.log(line); lines.push(line); };
const short = (h) => (h ? `${h.slice(0, 12)}...${h.slice(-6)}` : 'none');
// Log a delivered fee-dataset payload exactly as sourced: name, source URL
// and fetch time always; figures only when available:true, otherwise the
// recorded error and an explicit no-figures note (never invented numbers).
const logDataset = (data) => {
  log(`[merchant response] dataset="${data.dataset}" available=${data.available}`);
  log(`  source=${data.source?.name} url=${data.source?.url}`);
  log(`  generatedAt=${data.generatedAt}`);
  if (data.available) {
    log(`  count=${data.count} medianFee=${data.medianFeeStroops} stroops ` +
      `meanFee=${data.meanFeeStroops} minFee=${data.minFeeStroops} maxFee=${data.maxFeeStroops} ` +
      `totalFee=${data.totalFeeStroops} stroops`);
    log(`  window ledgers ${data.window.oldestLedger}..${data.window.newestLedger} ` +
      `(${data.window.oldestCreatedAt} .. ${data.window.newestCreatedAt})`);
    log(`  insight="${data.insight}"`);
  } else {
    log(`  error: ${data.error}`);
    log('  no figures reported: source unavailable, nothing invented.');
  }
};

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
  // Sourced dataset: actual fees of the most recent testnet transactions,
  // fetched from Horizon at delivery time (src/fee-dataset.js). Honours
  // HORIZON_URL like scripts/merchant.js. available:false if unreachable.
  data: createFeeDataset({
    horizonUrl: process.env.HORIZON_URL || undefined,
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
  log(`[run] runId=${runId} session log=${paths.sessionPath}`);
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
  logDataset(data);
  if (data.available) {
    log('[conclusion] Per-request agent payments are practical on Stellar:');
    log(`  across the ${data.count} most recent testnet transactions the median`);
    log(`  fee actually charged was ${data.medianFeeStroops} stroops ` +
      `(${data.medianFeeStroops / 1e7} XLM).`);
    log(`  Source: ${data.source.name} ${data.source.url}`);
    log(`  generatedAt=${data.generatedAt}.`);
  } else {
    log('[conclusion] The purchased dataset was unavailable at delivery time');
    log(`  (${data.error}); no fee conclusion is drawn and no figures are`);
    log(`  invented. Source attempted: ${data.source?.url}`);
    log(`  generatedAt=${data.generatedAt}.`);
  }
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
  logDataset(recoveredData);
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
  log('[note] Dataset is sourced from Horizon at delivery time (source URL,');
  log('  timestamp and method in the payload); available:false means the');
  log('  source was unreachable and no figures were reported.');

  // Desensitization gate: no token/secret values, no Stellar secret keys.
  const session = lines.join('\n');
  const secrets = Object.entries(env)
    .filter(([k, v]) => /(TOKEN|SECRET)/.test(k) && v && v.length >= 8)
    .map(([, v]) => v);
  if (secrets.some((v) => session.includes(v)) || /S[A-Z2-7]{55}/.test(session)) {
    throw new Error('secret material detected in session log; refusing to write demo artifacts');
  }

  // Save the desensitized log + result record under the run directory first:
  // rendering is a separate, repeatable step over this saved log and never
  // needs another payment. artifacts/ is gitignored.
  const recordedAt = new Date().toISOString();
  mkdirSync(paths.runDir, { recursive: true });
  writeFileSync(paths.sessionPath, `${session}\n`);

  let video;
  if (demoOpts.skipRender) {
    video = { status: 'skipped', path: null, generatedAt: null,
      detail: 'rendering skipped (--skip-render / SKIP_RENDER=1)' };
    console.log('Video rendering skipped (--skip-render / SKIP_RENDER=1);');
    console.log(`existing ${DOCS_VIDEO} (if any) is a previous run, not this one.`);
    console.log(`Render later from the saved log (no new payment): ${rerenderCommand(runId)}`);
  } else {
    // Render into the run directory; only a successful render replaces the
    // docs video, so a failure can never re-label an old video as this run.
    const render = renderSessionVideo({
      sessionPath: paths.sessionPath, outPath: paths.videoPath, title: VIDEO_TITLE,
    });
    if (render.ok) {
      copyFileSync(paths.videoPath, DOCS_VIDEO);
      video = { status: 'rendered', path: DOCS_VIDEO,
        generatedAt: new Date().toISOString(), detail: null };
      console.log(render.stdout || `Wrote ${paths.videoPath}`);
      console.log(`Updated ${DOCS_VIDEO} from run ${runId}.`);
    } else if (render.status === 'missing-deps') {
      video = { status: 'missing-deps', path: null, generatedAt: null,
        detail: `missing ${render.deps.missing.join(', ')}` };
      console.error(formatMissingDeps(render.deps, {
        sessionPath: paths.sessionPath, rerender: rerenderCommand(runId),
      }));
      console.error(`Video NOT updated: any existing ${DOCS_VIDEO} is a previous run.`);
      process.exitCode = 1;
    } else {
      video = { status: 'render-failed', path: null, generatedAt: null,
        detail: 'renderer failed; see console output' };
      console.error('Video render failed; existing video was NOT updated ' +
        `(${DOCS_VIDEO} remains a previous run).`);
      if (render.detail) console.error(render.detail);
      console.error(`Session log kept at ${paths.sessionPath}; re-render later ` +
        `(no new payment): ${rerenderCommand(runId)}`);
      process.exitCode = 1;
    }
  }

  const record = buildResultRecord({
    runId,
    recordedAt,
    orders: [
      { scenario: 'price rises 0.5 -> 0.7 over the 0.6 cap', ...denied },
      { scenario: 'buy at 0.5 within contract', ...bought },
      { scenario: 'paid, delivery interrupted, retry_delivery', ...interrupted },
    ],
    dataset: data,
    video,
  });
  writeFileSync(paths.resultPath, `${JSON.stringify(record, null, 2)}\n`);

  const conclusion = data.available
    ? `per-request agent payments are practical on Stellar — across the ` +
      `${data.count} most recent testnet transactions the median fee actually ` +
      `charged was ${data.medianFeeStroops} stroops ` +
      `(${data.medianFeeStroops / 1e7} XLM). Source: ${data.source.name}, ` +
      `${data.source.url}, generatedAt=${data.generatedAt}.`
    : `the purchased dataset was unavailable at delivery time ` +
      `(${data.error}), so no fee conclusion is drawn and no figures are ` +
      `invented. Source attempted: ${data.source?.url}, ` +
      `generatedAt=${data.generatedAt}.`;

  const md = `# AI research-assistant task demo (guide 05) — Stellar testnet

Recorded ${recordedAt} by \`npm run demo:ai-task\`
(\`scripts/ai-task-demo.js\`), run \`${runId}\`: an MCP client acting as a
research assistant buys data under a budget on Stellar **testnet** (asset
**XLM**; stablecoin purchase remains pending acceptance and XLM is not
presented as USDC).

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
- **Data:** sourced dataset \`${data.dataset}\` — actual fees of the most
  recent Stellar testnet transactions, fetched from Horizon at delivery
  time (\`src/fee-dataset.js\`), with source URL, \`generatedAt\` timestamp
  and aggregation method in the payload so the numbers can be recomputed.
  This run: available=${data.available}, source ${data.source?.url},
  generatedAt=${data.generatedAt}${data.available
    ? `, count=${data.count}, medianFee=${data.medianFeeStroops} stroops`
    : `, error: ${data.error} (no figures reported)`}.

## Evidence

| scenario | order | result | tx hash |
|---|---|---|---|
| price rises 0.5 → 0.7 over the 0.6 cap | ${denied.orderId} | denied, 0.1 XLM above authorized maximum, budget unchanged | none |
| buy at 0.5 within contract | ${bought.orderId} | delivered | [${bought.hash}](https://stellar.expert/explorer/testnet/tx/${bought.hash}) |
| paid, delivery interrupted (503), \`retry_delivery\` | ${interrupted.orderId} | delivered after retry, **one** hash before and after | [${interrupted.hash}](https://stellar.expert/explorer/testnet/tx/${interrupted.hash}) |

**Conclusion given to the user:** ${conclusion}

## Run artifacts & video export

- Run ID: \`${runId}\`
- Desensitized session log: \`${paths.sessionPath}\` (repo-root-relative;
  \`artifacts/\` is gitignored, so run products are not committed)
- Result record (orders/hashes/status, no secrets): \`${paths.resultPath}\`
- Re-render the video from the saved log only — no new payment or
  transaction: \`${rerenderCommand(runId)}\`
  (needs Python 3 + Pillow + FFmpeg; \`--skip-render\` / \`SKIP_RENDER=1\`
  separates the payment flow from video export)

${videoStatusMarkdown({ status: video.status, runId, generatedAt: video.generatedAt, detail: video.detail })}

## Terminal session

\`\`\`
${session}
\`\`\`
`;
  writeFileSync('docs/ai-task-demo.md', md);
  console.log(`Wrote docs/ai-task-demo.md (run ${runId})`);
  console.log(`Session log: ${paths.sessionPath}`);
  console.log(`Result record: ${paths.resultPath}`);
  console.log(`Video status: ${video.status}`);
  console.log(`Hashes: delivered=${bought.hash} recovered=${interrupted.hash}`);
} finally {
  mcp.stdin.end(); mcp.kill();
  merchant.server.close();
  app.server.close();
}
