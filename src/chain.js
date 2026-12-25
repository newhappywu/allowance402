// Chain layer behind a small interface so policy, ledger and x402 flows run
// against real Stellar testnet or an in-memory mock (tests / offline demo).
//
// Per-agent wallets (checklist 06): each agent signs from its own capped
// testnet account when a secret is registered for it. The default agent
// uses AGENT_SECRET; additional agents get fresh accounts created by
// createAgentWallet() whose secrets the server appends to the local .env
// (never the ledger). If no per-agent secret exists the chain falls back
// to the shared hot wallet and reports walletMode 'shared' so the UI can
// label it honestly; reservations then bound total exposure.
//
// Assets (checklist 10): payments bind code + issuer; verifyPayment checks
// the exact asset, so a same-code/different-issuer asset never settles a
// quote. Amounts are integer minor units (7 decimals).
import { createHash, randomBytes } from 'node:crypto';
import { toStroops, fromStroops } from './policy.js';
import {
  XLM_ASSET, assetKey, minorToAmountString, normalizeAsset,
} from './assets.js';

export const TESTNET_HORIZON = 'https://horizon-testnet.stellar.org';
export const explorerTxUrl = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const BASE_FEE_MINOR = 100;

/** Shared fee parser (04): Horizon tx/submit records carry fee_charged
 * (stroops, as string). Returns integer minor or null when unavailable —
 * callers must then mark the fee pending reconciliation, not invent it. */
export function parseFeeCharged(record) {
  const raw = record?.fee_charged ?? record?.feeCharged;
  if (raw === undefined || raw === null) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
} // 100 stroops

const resolveAmountMinor = ({ amountMinor, amountXlm }) =>
  Number.isSafeInteger(amountMinor) ? amountMinor : toStroops(amountXlm);
const resolveAsset = (asset) => normalizeAsset(asset) ?? XLM_ASSET;

async function friendbot(publicKey) {
  const res = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok) throw new Error(`Friendbot failed for ${publicKey}: HTTP ${res.status}`);
  return res.json();
}

/** Real Stellar testnet implementation via Horizon. Testnet only. */
export class StellarTestnetChain {
  constructor({
    ownerSecret, agentSecret, agentSecrets = {}, merchantPublic,
    merchantSecret = null, usdIssuer = null, horizonUrl = TESTNET_HORIZON,
  }) {
    this.mode = 'testnet';
    this.horizonUrl = horizonUrl;
    this.ownerSecret = ownerSecret;
    this.merchantPublic = merchantPublic;
    this.merchantSecret = merchantSecret;
    this.usdIssuer = usdIssuer;
    this.agentSecrets = new Map(Object.entries(agentSecrets));
    if (agentSecret && !this.agentSecrets.has('default')) {
      this.agentSecrets.set('default', agentSecret);
    }
    this._sdk = null;
    this._server = null;
    this.accounts = null;
  }

  async init() {
    const sdk = await import('@stellar/stellar-sdk');
    this._sdk = sdk;
    this._server = new sdk.Horizon.Server(this.horizonUrl);
    const agents = {};
    for (const [id, secret] of this.agentSecrets) {
      agents[id] = sdk.Keypair.fromSecret(secret).publicKey();
    }
    this.accounts = {
      owner: sdk.Keypair.fromSecret(this.ownerSecret).publicKey(),
      agent: agents.default ?? Object.values(agents)[0],
      merchant: this.merchantPublic,
      agents,
    };
    return this;
  }

  walletModeFor(agentId) {
    return this.agentSecrets.has(agentId) ? 'independent' : 'shared';
  }

  agentAccount(agentId = 'default') {
    return this.accounts.agents[agentId] ?? this.accounts.agent;
  }

  registerAgentWallet(agentId, secret) {
    this.agentSecrets.set(agentId, secret);
    this.accounts.agents[agentId] = this._sdk.Keypair.fromSecret(secret).publicKey();
    return this.accounts.agents[agentId];
  }

