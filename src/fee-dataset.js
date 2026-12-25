// Sourced dataset for the paid merchant resource: a summary of the actual
// fees charged by the most recent Stellar testnet transactions, fetched
// from Horizon at delivery time. This replaces the old fixed sample: every
// payload carries its source URL, fetch timestamp, the exact window of
// transactions used, and the aggregation method, so a buyer (or judge) can
// re-fetch the same Horizon page and recompute every number.
//
// If Horizon is unreachable the payload says so explicitly
// (available:false) instead of serving stale or invented figures.
export const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';

function median(sorted) {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * Pure aggregation over Horizon transaction records
 * ({hash, fee_charged, created_at, ledger, successful}).
 * fee_charged is a stroop integer string in the Horizon API.
 */
export function summarizeFees(records) {
  const rows = records
    .map((r) => ({
      hash: r.hash,
      feeStroops: Number(r.fee_charged),
      createdAt: r.created_at,
      ledger: r.ledger,
      successful: r.successful !== false,
    }))
    .filter((r) => r.hash && Number.isSafeInteger(r.feeStroops) && r.feeStroops >= 0);
  if (rows.length === 0) return null;
  const fees = rows.map((r) => r.feeStroops).sort((a, b) => a - b);
  const total = fees.reduce((sum, f) => sum + f, 0);
  return {
    count: rows.length,
    successfulCount: rows.filter((r) => r.successful).length,
    totalFeeStroops: total,
    minFeeStroops: fees[0],
    maxFeeStroops: fees[fees.length - 1],
    medianFeeStroops: median(fees),
    meanFeeStroops: Math.round((total / rows.length) * 100) / 100,
    window: {
      newestCreatedAt: rows[0].createdAt,
      oldestCreatedAt: rows[rows.length - 1].createdAt,
      newestLedger: rows[0].ledger,
      oldestLedger: rows[rows.length - 1].ledger,
    },
    transactions: rows,
  };
}

/**
 * Build the merchant data function. `fetchImpl` and `now` are injectable
 * for tests; production uses global fetch against Horizon testnet.
 */
export function createFeeDataset({
  horizonUrl = DEFAULT_HORIZON_URL,
  limit = 20,
  fetchImpl = fetch,
  now = () => new Date(),
} = {}) {
  const sourceUrl = `${horizonUrl.replace(/\/$/, '')}/transactions?limit=${limit}&order=desc`;
  return async function feeDataset() {
    const generatedAt = now().toISOString();
    const base = {
      dataset: 'stellar-testnet recent transaction fees (Horizon)',
      sample: false,
      generatedAt,
      source: {
        name: 'Stellar testnet Horizon',
        url: sourceUrl,
      },
      method:
        `Fetched the ${limit} most recent testnet transactions from Horizon ` +
        'at delivery time; aggregated fee_charged (stroops) over that ' +
        'window: count, total, min, max, median, mean. Re-fetch the source ' +
        'URL and recompute to verify; the window moves as new ledgers close.',
    };
    try {
      const res = await fetchImpl(sourceUrl, {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`Horizon HTTP ${res.status}`);
      const body = await res.json();
      const records = body?._embedded?.records ?? [];
      const summary = summarizeFees(records);
      if (!summary) throw new Error('Horizon returned no usable transaction records');
      return {
        ...base,
        available: true,
        ...summary,
        insight:
          `Across the ${summary.count} most recent Stellar testnet ` +
          `transactions, the median fee actually charged was ` +
          `${summary.medianFeeStroops} stroops ` +
          `(${summary.medianFeeStroops / 1e7} XLM); total ` +
          `${summary.totalFeeStroops} stroops. Source: Horizon testnet, ` +
          `fetched ${generatedAt}.`,
      };
    } catch (err) {
      return {
        ...base,
        available: false,
        error: `source unavailable: ${err?.message ?? err}`,
        insight:
          'The Horizon fee dataset could not be fetched at delivery time; ' +
          'no figures are reported rather than serving stale or invented data.',
      };
    }
  };
}
