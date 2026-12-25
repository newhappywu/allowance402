// Standalone Allowance402 merchant: sells GET /insight for 0.5 XLM on
// Stellar testnet, independent of the dashboard server. Any client can buy:
//   curl -i http://localhost:4021/insight          -> 402 + quote
//   pay the quote (recipient + memo) on testnet, then retry with
//   X-PAYMENT: <base64 credential>  (or legacy X-Payment-Tx: <hash>)
//
// Configuration comes from .env (see src/env.js): MERCHANT_PUBLIC is the
// payTo account, HORIZON_URL overrides the testnet Horizon endpoint, and
// MERCHANT_PORT sets the listen port (default 4021). The existing
// StellarTestnetChain class needs OWNER_SECRET + AGENT_SECRET to construct
// (it derives its accounts from them) even though this merchant only ever
// verifies payments; when they are absent the merchant falls back to
// MockChain and says so loudly. Secrets are never printed.
import { loadEnv } from '../src/env.js';
import { MockChain, StellarTestnetChain, TESTNET_HORIZON } from '../src/chain.js';
import { createMerchant } from '../src/merchant.js';
import { XLM_ASSET, minorToAmountString } from '../src/x402.js';

const env = loadEnv();
const port = Number(env.MERCHANT_PORT || process.env.MERCHANT_PORT || 4021);
const priceMinor = 5_000_000; // 0.5 XLM
const resource = '/insight';

let chain;
let recipient = env.MERCHANT_PUBLIC || process.env.MERCHANT_PUBLIC;
if (env.OWNER_SECRET && env.AGENT_SECRET && recipient) {
  chain = new StellarTestnetChain({
    ownerSecret: env.OWNER_SECRET,
    agentSecret: env.AGENT_SECRET,
    merchantPublic: recipient,
    horizonUrl: env.HORIZON_URL || process.env.HORIZON_URL || TESTNET_HORIZON,
  });
  try {
    await chain.init();
  } catch (err) {
    console.error(`Failed to initialise Stellar testnet chain: ${err?.message ?? err}`);
    process.exit(1);
  }
} else {
  chain = await new MockChain().init();
  recipient = recipient || chain.accounts.merchant;
  console.log(
    'MOCK MODE: OWNER_SECRET/AGENT_SECRET/MERCHANT_PUBLIC not all present in .env, ' +
      'so settlement is verified against an in-memory MockChain, not Horizon. ' +
      'Real testnet payments will NOT verify in this mode.',
  );
}

const { server } = createMerchant({
  chain,
  recipient,
  priceMinor,
  asset: XLM_ASSET,
  resource,
  // Fixed sample dataset, clearly labelled — not live market data. The
  // timestamp is when this sample payload was served.
  data: () => ({
    insight:
      'Stellar settles in ~5 seconds for a fraction of a cent, which makes ' +
      'per-request agent payments practical where card rails are not.',
    dataset: 'fixed sample data (not live)',
    sample: true,
    generatedAt: new Date().toISOString(),
    source: 'allowance402 independent merchant (testnet sample data)',
  }),
});

server.listen(port, () => {
  console.log(
    `Allowance402 merchant: http://localhost:${port}${resource} ` +
      `(chain mode: ${chain.mode}, price: ${minorToAmountString(priceMinor)} XLM, payTo: ${recipient})`,
  );
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
