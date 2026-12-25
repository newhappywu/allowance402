// Presentation / budget-query service (v0.3.0 checklist 06), extracted
// from server.js. Read-only shaping of agents, approvals, orders and
// budgets for API responses; no payment mutation happens here.
import { XLM_ASSET, minorToAmountString } from './assets.js';
import { fromStroops, toStroops } from './policy.js';

export function createPresenters({ totalsFor, chain }) {
  function orderResult(order, extra = {}) {
    return {
      decision: order.decision,
      status: order.status,
      orderId: order.id,
      approvalId: order.approvalId,
      agentId: order.agentId,
      amountMinor: order.amountMinor,
      amount: order.amount,
      amountXlm: order.asset.code === 'XLM' ? order.amount : undefined,
      asset: order.asset,
      recipient: order.recipient,
      category: order.category,
      taskId: order.taskId,
      hash: order.hash,
      explorerUrl: order.explorerUrl,
      feeMinor: order.feeMinor,
      feeEstimatedMinor: order.feeEstimatedMinor,
      feeActualMinor: order.feeActualMinor,
      feeAsset: order.feeAsset,
      feeStatus: order.feeStatus,
      reasons: order.reasons,
      // Purchase contract bound to this order (guide 04); null for
      // legacy purchases made without per-purchase conditions.
      purchaseContract: order.purchaseContract ?? null,
      // User-confirmed task authorization bound to this order (04):
      // id + version + snapshot of the confirmed terms and the server
      // decision reasons. Null for legacy free purchases.
      authorizationId: order.authorizationId ?? null,
      authorizationVersion: order.authorizationVersion ?? null,
      authorization: order.authorization ?? null,
      delivery: order.delivery,
      ...extra,
    };
  }

  function publicAgent(agent) {
    const totals = totalsFor(agent.id, XLM_ASSET);
    return {
      id: agent.id,
      name: agent.name,
      frozen: agent.frozen,
      policy: agent.policy,
      spentTodayXlm: totals.spentTodayXlm,
      reservedTodayXlm: totals.reservedTodayXlm,
      spentMonthXlm: totals.spentMonthXlm,
      reservedMonthXlm: totals.reservedMonthXlm,
      hotWalletCapXlm: agent.hotCapMinor / 1e7,
      walletMode: agent.walletMode,
      publicKey: agent.publicKey ?? chain.agentAccount?.(agent.id),
      createdAt: agent.createdAt,
    };
  }

  function publicApproval(approval) {
    const order = approval.order;
    return {
      id: approval.id,
      orderId: approval.orderId,
      agentId: approval.agentId,
      status: approval.status,
      reasons: approval.reasons,
      createdAt: approval.createdAt,
      decidedAt: approval.decidedAt,
      decidedBy: approval.decidedBy,
      request: order
        ? {
            amountXlm: order.amount, amountMinor: order.amountMinor, asset: order.asset,
            recipient: order.recipient, category: order.category,
            purpose: order.purpose, taskId: order.taskId, memo: order.memo,
            purchaseContract: order.purchaseContract ?? null,
            authorizationId: order.authorizationId ?? null,
            authorizationVersion: order.authorizationVersion ?? null,
            authorization: order.authorization ?? null,
          }
        : null,
      authorizationId: order?.authorizationId ?? null,
      authorizationVersion: order?.authorizationVersion ?? null,
      authorization: order?.authorization ?? null,
      hash: order?.hash ?? null,
    };
  }

  /** Task authorization with cumulative usage (settled + reserved). */
  function publicAuthorization(auth, usage = { settledMinor: 0, reservedMinor: 0, usedMinor: 0 }) {
    const remainingMinor = Math.max(0, auth.totalCapMinor - usage.usedMinor);
    return {
      ...auth,
      perPurchaseCap: minorToAmountString(auth.perPurchaseCapMinor),
      totalCap: minorToAmountString(auth.totalCapMinor),
      settledMinor: usage.settledMinor,
      reservedMinor: usage.reservedMinor,
      usedMinor: usage.usedMinor,
      used: minorToAmountString(usage.usedMinor),
      remainingMinor,
      remaining: minorToAmountString(remainingMinor),
    };
  }

  function budgetFor(agent) {
    const totals = totalsFor(agent.id, XLM_ASSET);
    // Subtract in stroops (integer minor units), format last: float
    // subtraction displayed 1.1 - 0.5 - 0.5 as 0.10000000000000009
    // instead of 0.1 (guide 02).
    const dailyLimitMinor = toStroops(agent.policy.dailyLimitXlm);
    const remainingTodayMinor = Math.max(
      0, dailyLimitMinor - totals.spentTodayMinor - totals.reservedTodayMinor,
    );
    const monthlyLimitMinor = agent.policy.monthlyLimitXlm === null
      ? null : toStroops(agent.policy.monthlyLimitXlm);
    const remainingThisMonthMinor = monthlyLimitMinor === null
      ? null
      : Math.max(0, monthlyLimitMinor - totals.spentMonthMinor - totals.reservedMonthMinor);
    return {
      agentId: agent.id,
      name: agent.name,
      frozen: agent.frozen,
      walletMode: agent.walletMode,
      publicKey: agent.publicKey ?? chain.agentAccount?.(agent.id),
      asset: 'XLM',
      dailyLimit: agent.policy.dailyLimitXlm,
      dailyLimitMinor,
      spentToday: fromStroops(totals.spentTodayMinor),
      spentTodayMinor: totals.spentTodayMinor,
      reservedToday: fromStroops(totals.reservedTodayMinor),
      reservedTodayMinor: totals.reservedTodayMinor,
      remainingToday: fromStroops(remainingTodayMinor),
      remainingTodayMinor,
      monthlyLimit: agent.policy.monthlyLimitXlm,
      monthlyLimitMinor,
      spentThisMonth: fromStroops(totals.spentMonthMinor),
      spentThisMonthMinor: totals.spentMonthMinor,
      reservedThisMonth: fromStroops(totals.reservedMonthMinor),
      reservedThisMonthMinor: totals.reservedMonthMinor,
      remainingThisMonth: remainingThisMonthMinor === null
        ? null : fromStroops(remainingThisMonthMinor),
      remainingThisMonthMinor,
      taskLimit: agent.policy.taskLimitXlm,
      approvalThreshold: agent.policy.approvalThresholdXlm,
      perTxLimit: agent.policy.perTxLimitXlm,
      hotWalletCapXlm: agent.hotCapMinor / 1e7,
    };
  }

  return { orderResult, publicAgent, publicApproval, budgetFor, publicAuthorization };
}
