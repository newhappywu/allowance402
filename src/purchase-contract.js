// Purchase contract (competition guide 04): "how much may THIS purchase
// cost?" as a binding condition, separate from the wallet's daily/monthly
// policy limits.
//
// A client that has seen a quote (e.g. 0.5 XLM) can buy with a contract:
//   { maxAmountMinor, expectedAsset: {network, code, issuer},
//     merchantId / expectedMerchant, resource }
// The server re-quotes at buy time and evaluates the contract against the
// fresh quote BEFORE any budget reservation or payment. Any violation —
// price above the authorized maximum, a different asset issuer under the
// same code, a different merchant/resource, or an expired quote — is an
// outright denial: no reservation, no payment, and no approval queue entry.
// Ordinary owner approval therefore can never raise the user's per-purchase
// cap; the contract is bound to the order and re-checked on approval and
// delivery retry.
//
// Legacy compatibility: a request with no contract fields at all behaves
// exactly as before (wallet policy only). A partial contract is enforced
// for the fields given; `maxAmountMinor` without `expectedAsset` defaults
// the expected asset to native XLM on stellar-testnet, because a cap
// without an asset identity would be ambiguous (fail closed, documented).
import { XLM_ASSET, assetKey, minorToAmountString, normalizeAsset } from './assets.js';

export const CONTRACT_FIELDS = [
  'maxAmountMinor', 'maxAmount', 'expectedAsset', 'expectedMerchant',
  'expectedMerchantId', 'expectedResource', 'resource', 'purchaseContract',
];

/** True when the request carries any purchase-contract field. */
export function hasPurchaseContract(input) {
  if (!input || typeof input !== 'object') return false;
  if (input.purchaseContract && typeof input.purchaseContract === 'object') return true;
  return CONTRACT_FIELDS.some((f) => f !== 'purchaseContract' && input[f] !== undefined && input[f] !== null);
}

function parseExpectedAsset(raw) {
  // Returns {asset} or {error}. A foreign network is kept (not rejected
  // here) so evaluation can deny it as a readable contract violation
  // instead of a bare 400; a malformed identity is a client error.
  if (raw === undefined || raw === null) return { asset: null };
  if (typeof raw === 'string') {
    if (raw === 'XLM') return { asset: { ...XLM_ASSET } };
    const [code, issuer] = raw.split(':');
    if (!code || !issuer) {
      return { error: 'expectedAsset string must be "XLM" or "CODE:ISSUER"' };
    }
    return { asset: { code, issuer, decimals: 7, network: XLM_ASSET.network } };
  }
  if (typeof raw !== 'object') return { error: 'expectedAsset must be an object {network, code, issuer} or a string' };
  const code = String(raw.code ?? '').trim();
  if (!code) return { error: 'expectedAsset.code is required' };
  const issuer = raw.issuer ? String(raw.issuer).trim() : null;
  if (code !== 'XLM' && !issuer) {
    return { error: `expectedAsset for non-native asset ${code} must name its issuer` };
  }
  const network = raw.network ? String(raw.network).trim() : XLM_ASSET.network;
  return { asset: { code, issuer: code === 'XLM' ? issuer : issuer, decimals: 7, network } };
}

/**
 * Normalise contract input (flat fields and/or a nested purchaseContract
 * object; flat fields win). Returns {contract} — null for legacy requests
 * with no contract fields — or {error} for malformed input.
 *
 * Contract shape stored on the order:
 *   { maxAmountMinor|null, expectedAsset|null, merchantId|null,
 *     merchantAddress|null, resource|null }
 */
export function normalizePurchaseContract(input) {
  if (!hasPurchaseContract(input)) return { contract: null };
  const nested = (input.purchaseContract && typeof input.purchaseContract === 'object')
    ? input.purchaseContract : {};
  const pick = (...keys) => {
    for (const src of [input, nested]) {
      for (const key of keys) {
        if (src[key] !== undefined && src[key] !== null) return src[key];
      }
    }
    return undefined;
  };

  let maxAmountMinor = pick('maxAmountMinor');
  if (maxAmountMinor === undefined) {
    const maxAmount = pick('maxAmount');
    if (maxAmount !== undefined) {
      // Decimal major-unit convenience; exact 7-decimal parsing only.
      const text = String(maxAmount).trim();
      if (!/^\d+(\.\d{1,7})?$/.test(text)) {
        return { error: 'maxAmount must be a positive decimal within 7-decimal precision' };
      }
      const [whole, frac = ''] = text.split('.');
      maxAmountMinor = Number(BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, '0') || '0'));
    }
  }
  if (maxAmountMinor !== undefined) {
    if (!Number.isSafeInteger(maxAmountMinor) || maxAmountMinor <= 0) {
      return { error: 'maxAmountMinor must be a positive integer (minor units, e.g. 6000000 = 0.6 XLM)' };
    }
  } else {
    maxAmountMinor = null;
  }

  const { asset: expectedAsset, error: assetError } = parseExpectedAsset(pick('expectedAsset', 'asset'));
  if (assetError) return { error: assetError };

  const merchantRaw = pick('expectedMerchant');
  let merchantAddress = null;
  let merchantId = pick('expectedMerchantId', 'merchantId') ?? null;
  if (typeof merchantRaw === 'string') merchantAddress = merchantRaw;
  else if (merchantRaw && typeof merchantRaw === 'object') {
    merchantAddress = merchantRaw.address ?? merchantRaw.recipient ?? null;
    merchantId = merchantId ?? merchantRaw.id ?? merchantRaw.merchantId ?? null;
  } else if (merchantRaw !== undefined) {
    return { error: 'expectedMerchant must be a Stellar address string or {id, address}' };
  }
  const resource = pick('expectedResource', 'resource') ?? null;
  if (resource !== null && typeof resource !== 'string') {
    return { error: 'resource must be a string identifier' };
  }

  return {
    contract: {
      maxAmountMinor,
      // A cap needs a denomination: default to native XLM/testnet when the
      // caller capped the price but did not name the asset (fail closed).
      expectedAsset: expectedAsset ?? (maxAmountMinor !== null ? { ...XLM_ASSET } : null),
      merchantId: merchantId ? String(merchantId) : null,
      merchantAddress: merchantAddress ? String(merchantAddress) : null,
      resource,
    },
  };
}

