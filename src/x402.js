// x402-style payment quotes and settlement verification for Stellar testnet.
//
// Honesty note: this is a Stellar adaptation inspired by the x402 protocol
// (HTTP 402 + `accepts` list + X-PAYMENT credential header). It is NOT the
// official x402 "exact" scheme: official x402 settles via EVM/Solana-style
// signed payment authorizations, while here settlement proof is a Stellar
// transaction hash that the merchant verifies on Horizon (amount, recipient,
// asset, memo). The version string says so explicitly so no client mistakes
// this for wire-compatible official x402.
//
// Amounts are integer minor units (stroops for XLM, 7 decimals) everywhere
// except the legacy `priceXlm` / `amountXlm` compatibility fields.
import { randomBytes } from 'node:crypto';

export const X402_VERSION = 'x402-stellar/1';
export const DEFAULT_NETWORK = 'stellar-testnet';

/** Native XLM asset descriptor, in the shape chain.verifyPayment expects. */
export const XLM_ASSET = Object.freeze({
  code: 'XLM',
  issuer: null,
  decimals: 7,
  network: DEFAULT_NETWORK,
});

function normalizeAsset(asset, network) {
  const a = asset ?? XLM_ASSET;
  return {
    code: a.code,
    issuer: a.issuer ?? null,
    decimals: a.decimals ?? 7,
    network: a.network ?? network ?? DEFAULT_NETWORK,
  };
}

/** Milliseconds since epoch for an expiresAt given as ms, Date, or ISO string. */
export function expiryToMs(expiresAt) {
  if (expiresAt === undefined || expiresAt === null) return null;
  if (expiresAt instanceof Date) return expiresAt.getTime();
  if (typeof expiresAt === 'number') return expiresAt;
  const parsed = Date.parse(expiresAt);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Convert integer minor units to a decimal amount string, e.g.
 * minorToAmountString(5_000_000) === '0.5', (1) === '0.0000001'.
 * Accepts a safe-integer number, a bigint, or an integer string.
 * Throws on anything else (a quote with a bogus price must fail loudly).
 */
export function minorToAmountString(minor, decimals = 7) {
  let value;
  if (typeof minor === 'bigint') value = minor;
  else if (typeof minor === 'number' && Number.isSafeInteger(minor)) value = BigInt(minor);
  else if (typeof minor === 'string' && /^-?\d+$/.test(minor.trim())) value = BigInt(minor.trim());
  else throw new TypeError(`minor amount must be an integer, got ${minor}`);
  if (!Number.isSafeInteger(decimals) || decimals < 0) {
    throw new TypeError(`decimals must be a non-negative integer, got ${decimals}`);
  }
  const sign = value < 0n ? '-' : '';
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, '0');
  if (decimals === 0) return sign + digits;
  const whole = digits.slice(0, -decimals);
  const fraction = digits.slice(-decimals).replace(/0+$/, '');
  return fraction ? `${sign}${whole}.${fraction}` : sign + whole;
}

/**
 * Convert a decimal amount string to integer minor units, e.g.
 * amountStringToMinor('0.5') === 5_000_000. Returns null for anything that
 * is not a plain non-negative decimal string, and for over-precise values
 * that cannot be represented exactly at `decimals` places
 * (amountStringToMinor('0.00000001') === null at 7 decimals). Trailing zeros
 * beyond `decimals` are exact, so they are accepted.
 */
export function amountStringToMinor(str, decimals = 7) {
  if (typeof str !== 'string') return null;
  if (!Number.isSafeInteger(decimals) || decimals < 0) return null;
  const match = /^(\d+)(?:\.(\d+))?$/.exec(str.trim());
  if (!match) return null;
  const [, whole, fraction = ''] = match;
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals))) return null;
  const minor = BigInt(whole + fraction.slice(0, decimals).padEnd(decimals, '0'));
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(minor) : null;
}

/**
 * Create a payment quote (one open challenge) for a paid resource.
 * `expiresAt` may be ms since epoch, a Date, or an ISO string; it is stored
 * normalized as an ISO string (plus `expiresAtMs` for cheap comparisons).
 * `memo` defaults to a random `a402-…` value within Stellar's 28-byte limit;
 * it is what binds an on-chain payment to this quote.
 */
export function createQuote({
  resource = '/insight',
  priceMinor,
  asset,
  recipient,
  memo,
  expiresAt,
  network,
} = {}) {
  if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) {
    throw new TypeError(`priceMinor must be a positive integer, got ${priceMinor}`);
  }
  if (!recipient || typeof recipient !== 'string') {
    throw new TypeError('recipient (payTo public key) is required');
  }
  const normalizedAsset = normalizeAsset(asset, network);
  const expiresAtMs = expiryToMs(expiresAt);
  const quoteMemo = memo ?? `a402-${randomBytes(6).toString('hex')}`;
  if (Buffer.byteLength(String(quoteMemo), 'utf8') > 28) {
    throw new TypeError('memo exceeds Stellar 28-byte limit');
  }
  return {
    x402Version: X402_VERSION,
    scheme: 'exact',
    resource,
    priceMinor,
    amountMinor: priceMinor,
    asset: normalizedAsset,
    recipient,
    payTo: recipient,
    memo: quoteMemo,
    expiresAt: expiresAtMs === null ? null : new Date(expiresAtMs).toISOString(),
    expiresAtMs,
    network: network ?? normalizedAsset.network,
  };
}

