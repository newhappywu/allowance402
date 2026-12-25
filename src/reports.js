// Read-only reporting service (v0.3.0 checklist 06): cost reports and
// ledger CSV, extracted from server.js. Pure functions over order rows;
// transaction ownership stays in the payment service / ledger layer.
import { assetKey } from './assets.js';
import { minorToAmountString } from './x402.js';

export function costReport(orders, groupBy) {
  const groups = new Map();
  for (const order of orders) {
    const key = groupBy === 'task'
      ? (order.taskId ?? '(no task)')
      : groupBy === 'merchant'
        ? (order.merchantId ?? order.recipient)
        : order.agentId;
    const asset = assetKey(order.asset);
    const groupKey = `${key}|${asset}`;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        group: key, asset, settledMinor: 0, reservedMinor: 0,
        feesMinor: 0, feesActualMinor: 0, feesPendingCount: 0, feeAsset: 'XLM', orders: 0,
      });
    }
    const group = groups.get(groupKey);
    group.orders += 1;
    if (['settled', 'delivered', 'paid_pending_delivery'].includes(order.status)) {
      group.settledMinor += order.amountMinor;
      group.feesMinor += order.feeActualMinor ?? order.feeMinor ?? 0;
      if (order.feeActualMinor != null) group.feesActualMinor += order.feeActualMinor;
      else if (order.feeStatus === 'pending_reconcile') group.feesPendingCount += 1;
    } else if (['reserved', 'pending_approval', 'submitting', 'unknown'].includes(order.status)) {
      group.reservedMinor += order.amountMinor;
    }
  }
  return [...groups.values()].map((g) => ({
    ...g,
    settled: minorToAmountString(g.settledMinor),
    reserved: minorToAmountString(g.reservedMinor),
    fees: minorToAmountString(g.feesMinor),
  }));
}

export function ledgerCsv(orders) {
  const columns = [
    'orderId', 'createdAt', 'settledAt', 'agentId', 'kind', 'status', 'decision',
    'amountMinor', 'amount', 'asset', 'feeMinor', 'feeEstimatedMinor', 'feeActualMinor', 'feeAsset', 'feeStatus', 'recipient', 'category',
    'purpose', 'taskId', 'merchantId', 'approvalId', 'hash', 'idempotencyKey',
  ];
  const escape = (v) => {
    const text = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const rows = [...orders].reverse().map((o) =>
    [
      o.id, o.createdAt, o.settledAt, o.agentId, o.kind, o.status, o.decision,
      o.amountMinor, minorToAmountString(o.amountMinor), assetKey(o.asset),
      o.feeMinor, o.feeEstimatedMinor, o.feeActualMinor, o.feeAsset, o.feeStatus, o.recipient, o.category, o.purpose, o.taskId, o.merchantId,
      o.approvalId, o.hash, o.idempotencyKey,
    ].map(escape).join(','),
  );
  return [columns.join(','), ...rows].join('\r\n') + '\r\n';
}


/** Per-task budget view (11): budget, reserved, settled, available, fees
 * (XLM, separate from principal), delivery-state counts. Cancelled/
 * rejected/denied orders are not spend; paid-pending-delivery is spend;
 * re-delivery never double counts (one order row). */
export function taskReport(orders, taskLimitMinorByAgent = {}) {
  const groups = new Map();
  for (const o of orders) {
    const taskId = o.taskId ?? '(no task)';
    const asset = assetKey(o.asset);
    const key = `${taskId}|${asset}|${o.agentId}`;
    if (!groups.has(key)) {
      groups.set(key, {
        taskId, asset, agentId: o.agentId,
        budgetMinor: taskLimitMinorByAgent[o.agentId] ?? null,
        settledMinor: 0, reservedMinor: 0, feesActualMinor: 0, feesPendingCount: 0,
        feeAsset: 'XLM', delivered: 0, paidPendingDelivery: 0, pendingApproval: 0, orders: 0,
      });
    }
    const g = groups.get(key);
    g.orders += 1;
    if (['settled', 'delivered', 'paid_pending_delivery'].includes(o.status)) {
      g.settledMinor += o.amountMinor;
      if (o.feeActualMinor != null) g.feesActualMinor += o.feeActualMinor;
      else if (o.feeStatus === 'pending_reconcile') g.feesPendingCount += 1;
      if (o.status === 'delivered') g.delivered += 1;
      if (o.status === 'paid_pending_delivery') g.paidPendingDelivery += 1;
    } else if (['reserved', 'pending_approval', 'submitting', 'unknown'].includes(o.status)) {
      g.reservedMinor += o.amountMinor;
      if (o.status === 'pending_approval') g.pendingApproval += 1;
    }
  }
  return [...groups.values()].map((g) => ({
    ...g,
    availableMinor: g.budgetMinor === null ? null
      : Math.max(0, g.budgetMinor - g.settledMinor - g.reservedMinor),
    settled: minorToAmountString(g.settledMinor),
    reserved: minorToAmountString(g.reservedMinor),
    available: g.budgetMinor === null ? null
      : minorToAmountString(Math.max(0, g.budgetMinor - g.settledMinor - g.reservedMinor)),
  }));
}
