# Allowance402

[![CI](https://github.com/yinjiangchong/allowance402/actions/workflows/ci.yml/badge.svg)](https://github.com/yinjiangchong/allowance402/actions/workflows/ci.yml)

**Spending limits & an approval wallet for AI agents, on Stellar.**

AI agents are starting to buy things on their own — API calls, compute, data.
Handing an agent a normal wallet means one bug or one prompt injection can
drain it. Allowance402 gives each agent a *capped hot wallet* plus an
owner-defined policy: small payments flow automatically, large ones wait for
human approval, hard limits can never be crossed, a kill switch freezes an
agent instantly, and every decision is audited with an on-chain transaction
hash.

Built for **Stellar Hacks: Full Orbit** (DoraHacks). Everything runs on
**Stellar testnet** — no real funds anywhere.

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
multi-agent dashboard, policy setup, auto-approved payment, approval queue,
owner approval, x402 paid-API flow, kill switch and allowance refill, all
against live Stellar testnet.

![Allowance402 dashboard: multi-agent panel with kill switch and refill, capped hot wallet, spent-today vs daily limit](docs/01-dashboard.png)

*A 10 XLM payment is above the 5 XLM auto-approval threshold, so it is
blocked and queued for the owner instead of executing:*

![Approval queue holding a blocked 10 XLM payment, with approve/reject actions and audit log](docs/03-approval-queue.png)

More screenshots: [auto-approved 1 XLM payment](docs/02-auto-approved.png) ·
[owner-approved payment + audit log](docs/04-approved-audit.png) ·
[x402 paid-API purchase](docs/05-paid-api.png) ·
[multi-agent kill switch + refill](docs/06-multi-agent-kill-switch.png)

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
12. **Owner dashboard** (vanilla HTML/CSS/JS, no build step)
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

## Run it

```bash
npm install
npm run setup:testnet   # creates + funds testnet accounts, writes local .env
npm start               # dashboard at http://localhost:4020
```

State persists to the SQLite ledger `data/ledger.db` by default (override with `DATA_FILE`; a legacy `data/state.json` is backed up and migrated automatically).

`npm run demo` performs, against live Stellar testnet:

1. Agent pays 1 XLM → auto-approved under the 5 XLM threshold → real tx.
2. Agent tries 10 XLM → blocked, queued for owner approval.
3. Owner approves → payment executes → real tx.
4. Agent buys the paid API: `402` challenge → policy check → testnet
   payment → retry with tx-hash proof → `200` + data.
5. Replaying the same tx hash → `409` (replay protection).
6. A second agent ("Research bot", own policy + 40 XLM cap) pays 1 XLM.
7. Kill switch freezes it → its next payment is denied `403` → unfreeze.
8. Owner refills the hot wallet back to the 100 XLM cap → real tx.
9. Audit log exports as CSV.
10. Server restarts → agents, counters and audit log are still there.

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

Kill switch, CSV export and restart persistence are covered by the demo run
output and by tests (`test/upgrades.test.js`); CI runs the full suite on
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
        STORE["JSON state store<br/>src/store.js (atomic writes)"]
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
public/            dashboard (vanilla JS, served by the same Node process)
src/policy.js      pure policy engine — approve / deny / needs-approval
src/chain.js       chain interface: StellarTestnetChain (Horizon) + MockChain
src/server.js      HTTP API: agents, payments, approvals, freeze, refill, paid API
src/store.js       durable JSON state (atomic replace, corrupt-file quarantine)
src/audit-csv.js   audit-log CSV export (pure)
src/env.js         minimal .env loader
scripts/           setup-testnet.js (Friendbot + wallet cap), demo.js (E2E)
test/              node:test suites: policy, server/x402, upgrades
docs/              demo video + dashboard screenshots
.github/workflows/ CI: npm test on Node 20 + 22 for every push/PR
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
- **No secrets in state.** The persisted JSON holds policies, counters and
  public hashes only (a test asserts this); keys stay in `.env`.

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

1. **Per-agent on-chain wallets + multisig**: each agent gets its own capped
   account; agent key weight below the high threshold, owner co-signs large
   payments; scheduled allowance top-ups.
2. **Soroban policy contract**: daily limits and allowlists enforced by
   contract, not just by the agent's server.
3. **USDC support** via Stellar assets + anchors, so budgets are in dollars.
4. **Signed agent identity** (per-agent keys / passkey owner approval).
5. **x402 facilitator compatibility**: accept standard x402 payment headers
   from third-party agents, settle on Stellar.

## License

MIT
