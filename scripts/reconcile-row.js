// Reconciliation row for the MCP demo (guide 02).
//
// Every value comes from the final order record (fetched after delivery
// via get_order_result), never from constants: the price is the order
// amount (falling back to the quote only if the order lacks one), and
// the fee is the *actual* on-chain fee. An estimated fee is never
// presented as actual — when the actual fee is not known yet the row
// says 待对账 (pending reconciliation). Orders that never reached the
// chain (denied / rejected / expired) show 不适用 (not applicable).

const NO_PAYMENT_STATUSES = new Set(['denied', 'rejected', 'expired']);

export function reconciliationRow(scenario, order, quote = null) {
  const priceMinor = order?.amountMinor ?? quote?.priceMinor ?? quote?.amountMinor ?? null;
  const status = order?.status ?? null;
  let fee;
  if (order?.feeActualMinor !== null && order?.feeActualMinor !== undefined) {
    fee = String(order.feeActualMinor);
  } else if (!order?.hash && NO_PAYMENT_STATUSES.has(status)) {
    fee = '不适用';
  } else {
    fee = '待对账';
  }
  return [
    scenario,
    priceMinor ?? '待对账',
    order?.orderId ?? order?.id ?? '待对账',
    order?.hash ?? '(none)',
    status ?? '待对账',
    fee,
  ];
}
