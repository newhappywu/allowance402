// Roadmap 03 data selection: the merchant sells a sourced dataset — actual
// fees of recent Stellar testnet transactions from Horizon, with source
// URL, timestamp and recomputable aggregation — not a fixed sample.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFeeDataset, summarizeFees } from '../src/fee-dataset.js';
import { MockChain } from '../src/chain.js';
import { createMerchant } from '../src/merchant.js';
import { encodePaymentCredential } from '../src/x402.js';

const RECORDS = [
  { hash: 'a'.repeat(64), fee_charged: '100', created_at: '2026-12-25T09:00:10Z', ledger: 300, successful: true },
  { hash: 'b'.repeat(64), fee_charged: '250', created_at: '2026-12-25T09:00:05Z', ledger: 299, successful: true },
  { hash: 'c'.repeat(64), fee_charged: '100', created_at: '2026-12-25T09:00:00Z', ledger: 299, successful: false },
  { hash: 'd'.repeat(64), fee_charged: '10000', created_at: '2026-12-25T08:59:55Z', ledger: 298, successful: true },
];

test('summarizeFees aggregates fee_charged recomputably', () => {
  const s = summarizeFees(RECORDS);
  assert.equal(s.count, 4);
  assert.equal(s.successfulCount, 3);
  assert.equal(s.totalFeeStroops, 10450);
  assert.equal(s.minFeeStroops, 100);
  assert.equal(s.maxFeeStroops, 10000);
  assert.equal(s.medianFeeStroops, 175); // (100+250)/2
  assert.equal(s.meanFeeStroops, 2612.5);
  assert.equal(s.window.newestLedger, 300);
  assert.equal(s.window.oldestLedger, 298);
  assert.equal(s.transactions[1].feeStroops, 250);
  assert.equal(summarizeFees([]), null);
  assert.equal(summarizeFees([{ hash: 'x', fee_charged: 'NaN' }]), null);
});

test('fee dataset payload carries source, timestamp and method', async () => {
  let requestedUrl;
  const data = createFeeDataset({
    limit: 4,
    now: () => new Date('2026-12-25T09:01:00Z'),
    fetchImpl: async (url) => {
      requestedUrl = url;
      return { ok: true, json: async () => ({ _embedded: { records: RECORDS } }) };
    },
  });
  const payload = await data();
  assert.equal(requestedUrl, 'https://horizon-testnet.stellar.org/transactions?limit=4&order=desc');
  assert.equal(payload.sample, false);
  assert.equal(payload.available, true);
  assert.equal(payload.generatedAt, '2026-12-25T09:01:00.000Z');
  assert.equal(payload.source.url, requestedUrl);
  assert.match(payload.method, /fee_charged/);
  assert.equal(payload.medianFeeStroops, 175);
  assert.match(payload.insight, /median fee actually charged was 175 stroops/);
});

test('fee dataset reports unavailable instead of inventing figures', async () => {
  const data = createFeeDataset({
    fetchImpl: async () => { throw new Error('network down'); },
  });
  const payload = await data();
  assert.equal(payload.available, false);
  assert.equal(payload.sample, false);
  assert.match(payload.error, /network down/);
  assert.equal(payload.medianFeeStroops, undefined);
});

test('merchant serves async sourced dataset after payment', async () => {
  const chain = await new MockChain().init();
  const { server } = createMerchant({
    chain,
    recipient: chain.accounts.merchant,
    priceMinor: 5_000_000,
    data: createFeeDataset({
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({ _embedded: { records: RECORDS } }),
      }),
    }),
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const quoteRes = await fetch(`${base}/insight`);
    assert.equal(quoteRes.status, 402);
    const quote = await quoteRes.json();
    const accept = quote.accepts[0];
    const paid = await chain.pay({
      amountXlm: 0.5,
      destination: accept.payTo,
      memo: accept.memo,
    });
    const res = await fetch(`${base}/insight`, {
      headers: {
        'X-PAYMENT': encodePaymentCredential({ txHash: paid.hash, memo: accept.memo }),
      },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.sample, false);
    assert.equal(body.data.available, true);
    assert.equal(body.data.count, 4);
    assert.equal(body.data.paidWithTx, paid.hash);
    assert.match(body.data.source.url, /horizon-testnet\.stellar\.org\/transactions/);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});
