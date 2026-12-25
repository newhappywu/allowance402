// Scripted end-to-end demo against Stellar testnet:
//   1. setup accounts if needed
//   2. small agent payment  -> auto-approved, real testnet tx
//   3. large agent payment  -> blocked for owner approval, owner approves, tx
//   4. paid API             -> HTTP 402 -> pay -> retry with proof -> 200
//   5. replay same tx hash  -> rejected
import { setupTestnet } from './setup-testnet.js';
import { createApp } from '../src/server.js';

const { chain } = await setupTestnet();
const { server } = createApp({ chain });
await new Promise((resolve) => server.listen(0, resolve));
const base = `http://127.0.0.1:${server.address().port}`;
console.log(`\nDemo server: ${base} (chain mode: ${chain.mode})\n`);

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

  const state = await call('GET', '/api/state');
  console.log('\nFinal state: spent today =', state.json.spentTodayXlm, 'XLM; balances =', state.json.balances);
  console.log('Demo complete.');
} finally {
  server.close();
}
