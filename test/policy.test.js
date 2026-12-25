import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPolicy,
  evaluatePayment,
  evaluateOwnerApproval,
  toStroops,
  fromStroops,
} from '../src/policy.js';

const policy = createPolicy({
  dailyLimitXlm: 50,
  perTxLimitXlm: 25,
  approvalThresholdXlm: 5,
  allowedRecipients: ['GMERCHANT'],
  allowedCategories: ['api', 'compute'],
});

test('stroop conversion is exact for typical amounts', () => {
  assert.equal(toStroops(0.5), 5_000_000);
  assert.equal(toStroops('1.25'), 12_500_000);
  assert.equal(fromStroops(12_500_000), 1.25);
  assert.equal(toStroops('nope'), null);
});

test('small allowlisted payment is auto-approved', () => {
  const v = evaluatePayment(policy, { amountXlm: 1, recipient: 'GMERCHANT', category: 'api' });
  assert.equal(v.decision, 'approved');
});

test('payment exactly at threshold is auto-approved, above needs approval', () => {
  assert.equal(
    evaluatePayment(policy, { amountXlm: 5, recipient: 'GMERCHANT', category: 'api' }).decision,
    'approved',
  );
  const v = evaluatePayment(policy, { amountXlm: 5.01, recipient: 'GMERCHANT', category: 'api' });
  assert.equal(v.decision, 'needs_approval');
  assert.match(v.reasons[0], /auto-approval threshold/);
});

test('unknown recipient needs owner approval', () => {
  const v = evaluatePayment(policy, { amountXlm: 1, recipient: 'GSTRANGER', category: 'api' });
  assert.equal(v.decision, 'needs_approval');
  assert.match(v.reasons.join(' '), /allowlist/);
});

test('unknown category needs owner approval', () => {
  const v = evaluatePayment(policy, { amountXlm: 1, recipient: 'GMERCHANT', category: 'gambling' });
  assert.equal(v.decision, 'needs_approval');
});

test('per-transaction hard limit denies outright', () => {
  const v = evaluatePayment(policy, { amountXlm: 26, recipient: 'GMERCHANT', category: 'api' });
  assert.equal(v.decision, 'denied');
  assert.match(v.reasons[0], /per-transaction limit/);
});

test('daily limit accounts for amount already spent', () => {
  const v = evaluatePayment(
    policy,
    { amountXlm: 4, recipient: 'GMERCHANT', category: 'api' },
    { spentTodayXlm: 47 },
  );
  assert.equal(v.decision, 'denied');
  assert.equal(v.remainingTodayXlm, 3);
});

test('expired policy denies everything', () => {
  const expired = createPolicy({ expiresAt: '2026-01-01T00:00:00Z' });
  const v = evaluatePayment(
    expired,
    { amountXlm: 1, recipient: 'G', category: 'api' },
    { now: '2026-06-01T00:00:00Z' },
  );
  assert.equal(v.decision, 'denied');
  assert.match(v.reasons[0], /expired/);
});

test('invalid amounts are denied', () => {
  for (const amountXlm of [0, -1, NaN, 'abc', undefined]) {
    assert.equal(
      evaluatePayment(policy, { amountXlm, recipient: 'GMERCHANT', category: 'api' }).decision,
      'denied',
    );
  }
});

test('empty allowlists allow any recipient/category under threshold', () => {
  const open = createPolicy({ allowedRecipients: [], allowedCategories: [] });
  assert.equal(
    evaluatePayment(open, { amountXlm: 1, recipient: 'GANY', category: 'anything' }).decision,
    'approved',
  );
});

test('owner approval waives soft rules but not hard caps', () => {
  assert.equal(
    evaluateOwnerApproval(policy, { amountXlm: 10, recipient: 'GSTRANGER', category: 'x' }).ok,
    true,
  );
  assert.equal(evaluateOwnerApproval(policy, { amountXlm: 26 }).ok, false);
  assert.equal(
    evaluateOwnerApproval(policy, { amountXlm: 10 }, { spentTodayXlm: 45 }).ok,
    false,
  );
});

test('createPolicy rejects inconsistent limits', () => {
  assert.throws(() => createPolicy({ approvalThresholdXlm: 30, perTxLimitXlm: 25 }));
  assert.throws(() => createPolicy({ perTxLimitXlm: 60, dailyLimitXlm: 50 }));
  assert.throws(() => createPolicy({ dailyLimitXlm: -1 }));
});
