// Allowance402 policy engine.
//
// Pure, dependency-free module: given an owner-defined spending policy and an
// agent's payment request, decide whether the payment is auto-approved, denied
// outright, or needs explicit owner approval. Amounts are compared as integer
// minor units (1 unit = 10^7 minor, Stellar's 7 decimals) to avoid float
// drift. Limits apply per asset: XLM spend never consumes a USD budget.
//
// Budget accounting is reservation-aware: callers pass settled spend plus
// active reservations, so concurrent requests cannot collectively exceed a
// hard cap — the second request sees the first one's reservation.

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
  // Hard caps: exceeding any of these is an outright denial.
  dailyLimitXlm: 50,
  perTxLimitXlm: 25,
  // Monthly hard cap (null = no monthly cap) and per-task hard cap
  // (null = tasks share the daily/monthly budgets only).
  monthlyLimitXlm: 1000,
  taskLimitXlm: null,
  // Soft cap: above this, a human owner must approve each payment.
  approvalThresholdXlm: 5,
  // Empty list = any recipient / category allowed.
  allowedRecipients: [],
  allowedCategories: ['api', 'compute', 'data', 'tools'],
  // When true, payments must match a trusted merchant-directory entry
  // (recipient + category bound by the owner) to auto-approve.
  requireMerchantDirectory: true,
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
  for (const key of ['monthlyLimitXlm', 'taskLimitXlm']) {
    if (policy[key] !== null && policy[key] !== undefined) {
      if (!Number.isFinite(policy[key]) || policy[key] < 0) {
        throw new Error(`policy.${key} must be a non-negative number or null`);
      }
    } else {
      policy[key] = null;
    }
  }
  if (policy.approvalThresholdXlm > policy.perTxLimitXlm) {
    throw new Error('approvalThresholdXlm cannot exceed perTxLimitXlm');
  }
  if (policy.perTxLimitXlm > policy.dailyLimitXlm) {
    throw new Error('perTxLimitXlm cannot exceed dailyLimitXlm');
  }
  if (policy.monthlyLimitXlm !== null && policy.dailyLimitXlm > policy.monthlyLimitXlm) {
    throw new Error('dailyLimitXlm cannot exceed monthlyLimitXlm');
  }
  if (!Array.isArray(policy.allowedRecipients) || !Array.isArray(policy.allowedCategories)) {
    throw new Error('allowedRecipients and allowedCategories must be arrays');
  }
  policy.requireMerchantDirectory = policy.requireMerchantDirectory !== false;
  if (policy.expiresAt !== null && Number.isNaN(Date.parse(policy.expiresAt))) {
    throw new Error('expiresAt must be an ISO timestamp or null');
  }
  return policy;
}

const minorOf = (request) =>
  Number.isSafeInteger(request?.amountMinor) ? request.amountMinor : toStroops(request?.amountXlm);

const sumMinor = (...values) =>
  values.reduce((acc, v) => acc + (toStroops(v ?? 0) ?? 0), 0);

/**
 * Evaluate a payment request against a policy.
 *
 * @param {object} policy   from createPolicy()
 * @param {object} request  { amountXlm|amountMinor, recipient, category, taskId?,
 *                            merchantMatch?: {ok, reasons[]} }
 * @param {object} state    { spentTodayXlm, reservedTodayXlm, spentMonthXlm,
 *                            reservedMonthXlm, spentTaskXlm, reservedTaskXlm, now }
 * @returns {{ decision: 'approved'|'denied'|'needs_approval', reasons: string[],
 *             remainingTodayXlm: number, remainingMonthXlm: number|null }}
 */
