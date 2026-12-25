# AI research-assistant task demo (guide 05) — Stellar testnet

Recorded 2026-12-25T09:10:25.772Z by `npm run demo:ai-task`
(`scripts/ai-task-demo.js`), run `20261225T091011Z-2ca256`: an MCP client acting as a
research assistant buys data under a budget on Stellar **testnet** (asset
**XLM**; stablecoin purchase remains pending acceptance and XLM is not
presented as USDC).

- **Task:** within 5 XLM/day and at most 0.6 XLM for this purchase, buy one
  timestamped dataset and give one conclusion with its source.
- **Tool selection shown:** `get_budget` → `get_quote` → `buy_api` with a
  purchase contract (`maxAmountMinor=6000000`, expected asset/merchant/
  resource from the quote) → `retry_delivery` → `get_order_result`.
  This is a scripted MCP client with its reasoning printed in the log; it
  proves the protocol flow a model client drives, and is not claimed to be
  an external LLM product integration.
- **Merchant:** independent HTTP service (own port, verifies settlement on
  Horizon, shares no ledger with the wallet server), started by the demo
  script so repricing and the delivery outage can be simulated
  deterministically. Both simulations are labelled in the log.
- **Data:** sourced dataset `stellar-testnet recent transaction fees (Horizon)` — actual fees of the most
  recent Stellar testnet transactions, fetched from Horizon at delivery
  time (`src/fee-dataset.js`), with source URL, `generatedAt` timestamp
  and aggregation method in the payload so the numbers can be recomputed.
  This run: available=true, source https://horizon-testnet.stellar.org/transactions?limit=20&order=desc,
  generatedAt=2026-12-25T09:10:19.363Z, count=20, medianFee=19529 stroops.

## Evidence

