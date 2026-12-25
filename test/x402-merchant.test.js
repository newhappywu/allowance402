// Independent merchant + x402-style settlement, end to end with a bare
// fetch client and MockChain payments. The merchant shares no state with
// the dashboard server: quote -> pay -> credential -> data, plus the
// rejection paths (expired, wrong recipient, underpaid, memo mismatch,
// replay) and both credential header formats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MockChain } from '../src/chain.js';
import { createMerchant } from '../src/merchant.js';
import {
  X402_VERSION,
  amountStringToMinor,
  encodePaymentCredential,
  minorToAmountString,
  parsePaymentCredential,
} from '../src/x402.js';

const PRICE_MINOR = 5_000_000; // 0.5 XLM
const DATA = { insight: 'paid insight', signal: 'test-signal' };

async function startMerchant(options = {}) {
  const chain = await new MockChain().init();
  const { server, state } = createMerchant({
    chain,
    recipient: chain.accounts.merchant,
    priceMinor: PRICE_MINOR,
    data: DATA,
    ...options,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (path, headers = {}) => {
    const res = await fetch(`${base}${path}`, { headers });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const close = () =>
    new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(resolve);
    });
  return { chain, server, state, base, get, close };
}

/** GET the resource unpaid and return the 402 quote body. */
async function fetchQuote(merchant) {
  const res = await merchant.get('/insight');
  assert.equal(res.status, 402);
  return res.json;
}

/** Pay a quote through MockChain exactly as an independent client would. */
async function payQuote(merchant, quote, overrides = {}) {
  const accept = quote.accepts[0];
  return merchant.chain.pay({
    amountXlm: amountStringToMinor(accept.amount) / 1e7,
    destination: accept.payTo,
    memo: accept.memo,
    ...overrides,
  });
}

test('health endpoint and 402 quote shape', async () => {
  const merchant = await startMerchant();
  try {
    const health = await merchant.get('/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.json, { ok: true });

    const quote = await fetchQuote(merchant);
    assert.equal(quote.error, 'payment required');
    assert.equal(quote.x402Version, X402_VERSION);
    assert.equal(quote.accepts.length, 1);
    const [accept] = quote.accepts;
    assert.equal(accept.scheme, 'exact');
    assert.equal(accept.network, 'stellar-testnet');
    assert.deepEqual(accept.asset, {
      code: 'XLM',
      issuer: null,
      decimals: 7,
      network: 'stellar-testnet',
    });
    assert.equal(accept.amountMinor, PRICE_MINOR);
    assert.equal(accept.amount, '0.5');
    assert.equal(accept.payTo, merchant.chain.accounts.merchant);
    assert.equal(accept.resource, '/insight');
    assert.ok(accept.memo);
    assert.ok(Date.parse(accept.expiresAt) > Date.now());
    // Backward-compatible flat fields for pre-x402 clients.
    assert.equal(quote.priceXlm, 0.5);
    assert.equal(quote.recipient, accept.payTo);
    assert.equal(quote.memo, accept.memo);
    // The challenge is remembered server-side, keyed by memo.
    assert.ok(merchant.state.challenges.has(accept.memo));
  } finally {
    await merchant.close();
  }
});

test('quote -> pay -> X-PAYMENT credential -> 200 data', async () => {
  const merchant = await startMerchant();
  try {
    const quote = await fetchQuote(merchant);
    const { hash } = await payQuote(merchant, quote);
    const res = await merchant.get('/insight', {
      'x-payment': encodePaymentCredential({ txHash: hash, memo: quote.memo }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.insight, DATA.insight);
    assert.equal(res.json.data.signal, DATA.signal);
    assert.equal(res.json.data.paidWithTx, hash);
    assert.ok(merchant.state.redeemed.has(hash));
    assert.equal(merchant.state.challenges.has(quote.memo), false);
  } finally {
    await merchant.close();
  }
});

test('legacy X-Payment-Tx header also settles', async () => {
  const merchant = await startMerchant();
  try {
    const quote = await fetchQuote(merchant);
    const { hash } = await payQuote(merchant, quote);
    const res = await merchant.get('/insight', { 'x-payment-tx': hash });
    assert.equal(res.status, 200);
    assert.equal(res.json.data.paidWithTx, hash);
  } finally {
    await merchant.close();
  }
});

test('expired quote is rejected even with a real payment', async () => {
  let nowMs = Date.now();
  const merchant = await startMerchant({ quoteTtlMs: 60_000, now: () => nowMs });
  try {
    const quote = await fetchQuote(merchant);
    const { hash } = await payQuote(merchant, quote);
    nowMs += 61_000; // past expiry
    const res = await merchant.get('/insight', {
      'x-payment': encodePaymentCredential({ txHash: hash, memo: quote.memo }),
    });
    assert.equal(res.status, 402);
    assert.match(res.json.reasons.join(' '), /expired/);
    assert.equal(merchant.state.redeemed.has(hash), false);
  } finally {
    await merchant.close();
  }
});

test('payment to the wrong recipient is rejected', async () => {
  const merchant = await startMerchant();
  try {
    const quote = await fetchQuote(merchant);
    const { hash } = await payQuote(merchant, quote, { destination: 'GWRONG-RECIPIENT' });
    const res = await merchant.get('/insight', {
      'x-payment': encodePaymentCredential({ txHash: hash, memo: quote.memo }),
    });
    assert.equal(res.status, 402);
    assert.match(res.json.reasons.join(' '), /recipient/);
  } finally {
    await merchant.close();
  }
});

test('underpayment and memo mismatch are rejected', async () => {
  const merchant = await startMerchant();
  try {
    const quote = await fetchQuote(merchant);
    const underpaid = await payQuote(merchant, quote, { amountXlm: 0.1 });
    const underpaidRes = await merchant.get('/insight', {
      'x-payment': encodePaymentCredential({ txHash: underpaid.hash, memo: quote.memo }),
    });
    assert.equal(underpaidRes.status, 402);
    assert.match(underpaidRes.json.reasons.join(' '), /underpaid/);

    // Paid in full, but the tx carries a different memo than the quote.
    const wrongMemo = await payQuote(merchant, quote, { memo: 'a402-not-the-quote' });
    const wrongMemoRes = await merchant.get('/insight', {
      'x-payment': encodePaymentCredential({ txHash: wrongMemo.hash, memo: quote.memo }),
    });
    assert.equal(wrongMemoRes.status, 402);
    assert.match(wrongMemoRes.json.reasons.join(' '), /memo/);
  } finally {
    await merchant.close();
  }
});

test('redeeming the same tx hash twice returns 409', async () => {
  const merchant = await startMerchant();
  try {
    const quote = await fetchQuote(merchant);
    const { hash } = await payQuote(merchant, quote);
    const headers = {
      'x-payment': encodePaymentCredential({ txHash: hash, memo: quote.memo }),
    };
    const first = await merchant.get('/insight', headers);
    assert.equal(first.status, 200);
    const replay = await merchant.get('/insight', headers);
    assert.equal(replay.status, 409);
    // Also via the legacy header: the hash itself is spent.
    const legacyReplay = await merchant.get('/insight', { 'x-payment-tx': hash });
    assert.equal(legacyReplay.status, 409);
  } finally {
    await merchant.close();
  }
});

test('amount string <-> minor unit conversion', () => {
  assert.equal(amountStringToMinor('0.5'), 5_000_000);
  assert.equal(amountStringToMinor('1'), 10_000_000);
  assert.equal(amountStringToMinor('0.0000001'), 1);
  assert.equal(amountStringToMinor('12.3456789'), 123_456_789);
  // Over-precision cannot be represented exactly at 7 decimals.
  assert.equal(amountStringToMinor('0.00000001'), null);
  assert.equal(amountStringToMinor('1.00000005'), null);
  // Trailing zeros beyond 7 places are exact, so they are accepted.
  assert.equal(amountStringToMinor('0.50000000'), 5_000_000);
  assert.equal(amountStringToMinor('abc'), null);
  assert.equal(amountStringToMinor('-1'), null);
  assert.equal(amountStringToMinor('1e-3'), null);
  assert.equal(amountStringToMinor(''), null);
  assert.equal(amountStringToMinor(0.5), null);

  assert.equal(minorToAmountString(5_000_000), '0.5');
  assert.equal(minorToAmountString(10_000_000), '1');
  assert.equal(minorToAmountString(1), '0.0000001');
  assert.equal(minorToAmountString(123_456_789), '12.3456789');
  assert.equal(minorToAmountString(0), '0');
});

test('credential encode/parse roundtrip and legacy header', () => {
  const encoded = encodePaymentCredential({ txHash: 'abc123', memo: 'a402-x' });
  const decoded = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  assert.equal(decoded.x402Version, X402_VERSION);
  assert.equal(decoded.scheme, 'exact');
  assert.equal(decoded.network, 'stellar-testnet');
  assert.deepEqual(decoded.payload, { txHash: 'abc123', memo: 'a402-x' });

  assert.deepEqual(parsePaymentCredential({ 'x-payment': encoded }), {
    txHash: 'abc123',
    memo: 'a402-x',
  });
  // Header names are case-insensitive; legacy header has no memo.
  assert.deepEqual(parsePaymentCredential({ 'X-Payment-Tx': 'deadbeef' }), {
    txHash: 'deadbeef',
    memo: undefined,
  });
  assert.equal(parsePaymentCredential({}), null);
  assert.equal(parsePaymentCredential({ 'x-payment': 'not-base64-json!!' }), null);
});