  /**
   * Create a fresh capped testnet account for an agent: Friendbot fund,
   * sweep excess back to owner leaving capMinor, optional USD trustline.
   * Returns { publicKey, secret, sweepHash } — caller stores the secret in
   * .env only.
   */
  async createAgentWallet(agentId, { capMinor = 100 * 1e7, usdIssuer = this.usdIssuer } = {}) {
    const sdk = this._sdk;
    const keypair = sdk.Keypair.random();
    await friendbot(keypair.publicKey());
    this.registerAgentWallet(agentId, keypair.secret());
    let sweepHash = null;
    const balance = await this.balance(keypair.publicKey());
    const cap = capMinor / 1e7;
    if (balance && balance > cap + 1) {
      const sweep = Math.floor((balance - cap - 1) * 1e7) / 1e7;
      const swept = await this._payFrom(keypair.secret(), {
        amountMinor: Math.round(sweep * 1e7),
        destination: this.accounts.owner,
        memo: 'a402:sweep-excess',
      });
      sweepHash = swept.hash;
    }
    if (usdIssuer) {
      await this.ensureTrustline(keypair.secret(), { code: 'USD', issuer: usdIssuer });
    }
    return { publicKey: keypair.publicKey(), secret: keypair.secret(), sweepHash };
  }

  _stellarAsset(asset) {
    const sdk = this._sdk;
    return asset.code === 'XLM' && !asset.issuer
      ? sdk.Asset.native()
      : new sdk.Asset(asset.code, asset.issuer);
  }

  async ensureTrustline(secret, assetInput) {
    const asset = resolveAsset(assetInput);
    if (asset.code === 'XLM' && !asset.issuer) return null;
    const sdk = this._sdk;
    const source = sdk.Keypair.fromSecret(secret);
    const account = await this._server.loadAccount(source.publicKey());
    const exists = account.balances.some(
      (b) => b.asset_code === asset.code && b.asset_issuer === asset.issuer,
    );
    if (exists) return null;
    const tx = new sdk.TransactionBuilder(account, {
      fee: sdk.BASE_FEE,
      networkPassphrase: sdk.Networks.TESTNET,
    })
      .addOperation(sdk.Operation.changeTrust({ asset: this._stellarAsset(asset) }))
      .setTimeout(60)
      .build();
    tx.sign(source);
    const result = await this._server.submitTransaction(tx);
    return { hash: result.hash, explorerUrl: explorerTxUrl(result.hash) };
  }

  async _payFrom(secret, args) {
    const sdk = this._sdk;
    const asset = resolveAsset(args.asset);
    const amountMinor = resolveAmountMinor(args);
    const source = sdk.Keypair.fromSecret(secret);
    const account = await this._server.loadAccount(source.publicKey());
    const tx = new sdk.TransactionBuilder(account, {
      fee: sdk.BASE_FEE,
      networkPassphrase: sdk.Networks.TESTNET,
    })
      .addOperation(
        sdk.Operation.payment({
          destination: args.destination,
          asset: this._stellarAsset(asset),
          amount: minorToAmountString(amountMinor),
        }),
      )
      .addMemo(sdk.Memo.text(String(args.memo ?? '').slice(0, 28)))
      .setTimeout(60)
      .build();
    tx.sign(source);
    try {
      const result = await this._server.submitTransaction(tx);
      const feeActualMinor = parseFeeCharged(result);
      return {
        hash: result.hash,
        explorerUrl: explorerTxUrl(result.hash),
        feeMinor: feeActualMinor ?? BASE_FEE_MINOR,
        feeEstimatedMinor: BASE_FEE_MINOR,
        feeActualMinor,
        feeAsset: 'XLM',
        feeStatus: feeActualMinor === null ? 'pending_reconcile' : 'actual',
        from: source.publicKey(),
      };
    } catch (err) {
      // Distinguish definitive on-chain failure from unknown outcome
      // (timeout / network): unknown orders must reconcile, not re-pay.
      const codes = err?.response?.data?.extras?.result_codes;
      const wrapped = new Error(
        codes
          ? `chain submission failed: ${JSON.stringify(codes)}`
          : `chain submission outcome unknown: ${err.message}`,
      );
      wrapped.code = codes ? 'CHAIN_FAILED' : 'CHAIN_UNKNOWN';
      wrapped.txHash = tx.hash().toString('hex');
      throw wrapped;
    }
  }

