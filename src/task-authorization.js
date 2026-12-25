// User-confirmed task authorization (guide 04, managed purchases).
//
// The legacy purchase contract (purchase-contract.js) is a *client*
// condition: whoever holds the agent token states a per-purchase cap.
// A task authorization is different — it is confirmed by the user (the
// admin principal) ahead of time and stored server-side: this agent, for
// this task, at this merchant/resource, in this asset, may spend at most
// X per purchase and Y in total, between validFrom and expiresAt. The
// agent can only *reference* an authorization by id; it cannot create,
// raise, extend or revoke one (admin-only API), a client-supplied
// maxAmount can only tighten the effective cap (never raise it), and
// owner approval of a queued payment cannot raise it either — raising a
// cap requires an explicit user reconfirmation, which bumps the version.
//
// Enforcement is server-side, inside the same ledger transaction that
// reserves budget, against settled + actively-reserved usage of that
// authorization. It is NOT an on-chain signature authorization: no
// Stellar signer/multisig/auth-entry is created; the guarantee is that
// this server will not reserve or submit a payment outside the confirmed
// terms (testnet only).
import { amountToMinor, assetKey, minorToAmountString } from './assets.js';

const fmt = (minor, code) => `${minorToAmountString(minor)} ${code}`;

/**
 * Parse a cap given as integer minor units and/or a decimal major-unit
 * amount. Returns {present, value|null, error}. Minor wins when both are
 * given, but a contradictory pair is rejected rather than guessed at.
 */
export function parseCapMinor(body, { minorKeys, decimalKeys, label }) {
  let minor;
  for (const key of minorKeys) {
    if (body?.[key] !== undefined && body?.[key] !== null) { minor = body[key]; break; }
  }
  let decimal;
  for (const key of decimalKeys) {
    if (body?.[key] !== undefined && body?.[key] !== null) { decimal = body[key]; break; }
  }
  if (minor === undefined && decimal === undefined) return { present: false, value: null };
  let fromDecimal = null;
  if (decimal !== undefined) {
    fromDecimal = amountToMinor(decimal);
    if (fromDecimal === null) {
      return { present: true, error: `${label} must be a positive decimal within 7-decimal precision (e.g. 0.6)` };
    }
  }
  if (minor !== undefined) {
    if (!Number.isSafeInteger(minor) || minor <= 0) {
      return { present: true, error: `${label}Minor must be a positive integer (minor units, e.g. 6000000 = 0.6 XLM)` };
    }
    if (fromDecimal !== null && fromDecimal !== minor) {
      return { present: true, error: `${label} and ${label}Minor disagree; send only one` };
    }
    return { present: true, value: minor };
  }
  if (fromDecimal <= 0) return { present: true, error: `${label} must be positive` };
  return { present: true, value: fromDecimal };
}

/** Snapshot of the confirmed terms bound to an order (traceability). */
export function authorizationSnapshot(auth, extra = {}) {
  if (!auth) return null;
  return {
    id: auth.id,
    version: auth.version,
    authorizer: auth.authorizer,
    agentId: auth.agentId,
    taskId: auth.taskId,
    merchantId: auth.merchantId,
    merchantAddress: auth.merchantAddress,
    resource: auth.resource,
    network: auth.network,
    asset: auth.asset,
    perPurchaseCapMinor: auth.perPurchaseCapMinor,
    totalCapMinor: auth.totalCapMinor,
    validFrom: auth.validFrom,
    expiresAt: auth.expiresAt,
    status: auth.status,
    confirmedBy: auth.confirmedBy,
    confirmedAt: auth.confirmedAt,
    ...extra,
  };
}

