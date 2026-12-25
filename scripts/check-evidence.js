#!/usr/bin/env node
// Drift guard: docs/evidence.json is the single source of truth for the
// first evidence table in docs/judge.md (between the evidence-table
// markers). Every row's order ID, price/cap (integer minor units),
// decision, tx hash (or explicit no-transaction marker), fee, video
// timecode, log link and run label must appear verbatim in that table,
// and the table must not contain order IDs absent from evidence.json.
// Also verifies each log link target file (and heading anchor) exists.
// Exit 1 on any mismatch. No network, no secrets.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const START = '<!-- evidence-table:start -->';
const END = '<!-- evidence-table:end -->';

function slugify(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s/g, '-');
}

function anchorsOf(markdown) {
  const anchors = new Set();
  for (const line of markdown.split('\n')) {
    const m = line.match(/^#{1,6}\s+(.*)$/);
    if (m) anchors.add(slugify(m[1]));
  }
  return anchors;
}

// Pure check over texts; readFile(relPathFromDocs) -> string|null is
// injected so tests can exercise drift without touching the repo.
export function checkEvidence(evidence, judgeText, readDoc) {
  const errors = [];
  const start = judgeText.indexOf(START);
  const end = judgeText.indexOf(END);
  if (start === -1 || end === -1 || end <= start) {
    return [`judge.md: evidence table markers ${START} / ${END} missing`];
  }
  const table = judgeText.slice(start, end);
  const tableLines = table.split('\n').filter((l) => l.trim().startsWith('|'));

  const seenOrderIds = new Set();
  for (const row of evidence.rows ?? []) {
    const matching = tableLines.filter((l) => l.includes(row.orderId));
    if (matching.length !== 1) {
      errors.push(
        `${row.orderId}: expected exactly 1 evidence-table row, found ${matching.length}`,
      );
      continue;
    }
    seenOrderIds.add(row.orderId);
    const line = matching[0];
    const expect = (needle, what) => {
      if (!line.includes(String(needle))) {
        errors.push(`${row.orderId}: judge.md row missing ${what} "${needle}"`);
      }
    };
    expect(row.priceMinor, 'priceMinor');
    expect(row.capMinor, 'capMinor');
    expect(row.decision, 'decision');
    expect(row.timecode, 'timecode');
    expect(row.logLink, 'logLink');
    expect(row.runLabel, 'runLabel');
    if (row.txHash) {
      expect(row.txHash, 'txHash');
      if (!line.includes(`https://horizon-testnet.stellar.org/transactions/${row.txHash}`)) {
        errors.push(`${row.orderId}: judge.md row missing Horizon link for txHash`);
      }
    } else if (!/no transaction/i.test(line)) {
      errors.push(`${row.orderId}: txHash is null but judge.md row lacks "no transaction"`);
    }
    if (row.feeStroops != null) {
      expect(`${row.feeStroops} stroops`, 'feeStroops');
    } else if (!/fee (not applicable|not recorded)/i.test(line)) {
      errors.push(
        `${row.orderId}: feeStroops is null but judge.md row lacks "fee not applicable/recorded"`,
      );
    }
    // Log link target must really exist (file + heading anchor).
    const [filePart, anchor] = row.logLink.split('#');
    const targetText = readDoc(filePart === '' ? 'judge.md' : filePart);
    if (targetText == null) {
      errors.push(`${row.orderId}: logLink target "${filePart}" does not exist`);
    } else if (anchor && !anchorsOf(targetText).has(anchor)) {
      errors.push(`${row.orderId}: logLink anchor "#${anchor}" not found in ${filePart || 'judge.md'}`);
    }
  }

  for (const m of table.matchAll(/ord-[a-z0-9]+-[a-f0-9]+/g)) {
    if (!seenOrderIds.has(m[0])) {
      errors.push(`judge.md evidence table contains order ${m[0]} absent from evidence.json`);
    }
  }
  return errors;
}

function main() {
  const evidence = JSON.parse(readFileSync(join(ROOT, 'docs/evidence.json'), 'utf8'));
  const judgeText = readFileSync(join(ROOT, 'docs/judge.md'), 'utf8');
  const readDoc = (name) => {
    const path = join(ROOT, 'docs', name);
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
  };
  const errors = checkEvidence(evidence, judgeText, readDoc);
  if (errors.length) {
    console.error('evidence check FAILED:');
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`evidence check ok: ${evidence.rows.length} rows, judge.md table matches docs/evidence.json`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
