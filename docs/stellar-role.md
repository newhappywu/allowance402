# What Stellar does here — and what it does not

Allowance402 is often misread as "a budget enforced by the blockchain". It
is not. This page separates the three roles, then compares three levels of
spending control on the **same** numbers, so it is clear which layer
expresses what.

**Running example** (from the live session in
[model-call-session.md](model-call-session.md)): wallet balance / daily
budget **5 XLM**, this task's authorized maximum **0.6 XLM**, approval
threshold **1 XLM**, merchant quotes **0.7 XLM** then **0.5 XLM** for
`/insight`, asset XLM on Stellar **testnet**.

## Three roles, kept separate

1. **The wallet/policy server judges task authorization** (off-chain,
   before signing). It evaluates the daily/monthly budget, per-transaction
   limit, approval threshold, freeze state and merchant allowlist
   (`evaluatePayment`, `src/policy.js`), and — when the caller supplies a
   purchase contract — the per-purchase cap and the expected
   asset/merchant/resource against a fresh quote
   (`evaluatePurchaseContract`, `src/purchase-contract.js`), and — for managed
   tasks — a user-confirmed task authorization created in the admin
   dashboard (authorizer, agent, task, merchant, resource, asset/issuer,
   per-purchase cap, cumulative cap, validity, version;
   `src/task-authorization.js`). The agent/MCP can only reference an
   authorization ID and propose a lower cap; raising a cap requires
   admin re-confirmation, which bumps the version. Only an
   approved order is signed with the agent wallet key.
2. **Stellar settles the payment.** The network accepts the signed
   transaction, moves the asset to the recipient, charges the fee, and
   permanently records amount, recipient, asset, memo and fee. Settlement
   is the neutral, public receipt both sides can check. Stellar does **not**
   know about the daily budget, the 0.6 task cap or the approval threshold,
   and **no on-chain contract enforces the budget** — if a validly signed
   transaction paying 0.7 (or 5) XLM were submitted, Stellar would settle
   it. The budget holds because the policy server is the signer and refuses
   first; the hot-wallet cap bounds what a leaked agent key could reach.
3. **The independent merchant verifies delivery conditions itself.** It
   does not trust the wallet server's word or read its database (below); it
   checks the settlement on Horizon against its own quote, then releases
   the data exactly once per transaction hash.

## Same quotes, three levels of control

| question | ① wallet balance only | ② daily budget + approval | ③ daily budget + purchase contract / user-confirmed task authorization |
|---|---|---|---|
| Rule available | "balance ≥ price" (5 ≥ price) | daily 5, per-tx limit, approval above 1 (`src/policy.js`) | ② plus per-purchase contract: max 0.6, expected asset/merchant/resource (`src/purchase-contract.js`, `buy_api` contract fields in `mcp/server.js`) |
| Quote 0.5 | pays | auto-approves (under threshold, budget available) | approves and delivers — **observed**: order `ord-my2obgz4-bb2cb4fd`, tx `b4c73687…fe0d` |
| Quote 0.7 | **pays** — nothing expresses "this task allows at most 0.6" | **still auto-approves**: 0.7 is under the 1 XLM threshold and inside the 5 XLM day; the daily budget cannot express a per-task cap | **denied before reservation/payment** — observed: order `ord-my2ob9d6-8120c0cb`, "0.1 XLM above this purchase's authorized maximum", no hash; owner approval cannot raise the contract cap |
| Repeated 0.5 buys | pays until balance is gone | stops at 5/day; above-threshold buys wait for the owner | same as ②, and each buy is additionally bound to its own cap/merchant/asset/resource |
| Merchant swaps recipient, asset issuer or resource after the quote | pays whoever/whatever the (possibly manipulated) instruction says | allowlist can reject unknown merchants, but the authorized *task* (this merchant, this asset, this resource, ≤0.6) is still not expressed | denied as `merchant_mismatch` / `asset_mismatch` (same code, different issuer included) / `resource_mismatch` before payment |
| What it expresses | solvency only | aggregate exposure + human gate for large amounts | aggregate exposure + human gate + **this purchase's intent** |
| What it cannot express | any limit, purpose or counterparty binding | per-task maximum below the approval threshold; binding to the quoted merchant/asset/resource | anything the contract omits (legacy `buy_api` without contract fields falls back to ②); quality/truth of the delivered data |