| scenario | order | result | tx hash |
|---|---|---|---|
| price rises 0.5 → 0.7 over the 0.6 cap | ord-my2rsc7u-84185c94 | denied, 0.1 XLM above authorized maximum, budget unchanged | none |
| buy at 0.5 within contract | ord-my2rscas-eff68c35 | delivered | [77c3ad68e69dbe997a7f4d8ba0b32404a6e074a89468aa1433ae08f89e9c2fdb](https://stellar.expert/explorer/testnet/tx/77c3ad68e69dbe997a7f4d8ba0b32404a6e074a89468aa1433ae08f89e9c2fdb) |
| paid, delivery interrupted (503), `retry_delivery` | ord-my2rshde-c74411fa | delivered after retry, **one** hash before and after | [7c14dc083b8a2c579be561bf22d780065414bdb4bb4afbe1288c3a85af522c40](https://stellar.expert/explorer/testnet/tx/7c14dc083b8a2c579be561bf22d780065414bdb4bb4afbe1288c3a85af522c40) |

**Conclusion given to the user:** per-request agent payments are practical on Stellar — across the 20 most recent testnet transactions the median fee actually charged was 19529 stroops (0.0019529 XLM). Source: Stellar testnet Horizon, https://horizon-testnet.stellar.org/transactions?limit=20&order=desc, generatedAt=2026-12-25T09:10:19.363Z.

## Run artifacts & video export

- Run ID: `20261225T091011Z-2ca256`
- Desensitized session log: `artifacts/ai-task/20261225T091011Z-2ca256/session.txt` (repo-root-relative;
  `artifacts/` is gitignored, so run products are not committed)
- Result record (orders/hashes/status, no secrets): `artifacts/ai-task/20261225T091011Z-2ca256/result.json`
- Re-render the video from the saved log only — no new payment or
  transaction: `npm run render:ai-task -- --run 20261225T091011Z-2ca256`
  (needs Python 3 + Pillow + FFmpeg; `--skip-render` / `SKIP_RENDER=1`
  separates the payment flow from video export)

<!-- video-status:start -->
Video: [ai-task-demo.mp4](ai-task-demo.mp4) — rendered from run `20261225T091011Z-2ca256` at 2026-12-25T09:10:41.486Z from the desensitized session log `artifacts/ai-task/20261225T091011Z-2ca256/session.txt` (repo-root-relative, gitignored) by `scripts/render-terminal-video.py`. Re-render without a new payment: `npm run render:ai-task -- --run 20261225T091011Z-2ca256`.
<!-- video-status:end -->

## Terminal session

```
[09:10:13] === Allowance402 AI task demo - Stellar TESTNET, asset XLM ===
[09:10:13] [run] runId=20261225T091011Z-2ca256 session log=artifacts/ai-task/20261225T091011Z-2ca256/session.txt
[09:10:13] [user task] Research assistant: within 5 XLM/day and at most 0.6 XLM
[09:10:13]   for this purchase, buy one timestamped dataset and give one
[09:10:13]   conclusion with its source.
[09:10:13] [MCP] server=allowance402 tools=get_budget,get_quote,request_payment,buy_api,retry_delivery,get_order_result
[09:10:13] [assistant] First check the budget before spending: get_budget.
[09:10:13] [MCP tool call] get_budget {}
[09:10:13] [tool result] dailyLimit=5 XLM remainingToday=5 XLM
[09:10:13]   approvalThreshold=1 XLM frozen=false
[09:10:13] [assistant] Then price the dataset: get_quote.
[09:10:13] [MCP tool call] get_quote {}
[09:10:13] [tool result] quote price=0.5 XLM asset=XLM network=stellar-testnet resource=/insight
[09:10:13]   merchant=GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK expiresAt=2026-12-25T09:15:13.612Z
[09:10:13] [assistant] 0.5 XLM is within my 0.6 cap. Buying with a purchase
[09:10:13]   contract so a repriced quote cannot exceed the authorization.
[09:10:13] === Scenario 1a: merchant reprices 0.5 -> 0.7 before the buy ===
[09:10:13] [merchant] price changed to 0.7 XLM (simulated repricing)
[09:10:13] [MCP tool call] buy_api {"maxAmountMinor":6000000,"expectedAsset":{"network":"stellar-testnet","code":"XLM","issuer":null},"expectedMerchant":"GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK","resource":"/insight","idempotencyKey":"ai-task-denied-1798189813621"}
[09:10:13] [tool result] decision=denied status=denied order=ord-my2rsc7u-84185c94
[09:10:13]   reason: quote 0.7 XLM is 0.1 XLM above this purchase's authorized maximum of 0.6 XLM; no reservation or payment was made, and owner approval cannot raise this per-purchase cap
[09:10:13]   new quote=0.7 XLM hash=none
[09:10:13] [MCP tool call] get_budget {}
[09:10:13] [tool result] remainingToday=5 XLM (unchanged, nothing reserved/paid)
[09:10:13] === Scenario 1b: price back to 0.5, buy within the contract ===
[09:10:13] [merchant] price restored to 0.5 XLM
[09:10:13] [MCP tool call] buy_api {"maxAmountMinor":6000000,"expectedAsset":{"network":"stellar-testnet","code":"XLM","issuer":null},"expectedMerchant":"GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK","resource":"/insight","idempotencyKey":"ai-task-buy-1798189813729"}
[09:10:20] [tool result] decision=approved status=delivered order=ord-my2rscas-eff68c35
[09:10:20]   paid=0.5 XLM tx=77c3ad68e69dbe997a7f4d8ba0b32404a6e074a89468aa1433ae08f89e9c2fdb
[09:10:20]   explorer=https://stellar.expert/explorer/testnet/tx/77c3ad68e69dbe997a7f4d8ba0b32404a6e074a89468aa1433ae08f89e9c2fdb
[09:10:20] [merchant response] dataset="stellar-testnet recent transaction fees (Horizon)" available=true
[09:10:20]   source=Stellar testnet Horizon url=https://horizon-testnet.stellar.org/transactions?limit=20&order=desc
[09:10:20]   generatedAt=2026-12-25T09:10:19.363Z
[09:10:20]   count=20 medianFee=19529 stroops meanFee=202679.85 minFee=4970 maxFee=1140479 totalFee=4053597 stroops
[09:10:20]   window ledgers 6433232..6433232 (2026-12-25T09:10:19Z .. 2026-12-25T09:10:19Z)
[09:10:20]   insight="Across the 20 most recent Stellar testnet transactions, the median fee actually charged was 19529 stroops (0.0019529 XLM); total 4053597 stroops. Source: Horizon testnet, fetched 2026-12-25T09:10:19.363Z."
[09:10:20] [conclusion] Per-request agent payments are practical on Stellar:
[09:10:20]   across the 20 most recent testnet transactions the median
[09:10:20]   fee actually charged was 19529 stroops (0.0019529 XLM).
[09:10:20]   Source: Stellar testnet Horizon https://horizon-testnet.stellar.org/transactions?limit=20&order=desc
[09:10:20]   generatedAt=2026-12-25T09:10:19.363Z.
[09:10:20] === Scenario 2: paid, delivery interrupted, retry_delivery ===
[09:10:20] [merchant] delivery outage simulated: next redemption returns 503
[09:10:20] [MCP tool call] buy_api {"maxAmountMinor":6000000,"expectedAsset":{"network":"stellar-testnet","code":"XLM","issuer":null},"expectedMerchant":"GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK","resource":"/insight","idempotencyKey":"ai-task-retry-1798189820292"}
[09:10:24] [tool result] status=paid_pending_delivery order=ord-my2rshde-c74411fa
[09:10:24]   paid tx=7c14dc083b8a2c579be561bf22d780065414bdb4bb4afbe1288c3a85af522c40 (payment settled, data not delivered)
[09:10:24] [assistant] Already paid - retry delivery on the same order,
[09:10:24]   never pay again: retry_delivery.
[09:10:24] [MCP tool call] retry_delivery {"orderId":"ord-my2rshde-c74411fa"}
[09:10:25] [MCP tool call] get_order_result {"orderId":"ord-my2rshde-c74411fa"}
[09:10:25] [tool result] status=delivered tx=7c14dc083b8a2c579be561bf22d780065414bdb4bb4afbe1288c3a85af522c40
[09:10:25]   same single hash as before retry: true
[09:10:25] [merchant response] dataset="stellar-testnet recent transaction fees (Horizon)" available=true
[09:10:25]   source=Stellar testnet Horizon url=https://horizon-testnet.stellar.org/transactions?limit=20&order=desc
[09:10:25]   generatedAt=2026-12-25T09:10:25.103Z
[09:10:25]   count=20 medianFee=24918 stroops meanFee=32261.7 minFee=3281 maxFee=150630 totalFee=645234 stroops
[09:10:25]   window ledgers 6433233..6433233 (2026-12-25T09:10:24Z .. 2026-12-25T09:10:24Z)
[09:10:25]   insight="Across the 20 most recent Stellar testnet transactions, the median fee actually charged was 24918 stroops (0.0024918 XLM); total 645234 stroops. Source: Horizon testnet, fetched 2026-12-25T09:10:25.103Z."
[09:10:25] [MCP tool call] get_budget {}
[09:10:25] [tool result] remainingToday=4 XLM spentToday=1 XLM
[09:10:25] === Summary ===
[09:10:25] denied over cap : order=ord-my2rsc7u-84185c94 quote=0.7 max=0.6 hash=none
[09:10:25] delivered       : order=ord-my2rscas-eff68c35 paid=0.5 XLM tx=77c3ad68e69d...9c2fdb
[09:10:25] recovered       : order=ord-my2rshde-c74411fa paid=0.5 XLM tx=7c14dc083b8a...522c40 (one hash)
[09:10:25] [note] Asset is XLM on Stellar testnet. Stablecoin purchase is
[09:10:25]   pending acceptance; XLM is not presented as USDC.
[09:10:25] [note] Dataset is sourced from Horizon at delivery time (source URL,
[09:10:25]   timestamp and method in the payload); available:false means the
[09:10:25]   source was unreachable and no figures were reported.
```
