// Create owner / agent / merchant Stellar TESTNET accounts, fund them via
// Friendbot, cap the agent hot wallet, and write secrets to local .env
// (gitignored, mode 600). Secret keys are never printed.
import { writeFileSync, existsSync, chmodSync } from 'node:fs';
import { loadEnv, ENV_PATH } from '../src/env.js';
import { StellarTestnetChain, explorerTxUrl } from '../src/chain.js';

const HOT_WALLET_CAP_XLM = 100; // agent wallet target balance after sweep

async function friendbot(publicKey) {
  const res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`Friendbot failed for ${publicKey}: HTTP ${res.status}`);
  return res.json();
}

export async function setupTestnet({ force = false } = {}) {
  const existing = loadEnv();
  if (existing.AGENT_SECRET && existing.OWNER_SECRET && existing.MERCHANT_PUBLIC && !force) {
    const chain = await new StellarTestnetChain({
      ownerSecret: existing.OWNER_SECRET,
      agentSecret: existing.AGENT_SECRET,
      merchantPublic: existing.MERCHANT_PUBLIC,
    }).init();
    console.log('Existing .env found — reusing testnet accounts (use --force to recreate).');
    console.log('Owner   :', chain.accounts.owner);
    console.log('Agent   :', chain.accounts.agent);
    console.log('Merchant:', chain.accounts.merchant);
    return { chain, created: false };
  }

  const sdk = await import('@stellar/stellar-sdk');
  const owner = sdk.Keypair.random();
  const agent = sdk.Keypair.random();
  const merchant = sdk.Keypair.random();

  console.log('Funding testnet accounts via Friendbot…');
  for (const kp of [owner, agent, merchant]) {
    await friendbot(kp.publicKey());
    console.log('  funded', kp.publicKey());
  }

  const envText =
    [
      '# Allowance402 Stellar TESTNET accounts — local only, never commit.',
      `OWNER_SECRET=${owner.secret()}`,
      `AGENT_SECRET=${agent.secret()}`,
      `MERCHANT_SECRET=${merchant.secret()}`,
      `MERCHANT_PUBLIC=${merchant.publicKey()}`,
      'HORIZON_URL=https://horizon-testnet.stellar.org',
      '',
    ].join('\n');
  writeFileSync(ENV_PATH, envText, { mode: 0o600 });
  chmodSync(ENV_PATH, 0o600);
  console.log(`Wrote ${ENV_PATH} (mode 600, gitignored). Secret keys are not printed.`);

  const chain = await new StellarTestnetChain({
    ownerSecret: owner.secret(),
    agentSecret: agent.secret(),
    merchantPublic: merchant.publicKey(),
  }).init();

  // Cap the hot wallet: Friendbot over-funds testnet accounts, so sweep the
  // excess back to the owner, leaving the agent with a bounded allowance.
  const agentBalance = await chain.balance(agent.publicKey());
  if (agentBalance && agentBalance > HOT_WALLET_CAP_XLM + 1) {
    const sweep = Math.floor((agentBalance - HOT_WALLET_CAP_XLM - 1) * 1e7) / 1e7;
    const { hash } = await chain.pay({
      amountXlm: sweep,
      destination: owner.publicKey(),
      memo: 'a402:sweep-excess',
    });
    console.log(`Swept ${sweep} XLM from agent hot wallet back to owner.`);
    console.log(`  sweep tx: ${hash}`);
    console.log(`  ${explorerTxUrl(hash)}`);
  }
  console.log(`Agent hot wallet capped at ~${HOT_WALLET_CAP_XLM} XLM (testnet).`);
  console.log('Owner   :', owner.publicKey());
  console.log('Agent   :', agent.publicKey());
  console.log('Merchant:', merchant.publicKey());
  return { chain, created: true };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  setupTestnet({ force: process.argv.includes('--force') }).catch((err) => {
    console.error('setup:testnet failed:', err.message);
    process.exit(1);
  });
}
