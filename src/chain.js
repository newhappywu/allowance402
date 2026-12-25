// Chain layer behind a small interface so the policy engine, server and
// x402 flow can run against real Stellar testnet or an in-memory mock
// (used by tests and when no .env has been set up yet).
//
// Interface:
//   mode: 'testnet' | 'mock'
//   accounts: { owner, agent, merchant }  (public keys)
//   pay({ amountXlm, destination, memo }) -> { hash, explorerUrl }  (from agent)
//   refill({ amountXlm, destination, memo }) -> { hash, explorerUrl } (owner -> agent)
//   verifyPayment({ hash, amountXlm, destination, memo })
//       -> { ok, reasons[], payment? }
//   balance(publicKey) -> number | null   (XLM)
import { createHash, randomBytes } from 'node:crypto';
import { toStroops, fromStroops } from './policy.js';

export const TESTNET_HORIZON = 'https://horizon-testnet.stellar.org';
export const explorerTxUrl = (hash) => `https://stellar.expert/explorer/testnet/tx/${hash}`;

/** Real Stellar testnet implementation via Horizon. Testnet only. */
export class StellarTestnetChain {
  constructor({ ownerSecret, agentSecret, merchantPublic, horizonUrl = TESTNET_HORIZON }) {
    this.mode = 'testnet';
    this.horizonUrl = horizonUrl;
    this.ownerSecret = ownerSecret;
    this.agentSecret = agentSecret;
    this.merchantPublic = merchantPublic;
    this._sdk = null;
    this._server = null;
    this.accounts = null; // filled by init()
  }

  async init() {
    const sdk = await import('@stellar/stellar-sdk');
    this._sdk = sdk;
    this._server = new sdk.Horizon.Server(this.horizonUrl);
    this.accounts = {
      owner: sdk.Keypair.fromSecret(this.ownerSecret).publicKey(),
      agent: sdk.Keypair.fromSecret(this.agentSecret).publicKey(),
      merchant: this.merchantPublic,
    };
    return this;
  }

  async _payFrom(secret, { amountXlm, destination, memo = '' }) {
    const sdk = this._sdk;
    const source = sdk.Keypair.fromSecret(secret);
    const account = await this._server.loadAccount(source.publicKey());
    const tx = new sdk.TransactionBuilder(account, {
      fee: sdk.BASE_FEE,
      networkPassphrase: sdk.Networks.TESTNET,
    })
      .addOperation(
        sdk.Operation.payment({
          destination,
          asset: sdk.Asset.native(),
          amount: Number(amountXlm).toFixed(7),
        }),
      )
      .addMemo(sdk.Memo.text(String(memo).slice(0, 28)))
      .setTimeout(60)
      .build();
    tx.sign(source);
    const result = await this._server.submitTransaction(tx);
    return { hash: result.hash, explorerUrl: explorerTxUrl(result.hash) };
  }

  /** Pay XLM from the agent hot wallet. Memo must fit Stellar's 28-byte limit. */
  async pay(args) {
    return this._payFrom(this.agentSecret, args);
  }

  /** Top up the agent hot wallet from the owner account (allowance refill). */
  async refill(args) {
    return this._payFrom(this.ownerSecret, args);
  }

  /**
   * Verify on Horizon that tx `hash` contains a native payment of at least
   * `amountXlm` to `destination` carrying exactly `memo`. This is the check
   * a paid-API server runs before serving data (x402-style settlement proof).
   */
  async verifyPayment({ hash, amountXlm, destination, memo }) {
    const reasons = [];
    let tx;
    try {
      tx = await this._server.transactions().transaction(hash).call();
    } catch {
      return { ok: false, reasons: ['transaction not found on Horizon testnet'] };
    }
    if (!tx.successful) reasons.push('transaction was not successful');
    const txMemo = tx.memo_type === 'text' ? tx.memo : '';
    if (memo !== undefined && txMemo !== memo) {
      reasons.push(`memo mismatch: expected "${memo}", got "${txMemo}"`);
    }
    const ops = await this._server.operations().forTransaction(hash).call();
    const payment = ops.records.find(
      (op) => op.type === 'payment' && op.asset_type === 'native' && op.to === destination,
    );
    if (!payment) {
      reasons.push('no native XLM payment to the expected recipient in this transaction');
    } else if (toStroops(payment.amount) < toStroops(amountXlm)) {
      reasons.push(`paid ${payment.amount} XLM, price is ${amountXlm} XLM`);
    }
    return {
      ok: reasons.length === 0,
      reasons: reasons.length ? reasons : ['payment verified on Horizon testnet'],
      payment: payment
        ? { from: payment.from, to: payment.to, amountXlm: Number(payment.amount) }
        : undefined,
    };
  }

