# Allowance402 — judge entry point

**Let an AI agent buy data on its own, while a human keeps the budget and
the approval right — and every settled payment is verifiable on Stellar
testnet.**

No keys, no wallet, no Node install needed for this page: the settled
transactions below are public testnet records you can open right now.

- ▶️ [Demo video](demo.mp4) (~90 seconds, English captions — buy at
  0.5 XLM under a 0.6 cap, price-rise to 0.7 denied, human approval,
  Horizon verification; recorded testnet runs, order IDs shown are real)
- 🤖 [Live model call](model-call-session.md) +
  [36s video](model-call.mp4) — a real AI agent given only a
  natural-language prompt chose each MCP tool live: quote 0.7 over its
  0.6 cap → policy denied, no payment; repriced to 0.5 → bought,
  delivered, reconciled (fixed sample data, labelled)
- 🌌 [What Stellar does here](stellar-role.md) — three-column
  comparison (balance only / daily budget + approval / + purchase
  contract & user-confirmed task authorization), merchant verification
  without the wallet database, one actual fee and one measured delivery
  (n=1)
- 🧪 [User validation](user-validation.md) — **not yet validated**
  （待验证）: no external participants yet; plan and recording template
- 📄 This page: read-only replay by run batch — (A) main-video cases,
  (B) independent online trial, (C) live model call (static, no install)
