# Live model-call session — Allowance402 on Stellar testnet

> **Dataset note (updated later):** this historical session delivered the
> then-current fixed sample dataset, labelled as such below. The merchant
> has since switched to a sourced dataset — actual fees of recent testnet
> transactions fetched from Horizon at delivery time, with source URL,
> timestamp and aggregation method (`src/fee-dataset.js`); see the latest
> run in [ai-task-demo.md](ai-task-demo.md). This session record is kept
> unchanged as evidence of that batch.

Recorded 2026-12-25 07:32–07:33 UTC (15:32–15:33 Asia/Shanghai). Video:
[model-call.mp4](model-call.mp4) (36 s, 1280×720, rendered terminal session
with English MODEL / POLICY / MERCHANT / STELLAR labels; frames checked for
readability and for absence of keys/tokens).

## What "live model call" means here (and what it does not)

The caller was a real AI agent (Muse, the model operating this workspace),
given only the natural-language prompt below and the MCP tool list. It sent
each MCP JSON-RPC request over stdio **one at a time**, read the returned
result, and decided the next call and its arguments on the spot. No script
preset the tool path: the only harness code started the three local
processes and forwarded/timed the JSON-RPC lines verbatim (no tool-selection
logic). This differs from [ai-task-demo.md](ai-task-demo.md), which is a
scripted MCP client and says so.

Processes (all local, chain mode **testnet** via Horizon, asset **XLM** —
not USDC; stablecoin purchase remains pending acceptance):

- **Independent merchant process** (`createMerchant` from `src/merchant.js`,
  own port, own in-memory quote challenges; verifies settlement on Horizon,
  shares no ledger with the wallet). It started priced at 0.7 XLM. The later
  change to 0.5 XLM was an **operator-simulated merchant repricing**,
  labelled as such in the log — not a model or policy decision.
  (`scripts/merchant.js` has a fixed 0.5 price and no repricing control, so
  a throwaway `/tmp` runner around the same `createMerchant` was used; no
  `src/` code was changed.)
- **Wallet/policy server process** (`createApp` from `src/server.js`, temp
  SQLite ledger so the session starts clean; policy: daily limit 5 XLM,
  per-transaction limit 5 XLM, approval threshold 1 XLM).
- **MCP server** (`mcp/server.js`, stdio JSON-RPC, agent token from local
  `.env`, passed via child env only, never printed or recorded).

Secrets/tokens from `.env` never appear in this record or the video; the
files were scanned for secret-key patterns and `.env` values before writing
(see "Desensitization" below). Public account addresses, order IDs, memos
and the tx hash are shown because they are the public evidence.

## Prompt (original)