  /** Pay from the agent's own wallet (or shared fallback). */
  async pay({ agentId = 'default', ...args }) {
    const secret = this.agentSecrets.get(agentId) ?? this.agentSecrets.get('default');
    if (!secret) throw new Error(`no wallet secret for agent ${agentId}`);
    return this._payFrom(secret, args);
  }

  /** Owner tops an agent wallet up (allowance refill). */
  async refill(args) {
    return this._payFrom(this.ownerSecret, args);
  }

  /** Issuer mints testnet USD to a destination (setup/demo only). */
  async issueAsset(issuerSecret, args) {
    return this._payFrom(issuerSecret, args);
  }

  async verifyPayment(args) {
    const asset = resolveAsset(args.asset);
    const amountMinor = resolveAmountMinor(args);
    const reasons = [];
    let tx;
    try {
      tx = await this._server.transactions().transaction(args.hash).call();
    } catch {
      return { ok: false, reasons: ['transaction not found on Horizon testnet'] };
    }
    if (!tx.successful) reasons.push('transaction was not successful');
    const txMemo = tx.memo_type === 'text' ? tx.memo : '';
    if (args.memo !== undefined && txMemo !== args.memo) {
      reasons.push(`memo mismatch: expected "${args.memo}", got "${txMemo}"`);
    }
    const ops = await this._server.operations().forTransaction(args.hash).call();
    const payment = ops.records.find((op) => {
      if (op.type !== 'payment' || op.to !== args.destination) return false;
      if (asset.code === 'XLM' && !asset.issuer) return op.asset_type === 'native';
      return op.asset_code === asset.code && op.asset_issuer === asset.issuer;
    });
    if (!payment) {
      reasons.push(
        `no ${assetKey(asset)} payment to the expected recipient in this transaction`,
      );
    } else if (toStroops(payment.amount) < amountMinor) {
      reasons.push(`paid ${payment.amount} ${asset.code}, price is ${minorToAmountString(amountMinor)} ${asset.code}`);
    }
    if (args.from && payment && payment.from !== args.from) {
      reasons.push(`payer mismatch: expected ${args.from}, got ${payment.from}`);
    }
    return {
      ok: reasons.length === 0,
      feeActualMinor: parseFeeCharged(tx),
      feeEstimatedMinor: BASE_FEE_MINOR,
      feeAsset: 'XLM',
      reasons: reasons.length ? reasons : ['payment verified on Horizon testnet'],
      payment: payment
        ? {
            from: payment.from, to: payment.to,
            amountMinor: toStroops(payment.amount), asset,
          }
        : undefined,
    };
  }

  /**
   * Reconciliation lookup for unknown-outcome orders (04): search the
   * payer account's recent transactions for the order memo + payment.
   */
  async lookupPayment({ from, destination, amountMinor, amountXlm, asset: assetInput, memo }) {
    const asset = resolveAsset(assetInput);
    const needed = resolveAmountMinor({ amountMinor, amountXlm });
    try {
      const page = await this._server
        .transactions()
        .forAccount(from)
        .order('desc')
        .limit(50)
        .call();
      for (const tx of page.records) {
        if (!tx.successful) continue;
        const txMemo = tx.memo_type === 'text' ? tx.memo : '';
        if (memo && txMemo !== memo) continue;
        const check = await this.verifyPayment({
          hash: tx.hash, amountMinor: needed, asset, destination, memo, from,
        });
        if (check.ok) {
          return {
            status: 'found', hash: tx.hash,
            explorerUrl: explorerTxUrl(tx.hash), payment: check.payment,
            feeActualMinor: check.feeActualMinor ?? parseFeeCharged(tx),
            feeEstimatedMinor: BASE_FEE_MINOR, feeAsset: 'XLM',
          };
        }
      }
      return { status: 'not_found' };
    } catch (err) {
      return { status: 'pending', reasons: [`lookup failed: ${err.message}`] };
    }
  }

  async balance(publicKey, assetInput = XLM_ASSET) {
    const asset = resolveAsset(assetInput);
    try {
      const account = await this._server.loadAccount(publicKey);
      const entry = account.balances.find((b) =>
        asset.code === 'XLM' && !asset.issuer
          ? b.asset_type === 'native'
          : b.asset_code === asset.code && b.asset_issuer === asset.issuer,
      );
      return entry ? Number(entry.balance) : 0;
    } catch {
      return null;
    }
  }
}

