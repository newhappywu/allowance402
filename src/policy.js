// Allowance402 policy engine.
//
// Pure, dependency-free module: given an owner-defined spending policy and an
// agent's payment request, decide whether the payment is auto-approved, denied
// outright, or needs explicit owner approval. All amounts are in XLM and are
// compared as integer stroops (1 XLM = 10^7 stroops) to avoid float drift.

export const STROOPS_PER_XLM = 10_000_000;

/** Convert an XLM amount (number or numeric string) to integer stroops. */
export function toStroops(xlm) {
  const n = typeof xlm === 'string' ? Number(xlm) : xlm;
  if (!Number.isFinite(n)) return null;
  return Math.round(n * STROOPS_PER_XLM);
}

/** Convert integer stroops back to an XLM number. */
export function fromStroops(stroops) {
  return stroops / STROOPS_PER_XLM;
}

export const DEFAULT_POLICY = Object.freeze({
  // Hard caps: exceeding either is an outright denial.
  dailyLimitXlm: 50,
  perTxLimitXlm: 25,
  // Soft cap: above this, a human owner must approve each payment.
  approvalThresholdXlm: 5,
  // Empty list = any recipient / category allowed.
  allowedRecipients: [],
  allowedCategories: ['api', 'compute', 'data', 'tools'],
  // ISO timestamp or null = no expiry.
  expiresAt: null,
});

/**
 * Create a validated policy from partial owner input.
 * Throws on nonsensical values so misconfiguration fails loudly.
 */
export function createPolicy(input = {}) {
  const policy = { ...DEFAULT_POLICY, ...input };
  for (const key of ['dailyLimitXlm', 'perTxLimitXlm', 'approvalThresholdXlm']) {
    if (!Number.isFinite(policy[key]) || policy[key] < 0) {
      throw new Error(`policy.${key} must be a non-negative number`);
    }
  }
  if (policy.approvalThresholdXlm > policy.perTxLimitXlm) {
    throw new Error('approvalThresholdXlm cannot exceed perTxLimitXlm');
  }
  if (policy.perTxLimitXlm > policy.dailyLimitXlm) {
    throw new Error('perTxLimitXlm cannot exceed dailyLimitXlm');
  }
  if (!Array.isArray(policy.allowedRecipients) || !Array.isArray(policy.allowedCategories)) {
    throw new Error('allowedRecipients and allowedCategories must be arrays');
  }
  if (policy.expiresAt !== null && Number.isNaN(Date.parse(policy.expiresAt))) {
    throw new Error('expiresAt must be an ISO timestamp or null');
  }
  return policy;
}

/**
 * Evaluate a payment request against a policy.
 *
 * @param {object} policy   from createPolicy()
 * @param {object} request  { amountXlm, recipient, category, purpose? }
 * @param {object} state    { spentTodayXlm = 0, now = new Date() }
 * @returns {{ decision: 'approved'|'denied'|'needs_approval', reasons: string[],
 *             remainingTodayXlm: number }}
 */
export function evaluatePayment(policy, request, state = {}) {
  const spentTodayXlm = state.spentTodayXlm ?? 0;
  const now = state.now ? new Date(state.now) : new Date();
  const amount = toStroops(request?.amountXlm);
  const remaining = Math.max(0, fromStroops(toStroops(policy.dailyLimitXlm) - toStroops(spentTodayXlm)));
  const done = (decision, reasons) => ({ decision, reasons, remainingTodayXlm: remaining });

  if (amount === null || amount <= 0) {
    return done('denied', ['amount must be a positive number of XLM']);
  }
  if (policy.expiresAt && now >= new Date(policy.expiresAt)) {
    return done('denied', [`policy expired at ${policy.expiresAt}`]);
  }
  if (amount > toStroops(policy.perTxLimitXlm)) {
    return done('denied', [
      `${request.amountXlm} XLM exceeds the per-transaction limit of ${policy.perTxLimitXlm} XLM`,
    ]);
  }
  if (toStroops(spentTodayXlm) + amount > toStroops(policy.dailyLimitXlm)) {
    return done('denied', [
      `${request.amountXlm} XLM would exceed the daily limit of ${policy.dailyLimitXlm} XLM ` +
        `(${spentTodayXlm} XLM already spent today, ${remaining} XLM remaining)`,
    ]);
  }

  const softReasons = [];
  if (amount > toStroops(policy.approvalThresholdXlm)) {
    softReasons.push(
      `${request.amountXlm} XLM is above the ${policy.approvalThresholdXlm} XLM auto-approval threshold`,
    );
  }
  if (
    policy.allowedRecipients.length > 0 &&
    !policy.allowedRecipients.includes(request.recipient)
  ) {
    softReasons.push('recipient is not on the owner allowlist');
  }
  if (
    policy.allowedCategories.length > 0 &&
    request.category &&
    !policy.allowedCategories.includes(request.category)
  ) {
    softReasons.push(`category "${request.category}" is not on the owner allowlist`);
  }
  if (softReasons.length > 0) {
    return done('needs_approval', softReasons);
  }
  return done('approved', ['within policy: under threshold, allowlisted, daily budget available']);
}

/**
 * Re-check hard caps at the moment an owner approves a queued payment.
 * Soft rules are waived by the owner's explicit approval; hard caps are not.
 */
export function evaluateOwnerApproval(policy, request, state = {}) {
  const spentTodayXlm = state.spentTodayXlm ?? 0;
  const now = state.now ? new Date(state.now) : new Date();
  const amount = toStroops(request?.amountXlm);
  if (amount === null || amount <= 0) return { ok: false, reasons: ['invalid amount'] };
  if (policy.expiresAt && now >= new Date(policy.expiresAt)) {
    return { ok: false, reasons: [`policy expired at ${policy.expiresAt}`] };
  }
  if (amount > toStroops(policy.perTxLimitXlm)) {
    return {
      ok: false,
      reasons: [`exceeds per-transaction hard limit of ${policy.perTxLimitXlm} XLM`],
    };
  }
  if (toStroops(spentTodayXlm) + amount > toStroops(policy.dailyLimitXlm)) {
    return { ok: false, reasons: [`would exceed daily hard limit of ${policy.dailyLimitXlm} XLM`] };
  }
  return { ok: true, reasons: ['owner approved; hard caps satisfied'] };
}
