# Allowance402

[![CI](https://github.com/newhappywu/allowance402/actions/workflows/ci.yml/badge.svg)](https://github.com/newhappywu/allowance402/actions/workflows/ci.yml)

> Give AI agents a spending budget on Stellar. Every decision is logged;
> settled payments link to a transaction, and rejected requests show why
> no payment was made.

AI agents are starting to buy things on their own — API calls, compute, data.
Handing an agent a normal wallet means one bug or one prompt injection can
drain it. Allowance402 gives each agent a *capped hot wallet* plus an
owner-defined policy: small payments flow automatically, large ones wait for
human approval, and a kill switch freezes an agent instantly.

**Where enforcement lives, precisely:** budget limits, per-purchase caps
and approvals are enforced by the Allowance402 **server** (policy checks
and reservations in one database transaction) before any payment is
submitted; Stellar performs the **settlement**. We do not claim the
limits are enforced by an on-chain contract. Likewise, the paid-API flow
is **x402-style**: [docs/x402-interop.md](docs/x402-interop.md) is our
own interoperability research, not an official x402 conformance
acceptance, and the merchant in the demos is our own independent testnet
service.

Built for **Stellar Hacks: Full Orbit** (DoraHacks). Everything runs on
**Stellar testnet** — no real funds anywhere. Version **0.3.0**.
Public testnet accounts used in the recorded demos (public addresses
only; secrets never leave the local `.env`):

- Agent hot wallet: `GBJELGRGIQYG462XZZ3FTJ2WFDYXFHMGR65WNDGOREEYPXHA3H2GBJZC`
- Independent merchant: `GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK`

User validation status: **not yet validated** — no external developer
has tried it yet; the plan and recording template are in
[docs/user-validation.md](docs/user-validation.md). The testnet runs
below are the author's own, not user traction or revenue.

## For judges (30 seconds, no keys, no install)

- ▶️ **[Demo video](docs/demo.mp4)** (~90 seconds, English captions —
  per-purchase cap: buy at 0.5 XLM, price-rise to 0.7 denied over the
  0.6 cap, human approval, Horizon verification)
- 📄 **[Static case page](docs/judge.md)** — auto-approved, human-approved
  and budget-denied purchases with order IDs, policy reasons, delivery
  receipts and public Horizon/explorer links (historical testnet replay,
  recorded 2026-12-25; full session in
  [docs/mcp-e2e-session.md](docs/mcp-e2e-session.md))
- 💻 **[Source code](https://github.com/newhappywu/allowance402)**
- 🔁 **Reproduce:** `npm ci && npm test` (mock chain, no network);
  full testnet run: `npm run setup:testnet && npm run demo:mcp`
  (see [docs/judge.md](docs/judge.md#developer-full-testnet-run))

## Try it: looking for 2–3 external testers (~30 minutes)

No external developer has tried Allowance402 yet — this is an open
invitation, not a claim of existing users. If you are wiring an
AI/research agent to pay-per-call APIs, we would like you to spend about
30 minutes on three tasks, on Stellar **testnet** (no real funds, no
keys of yours needed beyond your own testnet accounts):

1. **Buy under a cap** — give your agent a **0.6 XLM** per-purchase cap
   and buy the merchant dataset; done when the data is delivered and you
   can open the transaction hash on Horizon.
2. **Hit a rejection** — the quote rises to **0.7 XLM**, above your cap;
   watch the purchase get denied with no payment made, and tell us
   whether the reason was clear.
3. **Recover a paid order** — after a simulated delivery disconnect,
   retrieve the data and confirm you were charged exactly once.

Failures are as useful as successes — we mainly want to see where it
gets confusing. Results are recorded anonymously (P1/P2/P3) in
[docs/user-validation.md](docs/user-validation.md); nothing with your
name is published without your explicit permission. There is no payment
for testing, but we are happy to return the favor and test your project.

Interested, or already tried it? Open an issue:
**https://github.com/newhappywu/allowance402/issues** (there is a
trial-feedback template). Please never paste secret keys or tokens into
an issue.

## Quick start (3 steps)

Requires Node.js ≥ 22.5 (built-in `node:sqlite`). One runtime dependency (`@stellar/stellar-sdk`).

```bash
npm install
npm run setup:testnet   # creates + funds testnet accounts + USD issuer, writes local .env
npm start               # dashboard at http://127.0.0.1:4020 (paste ADMIN_TOKEN from .env)
```

Or verify everything end to end on live testnet with one command:

```bash
npm run demo   # auth, idempotency, approvals, independent-merchant x402,
               # per-agent wallets, kill switch, refill, USD stablecoin,
               # SDK purchase, cost report, restart persistence (testnet)
npm test       # mock-chain test suite, no network
```

## Demo

▶️ **[Watch the demo video](docs/demo.mp4)** (~90 seconds, English captions) —
the per-purchase-cap story from recorded Stellar testnet runs
(2026-12-25): the assistant buys data at 0.5 XLM under a 0.6 cap, a
price rise to 0.7 is denied with the budget unchanged, a separate
purchase waits for human approval (no payment before approval, delivered
after), and the settled payment is verified on Horizon. Order IDs and
hashes shown in the video are the real recorded ones; see
[docs/judge.md](docs/judge.md) and
[docs/ai-task-demo.md](docs/ai-task-demo.md).

![Allowance402 dashboard: multi-agent panel with kill switch and refill, capped hot wallet, spent-today vs daily limit](docs/01-dashboard.png)

*A 10 XLM payment is above the 5 XLM auto-approval threshold, so it is
blocked and queued for the owner instead of executing:*

![Approval queue holding a blocked 10 XLM payment, with approve/reject actions and audit log](docs/03-approval-queue.png)

More screenshots: [auto-approved 1 XLM payment](docs/02-auto-approved.png) ·
[owner-approved payment + audit log](docs/04-approved-audit.png) ·
[x402 paid-API purchase](docs/05-paid-api.png) ·
[multi-agent kill switch + refill](docs/06-multi-agent-kill-switch.png)

### AI task demo: first run & video export

`npm run demo:ai-task` runs the research-assistant purchase flow on testnet
and exports a desensitized session log, a result record, the
[docs/ai-task-demo.md](docs/ai-task-demo.md) report and a terminal-session
video. The payment flow and video export are separate steps:

- Each run saves `artifacts/ai-task/<runId>/session.txt` and
  `result.json` (orders/hashes/status, no secrets). `artifacts/` is
  gitignored, so run products are not committed; the report records the
  runId and log path.
- Rendering the video needs **Python 3, Pillow and FFmpeg** (detected up
  front; on Windows `py`/`python` are tried before `python3`). Install
  what is missing, e.g. `python3 -m pip install Pillow` plus
  `sudo apt install ffmpeg` / `brew install ffmpeg` /
  `winget install Gyan.FFmpeg`. The demo prints the exact hints for your
  platform.
- Skip rendering entirely with `npm run demo:ai-task -- --skip-render`
  (or `SKIP_RENDER=1`); `--help` lists the options without paying.
- If rendering is skipped, fails, or a dependency is missing, the previous
  `docs/ai-task-demo.mp4` is **not** overwritten or re-labelled: the report
  says the video was not updated for that run and any existing file is from
  a previous run. Exit code is 0 when the demo succeeds and the video is
  rendered or explicitly skipped, 1 when the demo succeeds but the video
  was not updated.
- After installing the missing dependency, render from the saved log only
  — no new payment or transaction:

  ```bash
  npm run render:ai-task -- --run <runId>
  # or: node scripts/render-session-video.js <session.txt> <output.mp4>
  ```

  On success this also updates `docs/ai-task-demo.mp4` and the report's
  video status line when the report records that runId.

## Why it's different (innovation)

Most "agent wallet" designs pick one enforcement layer. Allowance402 combines
three, so each covers the others' failure modes:

1. **Hard limit on-chain, by balance.** The agent hot wallet is swept down to
   a capped allowance (~100 XLM). Even if the agent process is fully
   compromised, it physically cannot spend more than the wallet holds — and
   only the owner can refill it, never above the cap.
2. **Soft rules in a policy engine.** Daily limits, per-transaction caps,
   approval thresholds and allowlists decide *approve / deny / ask the owner*
   per payment, with human-readable reasons. Hard caps are re-checked at
   approval time and cannot be waived even by the owner.
3. **x402-style pay-per-call APIs.** The same wallet buys API calls through an
   HTTP 402 challenge → on-chain payment → proof-of-payment retry flow, with
   amount + recipient + one-time memo verified on Horizon and replay
   protection. Agents get autonomous purchasing; owners keep the budget.
4. **Per-purchase contracts (maxAmount).** A wallet daily limit is not the
   same as "this purchase may cost at most 0.6 XLM". `buy_api` accepts
   `maxAmountMinor` plus the expected asset (network/code/issuer), merchant
   and resource from the quote; the server re-quotes and checks the contract
   *before* reserving or paying. A price rise to 0.7 is denied with
   "0.1 XLM above this purchase's authorized maximum" and the new quote —
   never queued for owner approval, because approval must not raise the
   user's per-purchase cap. Same code with a different issuer, a different
   merchant/resource, or an expired quote are likewise denied. The contract
   is bound to the order and re-checked on approval and `retry_delivery`.
   **Legacy compatibility:** clients that send no contract fields behave
   exactly as before (wallet policy only); a cap without `expectedAsset`
   defaults to native XLM on stellar-testnet (fail closed).

|  | Plain multisig wallet | Pure software limits (API keys / server checks) | Allowance402 |
| --- | --- | --- | --- |
| Worst-case loss if agent is compromised | Full wallet unless every tx is co-signed | Full wallet — checks live in the same process the attacker controls | Bounded by hot-wallet cap + daily limit |
| Small payments | Need co-signature or pre-signed batches | Automatic | Automatic, within policy |
| Large payments | Co-sign manually | Often just blocked | Queued for owner approval with reasons |
| Per-agent budgets | One wallet per agent, manual funding | Possible, but unenforced on-chain | Per-agent policy, counter, cap, kill switch |
| Pay-per-call APIs (x402) | Not addressed | Not addressed | Built in, verified on Horizon |
| Audit trail | On-chain txs only | Server logs only | Decisions + tx hashes + CSV export |

## Who it's for (market fit)

- **Individuals giving an AI assistant a budget.** "You may spend up to
  50 XLM a day on data and tools; anything over 5 XLM, ask me first." The
  kill switch is one click if the assistant misbehaves.
- **Companies running procurement / ops agents.** Each agent (research,
  purchasing, support) gets its own daily limit, category allowlist and cap;
  finance exports the audit CSV and matches every payment to an on-chain hash.
- **API providers selling pay-per-call access.** No accounts, no API-key
  billing: return HTTP 402, verify the Stellar payment on Horizon, serve the
  data. Settlement proof is one lookup, and replayed payments are rejected.

**Why Stellar:** payments confirm in seconds with fees that are a fraction of
a cent, which is what makes per-API-call micropayments viable at all; the
network has a mature stablecoin/anchor ecosystem, so the same design extends
from testnet XLM to dollar-denominated budgets (USDC) without changing the
policy model; and Horizon gives a simple, public verification API for
settlement checks.

**Landscape:** agent-payment infrastructure is emerging from several
directions — x402-style HTTP payment protocols, smart-account/session-key
wallets, and custodial agent cards. Those solve *how an agent pays*.
Allowance402 focuses on the complementary owner-side problem: *how much an
agent is allowed to pay, under what rules, and how the owner stays in
control* — with enforcement that does not rely solely on the agent's own
software behaving.

## What it does

1. **Policy engine** (`src/policy.js`, pure + unit-tested)
   Per agent: daily limit, per-transaction hard limit, auto-approval
   threshold, recipient/category allowlists, optional expiry. Each request
   returns `approved`, `denied`, or `needs_approval` with reasons. Amounts
   are compared as integer stroops, not floats. Daily counters roll over at
   UTC midnight.
2. **Multi-agent** (`POST /api/agents`)
   Create agents with independent policies, spent-today counters, hot-wallet
   caps and kill switches; switch between them in the dashboard. See
   "Multi-agent" below for the on-chain tradeoff.
3. **Kill switch** (`POST /api/agents/:id/freeze`)
   Freeze an agent instantly: new payments, paid-API purchases and even
   already-queued approvals are denied until the owner unfreezes. Every
   freeze/unfreeze is audit-logged.
4. **Allowance refill** (`POST /api/agents/:id/refill`)
   Owner tops the hot wallet back up toward the agent's cap with a real
   testnet transfer. Requests beyond the cap headroom are clamped; at cap
   it's a no-op. The cap can only ever be restored, never exceeded, by refill.
5. **Capped agent hot wallet on Stellar testnet**
   Setup creates owner / agent / merchant accounts, funds them via Friendbot,
   then sweeps the agent wallet down to a ~100 XLM allowance. Approved
   payments are real testnet XLM payments with short memos, returning tx
   hash + explorer link.
6. **x402-style paid API** (`GET /api/paid/insight`)
   Unpaid requests get `HTTP 402` with price, recipient, and a one-time memo.
   The agent pays on testnet and retries with `X-Payment-Tx: <hash>`; the
   server verifies amount, recipient, and memo against Horizon, rejects
   replayed hashes, and only then returns data.
7. **Recoverable SQLite ledger + audit/ledger export**
   Agents, orders, budget reservations, approvals, merchant directory,
   redeemed hashes, challenges and audit live in `data/ledger.db`
   (`node:sqlite`, gitignored, no secrets). Legacy `data/state.json` is
   backed up then migrated with totals intact; a corrupt ledger switches
   to read-only mode and pauses payments (503) until an admin restores a
   backup and reconciles. `GET /api/audit.csv` and `GET /api/ledger.csv`
   download the audit trail and the order ledger.
8. **Auth separation**
   Admin bearer token for owner operations (policy, approvals, freeze,
   refill, merchants, reports); per-agent bearer tokens that can only
   spend/read as that agent. No credential → 401, agent token on an admin
   route → 403. The server binds `127.0.0.1` by default; admin actions are
   audit-logged with actor and timestamp.
9. **Reservations, idempotency, unknown-outcome recovery**
   Every payment is an order with a unique idempotency key; budget is
   reserved in the same SQLite transaction that checks settled + reserved
   against daily/monthly/per-task hard caps, so concurrent requests
   cannot overspend and retries/duplicate approvals never double-pay.
   Orders persist before chain submission; a timeout parks the order as
   `unknown` with its reservation held until reconciliation against
   Horizon settles or definitively fails it exactly once.
10. **Trusted merchant directory**
    Recipient + category + asset are bound by owner-registered merchant
    entries. Missing category, category mismatch, unknown recipient or a
    changed merchant address all route to owner approval with reasons —
    never auto-pay.
11. **Stablecoin budgets, SDK + MCP, cost reports**
    Orders bind network + asset code + issuer + decimals and are accounted
    per asset in integer minor units; testnet USD (setup-issued) works
    alongside XLM, and same-code/different-issuer assets never settle a
    quote. A TypeScript SDK (`sdk/`) and MCP tools (`mcp/`, budget / quote
    / payment / order result — no admin tools) let a real agent buy within
    budget. Monthly + per-task caps and cost reports by agent/task/
    merchant (settled vs reserved vs fees) close the loop.
12. **User-confirmed task authorizations** (`POST /api/authorizations`, admin-only)
    The user confirms ahead of time: this agent, for this task, at this
    merchant/resource, in this asset, may spend at most X per purchase
    and Y in total until an expiry. Managed purchases reference the
    authorization by id and are enforced server-side inside the
    reservation transaction. See "Legacy free purchase vs managed task"
    below.
13. **Owner dashboard** (vanilla HTML/CSS/JS, no build step)
   Agent switcher/creator, policy editor, purchase simulator, approval
   queue, kill switch, refill button, CSV export, and an audit log linking
   every payment to the explorer.

### Multi-agent

Each agent gets its **own capped testnet account** (created and swept to
its cap at agent creation; the secret is appended to the local `.env`,
never the ledger), its own policy, monthly/task budgets, kill switch and
API token. Payments sign from the agent's own wallet, refill targets that
wallet, and freezing one agent does not affect the others. If independent
wallet creation fails (e.g. Friendbot unavailable), the agent falls back
to the shared hot wallet and is **labelled `shared`** in the API and
dashboard ("shared balance, independent budget"); total active
reservations are then bounded by the shared balance.

### Legacy free purchase vs managed task (user-confirmed authorization)

There are two distinct buying modes, and they are not interchangeable:

| | Legacy free purchase | Managed task |
| --- | --- | --- |
| Who states the per-purchase cap? | The client holding the agent token (`maxAmountMinor` purchase contract) | The **user**, ahead of time (`POST /api/authorizations`, admin token only) |
| Bound to | One purchase: max price, expected asset/merchant/resource | Agent + task + merchant + resource + asset (network/code/issuer), per-purchase cap, **cumulative total cap**, validity window |
| Agent can… | State or omit its own contract | Only *reference* an `authorizationId`; it cannot create, raise, extend or revoke one (403) |
| Client `maxAmount` | The cap itself | Can only tighten: effective cap = `min(user cap, client limit)`; a higher client limit is recorded and ignored |
| Owner approval | Cannot raise the client contract cap | Cannot raise the user cap either; approval re-checks status/expiry/caps and blocks (releasing the reservation) if the authorization was revoked or expired |
| Raising the cap | Client states a new contract next time | Only user **reconfirmation** (`POST /api/authorizations/:id/reconfirm`), which bumps `version`; old orders keep their bound version/snapshot |

Example (daily budget 5 XLM, user confirms 0.6 XLM per purchase, 0.8 XLM
total for one task):

```bash
# User (admin token) confirms the authorization:
curl -X POST localhost:4020/api/authorizations -H "Authorization: Bearer $ADMIN_TOKEN" \
  -d '{"agentId":"default","taskId":"research","merchantAddress":"G…",
       "resource":"/insight","perPurchaseCap":0.6,"totalCap":0.8,"expiresInHours":24}'
# Agent (agent token) buys under it — reference only:
curl -X POST localhost:4020/api/agent/buy-api -H "Authorization: Bearer $AGENT_TOKEN" \
  -d '{"authorizationId":"auth-…","idempotencyKey":"buy-1"}'
```

If the fresh quote is 0.7 XLM, the purchase is denied before any
reservation or payment, with the readable reason that the quote is
0.1 XLM above the user-confirmed per-purchase cap of 0.6 XLM — even
though the daily budget still has room, and even if the client sent a
higher `maxAmount`. Two 0.5 XLM purchases against a 0.8 XLM total cap:
at most one proceeds (settled + actively reserved usage is checked in
the same transaction that reserves budget). Revoking or letting the
authorization expire stops unpaid purchases, including ones waiting in
the approval queue; an already-paid order stays queryable and its
delivery can still be retried without paying again or consuming the
total a second time. Every managed order records the authorization id,
version, a snapshot of the confirmed terms and the server's decision
reasons (daily remaining vs task remaining vs effective cap — the
strictest limit wins), so the decision is auditable after the fact.
`GET /api/authorizations` lists authorizations with used/remaining
totals (admin: all; agent: only its own), the dashboard has a
"Task authorizations" panel to confirm/revoke them, and the MCP tools
(`buy_api`, `request_payment`) and both SDKs accept `authorizationId` /
`authorization_id` as a reference only — there is deliberately no
agent-side tool to manage authorizations. Purchases with no
`authorizationId` keep the legacy behaviour exactly (wallet policy +
optional client purchase contract).

**Guarantee boundary.** Enforcement is server-side: this server will not
reserve budget or submit a payment outside the confirmed terms, and the
ledger transaction makes the cumulative cap hold under concurrency. It
is **not** an on-chain signature authorization — no Stellar
signer/multisig/auth-entry is created, and someone holding the agent
wallet secret outside this server is outside this guarantee (which is
why the hot wallet itself is capped). Testnet only, like everything
here.

## Run it

```bash
npm install
npm run setup:testnet   # creates + funds testnet accounts, writes local .env
npm start               # dashboard at http://localhost:4020
```

State persists to the SQLite ledger `data/ledger.db` by default (override with `DATA_FILE`; a legacy `data/state.json` is backed up and migrated automatically).

`npm run demo` performs, against live Stellar testnet:

1. Auth separation: no token → `401`; agent token on an admin route → `403`.
2. Agent pays 1 XLM with an idempotency key → auto-approved → real tx;
   retrying the same key returns the same order, no second payment.
3. Agent tries 10 XLM → blocked, queued with a budget reservation; owner
   approves → payment executes → real tx.
4. Agent buys the paid API from an **independent merchant server**:
   `402` quote → policy check → testnet payment → proof retry → delivery.
5. Replaying the same tx hash at the merchant → `409`.
6. A second agent is created with its **own wallet and token** and pays
   1 XLM from its own account.
7. Kill switch freezes it → payment denied `403` → unfreeze.
8. Owner refills the default agent wallet back to its 100 XLM cap → real tx.
9. Stablecoin: agent pays 2 testnet USD (issuer-bound asset) → real tx.
10. TypeScript SDK purchase using only the agent token.
11. Cost report by agent (settled vs reserved vs fees, per asset) and
    ledger CSV export.
12. Server restarts → SQLite ledger, orders and totals reconcile.

Without `.env`, the server still runs against a clearly-labelled in-memory
mock chain so the dashboard can be explored offline; run
`npm run setup:testnet` to switch to real testnet.

## Testnet proof

Accounts (public keys; secrets live only in the local, gitignored `.env`):

| Role | Public key |
| --- | --- |
| Owner | `GCHPI4KV4XP6HH467LABSNUE7G5CFP72YJSOUQ3SBZP4K5VYFHRBHOI7` |
| Agent (hot wallet) | `GBJELGRGIQYG462XZZ3FTJ2WFDYXFHMGR65WNDGOREEYPXHA3H2GBJZC` |
| Merchant | `GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK` |

Transactions from verification runs (2026-12-25), verifiable on
[stellar.expert testnet explorer](https://stellar.expert/explorer/testnet):

| Step | Tx hash |
| --- | --- |
| Sweep excess from agent wallet to owner (cap enforcement) | [`6348c30d…ebf49`](https://stellar.expert/explorer/testnet/tx/6348c30d048bec9847ae5cf0e29bf0d08c85f649304a5fc759240a49876ebf49) |
| 1 XLM auto-approved agent payment | [`26f28dbe…31a4a`](https://stellar.expert/explorer/testnet/tx/26f28dbe6fafa858c6990a3e974d5251ac1dd1eb7fbf9206e9f3ebc13e131a4a) |
| 10 XLM owner-approved payment | [`308f3a98…17e2`](https://stellar.expert/explorer/testnet/tx/308f3a987222843cfe19f4b0a97adef85910c53f212972b241f70498a0c417e2) |
| 0.5 XLM paid-API settlement (x402 flow) | [`998c97ac…9d9b`](https://stellar.expert/explorer/testnet/tx/998c97ac707f8e4f23000acf5c76d35d00063c3ccbef693b2d0bc22dafec9d9b) |
| Demo video: 1 XLM auto-approved | [`5a0822db…ca36e2`](https://stellar.expert/explorer/testnet/tx/5a0822db179b0913eedad6d45ddbddf9d1e7bb251134656f84ec750a9cca36e2) |
| Demo video: 10 XLM owner-approved | [`b047a7ee…d359`](https://stellar.expert/explorer/testnet/tx/b047a7ee8634488297375fc5b5368792e773b1377e05e328385b86772241d359) |
| Demo video: 0.5 XLM x402 settlement | [`5bea6cd4…e2e2`](https://stellar.expert/explorer/testnet/tx/5bea6cd4293cf6b7b03363f23cd8a58d242124a3b12377b4157d6d8bf1a2e2e2) |
| Upgrade demo: 1 XLM auto-approved | [`092e3004…fa65`](https://stellar.expert/explorer/testnet/tx/092e300419d3000e34e5ffdf6595eafc3f1affac6e52fb1c547f02c23384fa65) |
| Upgrade demo: 10 XLM owner-approved | [`f426fdf9…6970`](https://stellar.expert/explorer/testnet/tx/f426fdf9c9a8e0dd396806a46606ef88ea02d281797297a7efe1645ed0a26970) |
| Upgrade demo: 0.5 XLM x402 settlement | [`9f92dbf0…1ace`](https://stellar.expert/explorer/testnet/tx/9f92dbf08a748dfd6538cad76177dd8364714026546020ab06e7c53535691ace) |
| Upgrade demo: second agent ("Research bot") 1 XLM payment | [`96136d72…da11`](https://stellar.expert/explorer/testnet/tx/96136d729affe72db7d19df5c90975b7d511c33d354f48a77e3d56788094da11) |
| Upgrade demo: owner refill 34.5 XLM back to 100 XLM cap | [`69f28f50…efd9`](https://stellar.expert/explorer/testnet/tx/69f28f50bd6b5a7e3419a3fb97e9978a1ef375d224be09740d0601dd9db4efd9) |

| Checklist demo: 1 XLM auto-approved (idempotency key) | [`9975e2ce…d689`](https://stellar.expert/explorer/testnet/tx/9975e2ced95a8c6dea3961dce9be429200a015ecc929d8a423cd1303884fd689) |
| Checklist demo: 10 XLM owner-approved | [`c7da87f5…0fd`](https://stellar.expert/explorer/testnet/tx/c7da87f5211819499993bfcc08b47f5edbfbb3cba6507e9cbc0f14f1358304fd) |
| Checklist demo: independent-merchant x402 settlement | [`bd53afa6…c0d`](https://stellar.expert/explorer/testnet/tx/bd53afa631fc44db9aec150a162c690a425b49e60f78b19173b60da215567c0d) |
| Checklist demo: second agent pays from its own wallet | [`0d1c476b…455`](https://stellar.expert/explorer/testnet/tx/0d1c476b574b2f3a5a55ddeb3bcaffdcd93e4ffca2cfd165e36fdfa246536455) |
| Checklist demo: owner refill to cap | [`4fe018e0…2d9`](https://stellar.expert/explorer/testnet/tx/4fe018e00a78b43957aed921c6bbb05d5cda0b8152a23b3664e47ec2ee7fc2d9) |
| Checklist demo: testnet USD issuance to agent | [`ac4ed256…79d`](https://stellar.expert/explorer/testnet/tx/ac4ed256029a24241f1ab003d904e24786c2326ec950cd778a96db03d7ece79d) |
| Checklist demo: 2 USD stablecoin payment (issuer-bound) | [`20ef97c5…578`](https://stellar.expert/explorer/testnet/tx/20ef97c526a2abf28220a2462ef6bfb0aeb729a81eec9179c12e99815136d578) |
| v0.3.0 MCP client E2E: auto-approved buy_api (2026-12-25 rerun) | [`d725074e…f77`](https://stellar.expert/explorer/testnet/tx/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77) |
| v0.3.0 MCP client E2E: approval-then-delivery (2026-12-25 rerun) | [`8b1a1704…424`](https://stellar.expert/explorer/testnet/tx/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424) |
| Checklist demo: SDK buy-api purchase | [`9bedf078…e4e`](https://stellar.expert/explorer/testnet/tx/9bedf07825e6cd074822658892897746f0a10e516039b9f312f06386c4f98e4e) |

Kill switch, CSV export and restart persistence are covered by the demo run
output and by tests (`test/ (policy, server, upgrades, P0/P1/P2 acceptance)`); CI runs the full suite on
every push (badge above).

## Architecture

```mermaid
flowchart LR
    subgraph Owner["Owner"]
        DASH["Dashboard<br/>(vanilla JS)"]
    end
    subgraph Server["Allowance402 server (Node, no framework)"]
        API["HTTP API<br/>src/server.js"]
        POLICY["Policy engine<br/>src/policy.js (pure)"]
        STORE["SQLite ledger<br/>src/ledger.js (orders, reservations)"]
        CSV["Audit CSV<br/>src/audit-csv.js"]
        PAID["x402 paid API<br/>402 challenge + verify"]
    end
    AGENTS["AI agents<br/>(per-agent policy, cap, kill switch)"]
    subgraph Chain["Stellar testnet (Horizon)"]
        HOT["Agent hot wallet<br/>capped balance"]
        OWNERACC["Owner account"]
        MERCHANT["Merchant / API provider"]
    end

    DASH -->|"policy, approve, freeze, refill"| API
    AGENTS -->|"pay / buy-api"| API
    API --> POLICY
    API --> STORE
    API --> CSV
    API --> PAID
    API -->|"approved payment"| HOT
    HOT -->|"XLM + memo"| MERCHANT
    OWNERACC -->|"refill to cap"| HOT
    PAID -->|"verify amount+recipient+memo"| Chain
```

```
public/            dashboard (vanilla JS, admin sign-in, served by same process)
src/policy.js      pure policy engine — daily/monthly/task caps, approve/deny/ask
src/ledger.js      SQLite ledger: orders, reservations, approvals, merchants,
                   audit, JSON migration + backup, read-only recovery mode
src/auth.js        admin/agent bearer-token separation (401 vs 403)
src/assets.js      asset identity (code+issuer) + exact minor-unit amounts
src/chain.js       chain interface: per-agent wallets, asset payments,
                   Horizon verification + reconciliation lookup, MockChain
src/x402.js        quote / payment credential / settlement (x402-stellar/1)
src/merchant.js    independent x402 merchant server (own challenge store)
src/server.js      HTTP API: agents, orders, approvals, freeze, refill,
                   buy-api delivery, merchants, reports, CSV exports
src/audit-csv.js   audit-log CSV export (pure)
sdk/               TypeScript SDK (budget, quote, payment, order result)
mcp/               MCP stdio server: 6 agent tools (incl. buy_api, retry_delivery), no admin tools
scripts/           setup-testnet.js, demo.js (E2E), merchant.js (standalone)
test/              node:test suites incl. checklist P0/P1/P2 acceptance
docs/              demo video + dashboard screenshots
.github/workflows/ CI: SDK build + npm test on Node 22 + 24
```

Design choices worth noting:

- **Chain behind an interface.** Policy, server, and x402 verification run
  unchanged against real testnet or the mock; tests never touch the network.
- **Hard vs soft limits.** Daily and per-transaction caps are hard denials —
  even owner approval cannot override them. The approval threshold and
  allowlists are soft: they route to a human instead of failing the agent.
- **Kill switch beats the queue.** Freezing an agent blocks new payments,
  paid-API purchases and execution of already-queued approvals.
- **One-time memo challenges.** Each 402 response issues a unique memo;
  settlement requires amount + recipient + memo to match on Horizon, and a
  tx hash can be redeemed exactly once — including across restarts.
- **No secrets in state.** The SQLite ledger holds policies, orders and
  public hashes only (a test asserts this); keys and tokens stay in `.env`.
- **Reservations before submission.** Budget is held from order creation
  until settlement, rejection, expiry or reconciliation — concurrent
  requests and unknown chain outcomes cannot overspend or double-pay.

## What's real vs mocked (honest list)

Real:

- Testnet accounts, Friendbot funding, hot-wallet cap sweep, owner refill.
- Approved payments are signed and submitted to Horizon testnet; hashes above.
- Paid-API verification reads the actual transaction and operations from
  Horizon; replay protection is enforced server-side and persisted.
- Policy engine, multi-agent accounting, kill switch, approval queue,
  durable state, audit log + CSV export, dashboard, CI.

Mocked / simplified for the hackathon:

- **Testnet only.** No mainnet, no real money, no KYC.
- Authentication is bearer tokens (admin + per-agent) over a
  localhost-bound server — appropriate for local/single-operator use, not
  a public deployment. Production needs TLS, token rotation/revocation
  and ideally signed agent requests / passkey owner approval.
- Per-agent wallets are independent testnet accounts; the shared-wallet
  fallback only appears if wallet creation fails and is labelled as such.
- The "merchant" and paid-API data are demos; the payment/verification path
  is the product.
- Hot-wallet cap is enforced by balance + policy, not yet by on-chain
  multisig thresholds (see roadmap).

## Security model

- The agent never holds owner keys; its hot wallet holds only the allowance,
  so worst-case loss is bounded by the cap, and by the daily limit in policy.
- Secrets and API tokens are generated locally, written to `.env` with mode
  `600`, covered by `.gitignore`, and never printed or committed. The
  SQLite ledger (`data/ledger.db`) is gitignored and contains no secrets
  or tokens (a test asserts this).
- Owner approval re-checks hard caps at approval time (state may have moved
  since the request was queued), and a frozen agent cannot be approved.
- Refill is clamped to the cap headroom — it restores the allowance, it
  cannot raise it.
- Paid-API settlement cannot be replayed or redirected: recipient, amount,
  and one-time memo are all verified against Horizon.

## Roadmap

1. **Soroban policy contract / multisig signer**: daily limits and
   allowlists enforced by contract, owner co-signs large payments.
2. **Mainnet hardening**: TLS, token rotation/revocation, signed agent
   requests, passkey owner approval, scheduled allowance top-ups.
3. **Official x402 facilitator compatibility**: the current protocol is
   `x402-stellar/1`, a Stellar adaptation verified against an independent
   merchant; aligning with the upstream exact scheme/facilitators is next.
4. **Real stablecoin anchors** (e.g. USDC) instead of the setup-issued
   testnet USD asset.

## License

MIT


## v0.3.0 — real AI-client purchasing

- Cross-period approvals re-check day/month/task budgets excluding the
  order itself by ID inside one transaction; an old order can no longer
  consume another order's reservation.
- MCP tools: `get_budget`, `get_quote`, `request_payment`, `buy_api`,
  `retry_delivery`, `get_order_result` (agent-scoped, no admin tools).
- Purchase contracts on `buy_api` (SDKs + MCP + `POST /api/agent/buy-api`):
  `maxAmountMinor` + expected asset/merchant/resource, enforced against the
  fresh quote before reservation; see innovation point 4 above and
  `test/layer2-04-contract.test.js`.
- AI research-assistant task demo (budget → quote → capped purchase →
  conclusion with source; price-rise denial; paid-but-delivery-interrupted
  recovery with a single tx hash): [docs/ai-task-demo.md](docs/ai-task-demo.md)
  and [docs/ai-task-demo.mp4](docs/ai-task-demo.mp4) (`npm run demo:ai-task`).
- Real MCP-client end-to-end purchase on testnet with an independent
  merchant: auto-approved, approval-then-delivery, and over-budget denied
  scenarios with reconciliation table in
  [docs/mcp-e2e-session.md](docs/mcp-e2e-session.md). Asset: XLM;
  stablecoin MCP purchase is pending acceptance.
- Actual on-chain fees: estimated vs actual (`fee_charged`) vs fee asset
  stored separately; unavailable actuals are marked pending reconciliation.
- Payment simulation endpoint `POST /api/agent/simulate` (no mutation).
- Anomaly alerts (alert-only) and per-task budget report in the dashboard.
- Third-party x402 interoperability: support matrix and blockers in
  [docs/x402-interop.md](docs/x402-interop.md) — official x402 v2 Stellar
  support exists, but this project's `x402-stellar/1` mode is not
  wire-compatible with it and is not claimed to be.


## SDKs (TypeScript & Python)

Both SDKs are agent-token clients for the agent-scoped API (budget, quote,
buy-api, payment, order lookup, delivery retry) on Stellar testnet, with
identical amounts, decision and status strings. Neither is published to
npm/PyPI yet; install from this repo (local tarball / local directory).
CI builds, packs, audits the package contents, installs into an empty
directory / fresh venv, and runs typecheck + smoke tests. See
`sdk/README.md` and `sdk-python/README.md`. Payments carry a
client-generated idempotency key; network retries reuse the same key, so
a retry never pays twice.

---

Built with [Muse](https://muse.ai/join). New to Muse? Use invite code `5N2AK6` within 48 hours of joining — we both get bonus tokens.