- 💻 [Source code](https://github.com/yinjiangchong/allowance402)
- 🔁 Reproduce: `npm ci && npm test` (mock chain, no network), then see
  [developer testnet steps](#developer-full-testnet-run) below.

## Read-only replay: switch by run batch （按运行批次切换）

This page is a **static, read-only replay** （只读回放） of recorded
Stellar testnet runs: no install, no keys, no wallet, and nothing here
can pay. Read one batch at a time — **switching batch means switching
to a new budget context. Never add spent amounts or remaining budgets
across batches (A/B/C), or across sub-rounds inside a batch.** Every
replay row below shows the same fields: budget before → after
(`remainingToday`), denial or approval reason, payment hash (or
explicitly no transaction), delivery status, and retry count.
「未记录」 (not recorded) means the source record does not state that
value; it is not zero and is not inferred from another batch.

| Batch | What it is | Budget / limit parameters (this batch only) | Replay |
|---|---|---|---|
| **A — main-video cases** （主视频案例） | Video-ordered edit of recorded runs from 2026-12-25; itself a composite of two sub-runs whose budgets also must not be added | ai-task sub-run: 5 XLM/day, 0.6 XLM per-purchase contract cap, 1 XLM auto-approval threshold. Separate clean-checkout `demo:mcp` sub-run (approval row): threshold lowered to 0.1 XLM; that run ended at a 1.1 XLM daily limit with 0.1 XLM remaining; its initial daily limit is 未记录 in the clean-checkout summary | [Batch A table below](#start-here-from-the-demo-video-to-each-order) |
| **B — independent online trial** （独立在线试用，路线图第三节） | Independent working-copy script trial: `ai-task-demo.js` then `mcp-client-demo.js` in a fresh copy with new testnet accounts. **Not an external user** and **not counted in any external-user count**; fixed sample data | Round 1: 5 XLM/day, 0.6 XLM cap (0.7 quote denied, remaining still 5; two 0.5 buys, spent 1, remaining 4). Round 2: auto-approved 0.5 + pending-approval 0.5 approved by script and delivered; daily limit then 1.1 XLM, cumulative spent 1, remaining 0.1, next 0.5 denied. Round 2 initial daily limit / threshold: 未记录. **The two rounds' budgets must not be added** | [Batch B table below](#batch-b-independent-online-trial) |
| **C — live model call** (model-call，真实模型调用） | A real AI agent given only a natural-language prompt chose each MCP tool live; merchant repricing 0.7 → 0.5 was operator-simulated and labelled | 5 XLM/day, 5 XLM per-transaction limit, 1 XLM auto-approval threshold, 0.6 XLM purchase-contract cap from the prompt | [Batch C table below](#batch-c-live-model-call-model-call) + [full session](model-call-session.md) |

The historical three-scenario run further down is a fourth, earlier
recorded run kept for completeness; it is not part of the A/B/C switch
and its budget must not be combined with any batch above.

## Start here: from the demo video to each order

**Batch A — main-video cases.** The table follows the order events appear in [demo.mp4](demo.mp4)
(timecodes from the frame durations in `scripts/render-demo-video.py`).
**The video is an edit of multiple recorded runs from 2026-12-25, and it
reorders events within a run** (in the ai-task log the denial happened
before the successful buy; the video shows the buy first). Each row
labels its run — **do not add balances or remaining budgets across rows
from different runs.** The fourth row (delivery recovery) is not in the
main video; it is in the same ai-task run and its
[terminal-session video](ai-task-demo.mp4).

Machine-readable source of truth: [evidence.json](evidence.json) —
`scripts/check-evidence.js` (run in CI and `test/evidence.test.js`)
fails if this table's order IDs, prices, caps or hashes drift from it.
Amounts: 10000000 minor units (stroops) = 1 XLM.

<!-- evidence-table:start -->

| Video | Event (run) | Order | Price / cap (minor) | Budget before → after (`remainingToday`) | Decision / denial or approval reason | Payment hash / verify | Delivery | Retries | Log |
|---|---|---|---|---|---|---|---|---|---|
| 0:17-0:32 | Buy at 0.5 XLM within the 0.6 XLM per-purchase cap (ai-task run (5 XLM/day)) | `ord-my2nrwyx-88e016fb` | 0.5 XLM (5000000 minor) / cap 0.6 XLM (6000000 minor) | 5 XLM → 未记录 (not recorded immediately after this buy; after both ai-task buys: remaining 4 XLM, spent 1 XLM) | `approved-delivered` — no denial; quote within the purchase contract | `55f18f32…f6aa87`, 0.5 XLM settled, fee 100 stroops (actual) — [Horizon tx](https://horizon-testnet.stellar.org/transactions/55f18f3290fd576095d9b2dc4db4a5d1677f392a28e1fbad13fa85cfbdf6aa87) · [explorer](https://stellar.expert/explorer/testnet/tx/55f18f3290fd576095d9b2dc4db4a5d1677f392a28e1fbad13fa85cfbdf6aa87) | `delivered` — data delivered and cited with its timestamp | 0 (no `retry_delivery` for this order in the log) | [ai-task-demo.md#terminal-session](ai-task-demo.md#terminal-session) |
| 0:32-0:50 | Merchant reprices 0.5 → 0.7 XLM, over the 0.6 cap (ai-task run (5 XLM/day)) | `ord-my2nrww2-23d8ebdc` | 0.7 XLM (7000000 minor) / cap 0.6 XLM (6000000 minor) | 5 XLM → 5 XLM (unchanged, nothing reserved or paid) | `denied` — "quote 0.7 XLM is 0.1 XLM above this purchase's authorized maximum of 0.6 XLM; no reservation or payment was made, and owner approval cannot raise this per-purchase cap" | **No transaction** — denied before reservation/payment, so there is deliberately no transaction link; fee not applicable | none — nothing was bought | 0 (not applicable — denied before payment) | [ai-task-demo.md#terminal-session](ai-task-demo.md#terminal-session) |
| 0:50-1:10 | Human approval: owner had lowered the auto-approval threshold to 0.1 XLM (separate clean-checkout demo:mcp run) | `ord-my2nua0c-59491fa1` | 0.5 XLM (5000000 minor) / threshold 0.1 XLM (1000000 minor; auto-approval threshold, not a per-purchase contract cap) | 未记录 → 未记录 (individual before/after not recorded in the clean-checkout summary; that run ended with 0.1 XLM remaining after its A+B+C scenarios) | `needs-approval-then-approved-delivered` — 0.5 XLM above the 0.1 XLM threshold, queued with no payment until the owner approved | `48ac7aeb…9e307`, 0.5 XLM settled after approval, fee 100 stroops (actual), exactly one payment — [Horizon tx](https://horizon-testnet.stellar.org/transactions/48ac7aeb625d6eaf0f01b9b7a17ef1f9a2a5116ed2e8048512d95c8b7519e307) · [explorer](https://stellar.expert/explorer/testnet/tx/48ac7aeb625d6eaf0f01b9b7a17ef1f9a2a5116ed2e8048512d95c8b7519e307) | `delivered` after approval | 未记录 (clean-checkout summary does not record a retry count for this order) | [clean-checkout run below](#clean-checkout-reproduction-guide-07--recorded-2026-12-25) |
| not in demo.mp4 | Paid, delivery interrupted (503), recovered via `retry_delivery` (ai-task run (5 XLM/day)) | `ord-my2ns012-f5a03e23` | 0.5 XLM (5000000 minor) / cap 0.6 XLM (6000000 minor) | 未记录 → 4 XLM (before this buy not separately recorded; end of ai-task run: spent 1 XLM, remaining 4 XLM) | `delivered-after-retry` — no denial; payment had settled but data was not delivered (simulated 503), retry on the same order delivered it, **the same single hash before and after the retry** (no second payment) | `d6125d06…0a8584`, 0.5 XLM settled once; fee not recorded in the log (see Horizon) — [Horizon tx](https://horizon-testnet.stellar.org/transactions/d6125d0633655f5c5827e894d373d072ff23e1c4121fd30fcb5c8ff0680a8584) · [explorer](https://stellar.expert/explorer/testnet/tx/d6125d0633655f5c5827e894d373d072ff23e1c4121fd30fcb5c8ff0680a8584) | `paid_pending_delivery` → `delivered` | 1 (`retry_delivery` call recorded in the log) | [ai-task-demo.md#evidence](ai-task-demo.md#evidence) |

<!-- evidence-table:end -->

Purchase-contract background (guide 04/05): a wallet daily limit is not
a per-purchase price cap. `buy_api` takes `maxAmountMinor` plus the
expected asset (network/code/issuer), merchant and resource, checked
against the fresh quote before any reservation or payment; owner
approval cannot raise the cap. The ai-task rows above are that contract
in action (research-assistant task, 5 XLM/day, 0.6 XLM cap, fixed sample
data labelled as such; full session in [ai-task-demo.md](ai-task-demo.md),
acceptance tests in `test/layer2-04-contract.test.js`).

### What proves what

- **The chain proves payment.** Horizon shows amount, payer, recipient
  and fee for the settled rows. It does not show *why* the payment was
  allowed.
- **The order record proves the approval path.** Policy reasons,
  approval queueing, the owner's decision and the denial live in the
  Allowance402 ledger (see the linked logs); a denial is proven by that
  record — an absent hash alone is not independent proof of non-payment.
- **The merchant receipt proves delivery.** The `delivery` payload with
  `paidWithTx` equal to the settled hash shows the data was actually
  served for that payment.

Budget limits and approvals are enforced by the Allowance402 server
(reservations + policy checks in one database transaction); Stellar
testnet performs settlement. We do not claim the limits are enforced by
an on-chain contract. Everything is testnet — no real funds anywhere.
The paid asset here is XLM; stablecoin MCP purchase is pending
acceptance and is not claimed.

## Batch B: independent online trial

独立在线试用（路线图第三节）— a separate batch from A and C; do not
add its budgets to theirs. This was an **independent working-copy
script trial** (fresh copy, production dependencies, newly generated
testnet accounts, local merchant, MCP script clients running
`ai-task-demo.js` then `mcp-client-demo.js`), **not an external user**,
and it is **currently not counted in any external-user count**
（当前不计入外部用户数）. The dataset was **fixed sample data**; the
price rise and the delivery interruption were deliberately simulated,
while the Stellar testnet transactions and Horizon lookups were real.
**Testnet resets may break the Horizon links below**
（测试网重置后链接可能失效）. The two rounds used different budgets —
**the two rounds' remaining budgets must not be added together**
（两轮预算不能相加）. Order IDs other than the denied order, exact
policy-reason wording, fees and exact retry counts were not recorded
in the trial record and are shown as 未记录； each settled payment was
0.5 XLM.

Round 1 (5 XLM/day, 0.6 XLM cap), then round 2 (auto + approval, daily
limit adjusted to 1.1 XLM):

| Round / event | Order | Price / cap | Budget before → after (`remainingToday`) | Denial or approval reason | Payment hash / verify | Delivery | Retries |
|---|---|---|---|---|---|---|---|
| Round 1 — price rise denied （涨价拒绝） | `ord-my2ren4s-ba9da32f` | quote 0.7 XLM / cap 0.6 XLM | 5 XLM → 5 XLM (available allowance still 5) | Denied: quote rose to 0.7 XLM, above the 0.6 XLM cap (exact reason wording 未记录） | **No transaction** — no hash, nothing paid | none — nothing was bought | 未记录 (denied before payment) |
| Round 1 — delivered within cap （限价内交付） | 未记录 | 0.5 XLM / cap 0.6 XLM | 5 XLM → 未记录 (not recorded after this buy alone; round 1 total below) | No denial; within the cap | `1701ab01…7f027`, 0.5 XLM settled — [Horizon tx](https://horizon-testnet.stellar.org/transactions/1701ab01c429dd6f7352c30fd4d61a1443dc6b47c9cf58b277743bcb3fb7f027) | `delivered` | 未记录 |
| Round 1 — delivery interrupted, recovered （交付中断恢复） | 未记录 | 0.5 XLM / cap 0.6 XLM | 未记录 → 4 XLM (round 1 combined: spent 1 XLM, remaining 4 XLM) | No denial; paid, delivery interrupted, retry on the same order reused the same hash (no second payment) | `4c963a0f…9c67`, 0.5 XLM settled once — [Horizon tx](https://horizon-testnet.stellar.org/transactions/4c963a0f19a887250c8685ecaea1d1671c449851edbe13b272b8ca900e4c9c67) | interrupted → `delivered` after retry | retry occurred, same hash; exact count 未记录 |
| Round 2 — auto-approved （自动审批） | 未记录 | 0.5 XLM / cap or threshold 未记录 | 未记录 → 未记录 (round 2 total below) | Auto-approved (exact reason wording 未记录） | `4582af12…5ce4`, 0.5 XLM settled — [Horizon tx](https://horizon-testnet.stellar.org/transactions/4582af1210a02a8da25bad45198df63a24ef85cb68f8d9c02024f0c8fe575ce4) | `delivered` | 未记录 |
| Round 2 — human-approval path, approved by script （人工审批，脚本批准） | 未记录 | 0.5 XLM / threshold 未记录 | 未记录 → 未记录 (after round 2: daily limit 1.1 XLM, cumulative spent 1 XLM, remaining 0.1 XLM) | Entered pending approval, then approved by script and delivered (exact reason wording 未记录）; this is a script approval, not an external human approver | `5e762bd1…92f7a`, 0.5 XLM settled — [Horizon tx](https://horizon-testnet.stellar.org/transactions/5e762bd15d9065aba0d874102a468a7f03e184040c3d9320e41a0139a5c92f7a) | `delivered` after approval | 未记录 |
| Round 2 — next purchase over budget, denied | 未记录 | 0.5 XLM / daily limit 1.1 XLM | 0.1 XLM → 未记录 (denied, nothing paid; remaining after not separately recorded) | Denied: cumulative spent 1 XLM of the 1.1 XLM daily limit, 0.1 XLM remaining, next 0.5 XLM refused (exact reason wording 未记录） | **No transaction** — no hash, nothing paid | none — nothing was bought | 未记录 (denied before payment) |

## Batch C: live model call (model-call)

真实模型调用 — a separate batch from A and B; do not add its budget
to theirs. A real AI agent, given only the natural-language prompt
"buy one dataset for at most 0.6 XLM…", chose each MCP tool live
(full record: [model-call-session.md](model-call-session.md), video:
[model-call.mp4](model-call.mp4)). Parameters: 5 XLM/day, 5 XLM
per-transaction limit, 1 XLM auto-approval threshold, 0.6 XLM
purchase-contract cap. The merchant started at 0.7 XLM; the later
0.5 XLM price was an operator-simulated repricing, labelled as such.
Fixed sample data, labelled in the payload.

| Event | Order | Price / cap | Budget before → after (`remainingToday`) | Denial or approval reason | Payment hash / verify | Delivery | Retries |
|---|---|---|---|---|---|---|---|
| Quote 0.7 XLM over the 0.6 cap, denied | `ord-my2ob9d6-8120c0cb` | 0.7 XLM / cap 0.6 XLM | 5 XLM → 5 XLM (spent 0; denial used no budget) | `denied` — "quote 0.7 XLM is 0.1 XLM above this purchase's authorized maximum of 0.6 XLM; no reservation or payment was made, and owner approval cannot raise this per-purchase cap" | **No transaction** — denied before reservation/payment, no hash; fee not applicable | none — nothing was bought | 0 |
| Repriced to 0.5 XLM, bought within cap | `ord-my2obgz4-bb2cb4fd` | 0.5 XLM / cap 0.6 XLM | 5 XLM → 4.5 XLM (spent 0.5 XLM, reserved 0) | `approved` — "within policy: under threshold, allowlisted, budget available" | `b4c73687…fe0d`, 0.5 XLM settled, fee 100 stroops (actual) — [Horizon tx](https://horizon-testnet.stellar.org/transactions/b4c736872651ddc65798ae27994a41d5dd0e18445daf06bb57be9400dd11fe0d) · [explorer](https://stellar.expert/explorer/testnet/tx/b4c736872651ddc65798ae27994a41d5dd0e18445daf06bb57be9400dd11fe0d) | `delivered` first try, merchant `paidWithTx` matches the hash | 0 (delivery succeeded first try; no `retry_delivery`, and retry recovery was not exercised in this batch) |

## Another complete run: three scenarios, one budget (historical testnet replay / 历史测试网回放）

A separate, earlier recorded run — **not** part of batches A/B/C or
the video edit above, and its balances must not be combined with any
batch above. Recorded
**2026-12-25** by an MCP client buying market data from an independent
merchant process on Stellar testnet (full terminal session:
[mcp-e2e-session.md](mcp-e2e-session.md)). This is a replay of that
recorded run, not a live interface. Policy at the start: 10 XLM/day,
max 1 XLM per purchase, merchant price 0.5 XLM.

| Scenario | Order | Budget before → after (`remainingToday`) | Policy reason | Payment | Delivery | Retries | Verify |
|---|---|---|---|---|---|---|---|
| **A — auto-approved** | `ord-my2nlyxe-54c2adc3` | 10 XLM → 未记录 (not recorded after this buy alone) | Within policy: under the 1 XLM auto-approval threshold, allowlisted, budget available | 0.5 XLM settled, fee 100 stroops (actual) | `delivered` — merchant returned the data, `paidWithTx` matches the hash | 0 (no `retry_delivery` in the log) | [Horizon tx](https://horizon-testnet.stellar.org/transactions/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77) · [operations](https://horizon-testnet.stellar.org/transactions/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77/operations) · [explorer](https://stellar.expert/explorer/testnet/tx/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77) |
| **B — human-approved** | `ord-my2nm0ai-9258006b` | 未记录 → 未记录 (not recorded individually; run ended at 0.1 XLM remaining) | Owner lowered the threshold to 0.1 XLM: "0.5 is above the 0.1 auto-approval threshold" → queued, no payment until the owner approved | 0.5 XLM settled after approval, fee 100 stroops (actual) | `delivered` after approval + `retry_delivery`, exactly one payment | 1 (`retry_delivery` after approval, exactly one payment) | [Horizon tx](https://horizon-testnet.stellar.org/transactions/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424) · [operations](https://horizon-testnet.stellar.org/transactions/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424/operations) · [explorer](https://stellar.expert/explorer/testnet/tx/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424) |
| **C — budget denied** | `ord-my2nm3tx-0df88128` | 0.1 XLM → 0.1 XLM (daily limit 1.1 XLM, 1 XLM spent) | Owner lowered the daily limit to 1.1 XLM: "0.5 would exceed the daily limit of 1.1 (1 already spent or reserved today, 0.1 remaining)" | **No payment** — denied before submission, no tx hash, fee not applicable （不适用） | None — nothing was bought | 0 (denied before submission) | The order record in [mcp-e2e-session.md](mcp-e2e-session.md) shows `decision: denied`, `hash: null` and the reason above |

Remaining budget after A+B+C **in that run**: **0.1 XLM** of the 1.1 XLM
daily limit (1,000,000 stroops — computed in integer minor units, shown
in the session log). That 0.1 XLM is remaining *spending allowance*, not
a wallet balance.

## Developer: full testnet run

Requires Node.js ≥ 22.5. All accounts are Stellar **testnet** accounts
funded by Friendbot; secrets are written only to your local `.env`
(gitignored, mode 600) and never printed.

```bash
git clone https://github.com/yinjiangchong/allowance402.git
cd allowance402
npm ci
npm test                    # Node suite, mock chain, no network
cd sdk-python && python3 -m unittest discover -s tests && cd ..
npm run setup:testnet       # creates + funds testnet accounts, writes .env
npm run demo:mcp            # MCP client buys from an independent merchant:
                            # A auto-approved, B owner-approved, C denied;
                            # writes docs/mcp-e2e-session.md with the
                            # reconciliation table from the final orders
npm start                   # dashboard at http://127.0.0.1:4020
                            # (paste ADMIN_TOKEN from your local .env)
```

`npm run demo` runs the broader testnet tour (auth, idempotency,
approvals, per-agent wallets, kill switch, refill, USD stablecoin, SDK
purchase, restart persistence).

## Clean-checkout reproduction (guide 07) — recorded 2026-12-25

Run from a fresh `git clone` of this repository in a temporary
directory, at commit **`b363187`** (version 0.3.0), Node.js ≥ 22.5.
Real output summary, not edited expectations:

```text
$ npm ci                      # ok
$ npm run build:sdk           # tsc -p sdk/tsconfig.json, exit 0
$ npm test
ℹ tests 107
ℹ pass 107
ℹ fail 0
$ cd sdk-python && python3 -m unittest discover -s tests
Ran 17 tests in 0.625s
OK
```

Then, with an independent testnet environment configured in the clean
checkout (local `.env`, gitignored, never committed or printed):

```text
$ npm run demo:mcp
| A auto     | 5000000 | ord-my2nu6kx-47651112 | ada3b07d…c77af | delivered | 100 |
| B approval | 5000000 | ord-my2nua0c-59491fa1 | 48ac7aeb…9e307 | delivered | 100 |
| C denied   | 5000000 | ord-my2nudj9-6617257a | (none)         | denied    | 不适用 |
Remaining today (XLM): 0.1 (1000000 stroops)
E2E PASSED: auto + approval + denied scenarios verified on testnet.
```

Both new payments were re-checked on Horizon: 0.5000000 XLM from the
agent hot wallet
`GBJELGRGIQYG462XZZ3FTJ2WFDYXFHMGR65WNDGOREEYPXHA3H2GBJZC` to the
independent merchant
`GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK`
([A tx](https://horizon-testnet.stellar.org/transactions/ada3b07defae74ab8aa6e3b22727a67b7a4e317fec6c8f99009427f14f0c77af) ·
[B tx](https://horizon-testnet.stellar.org/transactions/48ac7aeb625d6eaf0f01b9b7a17ef1f9a2a5116ed2e8048512d95c8b7519e307)).
Public addresses only — no secret keys or tokens appear in this page,
the video or the screenshots.

Link check the same day: every local relative link in `README.md` and
this page resolves to an existing file, and all 33 external URLs in
the two files returned HTTP 200.

Screenshot note: `01`–`06` dashboard screenshots were **not** refreshed
in this round. The only dashboard UI change since they were taken is
two conditional blocks (Task budgets / Anomaly alerts) that render only
when such data exists and are empty otherwise; every panel shown in the
screenshots is unchanged.

### Clean-checkout reproduction — re-run 2026-12-25 (simulated-judging round)

Fresh `git clone` at commit **`94d4510`** (evidence alignment + live
model call + user-confirmed task authorizations), real output:

```text
$ npm ci                      # ok
$ npm run build:sdk           # tsc, exit 0
$ npm test
ℹ tests 130
ℹ pass 130
ℹ fail 0
$ cd sdk-python && python3 -m unittest discover -s tests
Ran 18 tests in 0.630s
OK
$ npm run demo:ai-task        # testnet .env configured in the clone
denied over cap : order=ord-my2oqup9-982a8357 quote=0.7 max=0.6 hash=none
delivered       : order=ord-my2oqus2-c27ef296 paid=0.5 XLM tx=b2573a0b…e2968b
recovered       : order=ord-my2oqyb9-b9446007 paid=0.5 XLM tx=a742fa65…e59b7b (one hash)
```

The demo run above is a new testnet run in the clean checkout (its
generated session files stayed in the clone; the committed evidence
table above is unchanged and CI-checked against `evidence.json`).

### Clean-checkout reproduction — re-run 2026-12-25 (award-roadmap round)

Fresh `git clone` at commit **`c273b44`** (render dependency checks +
run-scoped logs, sourced Horizon fee dataset, replay batches), real output:

```text
$ npm ci                      # ok
$ npm run build:sdk           # tsc, exit 0
$ npm test
ℹ tests 155
ℹ pass 155
ℹ fail 0
$ cd sdk-python && python3 -m unittest discover -s tests
Ran 18 tests in 0.637s
OK
```

New testnet demo batches run in the main checkout the same day (separate
batch; budgets do not add to the tables above):

```text
$ npm run demo:ai-task        # run 20261225T091011Z-2ca256, video rendered
denied over cap : order=ord-my2rsc7u-84185c94 quote=0.7 max=0.6 hash=none
delivered       : order=ord-my2rscas-eff68c35 paid=0.5 XLM tx=77c3ad68e69d...9c2fdb
recovered       : order=ord-my2rshde-c74411fa paid=0.5 XLM tx=7c14dc083b8a...522c40 (one hash)
dataset         : stellar-testnet recent transaction fees (Horizon),
                  count=20 medianFee=24918 stroops, source URL + method
                  in payload (src/fee-dataset.js)
$ npm run demo:mcp
A auto     ord-my2rt2nl-6e813b67 tx=218319c3... delivered fee=100
B approval ord-my2rt4ud-be8d5712 tx=a9a5a675... delivered fee=100
C denied   ord-my2rt7vs-bdfdf6a5 (none) denied, remaining today 0.1 XLM
E2E PASSED
```

Full records: [ai-task-demo.md](ai-task-demo.md) ·
[mcp-e2e-session.md](mcp-e2e-session.md). Video export is decoupled from
payment: `npm run render:ai-task -- --run <runId>` re-renders from the
saved desensitized log without new transactions; missing
Python/Pillow/FFmpeg produces install guidance instead of overwriting the
previous video.

Link check the same day: every local relative link in `README.md` and
this page resolves, and all 43 external URLs returned HTTP 200/301/302.
