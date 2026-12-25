import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEvidence } from '../scripts/check-evidence.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const evidence = JSON.parse(readFileSync(join(ROOT, 'docs/evidence.json'), 'utf8'));
const judgeText = readFileSync(join(ROOT, 'docs/judge.md'), 'utf8');
const readDoc = (name) => {
  const path = join(ROOT, 'docs', name);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
};

test('docs/evidence.json matches the judge.md evidence table', () => {
  assert.deepEqual(checkEvidence(evidence, judgeText, readDoc), []);
});

test('evidence rows are desensitized testnet records in video order', () => {
  assert.equal(evidence.rows.length, 4);
  for (const row of evidence.rows) {
    assert.match(row.orderId, /^ord-[a-z0-9]+-[a-f0-9]+$/);
    assert.ok(Number.isInteger(row.priceMinor) && row.priceMinor > 0);
    assert.ok(Number.isInteger(row.capMinor) && row.capMinor > 0);
    if (row.txHash) assert.match(row.txHash, /^[a-f0-9]{64}$/);
  }
  // The denied row is the only one without a transaction.
  assert.deepEqual(
    evidence.rows.filter((r) => r.txHash === null).map((r) => r.decision),
    ['denied'],
  );
});

test('drift guard catches a tampered hash, price and order id', () => {
  const tamperedHash = judgeText.replace(
    evidence.rows[0].txHash,
    '0'.repeat(64),
  );
  assert.ok(checkEvidence(evidence, tamperedHash, readDoc).length > 0);

  const wrongPrice = structuredClone(evidence);
  wrongPrice.rows[1].priceMinor = 9000000;
  assert.ok(checkEvidence(wrongPrice, judgeText, readDoc).length > 0);

  const wrongOrder = structuredClone(evidence);
  wrongOrder.rows[2].orderId = 'ord-zzzzzzzz-00000000';
  assert.ok(checkEvidence(wrongOrder, judgeText, readDoc).length > 0);
});
