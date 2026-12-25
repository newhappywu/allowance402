// Presentation / budget-query service (v0.3.0 checklist 06), extracted
// from server.js. Read-only shaping of agents, approvals, orders and
// budgets for API responses; no payment mutation happens here.
import { XLM_ASSET } from './assets.js';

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
          }
        : null,
      hash: order?.hash ?? null,
    };
  }

  function budgetFor(agent) {
    const totals = totalsFor(agent.id, XLM_ASSET);
    return {
      agentId: agent.id,
      name: agent.name,
      frozen: agent.frozen,
      walletMode: agent.walletMode,
      publicKey: agent.publicKey ?? chain.agentAccount?.(agent.id),
      asset: 'XLM',
      dailyLimit: agent.policy.dailyLimitXlm,
      spentToday: totals.spentTodayXlm,
      reservedToday: totals.reservedTodayXlm,
      remainingToday: Math.max(0, agent.policy.dailyLimitXlm - totals.spentTodayXlm - totals.reservedTodayXlm),
      monthlyLimit: agent.policy.monthlyLimitXlm,
      spentThisMonth: totals.spentMonthXlm,
      reservedThisMonth: totals.reservedMonthXlm,
      remainingThisMonth: agent.policy.monthlyLimitXlm === null
        ? null
        : Math.max(0, agent.policy.monthlyLimitXlm - totals.spentMonthXlm - totals.reservedMonthXlm),
      taskLimit: agent.policy.taskLimitXlm,
      approvalThreshold: agent.policy.approvalThresholdXlm,
      perTxLimit: agent.policy.perTxLimitXlm,
      hotWalletCapXlm: agent.hotCapMinor / 1e7,
    };
  }

  return { orderResult, publicAgent, publicApproval, budgetFor };
}