const fmt = (minor, code) => `${minorToAmountString(minor)} ${code}`;

/**
 * Evaluate a contract against a fresh quote (or an order being approved /
 * re-delivered, shaped the same way). Pure; `now` is a Date.
 *
 * quote: {priceMinor|amountMinor, asset, recipient, resource, expiresAt,
 *         merchantId}
 * Returns {ok, violations: [{code, reason, ...}], reasons: string[]}.
 */
export function evaluatePurchaseContract(contract, quote, { now = new Date(), checkExpiry = true } = {}) {
  if (!contract) return { ok: true, violations: [], reasons: [] };
  const violations = [];
  const priceMinor = quote.priceMinor ?? quote.amountMinor;
  const quoteAsset = normalizeAsset(quote.asset) ?? quote.asset;
  const code = quoteAsset?.code ?? contract.expectedAsset?.code ?? 'XLM';

  if (checkExpiry && quote.expiresAt && now >= new Date(quote.expiresAt)) {
    violations.push({
      code: 'quote_expired',
      reason: `quote expired at ${quote.expiresAt}; no reservation or payment was made — request a fresh quote`,
      expiresAt: quote.expiresAt,
    });
  }
  if (contract.expectedAsset && quoteAsset) {
    const exp = contract.expectedAsset;
    if (exp.network !== (quoteAsset.network ?? XLM_ASSET.network)) {
      violations.push({
        code: 'asset_network_mismatch',
        reason: `quote asset is on ${quoteAsset.network ?? XLM_ASSET.network}, but this purchase authorized ${exp.network}; no payment was made`,
        expectedAsset: exp, quoteAsset,
      });
    } else if (assetKey(exp) !== assetKey(quoteAsset)) {
      violations.push({
        code: 'asset_mismatch',
        reason:
          `quote asset ${assetKey(quoteAsset)} does not match the authorized asset ${assetKey(exp)}` +
          (exp.code === quoteAsset.code
            ? ` (same code ${exp.code}, different issuer)` : '') +
          '; no payment was made',
        expectedAsset: exp, quoteAsset,
      });
    }
  }
  if (contract.merchantAddress && quote.recipient && contract.merchantAddress !== quote.recipient) {
    violations.push({
      code: 'merchant_mismatch',
      reason: `quote recipient ${quote.recipient} does not match the authorized merchant ${contract.merchantAddress}; no payment was made`,
      expectedMerchant: contract.merchantAddress, quoteRecipient: quote.recipient,
    });
  }
  if (contract.merchantId && quote.merchantId && contract.merchantId !== quote.merchantId) {
    violations.push({
      code: 'merchant_mismatch',
      reason: `quote merchant ${quote.merchantId} does not match the authorized merchant ${contract.merchantId}; no payment was made`,
      expectedMerchantId: contract.merchantId, quoteMerchantId: quote.merchantId,
    });
  }
  if (contract.resource && quote.resource && contract.resource !== quote.resource) {
    violations.push({
      code: 'resource_mismatch',
      reason: `quote resource "${quote.resource}" does not match the authorized resource "${contract.resource}"; no payment was made`,
      expectedResource: contract.resource, quoteResource: quote.resource,
    });
  }
  if (contract.maxAmountMinor !== null && contract.maxAmountMinor !== undefined
      && Number.isSafeInteger(priceMinor) && priceMinor > contract.maxAmountMinor) {
    const overByMinor = priceMinor - contract.maxAmountMinor;
    violations.push({
      code: 'quote_above_max_amount',
      reason:
        `quote ${fmt(priceMinor, code)} is ${fmt(overByMinor, code)} above this purchase's ` +
        `authorized maximum of ${fmt(contract.maxAmountMinor, code)}; ` +
        'no reservation or payment was made, and owner approval cannot raise this per-purchase cap',
      maxAmountMinor: contract.maxAmountMinor,
      quotePriceMinor: priceMinor,
      overByMinor,
      overBy: minorToAmountString(overByMinor),
      assetCode: code,
    });
  }
  return { ok: violations.length === 0, violations, reasons: violations.map((v) => v.reason) };
}

/** Stable comparison for idempotency: same key + different contract = 409. */
export function samePurchaseContract(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
