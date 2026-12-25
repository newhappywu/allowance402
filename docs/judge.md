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
- 📄 This page: the video-ordered evidence table below (static, read-only)
- 💻 [Source code](https://github.com/yinjiangchong/allowance402)
- 🔁 Reproduce: `npm ci && npm test` (mock chain, no network), then see
  [developer testnet steps](#developer-full-testnet-run) below.

## Start here: from the demo video to each order

The table follows the order events appear in [demo.mp4](demo.mp4)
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

| Video | Event (run) | Order | Price / cap (minor) | Decision | Payment / verify | Log |
|---|---|---|---|---|---|---|
| 0:17-0:32 | Buy at 0.5 XLM within the 0.6 XLM per-purchase cap (ai-task run (5 XLM/day)) | `ord-my2nrwyx-88e016fb` | 0.5 XLM (5000000 minor) / cap 0.6 XLM (6000000 minor) | `approved-delivered` — quote within the purchase contract, data delivered and cited with its timestamp | 0.5 XLM settled, fee 100 stroops (actual) — [Horizon tx](https://horizon-testnet.stellar.org/transactions/55f18f3290fd576095d9b2dc4db4a5d1677f392a28e1fbad13fa85cfbdf6aa87) · [explorer](https://stellar.expert/explorer/testnet/tx/55f18f3290fd576095d9b2dc4db4a5d1677f392a28e1fbad13fa85cfbdf6aa87) | [ai-task-demo.md#terminal-session](ai-task-demo.md#terminal-session) |
| 0:32-0:50 | Merchant reprices 0.5 → 0.7 XLM, over the 0.6 cap (ai-task run (5 XLM/day)) | `ord-my2nrww2-23d8ebdc` | 0.7 XLM (7000000 minor) / cap 0.6 XLM (6000000 minor) | `denied` — "quote 0.7 XLM is 0.1 XLM above this purchase's authorized maximum of 0.6 XLM; no reservation or payment was made, and owner approval cannot raise this per-purchase cap" | **No transaction** — denied before reservation/payment, so there is deliberately no transaction link; fee not applicable. In its run, `remainingToday` was 5 XLM before and 5 XLM after (nothing reserved or paid) | [ai-task-demo.md#terminal-session](ai-task-demo.md#terminal-session) |
| 0:50-1:10 | Human approval: owner had lowered the auto-approval threshold to 0.1 XLM (separate clean-checkout demo:mcp run) | `ord-my2nua0c-59491fa1` | 0.5 XLM (5000000 minor) / threshold 0.1 XLM (1000000 minor; auto-approval threshold, not a per-purchase contract cap) | `needs-approval-then-approved-delivered` — queued with no payment until the owner approved, then settled and delivered, exactly one payment | 0.5 XLM settled after approval, fee 100 stroops (actual) — [Horizon tx](https://horizon-testnet.stellar.org/transactions/48ac7aeb625d6eaf0f01b9b7a17ef1f9a2a5116ed2e8048512d95c8b7519e307) · [explorer](https://stellar.expert/explorer/testnet/tx/48ac7aeb625d6eaf0f01b9b7a17ef1f9a2a5116ed2e8048512d95c8b7519e307) | [clean-checkout run below](#clean-checkout-reproduction-guide-07--recorded-2026-12-25) |
| not in demo.mp4 | Paid, delivery interrupted (503), recovered via `retry_delivery` (ai-task run (5 XLM/day)) | `ord-my2ns012-f5a03e23` | 0.5 XLM (5000000 minor) / cap 0.6 XLM (6000000 minor) | `delivered-after-retry` — payment had settled but data was not delivered; retry on the same order delivered it, **the same single hash before and after the retry** (no second payment) | 0.5 XLM settled once; fee not recorded in the log (see Horizon) — [Horizon tx](https://horizon-testnet.stellar.org/transactions/d6125d0633655f5c5827e894d373d072ff23e1c4121fd30fcb5c8ff0680a8584) · [explorer](https://stellar.expert/explorer/testnet/tx/d6125d0633655f5c5827e894d373d072ff23e1c4121fd30fcb5c8ff0680a8584) | [ai-task-demo.md#evidence](ai-task-demo.md#evidence) |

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

## Another complete run: three scenarios, one budget (historical testnet replay / 历史测试网回放）

A separate, earlier recorded run — **not** part of the video edit above,
and its balances must not be combined with the rows above. Recorded
**2026-12-25** by an MCP client buying market data from an independent
merchant process on Stellar testnet (full terminal session:
[mcp-e2e-session.md](mcp-e2e-session.md)). This is a replay of that
recorded run, not a live interface. Policy at the start: 10 XLM/day,
max 1 XLM per purchase, merchant price 0.5 XLM.

| Scenario | Order | Policy reason | Payment | Delivery | Verify |
|---|---|---|---|---|---|
| **A — auto-approved** | `ord-my2nlyxe-54c2adc3` | Within policy: under the 1 XLM auto-approval threshold, allowlisted, budget available | 0.5 XLM settled, fee 100 stroops (actual) | `delivered` — merchant returned the data, `paidWithTx` matches the hash | [Horizon tx](https://horizon-testnet.stellar.org/transactions/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77) · [operations](https://horizon-testnet.stellar.org/transactions/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77/operations) · [explorer](https://stellar.expert/explorer/testnet/tx/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77) |
| **B — human-approved** | `ord-my2nm0ai-9258006b` | Owner lowered the threshold to 0.1 XLM: "0.5 is above the 0.1 auto-approval threshold" → queued, no payment until the owner approved | 0.5 XLM settled after approval, fee 100 stroops (actual) | `delivered` after approval + `retry_delivery`, exactly one payment | [Horizon tx](https://horizon-testnet.stellar.org/transactions/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424) · [operations](https://horizon-testnet.stellar.org/transactions/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424/operations) · [explorer](https://stellar.expert/explorer/testnet/tx/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424) |
| **C — budget denied** | `ord-my2nm3tx-0df88128` | Owner lowered the daily limit to 1.1 XLM: "0.5 would exceed the daily limit of 1.1 (1 already spent or reserved today, 0.1 remaining)" | **No payment** — denied before submission, no tx hash, fee not applicable （不适用） | None — nothing was bought | The order record in [mcp-e2e-session.md](mcp-e2e-session.md) shows `decision: denied`, `hash: null` and the reason above |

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