/**
 * Render a quote as the HTTP 402 response body: an x402-style `accepts` list
 * plus backward-compatible flat fields (`recipient`, `memo`, and `priceXlm`
 * for XLM quotes) that pre-x402 Allowance402 clients already understand.
 */
export function quoteTo402Body(quote) {
  const decimals = quote.asset?.decimals ?? 7;
  const body = {
    error: 'payment required',
    x402Version: X402_VERSION,
    accepts: [
      {
        scheme: 'exact',
        network: quote.network ?? quote.asset?.network ?? DEFAULT_NETWORK,
        asset: quote.asset,
        amountMinor: quote.priceMinor,
        amount: minorToAmountString(quote.priceMinor, decimals),
        payTo: quote.recipient,
        memo: quote.memo,
        expiresAt: quote.expiresAt ?? null,
        resource: quote.resource,
      },
    ],
    recipient: quote.recipient,
    memo: quote.memo,
  };
  if (quote.asset?.code === 'XLM') {
    body.priceXlm = quote.priceMinor / 10 ** decimals;
  }
  return body;
}

/**
 * Encode a settlement credential for the X-PAYMENT header: base64 JSON
 * naming the Stellar transaction that paid the quote. Unlike official x402
 * this carries proof of an already-settled payment, not an authorization.
 */
export function encodePaymentCredential({ txHash, memo, network = DEFAULT_NETWORK } = {}) {
  if (!txHash) throw new TypeError('txHash is required');
  const payload = { txHash };
  if (memo !== undefined) payload.memo = memo;
  const credential = { x402Version: X402_VERSION, scheme: 'exact', network, payload };
  return Buffer.from(JSON.stringify(credential), 'utf8').toString('base64');
}

function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name) ?? undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

/**
 * Parse a payment credential from request headers. Supports the x402-style
 * `x-payment` header (base64 JSON from encodePaymentCredential) and the
 * legacy `x-payment-tx` header (bare tx hash, memo undefined — the merchant
 * then has to match the tx against its open challenges). Returns null when
 * neither header carries a usable credential.
 */
export function parsePaymentCredential(headers) {
  const encoded = headerValue(headers, 'x-payment');
  if (encoded) {
    try {
      const decoded = JSON.parse(Buffer.from(String(encoded), 'base64').toString('utf8'));
      const txHash = decoded?.payload?.txHash ?? decoded?.payload?.hash;
      if (typeof txHash === 'string' && txHash) {
        if (decoded.scheme !== undefined && decoded.scheme !== 'exact') return null;
        const memo = decoded.payload.memo;
        return { txHash, memo: typeof memo === 'string' && memo ? memo : undefined };
      }
    } catch {
      // Malformed base64/JSON: fall through to the legacy header.
    }
  }
  const legacy = headerValue(headers, 'x-payment-tx');
  if (typeof legacy === 'string' && legacy.trim()) {
    return { txHash: legacy.trim(), memo: undefined };
  }
  return null;
}

/**
 * Verify that `credential` settles `quote`: the quote must be unexpired, a
 * credential memo (when present) must match the quote memo, and the chain
 * must confirm a payment of at least the quoted amount, in the quoted asset,
 * to the quoted recipient, carrying the quote memo.
 *
 * Calls chain.verifyPayment with the new { amountMinor, asset } shape, and
 * additionally passes legacy `amountXlm` for XLM quotes so a chain that only
 * understands the old signature still verifies correctly.
 */
export async function verifySettlement({ chain, quote, credential, now = Date.now() } = {}) {
  if (!quote) return { ok: false, reasons: ['missing quote'] };
  if (!credential?.txHash) return { ok: false, reasons: ['missing payment credential'] };

  const expiresAtMs = quote.expiresAtMs ?? expiryToMs(quote.expiresAt);
  if (expiresAtMs !== null && expiresAtMs !== undefined && now > expiresAtMs) {
    return { ok: false, reasons: ['quote expired'] };
  }
  if (credential.memo !== undefined && credential.memo !== null && credential.memo !== '') {
    if (credential.memo !== quote.memo) {
      return {
        ok: false,
        reasons: [`memo mismatch: credential memo "${credential.memo}" does not match quote memo "${quote.memo}"`],
      };
    }
  }

  const decimals = quote.asset?.decimals ?? 7;
  const args = {
    hash: credential.txHash,
    amountMinor: quote.priceMinor,
    asset: quote.asset,
    destination: quote.recipient,
    memo: quote.memo,
  };
  if (quote.asset?.code === 'XLM') {
    args.amountXlm = quote.priceMinor / 10 ** decimals;
  }
  let result;
  try {
    result = await chain.verifyPayment(args);
  } catch (err) {
    return { ok: false, reasons: [`chain verification failed: ${err?.message ?? err}`] };
  }
  return {
    ok: Boolean(result?.ok),
    reasons: result?.reasons ?? (result?.ok ? ['payment verified'] : ['payment not verified']),
    payment: result?.payment,
  };
}
