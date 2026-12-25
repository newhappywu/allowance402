// Scripted end-to-end demo against Stellar testnet — one command verifies
// every headline feature with real testnet transactions:
//   1. small agent payment   -> auto-approved, real tx
//   2. large agent payment   -> blocked for owner approval, owner approves, tx
//   3. paid API              -> HTTP 402 -> pay -> retry with proof -> 200
//   4. replay same tx hash   -> rejected
//   5. second agent          -> own policy/cap, pays independently
//   6. kill switch           -> frozen agent denied, unfreeze restores
//   7. allowance refill      -> owner tops hot wallet back up to cap, real tx
//   8. audit CSV export      -> ledger download
//   9. restart persistence   -> state survives a server restart
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupTestnet } from './setup-testnet.js';
import { createApp } from '../src/server.js';

const { chain } = await setupTestnet();
const dataFile = join(mkdtempSync(join(tmpdir(), 'a402-demo-')), 'state.json');

async function boot() {
  const { server } = createApp({ chain, dataFile });
  await new Promise((resolve) => server.listen(0, resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

let { server, base } = await boot();
console.log(`\nDemo server: ${base} (chain mode: ${chain.mode}, state: ${dataFile})\n`);

async function call(method, path, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

try {
  console.log('1) Agent pays 1 XLM for an API call (under 5 XLM threshold)…');
  let r = await call('POST', '/api/agent/pay', {
    amountXlm: 1,
    category: 'api',
    purpose: 'demo: small auto-approved payment',
  });
  console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json));

  console.log('\n2) Agent tries to pay 10 XLM (above threshold)…');
  r = await call('POST', '/api/agent/pay', {
    amountXlm: 10,
    category: 'compute',
    purpose: 'demo: large payment needing owner approval',
  });
  console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json));
  const approvalId = r.json.approvalId;

  console.log('\n3) Owner approves the queued payment…');
  r = await call('POST', `/api/approvals/${approvalId}/approve`);
  console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json));

  console.log('\n4) Agent buys the paid API (402 -> pay -> retry)…');
  r = await call('POST', '/api/agent/buy-api');
  console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json, null, 2));
  const paidHash = r.json?.payment?.hash;

  if (paidHash) {
    console.log('\n5) Replaying the same tx hash against the paid API…');
    r = await call('GET', '/api/paid/insight', null, { 'X-Payment-Tx': paidHash });
    console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json));
  }

  console.log('\n6) Create a second agent with its own policy + cap, it pays 1 XLM…');
  r = await call('POST', '/api/agents', {
    name: 'Research bot',
    hotWalletCapXlm: 40,
    policy: { dailyLimitXlm: 10, perTxLimitXlm: 8, approvalThresholdXlm: 2 },
  });
  const botId = r.json.agent.id;
  console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json.agent));
  r = await call('POST', '/api/agent/pay', {
    agentId: botId, amountXlm: 1, category: 'data', purpose: 'demo: research bot payment',
  });
  console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json));

  console.log('\n7) Kill switch: freeze Research bot, payment must be denied…');
  await call('POST', `/api/agents/${botId}/freeze`, { frozen: true });
  r = await call('POST', '/api/agent/pay', {
    agentId: botId, amountXlm: 1, category: 'data', purpose: 'demo: should be denied while frozen',
  });
  console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json));
  await call('POST', `/api/agents/${botId}/unfreeze`);
  console.log('   -> unfrozen again');

  console.log('\n8) Owner refills the hot wallet back up to the 100 XLM cap…');
  r = await call('POST', '/api/agents/default/refill', {});
  console.log(`   -> HTTP ${r.status}`, JSON.stringify(r.json));

  console.log('\n9) Audit log CSV export…');
  const csvRes = await fetch(`${base}/api/audit.csv`);
  const csv = await csvRes.text();
  console.log(`   -> HTTP ${csvRes.status}, ${csv.trim().split('\r\n').length} lines (header + events)`);

  console.log('\n10) Restart the server — state must survive…');
  server.close();
  ({ server, base } = await boot());
  const state = await call('GET', '/api/state');
  console.log(
    `   -> agents=${state.json.agents.length}, spentToday=${state.json.spentTodayXlm} XLM, ` +
      `audit events=${state.json.audit.length}, balances=${JSON.stringify(state.json.balances)}`,
  );
  console.log('\nDemo complete.');
} finally {
  server.close();
}