  async balance(publicKey) {
    try {
      const account = await this._server.loadAccount(publicKey);
      const native = account.balances.find((b) => b.asset_type === 'native');
      return native ? Number(native.balance) : 0;
    } catch {
      return null;
    }
  }
}

/**
 * In-memory mock with the same interface. Used by unit tests and as a
 * clearly-labelled fallback when testnet setup has not been run.
 * It never pretends to be on-chain: hashes are prefixed "mock-".
 */
export class MockChain {
  constructor(accounts) {
    this.mode = 'mock';
    this.accounts = accounts ?? {
      owner: 'GOWNER-MOCK-ACCOUNT',
      agent: 'GAGENT-MOCK-ACCOUNT',
      merchant: 'GMERCHANT-MOCK-ACCOUNT',
    };
    this.payments = new Map(); // hash -> { amountXlm, destination, memo, from }
    this.balances = new Map([
      [this.accounts.owner, 10_000],
      [this.accounts.agent, 100],
      [this.accounts.merchant, 0],
    ]);
  }

  async init() {
    return this;
  }

  async _transfer(from, { amountXlm, destination, memo = '' }) {
    const hash =
      'mock-' +
      createHash('sha256')
        .update(`${Date.now()}-${randomBytes(8).toString('hex')}-${amountXlm}-${destination}-${memo}`)
        .digest('hex')
        .slice(0, 40);
    this.payments.set(hash, {
      amountXlm: Number(amountXlm),
      destination,
      memo: String(memo).slice(0, 28),
      from,
    });
    const debit = this.balances.get(from) ?? 0;
    this.balances.set(from, fromStroops(toStroops(debit) - toStroops(amountXlm)));
    const credit = this.balances.get(destination) ?? 0;
    this.balances.set(destination, fromStroops(toStroops(credit) + toStroops(amountXlm)));
    return { hash, explorerUrl: null };
  }

  async pay(args) {
    return this._transfer(this.accounts.agent, args);
  }

  async refill(args) {
    return this._transfer(this.accounts.owner, args);
  }

  async verifyPayment({ hash, amountXlm, destination, memo }) {
    const payment = this.payments.get(hash);
    if (!payment) return { ok: false, reasons: ['transaction not found (mock chain)'] };
    const reasons = [];
    if (memo !== undefined && payment.memo !== memo) reasons.push('memo mismatch');
    if (payment.destination !== destination) reasons.push('recipient mismatch');
    if (toStroops(payment.amountXlm) < toStroops(amountXlm)) reasons.push('underpaid');
    return {
      ok: reasons.length === 0,
      reasons: reasons.length ? reasons : ['payment verified (mock chain)'],
      payment: { from: payment.from, to: payment.destination, amountXlm: payment.amountXlm },
    };
  }

  async balance(publicKey) {
    return this.balances.get(publicKey) ?? 0;
  }
}

/**
 * Build a chain from .env contents. Falls back to MockChain when the
 * testnet secrets are absent, so the dashboard still runs for a demo.
 */
export async function chainFromEnv(env) {
  if (env.AGENT_SECRET && env.OWNER_SECRET && env.MERCHANT_PUBLIC) {
    const chain = new StellarTestnetChain({
      ownerSecret: env.OWNER_SECRET,
      agentSecret: env.AGENT_SECRET,
      merchantPublic: env.MERCHANT_PUBLIC,
      horizonUrl: env.HORIZON_URL || TESTNET_HORIZON,
    });
    return chain.init();
  }
  return new MockChain().init();
}
