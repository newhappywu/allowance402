// Create owner / agent / merchant Stellar TESTNET accounts, fund them via
// Friendbot, cap the agent hot wallet, and write secrets to local .env
// (gitignored, mode 600). Secret keys are never printed.
import { writeFileSync, existsSync, chmodSync, readFileSync } from 'node:fs';
import { loadEnv, ENV_PATH } from '../src/env.js';
import { StellarTestnetChain, explorerTxUrl } from '../src/chain.js';
import { generateToken } from '../src/auth.js';
import { usdAsset } from '../src/assets.js';

const AGENT_USD_FUNDING = 1000; // testnet USD issued to the default agent

function writeEnv(updates) {
  let lines = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8').split('\n') : [];
  for (const [key, value] of Object.entries(updates)) {
    const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
    if (idx >= 0) lines[idx] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  }
  writeFileSync(ENV_PATH, lines.join('\n').replace(/\n+$/, '\n'), { mode: 0o600 });
  chmodSync(ENV_PATH, 0o600);
}

/** Ensure API tokens + testnet USD stablecoin exist. Secrets never printed. */
async function ensureExtras(env, chain) {
  const updates = {};
  const proof = {};
  if (!env.ADMIN_TOKEN) updates.ADMIN_TOKEN = generateToken('admin');
  if (!env.AGENT_TOKEN) updates.AGENT_TOKEN = generateToken('agent');
  const sdk = await import('@stellar/stellar-sdk');
  let issuerSecret = env.USD_ISSUER_SECRET;
  let issuerPublic = env.USD_ISSUER;
  if (!issuerSecret || !issuerPublic) {
    const issuer = sdk.Keypair.random();
    await friendbot(issuer.publicKey());
    issuerSecret = issuer.secret();
    issuerPublic = issuer.publicKey();
    updates.USD_ISSUER = issuerPublic;
    updates.USD_ISSUER_SECRET = issuerSecret;
    console.log('USD issuer (testnet):', issuerPublic);
  }
  chain.usdIssuer = issuerPublic;
  const asset = usdAsset(issuerPublic);
  if (env.AGENT_SECRET) {
    const trust = await chain.ensureTrustline(env.AGENT_SECRET, asset);
    if (trust) proof.agentUsdTrustline = trust.hash;
    const usdBalance = await chain.balance(chain.accounts.agent, asset);
    if ((usdBalance ?? 0) < AGENT_USD_FUNDING / 2) {
      const issued = await chain.issueAsset(issuerSecret, {
        amountMinor: AGENT_USD_FUNDING * 1e7, asset,
        destination: chain.accounts.agent, memo: 'a402:usd-funding',
      });
      proof.usdIssuance = issued.hash;
      console.log(`Issued ${AGENT_USD_FUNDING} testnet USD to agent wallet.`);
      console.log(`  issuance tx: ${issued.hash}`);
    }
  }
  if (env.MERCHANT_SECRET) {
    const trust = await chain.ensureTrustline(env.MERCHANT_SECRET, asset);
    if (trust) proof.merchantUsdTrustline = trust.hash;
  }
  if (Object.keys(updates).length > 0) {
    writeEnv(updates);
    Object.assign(env, updates);
    console.log('Updated local .env (mode 600, gitignored). Tokens/secrets not printed.');
  }
  return { env, proof };
}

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
      merchantSecret: existing.MERCHANT_SECRET ?? null,
      usdIssuer: existing.USD_ISSUER ?? null,
    }).init();
    console.log('Existing .env found — reusing testnet accounts (use --force to recreate).');
    console.log('Owner   :', chain.accounts.owner);
    console.log('Agent   :', chain.accounts.agent);
    console.log('Merchant:', chain.accounts.merchant);
    const { env, proof } = await ensureExtras(existing, chain);
    return { chain, created: false, env, proof };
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
      `ADMIN_TOKEN=${generateToken('admin')}`,
      `AGENT_TOKEN=${generateToken('agent')}`,
      '',
    ].join('\n');
  writeFileSync(ENV_PATH, envText, { mode: 0o600 });
  chmodSync(ENV_PATH, 0o600);
  console.log(`Wrote ${ENV_PATH} (mode 600, gitignored). Secret keys are not printed.`);

  const chain = await new StellarTestnetChain({
    ownerSecret: owner.secret(),
    agentSecret: agent.secret(),
    merchantPublic: merchant.publicKey(),
    merchantSecret: merchant.secret(),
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
  const extras = await ensureExtras(loadEnv(), chain);
  return { chain, created: true, env: extras.env, proof: extras.proof };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  setupTestnet({ force: process.argv.includes('--force') }).catch((err) => {
    console.error('setup:testnet failed:', err.message);
    process.exit(1);
  });
}