export function evaluatePayment(policy, request, state = {}) {
  const now = state.now ? new Date(state.now) : new Date();
  const amount = minorOf(request);
  const usedToday = sumMinor(state.spentTodayXlm, state.reservedTodayXlm);
  const usedMonth = sumMinor(state.spentMonthXlm, state.reservedMonthXlm);
  const usedTask = sumMinor(state.spentTaskXlm, state.reservedTaskXlm);
  const remainingToday = Math.max(0, fromStroops(toStroops(policy.dailyLimitXlm) - usedToday));
  const remainingMonth =
    policy.monthlyLimitXlm === null
      ? null
      : Math.max(0, fromStroops(toStroops(policy.monthlyLimitXlm) - usedMonth));
  const done = (decision, reasons) => ({
    decision,
    reasons,
    remainingTodayXlm: remainingToday,
    remainingMonthXlm: remainingMonth,
  });
  const amountLabel = request?.amountXlm ?? (amount !== null ? fromStroops(amount) : '?');

  if (amount === null || amount <= 0) {
    return done('denied', ['amount must be a positive amount']);
  }
  if (policy.expiresAt && now >= new Date(policy.expiresAt)) {
    return done('denied', [`policy expired at ${policy.expiresAt}`]);
  }
  if (amount > toStroops(policy.perTxLimitXlm)) {
    return done('denied', [
      `${amountLabel} exceeds the per-transaction limit of ${policy.perTxLimitXlm}`,
    ]);
  }
  if (usedToday + amount > toStroops(policy.dailyLimitXlm)) {
    return done('denied', [
      `${amountLabel} would exceed the daily limit of ${policy.dailyLimitXlm} ` +
        `(${fromStroops(usedToday)} already spent or reserved today, ${remainingToday} remaining)`,
    ]);
  }
  if (policy.monthlyLimitXlm !== null && usedMonth + amount > toStroops(policy.monthlyLimitXlm)) {
    return done('denied', [
      `${amountLabel} would exceed the monthly limit of ${policy.monthlyLimitXlm} ` +
        `(${fromStroops(usedMonth)} already spent or reserved this month, ${remainingMonth} remaining)`,
    ]);
  }
  if (request?.taskId && policy.taskLimitXlm !== null && usedTask + amount > toStroops(policy.taskLimitXlm)) {
    return done('denied', [
      `${amountLabel} would exceed the per-task limit of ${policy.taskLimitXlm} for task "${request.taskId}" ` +
        `(${fromStroops(usedTask)} already spent or reserved on this task)`,
    ]);
  }

  const softReasons = [];
  if (amount > toStroops(policy.approvalThresholdXlm)) {
    softReasons.push(
      `${amountLabel} is above the ${policy.approvalThresholdXlm} auto-approval threshold`,
    );
  }
  if (
    policy.allowedRecipients.length > 0 &&
    !policy.allowedRecipients.includes(request.recipient)
  ) {
    softReasons.push('recipient is not on the owner allowlist');
  }
  if (policy.allowedCategories.length > 0) {
    if (!request.category) {
      // A missing category is not a free pass: the owner restricted
      // categories, so an uncategorised spend needs a human (checklist 07).
      softReasons.push('category is missing; owner restricts categories, so approval is required');
    } else if (!policy.allowedCategories.includes(request.category)) {
      softReasons.push(`category "${request.category}" is not on the owner allowlist`);
    }
  }
  // Trusted merchant directory verdict (recipient/category binding).
  if (request?.merchantMatch && !request.merchantMatch.ok) {
    softReasons.push(...request.merchantMatch.reasons);
  }
  if (softReasons.length > 0) {
    return done('needs_approval', softReasons);
  }
  return done('approved', ['within policy: under threshold, allowlisted, budget available']);
}

/**
 * Re-check hard caps at the moment an owner approves a queued payment.
 * Soft rules are waived by the owner's explicit approval; hard caps are not.
 * The order's own reservation is excluded by the caller (it already holds
 * budget), so state must reflect other orders only.
 */
export function evaluateOwnerApproval(policy, request, state = {}) {
  const now = state.now ? new Date(state.now) : new Date();
  const amount = minorOf(request);
  if (amount === null || amount <= 0) return { ok: false, reasons: ['invalid amount'] };
  if (policy.expiresAt && now >= new Date(policy.expiresAt)) {
    return { ok: false, reasons: [`policy expired at ${policy.expiresAt}`] };
  }
  if (amount > toStroops(policy.perTxLimitXlm)) {
    return {
      ok: false,
      reasons: [`exceeds per-transaction hard limit of ${policy.perTxLimitXlm}`],
    };
  }
  const checks = [
    ['daily', policy.dailyLimitXlm, sumMinor(state.spentTodayXlm, state.reservedTodayXlm)],
    ['monthly', policy.monthlyLimitXlm, sumMinor(state.spentMonthXlm, state.reservedMonthXlm)],
    [
      'per-task',
      request?.taskId ? policy.taskLimitXlm : null,
      sumMinor(state.spentTaskXlm, state.reservedTaskXlm),
    ],
  ];
  for (const [label, limit, used] of checks) {
    if (limit !== null && limit !== undefined && used + amount > toStroops(limit)) {
      return { ok: false, reasons: [`would exceed ${label} hard limit of ${limit}`] };
    }
  }
  return { ok: true, reasons: ['owner approved; hard caps satisfied'] };
}
