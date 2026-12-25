// Audit-log CSV export (pure, unit-tested).
//
// One row per audit event, oldest first so the file reads as a ledger.
// Fields are RFC 4180-escaped: values containing commas, quotes or newlines
// are wrapped in double quotes with inner quotes doubled.

export const AUDIT_CSV_COLUMNS = [
  'id',
  'at',
  'kind',
  'agentId',
  'agentName',
  'amountXlm',
  'recipient',
  'category',
  'purpose',
  'via',
  'hash',
  'explorerUrl',
  'reasons',
  // Appended columns (ledger era): who acted, which order/asset/task.
  'actor',
  'orderId',
  'approvalId',
  'amountMinor',
  'asset',
  'feeMinor',
  'feeEstimatedMinor',
  'feeActualMinor',
  'feeAsset',
  'feeStatus',
  'taskId',
  'merchantId',
];

function escapeField(value) {
  if (value === null || value === undefined) return '';
  const text = Array.isArray(value) ? value.join('; ') : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** @param {Array<object>} audit newest-first audit entries from app state. */
export function auditToCsv(audit) {
  const rows = [...audit].reverse().map((entry) =>
    AUDIT_CSV_COLUMNS.map((col) => escapeField(entry[col])).join(','),
  );
  return [AUDIT_CSV_COLUMNS.join(','), ...rows].join('\r\n') + '\r\n';
}