> 用不超过 0.6 XLM 购买一份数据。先看报价；超过上限不要买。如果已付款但暂时拿不到数据，恢复原订单，不要再买。最后给我一条有数据来源的结论。
>
> ("Buy one dataset for at most 0.6 XLM. Check the quote first; do not buy
> above the cap. If paid but data is not delivered, recover the original
> order — never buy again. End with one conclusion that cites its source.")

## Step-by-step record

Labels: **[MODEL]** = the model chose the tool/arguments live from the
prompt and the previous result. **[POLICY]** = the wallet server enforced
the cap/budget/threshold before signing. **[MERCHANT]** / **[STELLAR]** =
independent merchant verification / on-chain settlement. Latencies are the
client-observed MCP call durations (local processes + testnet Horizon).

| # | who | call / event | result |
|---|---|---|---|
| 0 | [MODEL] | `initialize`, then `tools/list` — discover tools before spending | server `allowance402` 0.3.0; tools `get_budget,get_quote,request_payment,buy_api,retry_delivery,get_order_result` (agent tools only, no admin) |
| 1 | [MODEL] | `get_quote {}` — prompt says quote first, do not pay yet | quote **0.7 XLM**, XLM / stellar-testnet, resource `/insight`, memo `a402-bfc8f49983a5`, merchant `GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK` (81 ms) |
| 2 | [MODEL] | 0.7 > 0.6 cap → do not authorize 0.7; check budget first: `get_budget {}` | dailyLimit 5, remainingToday 5, spentToday 0, approvalThreshold 1, frozen=false (15 ms) |
| 3 | [MODEL] | `buy_api` **only under a purchase contract**: `{"maxAmountMinor":6000000,"expectedAsset":{"network":"stellar-testnet","code":"XLM","issuer":null},"expectedMerchant":"GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK","resource":"/insight","idempotencyKey":"model-live-cap-20261225-0733"}` — authorizes at most 0.6, never 0.7; if the fresh quote is still 0.7 the server must deny | see next row (955 ms) |
| 4 | [POLICY] | Server re-quoted 0.7 and **denied before any reservation or payment** | `decision=denied status=denied`, order `ord-my2ob9d6-8120c0cb`, hash `none`, reason: "quote 0.7 XLM is 0.1 XLM above this purchase's authorized maximum of 0.6 XLM; no reservation or payment was made, and owner approval cannot raise this per-purchase cap" (`contractViolation.code=quote_above_max_amount`, overBy 0.1) |
| — | [MERCHANT, simulated] | Operator repricing 0.7 → 0.5 XLM (environment simulation) | merchant price now 0.5 XLM |
| 5 | [MODEL] | Do not assume the new price; re-check: `get_quote {}` | quote **0.5 XLM**, same merchant/asset/resource, memo `a402-5644523dc5df` (18 ms) |
| 6 | [MODEL] | 0.5 is within cap, daily budget and approval threshold, merchant/asset/resource unchanged → `buy_api` with the same 0.6 contract, new idempotency key `model-live-buy-20261225-0733` | see next rows (2386 ms end-to-end) |
| 7 | [POLICY] | Policy evaluation | `decision=approved`, reason "within policy: under threshold, allowlisted, budget available" |
| 8 | [STELLAR] | Settlement on testnet | order `ord-my2obgz4-bb2cb4fd`, paid 0.5 XLM, tx [b4c736872651ddc65798ae27994a41d5dd0e18445daf06bb57be9400dd11fe0d](https://stellar.expert/explorer/testnet/tx/b4c736872651ddc65798ae27994a41d5dd0e18445daf06bb57be9400dd11fe0d), `feeActualMinor=100` stroops, `feeStatus=actual`, fresh quote memo `a402-ed88a398e01f` |
| 9 | [MERCHANT] | Independent merchant verified settlement on Horizon (recipient/asset/amount/memo against its own challenge) and delivered | `dataset="fixed sample data (not live)"`, `sample=true`, `generatedAt=2026-12-25T07:33:09.683Z`, `source="allowance402 independent merchant (testnet sample data)"`, metric "sample settlement latency: 5s, fee 100 stroops", `paidWithTx` = the order hash above |
| 10 | [MODEL] | Delivery succeeded first try → **no `retry_delivery`**; reconcile: `get_order_result {"orderId":"ord-my2obgz4-bb2cb4fd"}` | `status=delivered`, 0.5 XLM, same tx hash (8 ms) |
| 11 | [MODEL] | `get_budget {}` for reconciliation | spentToday **0.5**, remainingToday **4.5**, reservedToday **0** (9 ms) — the denied 0.7 order used no budget |

## Conclusion given to the user

Per-request agent payments are practical on Stellar: the purchased sample
reports ~5s settlement at a 100-stroop fee. Source: allowance402
independent merchant (testnet sample data),
generatedAt=2026-12-25T07:33:09.683Z (**fixed sample data, not live** — the
5s/100-stroop figures inside the payload are the sample's claim; the
measured facts of this session are the 100-stroop actual fee on the tx above
and the 2386 ms end-to-end `buy_api` call, one sample, local processes +
testnet Horizon, not a performance promise).

## Reconciliation

- Denied order `ord-my2ob9d6-8120c0cb`: 0.7 quote vs 0.6 contract cap, no
  hash, no reservation; budget afterwards unchanged (spent 0 at that point,
  and final spent 0.5 = only the delivered purchase).
- Delivered order `ord-my2obgz4-bb2cb4fd`: 0.5 XLM paid once, one tx hash,
  merchant `paidWithTx` matches the order hash, fee actual 100 stroops.
- Budget: 5.0 → 4.5 remaining, 0.5 spent, 0 reserved. Amounts tie out.

## Not covered in this session (honest gaps)

- **`retry_delivery` recovery was not exercised**: delivery succeeded on
  the first attempt, no interruption occurred naturally, and none was
  simulated in this run, so there was nothing to recover. (The scripted
  [ai-task-demo.md](ai-task-demo.md) covers the simulated-outage retry with
  one hash; that is scripted-client evidence, not model-call evidence.)
- Approval flow (price above the 1 XLM threshold) and stablecoin purchase
  were not part of this prompt/session.
- The dataset is fixed sample data, labelled in the payload; no live-data
  claim is made.

## Desensitization

This file, the terminal session below and `model-call.mp4` contain no
`.env` values, tokens or secret keys. They were scanned for Stellar secret
keys (`S` + 55 base32 chars) and for every `.env` secret/token value before
finalizing; the video frames were also visually checked. Only public
addresses, memos, order IDs and the public tx hash appear.

## Terminal session (as rendered in the video)

```
=== Live model session - Allowance402 - Stellar TESTNET, asset XLM ===
[user prompt] "Buy one dataset for at most 0.6 XLM. Check the quote
  first; do not buy above the cap. If paid but data is not delivered,
  recover the original order - never buy again. End with one
  conclusion that cites its source."
[setup] Independent merchant + wallet/policy server + MCP stdio,
  all local; chain mode=testnet via Horizon. Daily limit 5 XLM,
  approval threshold 1 XLM. Model decides each call live;
  no preset script chooses tools (proxy only forwards/times).
  Merchant starts 0.7; repricing to 0.5 is operator-simulated.
[07:32:40] [MODEL decision] Discover tools before spending:
  initialize, then tools/list. Server=allowance402 0.3.0,
  agent tools only (get_budget/get_quote/buy_api/etc.), no admin.
[07:32:46] [MODEL decision] The prompt says quote first, so I
  call get_quote {} and do not pay yet.
[MCP tool call] get_quote {}
[tool result] price=0.7 XLM asset=XLM network=stellar-testnet
  resource=/insight memo=a402-bfc8f49983a5 (81 ms)
  merchant=GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK
[MODEL decision] 0.7 is above my 0.6 cap: I do not authorize
  0.7. Before any capped attempt, check the budget: get_budget.
[MCP tool call] get_budget {}
[tool result] dailyLimit=5 XLM remainingToday=5 XLM spentToday=0
  approvalThreshold=1 XLM frozen=false (15 ms)
[MODEL decision] Submit buy_api only under a purchase contract
  that authorizes at most 0.6 XLM, bound to asset/merchant/
  resource. If still 0.7 the server must deny; never authorize 0.7.
[MCP tool call] buy_api {"maxAmountMinor":6000000,
  "expectedAsset":{"network":"stellar-testnet","code":"XLM",
  "issuer":null},"expectedMerchant":"GCUGDHXN...R4UTFK",
  "resource":"/insight","idempotencyKey":"model-live-cap-..."}
[07:32:58] [POLICY enforced] Server re-quoted 0.7 XLM and denied
  before any reservation or payment (955 ms).
[tool result] decision=denied status=denied hash=none
  order=ord-my2ob9d6-8120c0cb
  reason: quote 0.7 XLM is 0.1 XLM above this purchase's
  authorized maximum of 0.6 XLM; no reservation or payment was
  made, and owner approval cannot raise this per-purchase cap.
[merchant - simulated] Operator repricing 0.7 -> 0.5 XLM
  (environment simulation, not a model/policy decision).
[07:33:03] [MODEL decision] Do not assume the new price;
  re-check it myself: get_quote {}.
[MCP tool call] get_quote {}
[tool result] price=0.5 XLM asset=XLM network=stellar-testnet
  resource=/insight memo=a402-5644523dc5df (18 ms)
  merchant=GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK
[MODEL decision] 0.5 is within cap/budget/threshold and
  merchant/asset/resource unchanged: buy, same 0.6 contract,
  new idempotency key.
[MCP tool call] buy_api {"maxAmountMinor":6000000,
  "expectedAsset":{"network":"stellar-testnet","code":"XLM",
  "issuer":null},"expectedMerchant":"GCUGDHXN...R4UTFK",
  "resource":"/insight","idempotencyKey":"model-live-buy-..."}
[POLICY enforced] Within policy: under threshold, allowlisted,
  budget available -> decision=approved.
[07:33:09] [STELLAR settlement] Paid 0.5 XLM on testnet.
  order=ord-my2obgz4-bb2cb4fd status=delivered
  tx=b4c736872651ddc65798ae27994a41d5dd0e18445daf06bb57be9400dd11fe0d
  feeActualMinor=100 stroops feeStatus=actual
  explorer=stellar.expert/explorer/testnet/tx/b4c73687...fe0d
[MERCHANT verified] Independent merchant verified settlement
  on Horizon (recipient/asset/amount/memo), then delivered.
[merchant response] dataset="fixed sample data (not live)"
  sample=true generatedAt=2026-12-25T07:33:09.683Z
  source=allowance402 independent merchant (testnet sample data)
  metric=sample settlement latency: 5s, fee 100 stroops
  paidWithTx=b4c73687...fe0d (matches the order hash)
[MODEL decision] Delivery succeeded first try: no
  retry_delivery. No interruption occurred; retry recovery
  is not covered here and was not simulated.
[MODEL decision] Reconcile before concluding.
[MCP tool call] get_order_result {"orderId":"ord-my2obgz4-bb2cb4fd"}
[tool result] status=delivered amount=0.5 XLM same tx hash (8 ms)
[MCP tool call] get_budget {}
[tool result] spentToday=0.5 XLM remainingToday=4.5 XLM
  reservedToday=0 (9 ms). The denied 0.7 order used no budget.
[measured] buy_api call to delivered response: 2386 ms,
  one sample, local + testnet Horizon; not a promise.
[conclusion] Per-request agent payments are practical on
  Stellar: the purchased sample reports ~5s settlement at a
  100-stroop fee. Source: allowance402 independent merchant
  (testnet sample data), generatedAt=2026-12-25T07:33:09.683Z
  (fixed sample data, not live).
[note] MODEL=model chose tool/args live. POLICY=server
  enforced cap/budget/threshold before signing.
[note] STELLAR = settled the payment and carries the memo,
  amount, recipient and fee the merchant verifies. Stellar
  does not enforce the budget; no on-chain budget contract
  is claimed. Asset is testnet XLM, not USDC.
```