/**
 * In-memory mock with the same interface. Hashes are prefixed "mock-" —
 * it never pretends to be on-chain. Per-agent accounts and per-asset
 * balances mirror the independent-wallet model.
 */
export class MockChain {
  constructor(accounts, { feeActualMinor = BASE_FEE_MINOR } = {}) {
    this.feeActualMinor = feeActualMinor;
    this.mode = 'mock';
    this.accounts = accounts ?? {
      owner: 'GOWNER-MOCK-ACCOUNT',
      agent: 'GAGENT-MOCK-ACCOUNT',
      merchant: 'GMERCHANT-MOCK-ACCOUNT',
      agents: { default: 'GAGENT-MOCK-ACCOUNT' },
    };
    if (!this.accounts.agents) this.accounts.agents = { default: this.accounts.agent };
    this.payments = new Map(); // hash -> payment record
    this.balances = new Map(); // `${pub}|${assetKey}` -> minor
    this._setBalance(this.accounts.owner, XLM_ASSET, 10_000 * 1e7);
    this._setBalance(this.accounts.agent, XLM_ASSET, 100 * 1e7);
    this._setBalance(this.accounts.merchant, XLM_ASSET, 0);
    this.usdIssuer = null;
  }

  async init() {
    return this;
  }

  _key(pub, asset) {
    return `${pub}|${assetKey(resolveAsset(asset))}`;
  }
  _setBalance(pub, asset, minor) {
    this.balances.set(this._key(pub, asset), minor);
  }
  _getBalanceMinor(pub, asset) {
    return this.balances.get(this._key(pub, asset)) ?? 0;
  }

  walletModeFor() {
    return 'independent';
  }
  agentAccount(agentId = 'default') {
    return this.accounts.agents[agentId] ?? this.accounts.agent;
  }
  registerAgentWallet(agentId, _secret, publicKey) {
    const pub = publicKey ?? `GAGENT-${agentId.toUpperCase().replace(/[^A-Z0-9]/g, '')}-MOCK`;
    this.accounts.agents[agentId] = pub;
    if (!this.balances.has(this._key(pub, XLM_ASSET))) {
      this._setBalance(pub, XLM_ASSET, 100 * 1e7);
    }
    return pub;
  }
  async createAgentWallet(agentId, { capMinor = 100 * 1e7 } = {}) {
    const publicKey = this.registerAgentWallet(agentId);
    this._setBalance(publicKey, XLM_ASSET, capMinor);
    return { publicKey, secret: null, sweepHash: null };
  }
  async ensureTrustline() {
    return null;
  }

  async _transfer(from, args) {
    const asset = resolveAsset(args.asset);
    const amountMinor = resolveAmountMinor(args);
    const balance = this._getBalanceMinor(from, asset);
    if (balance < amountMinor) {
      const err = new Error(`insufficient ${assetKey(asset)} balance in mock wallet`);
      err.code = 'CHAIN_FAILED';
      throw err;
    }
    const hash =
      'mock-' +
      createHash('sha256')
        .update(`${Date.now()}-${randomBytes(8).toString('hex')}-${amountMinor}-${args.destination}-${args.memo}`)
        .digest('hex')
        .slice(0, 40);
    const record = {
      hash, from, destination: args.destination, amountMinor,
      amountXlm: fromStroops(amountMinor), asset,
      memo: String(args.memo ?? '').slice(0, 28),
    };
    this.payments.set(hash, record);
    this._setBalance(from, asset, balance - amountMinor);
    this._setBalance(
      args.destination, asset,
      this._getBalanceMinor(args.destination, asset) + amountMinor,
    );
    return {
      hash, explorerUrl: null, from,
      feeMinor: this.feeActualMinor, feeEstimatedMinor: BASE_FEE_MINOR,
      feeActualMinor: this.feeActualMinor, feeAsset: 'XLM', feeStatus: 'actual',
    };
  }