/**
 * Evaluate a managed purchase against the current authorization terms.
 * Pure; the caller supplies cumulative usage (settled + active reserved,
 * excluding the order under approval when re-checking) read inside the
 * reservation transaction, so concurrent purchases cannot collectively
 * exceed the total cap.
 *
 * quote: {priceMinor, asset, recipient, resource, merchantId}
 * request: {agentId, taskId, clientMaxMinor}
 * Returns {ok, violations, reasons, effectiveCapMinor, remainingMinor,
 *          explanation[]} — explanation lines are recorded on the order
 *          even when the purchase proceeds, so the decision is auditable.
 */
export function evaluateTaskAuthorization(auth, { quote, agentId, taskId, clientMaxMinor = null, usedMinor = 0, now = new Date() }) {
  const violations = [];
  const explanation = [];
  const priceMinor = quote.priceMinor ?? quote.amountMinor;
  const code = auth.asset.code;
  const remainingMinor = Math.max(0, auth.totalCapMinor - usedMinor);
  // The client limit can only tighten: effective cap is the minimum.
  const effectiveCapMinor = clientMaxMinor !== null && clientMaxMinor !== undefined
    ? Math.min(auth.perPurchaseCapMinor, clientMaxMinor)
    : auth.perPurchaseCapMinor;

  explanation.push(
    `user-confirmed task authorization ${auth.id} v${auth.version} by ${auth.authorizer}: ` +
    `task "${auth.taskId}", per-purchase cap ${fmt(auth.perPurchaseCapMinor, code)}, ` +
    `total cap ${fmt(auth.totalCapMinor, code)} (${fmt(usedMinor, code)} already settled/reserved, ` +
    `${fmt(remainingMinor, code)} remaining), valid ${auth.validFrom} to ${auth.expiresAt}`,
  );
  if (clientMaxMinor !== null && clientMaxMinor !== undefined) {
    explanation.push(clientMaxMinor > auth.perPurchaseCapMinor
      ? `client maxAmount ${fmt(clientMaxMinor, code)} is above the user-confirmed per-purchase cap ` +
        `${fmt(auth.perPurchaseCapMinor, code)}; effective cap stays ${fmt(effectiveCapMinor, code)} ` +
        '(a client limit cannot raise the authorization)'
      : `client maxAmount ${fmt(clientMaxMinor, code)} tightens the user-confirmed per-purchase cap ` +
        `${fmt(auth.perPurchaseCapMinor, code)}; effective cap is ${fmt(effectiveCapMinor, code)}`);
  }

  if (auth.agentId !== agentId) {
    violations.push({
      code: 'authorization_agent_mismatch',
      reason: `authorization ${auth.id} was confirmed for agent ${auth.agentId}, not ${agentId}; no reservation or payment was made`,
    });
  }
  if (taskId !== null && taskId !== undefined && taskId !== auth.taskId) {
    violations.push({
      code: 'authorization_task_mismatch',
      reason: `request task "${taskId}" does not match the authorized task "${auth.taskId}"; no reservation or payment was made`,
    });
  }
  if (auth.status !== 'active') {
    violations.push({
      code: 'authorization_revoked',
      reason: `authorization ${auth.id} was revoked by ${auth.authorizer}; unpaid purchases under it stop — no reservation or payment was made`,
    });
  } else if (now < new Date(auth.validFrom)) {
    violations.push({
      code: 'authorization_not_yet_valid',
      reason: `authorization ${auth.id} is not valid until ${auth.validFrom}; no reservation or payment was made`,
    });
  } else if (now >= new Date(auth.expiresAt)) {
    violations.push({
      code: 'authorization_expired',
      reason: `authorization ${auth.id} expired at ${auth.expiresAt}; unpaid purchases under it stop — no reservation or payment was made (reconfirm to extend)`,
    });
  }
  if (auth.merchantAddress && quote.recipient && auth.merchantAddress !== quote.recipient) {
    violations.push({
      code: 'authorization_merchant_mismatch',
      reason: `quote recipient ${quote.recipient} does not match the authorized merchant ${auth.merchantAddress}; no reservation or payment was made`,
      expectedMerchant: auth.merchantAddress, quoteRecipient: quote.recipient,
    });
  }
  if (auth.merchantId && quote.merchantId && auth.merchantId !== quote.merchantId) {
    violations.push({
      code: 'authorization_merchant_mismatch',
      reason: `quote merchant ${quote.merchantId} does not match the authorized merchant ${auth.merchantId}; no reservation or payment was made`,
      expectedMerchantId: auth.merchantId, quoteMerchantId: quote.merchantId,
    });
  }
  if (auth.resource && quote.resource !== auth.resource) {
    violations.push({
      code: 'authorization_resource_mismatch',
      reason: quote.resource
        ? `quote resource "${quote.resource}" does not match the authorized resource "${auth.resource}"; no reservation or payment was made`
        : `this authorization is bound to resource "${auth.resource}" but the request names no resource; no reservation or payment was made`,
      expectedResource: auth.resource, quoteResource: quote.resource ?? null,
    });
  }
  const quoteAsset = quote.asset;
  if (quoteAsset) {
    if (auth.network !== (quoteAsset.network ?? auth.network)) {
      violations.push({
        code: 'authorization_asset_mismatch',
        reason: `quote asset is on ${quoteAsset.network}, but this authorization confirmed ${auth.network}; no reservation or payment was made`,
        expectedAsset: auth.asset, quoteAsset,
      });
    } else if (assetKey(auth.asset) !== assetKey(quoteAsset)) {
      violations.push({
        code: 'authorization_asset_mismatch',
        reason:
          `quote asset ${assetKey(quoteAsset)} does not match the authorized asset ${assetKey(auth.asset)}` +
          (auth.asset.code === quoteAsset.code ? ` (same code ${auth.asset.code}, different issuer)` : '') +
          '; no reservation or payment was made',
        expectedAsset: auth.asset, quoteAsset,
      });
    }
  }
  if (Number.isSafeInteger(priceMinor) && priceMinor > auth.perPurchaseCapMinor) {
    const overByMinor = priceMinor - auth.perPurchaseCapMinor;
    violations.push({
      code: 'quote_above_authorization_cap',
      reason:
        `quote ${fmt(priceMinor, code)} is ${fmt(overByMinor, code)} above the user-confirmed ` +
        `per-purchase cap of ${fmt(auth.perPurchaseCapMinor, code)} for task "${auth.taskId}" ` +
        `(authorization ${auth.id} v${auth.version}, confirmed by ${auth.authorizer}); ` +
        'no reservation or payment was made, and owner approval cannot raise this cap — ' +
        'the user must reconfirm the authorization to raise it',
      perPurchaseCapMinor: auth.perPurchaseCapMinor,
      quotePriceMinor: priceMinor,
      overByMinor,
      overBy: minorToAmountString(overByMinor),
      assetCode: code,
    });
  }
  if (Number.isSafeInteger(priceMinor) && usedMinor + priceMinor > auth.totalCapMinor) {
    const shortfallMinor = usedMinor + priceMinor - auth.totalCapMinor;
    violations.push({
      code: 'authorization_total_cap_exceeded',
      reason:
        `quote ${fmt(priceMinor, code)} exceeds the remaining task authorization total: ` +
        `total cap ${fmt(auth.totalCapMinor, code)}, ${fmt(usedMinor, code)} already settled/reserved, ` +
        `${fmt(remainingMinor, code)} remaining, shortfall ${fmt(shortfallMinor, code)}; ` +
        'no reservation or payment was made',
      totalCapMinor: auth.totalCapMinor,
      usedMinor,
      remainingMinor,
      quotePriceMinor: priceMinor,
      shortfallMinor,
      assetCode: code,
    });
  }
  return {
    ok: violations.length === 0,
    violations,
    reasons: violations.map((v) => v.reason),
    effectiveCapMinor,
    remainingMinor,
    explanation,
  };
}
