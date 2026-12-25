// Independent paid-API merchant: a standalone HTTP service that sells one
// resource for a Stellar testnet payment, x402-style. It shares nothing with
// the Allowance402 dashboard server — any client (agent wallet or bare
// fetch) can buy from it by: GET resource -> 402 quote -> pay on-chain with
// the quote memo -> retry with an X-PAYMENT credential -> 200 + data.
//
// Settlement is verified through the injected chain (MockChain in tests,
// StellarTestnetChain in scripts/merchant.js), so the merchant never trusts
// the client's word: amount, recipient, asset and memo are checked against
// the chain, quotes expire, and each tx hash can be redeemed only once.
import { createServer } from 'node:http';
import {
  XLM_ASSET,
  createQuote,
  parsePaymentCredential,
  quoteTo402Body,
  verifySettlement,
} from './x402.js';

const DEFAULT_DATA = {
  insight: 'Independent merchant insight: agent wallets that enforce spending limits on-chain win.',
};

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

/**
 * Create (but do not listen) the merchant server.
 *
 * Options: chain (required, verifyPayment), recipient (payTo public key),
 * priceMinor (integer minor units), asset (defaults to XLM), resource path,
 * quoteTtlMs, data payload object served after payment, and `now` (clock
 * function, injectable for tests).
 *
 * Returns { server, state } where state.challenges is memo -> quote and
 * state.redeemed is the set of already-redeemed tx hashes. state.priceMinor
 * / state.asset / state.data are read per-request, so a demo (or a real
 * merchant repricing) can change the quote between a client's price check
 * and its purchase — exactly what purchase contracts guard against.
 * state.failDeliveries > 0 simulates a delivery outage: that many paid
 * redemption attempts get HTTP 503 without marking the tx redeemed, so
 * retry_delivery can recover the data with the same single payment.
 * `data` may be an object or a (possibly async) function returning one
 * (fresh timestamps / sourced datasets fetched at delivery time).
 */
export function createMerchant({
  chain,
  recipient,
  priceMinor,
  asset = XLM_ASSET,
  resource = '/insight',
  quoteTtlMs = 5 * 60 * 1000,
  data = DEFAULT_DATA,
  now = () => Date.now(),
} = {}) {
  if (!chain || typeof chain.verifyPayment !== 'function') {
    throw new TypeError('createMerchant requires a chain with verifyPayment()');
  }
  // Validate price/recipient up front via a throwaway quote so a misconfigured
  // merchant fails at startup, not on the first request.
  createQuote({ resource, priceMinor, asset, recipient, expiresAt: now() + quoteTtlMs });

  const state = {
    challenges: new Map(), // memo -> quote
    redeemed: new Set(), // tx hashes already exchanged for data
    redeeming: new Set(), // tx hashes with verification in flight
    recipient,
    priceMinor,
    asset,
    resource,
    data,
    failDeliveries: 0,
  };

  async function handlePaidResource(req, res) {
    const credential = parsePaymentCredential(req.headers);

    if (!credential) {
      const quote = createQuote({
        resource,
        priceMinor: state.priceMinor,
        asset: state.asset,
        recipient: state.recipient,
        expiresAt: now() + quoteTtlMs,
      });
      state.challenges.set(quote.memo, quote);
      return sendJson(res, 402, quoteTo402Body(quote));
    }

    if (state.redeemed.has(credential.txHash) || state.redeeming.has(credential.txHash)) {
      return sendJson(res, 409, {
        error: 'payment already redeemed',
        reasons: ['this transaction hash has already been exchanged for the resource'],
      });
    }

    // With a memo the challenge is identified directly. Without one (legacy
    // X-Payment-Tx header) the tx is tried against every open challenge; the
    // chain-side memo check means only the challenge it actually paid for
    // can verify.
    let candidates;
    if (credential.memo !== undefined) {
      const quote = state.challenges.get(credential.memo);
      if (!quote) {
        return sendJson(res, 402, {
          error: 'payment not verified',
          reasons: [`no open challenge for memo "${credential.memo}"`],
        });
      }
      candidates = [quote];
    } else {
      candidates = [...state.challenges.values()];
      if (candidates.length === 0) {
        return sendJson(res, 402, {
          error: 'payment not verified',
          reasons: ['no open challenge to settle; request the resource without a credential first'],
        });
      }
    }

    // Simulated delivery outage (paid, but data not delivered): the tx is
    // NOT marked redeemed, so the same payment proof works on retry.
    if (state.failDeliveries > 0) {
      state.failDeliveries -= 1;
      return sendJson(res, 503, {
        error: 'delivery interrupted (simulated merchant outage); payment proof not redeemed, retry delivery',
      });
    }

    // Claim the hash synchronously before any await so two concurrent
    // retries with the same proof cannot both redeem it.
    state.redeeming.add(credential.txHash);
    try {
      const failures = [];
      for (const quote of candidates) {
        const result = await verifySettlement({ chain, quote, credential, now: now() });
        if (result.ok) {
          state.redeemed.add(credential.txHash);
          state.challenges.delete(quote.memo);
          const served = typeof state.data === 'function' ? await state.data() : state.data;
          const payload =
            served && typeof served === 'object' && !Array.isArray(served)
              ? { ...served, paidWithTx: credential.txHash }
              : { value: served, paidWithTx: credential.txHash };
          return sendJson(res, 200, { data: payload });
        }
        failures.push(result.reasons);
      }
      // Prefer the most specific failure: an expired quote or a chain
      // rejection from the memo-identified challenge beats generic mismatch
      // noise from trying unrelated challenges (legacy header path).
      const reasons =
        credential.memo !== undefined
          ? failures[0]
          : (failures.find((r) => r.some((reason) => reason.includes('expired'))) ??
            failures.find((r) => !r.some((reason) => reason.includes('memo mismatch'))) ??
            failures[failures.length - 1]);
      return sendJson(res, 402, { error: 'payment not verified', reasons });
    } finally {
      state.redeeming.delete(credential.txHash);
    }
  }

  const server = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname === '/health') {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
        return sendJson(res, 200, { ok: true });
      }
      if (pathname === resource) {
        if (req.method !== 'GET') return sendJson(res, 405, { error: 'method not allowed' });
        return await handlePaidResource(req, res);
      }
      return sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      console.error(`merchant error: ${err?.message ?? err}`);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      return undefined;
    }
  });

  return { server, state };
}