  async pay({ agentId = 'default', ...args }) {
    return this._transfer(this.agentAccount(agentId), args);
  }
  async refill(args) {
    return this._transfer(this.accounts.owner, args);
  }
  async issueAsset(_issuerSecret, args) {
    // Mock issuer has unlimited supply.
    const asset = resolveAsset(args.asset);
    const amountMinor = resolveAmountMinor(args);
    this._setBalance(
      args.destination, asset,
      this._getBalanceMinor(args.destination, asset) + amountMinor,
    );
    return { hash: `mock-issue-${randomBytes(6).toString('hex')}`, explorerUrl: null, feeMinor: 0 };
  }

  async verifyPayment(args) {
    const asset = resolveAsset(args.asset);
    const amountMinor = resolveAmountMinor(args);
    const payment = this.payments.get(args.hash);
    if (!payment) return { ok: false, reasons: ['transaction not found (mock chain)'] };
    const reasons = [];
    if (args.memo !== undefined && payment.memo !== args.memo) reasons.push('memo mismatch');
    if (payment.destination !== args.destination) reasons.push('recipient mismatch');
    if (assetKey(payment.asset) !== assetKey(asset)) {
      reasons.push(`asset mismatch: paid ${assetKey(payment.asset)}, expected ${assetKey(asset)}`);
    }
    if (payment.amountMinor < amountMinor) reasons.push('underpaid');
    if (args.from && payment.from !== args.from) reasons.push('payer mismatch');
    return {
      ok: reasons.length === 0,
      feeActualMinor: this.feeActualMinor, feeEstimatedMinor: BASE_FEE_MINOR, feeAsset: 'XLM',
      reasons: reasons.length ? reasons : ['payment verified (mock chain)'],
      payment: {
        from: payment.from, to: payment.destination,
        amountMinor: payment.amountMinor, asset: payment.asset,
      },
    };
  }

  async lookupPayment({ from, destination, amountMinor, amountXlm, asset: assetInput, memo }) {
    const asset = resolveAsset(assetInput);
    const needed = resolveAmountMinor({ amountMinor, amountXlm });
    for (const payment of this.payments.values()) {
      if (
        payment.from === from &&
        payment.destination === destination &&
        payment.memo === memo &&
        assetKey(payment.asset) === assetKey(asset) &&
        payment.amountMinor >= needed
      ) {
        return { status: 'found', hash: payment.hash, explorerUrl: null, payment, feeActualMinor: this.feeActualMinor, feeEstimatedMinor: BASE_FEE_MINOR, feeAsset: 'XLM' };
      }
    }
    return { status: 'not_found' };
  }

  async balance(publicKey, asset = XLM_ASSET) {
    return fromStroops(this._getBalanceMinor(publicKey, asset));
  }
}

/** Collect per-agent secrets from env (AGENT_SECRET, AGENT_SECRETS_JSON, AGENT_SECRET_<ID>). */
export function agentSecretsFromEnv(env) {
  const secrets = {};
  if (env.AGENT_SECRET) secrets.default = env.AGENT_SECRET;
  if (env.AGENT_SECRETS_JSON) {
    try {
      Object.assign(secrets, JSON.parse(env.AGENT_SECRETS_JSON));
    } catch {
      console.error('Allowance402: AGENT_SECRETS_JSON is not valid JSON; ignoring it.');
    }
  }
  for (const [key, value] of Object.entries(env)) {
    const match = /^AGENT_SECRET_(.+)$/.exec(key);
    if (match && value) secrets[match[1].toLowerCase().replaceAll('_', '-')] = value;
  }
  return secrets;
}

export async function chainFromEnv(env) {
  const agentSecrets = agentSecretsFromEnv(env);
  if (env.OWNER_SECRET && env.MERCHANT_PUBLIC && Object.keys(agentSecrets).length > 0) {
    const chain = new StellarTestnetChain({
      ownerSecret: env.OWNER_SECRET,
      agentSecrets,
      merchantPublic: env.MERCHANT_PUBLIC,
      merchantSecret: env.MERCHANT_SECRET ?? null,
      usdIssuer: env.USD_ISSUER ?? null,
      horizonUrl: env.HORIZON_URL || TESTNET_HORIZON,
    });
    return chain.init();
  }
  const mock = await new MockChain().init();
  mock.usdIssuer = env.USD_ISSUER ?? 'GUSD-ISSUER-MOCK';
  return mock;
}