The middle column is the honest limitation of budget-and-approval wallets:
with a 5 XLM day and a 1 XLM threshold, a 0.7 quote sails through even
though the user authorized 0.6 for this task. The purchase contract is the
layer that makes the model's stated authorization enforceable by the server
even if the model (or a prompt injection steering it) later asks for more.

## The merchant never reads the wallet's SQLite

The merchant is a separate HTTP process. `src/merchant.js` imports only
`node:http` and the x402 helpers from `src/x402.js` — no ledger, no SQLite,
no wallet state. Its entire state is in memory: `state.challenges`
(memo → quote it issued) and `state.redeemed` / `state.redeeming` (tx hashes
already exchanged / being verified) in `createMerchant`
(`src/merchant.js`).

Verification of a paid redemption, step by step:

1. **Order credential**: the client retries with an `X-PAYMENT` credential
   carrying the tx hash and the quote memo (`parsePaymentCredential`,
   `src/x402.js`). A hash already in `redeemed`/`redeeming` gets HTTP 409 —
   one payment, one delivery.
2. **Challenge lookup**: the memo selects the merchant's own open quote
   (`state.challenges.get(credential.memo)`); unknown memo → 402. The
   credential memo must equal the quote memo and the quote must be
   unexpired (`verifySettlement`, `src/x402.js`).
3. **On-chain check via Horizon** (`StellarTestnetChain.verifyPayment`,
   `src/chain.js`): the transaction must exist and be successful; its text
   memo must equal the quote memo; among its operations there must be a
   payment **to the quote recipient** (`op.to === destination`), in the
   **quoted asset** (native XLM, or exact `asset_code` + `asset_issuer` for
   issued assets), of **at least the quoted amount**
   (`toStroops(payment.amount) >= amountMinor`); if a payer is specified it
   must match too.
4. Only then is the hash marked redeemed, the challenge deleted, and the
   data served with `paidWithTx` set to that hash.

So the merchant's trust anchor is Stellar/Horizon plus its own quote book —
recipient, asset, amount and memo/order credential are all checked against
the chain, not against the wallet server's database or say-so. In the live
session this is exactly what happened: quote memo `a402-ed88a398e01f`,
0.5 XLM to `GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK`,
delivered payload's `paidWithTx` equal to the order hash.

## One actual fee, one measured delivery (n = 1)

- **Actual fee**: tx
  [b4c736872651ddc65798ae27994a41d5dd0e18445daf06bb57be9400dd11fe0d](https://stellar.expert/explorer/testnet/tx/b4c736872651ddc65798ae27994a41d5dd0e18445daf06bb57be9400dd11fe0d)
  (2026-12-25, testnet) paid 0.5 XLM with `feeActualMinor=100` stroops,
  `feeStatus=actual` — parsed from Horizon's `fee_charged`
  (`parseFeeCharged`, `src/chain.js`), not estimated. (That session's
  delivered payload was the then-current fixed sample; the merchant now
  serves a sourced Horizon fee dataset — see `src/fee-dataset.js` and
  [ai-task-demo.md](ai-task-demo.md). The fee above is the measured
  on-chain fee of the payment itself.)
- **Measured delivery time**: the `buy_api` MCP call that bought and
  delivered took **2386 ms** client-observed, end to end: fresh quote →
  policy/contract check → Stellar testnet submission → merchant Horizon
  verification → data returned. Environment: merchant, wallet server and
  MCP server as local processes on one machine, settlement and
  verification against public testnet Horizon. **Sample size 1** — an
  observation from [model-call-session.md](model-call-session.md), not a
  latency or performance promise; testnet conditions vary and mainnet
  would differ. For scale, the same session's `get_quote` calls took
  81 ms / 18 ms and the denied over-cap `buy_api` 955 ms.

## Summary

Stellar's role is settlement and a public, checkable receipt (amount,
recipient, asset, memo, fee) that an independent merchant can verify
without trusting the wallet. Task authorization — daily budget, approval
threshold, the per-purchase contract and user-confirmed task
authorizations — is
judged off-chain by the policy server before it signs. Claiming the chain
enforces the budget would be false, and this project does not claim it.
