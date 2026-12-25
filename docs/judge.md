# Allowance402 — judge entry point

**Let an AI agent buy data on its own, while a human keeps the budget and
the approval right — and every settled payment is verifiable on Stellar
testnet.**

No keys, no wallet, no Node install needed for this page: the two settled
transactions below are public testnet records you can open right now.

- ▶️ [Demo video](demo.mp4) (~98 seconds, English captions)
- 📄 This page: the three-scenario case table (static, read-only)
- 💻 [Source code](https://github.com/yinjiangchong/allowance402)
- 🔁 Reproduce: `npm ci && npm test` (mock chain, no network), then see
  [developer testnet steps](#developer-full-testnet-run) below.

## Three scenarios, one budget (historical testnet replay / 历史测试网回放)

Recorded **2026-12-25** by an MCP client buying market data from an
independent merchant process on Stellar testnet (full terminal session:
[mcp-e2e-session.md](mcp-e2e-session.md)). This is a replay of that
recorded run, not a live interface. Policy at the start: 10 XLM/day,
max 1 XLM per purchase, merchant price 0.5 XLM.

| Scenario | Order | Policy reason | Payment | Delivery | Verify |
|---|---|---|---|---|---|
| **A — auto-approved** | `ord-my2nlyxe-54c2adc3` | Within policy: under the 1 XLM auto-approval threshold, allowlisted, budget available | 0.5 XLM settled, fee 100 stroops (actual) | `delivered` — merchant returned the data, `paidWithTx` matches the hash | [Horizon tx](https://horizon-testnet.stellar.org/transactions/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77) · [operations](https://horizon-testnet.stellar.org/transactions/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77/operations) · [explorer](https://stellar.expert/explorer/testnet/tx/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77) |
| **B — human-approved** | `ord-my2nm0ai-9258006b` | Owner lowered the threshold to 0.1 XLM: "0.5 is above the 0.1 auto-approval threshold" → queued, no payment until the owner approved | 0.5 XLM settled after approval, fee 100 stroops (actual) | `delivered` after approval + `retry_delivery`, exactly one payment | [Horizon tx](https://horizon-testnet.stellar.org/transactions/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424) · [operations](https://horizon-testnet.stellar.org/transactions/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424/operations) · [explorer](https://stellar.expert/explorer/testnet/tx/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424) |
| **C — budget denied** | `ord-my2nm3tx-0df88128` | Owner lowered the daily limit to 1.1 XLM: "0.5 would exceed the daily limit of 1.1 (1 already spent or reserved today, 0.1 remaining)" | **No payment** — denied before submission, no tx hash, fee not applicable （不适用） | None — nothing was bought | The order record in [mcp-e2e-session.md](mcp-e2e-session.md) shows `decision: denied`, `hash: null` and the reason above |

Remaining budget after A+B+C: **0.1 XLM** of the 1.1 XLM daily limit
(1,000,000 stroops — computed in integer minor units, shown in the
session log). That 0.1 XLM is remaining *spending allowance*, not a
wallet balance.

### What proves what

- **The chain proves payment.** Horizon shows amount, payer, recipient
  and fee for A and B. It does not show *why* the payment was allowed.
- **The order record proves the approval path.** Policy reasons,
  approval queueing and the owner's decision live in the Allowance402
  ledger (see the session log); C's denial is proven by that record —
  an absent hash alone is not independent proof of non-payment.
- **The merchant receipt proves delivery.** The `delivery` payload with
  `paidWithTx` equal to the settled hash shows the data was actually
  served for that payment.

Budget limits and approvals are enforced by the Allowance402 server
(reservations + policy checks in one database transaction); Stellar
testnet performs settlement. We do not claim the limits are enforced by
an on-chain contract. Everything is testnet — no real funds anywhere.
The paid asset here is XLM; stablecoin MCP purchase is pending
acceptance and is not claimed.

## Purchase contract + AI task demo (guide 04/05)

A wallet daily limit is not a per-purchase price cap. `buy_api` now takes
a purchase contract — `maxAmountMinor` plus the expected asset
(network/code/issuer), merchant and resource — checked against the fresh
quote before any reservation or payment; owner approval cannot raise the
cap. Recorded 2026-12-25 on testnet (research-assistant task, 5 XLM/day,
0.6 XLM single-purchase cap, fixed sample data labelled as such):

| Scenario | Order | Result | Verify |
|---|---|---|---|
| Merchant reprices 0.5 → 0.7 over the 0.6 cap | `ord-my2nrww2-23d8ebdc` | Denied: "0.1 XLM above this purchase's authorized maximum", budget unchanged, no hash | Session log in [ai-task-demo.md](ai-task-demo.md) |
| Buy at 0.5 within the contract | `ord-my2nrwyx-88e016fb` | Delivered; assistant's conclusion cites the sample data + timestamp | [Horizon tx](https://horizon-testnet.stellar.org/transactions/55f18f3290fd576095d9b2dc4db4a5d1677f392a28e1fbad13fa85cfbdf6aa87) |
| Paid, delivery interrupted, `retry_delivery` | `ord-my2ns012-f5a03e23` | Delivered after retry, exactly one hash before and after | [Horizon tx](https://horizon-testnet.stellar.org/transactions/d6125d0633655f5c5827e894d373d072ff23e1c4121fd30fcb5c8ff0680a8584) |

Video: [ai-task-demo.mp4](ai-task-demo.mp4) (rendered, desensitized
terminal session). Acceptance tests: `test/layer2-04-contract.test.js`.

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
