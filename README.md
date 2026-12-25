# Allowance402

**Spending limits & an approval wallet for AI agents, on Stellar.**

AI agents are starting to buy things on their own — API calls, compute, data.
Handing an agent a normal wallet means one bug or one prompt injection can
drain it. Allowance402 gives the agent a *capped hot wallet* plus an
owner-defined policy: small payments flow automatically, large ones wait for
human approval, hard limits can never be crossed, and every decision is
audited with an on-chain transaction hash.

Built for **Stellar Hacks: Full Orbit** (DoraHacks). Everything runs on
**Stellar testnet** — no real funds anywhere.

## Demo

▶️ **[Watch the 82-second demo video](docs/demo.mp4)** — policy setup,
auto-approved payment, approval queue, owner approval, and the x402 paid-API
flow, all against live Stellar testnet.

![Allowance402 dashboard: capped agent hot wallet, spent-today vs daily limit, owner policy](docs/01-dashboard.png)

*A 10 XLM payment is above the 5 XLM auto-approval threshold, so it is
blocked and queued for the owner instead of executing:*

![Approval queue holding a blocked 10 XLM payment, with approve/reject actions and audit log](docs/03-approval-queue.png)

More screenshots: [auto-approved 1 XLM payment](docs/02-auto-approved.png) ·
[owner-approved payment + audit log](docs/04-approved-audit.png) ·
[x402 paid-API purchase](docs/05-paid-api.png)

## Who it's for

- **Agent builders** who need agents to pay for APIs/compute without giving
  them an unbounded wallet.
- **API providers** who want pay-per-call monetization (x402-style) with
  settlement they can verify on Horizon in one lookup.
- **Owners** who want a daily budget, allowlists, and an approval queue
  instead of a surprise bill.

## What it does

1. **Policy engine** (`src/policy.js`, pure + unit-tested)
   Owner sets a daily limit, a per-transaction hard limit, an auto-approval
   threshold, recipient/category allowlists, and an optional expiry.
   Each agent payment request returns `approved`, `denied`, or
   `needs_approval` — with human-readable reasons. Amounts are compared as
   integer stroops, not floats.
2. **Capped agent hot wallet on Stellar testnet**
   Setup creates owner / agent / merchant accounts, funds them via Friendbot,
   then sweeps the agent wallet down to a ~100 XLM allowance so the agent
   physically cannot spend more than its cap. Approved payments are real
   testnet XLM payments with short memos, returning tx hash + explorer link.
3. **x402-style paid API** (`GET /api/paid/insight`)
   Unpaid requests get `HTTP 402` with price, recipient, and a one-time memo.
   The agent pays on testnet and retries with `X-Payment-Tx: <hash>`; the
   server verifies amount, recipient, and memo against Horizon, rejects
   replayed hashes, and only then returns data.
4. **Owner dashboard** (vanilla HTML/CSS/JS, no build step)
   Policy editor, agent purchase simulator, approval queue with
   approve/reject, and an audit log linking every payment to the explorer.

## Run it

Requires Node.js ≥ 20. One dependency (`@stellar/stellar-sdk`).

```bash
npm install
npm run setup:testnet   # creates + funds testnet accounts, writes local .env
npm start               # dashboard at http://localhost:4020
```

Other commands:

```bash
npm test                # 21 unit/integration tests (mock chain, no network)
npm run demo            # scripted end-to-end run on real testnet (see below)
```

`npm run demo` performs, against live Stellar testnet:

1. Agent pays 1 XLM → auto-approved under the 5 XLM threshold → real tx.
2. Agent tries 10 XLM → blocked, queued for owner approval.
3. Owner approves → payment executes → real tx.
4. Agent buys the paid API: `402` challenge → policy check → testnet
   payment → retry with tx-hash proof → `200` + data.
5. Replaying the same tx hash → `409` (replay protection).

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

Transactions from the verification run (2026-12-25), verifiable on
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

## Architecture

```
public/            dashboard (vanilla JS, served by the same Node process)
src/policy.js      pure policy engine — approve / deny / needs-approval
src/chain.js       chain interface: StellarTestnetChain (Horizon) + MockChain
src/server.js      HTTP API: dashboard, agent payments, approvals, paid API
src/env.js         minimal .env loader
scripts/           setup-testnet.js (Friendbot + wallet cap), demo.js (E2E)
test/              node:test suites for policy + server/x402 flow
docs/              demo video + dashboard screenshots
```

Design choices worth noting:

- **Chain behind an interface.** Policy, server, and x402 verification run
  unchanged against real testnet or the mock; tests never touch the network.
- **Hard vs soft limits.** Daily and per-transaction caps are hard denials —
  even owner approval cannot override them. The approval threshold and
  allowlists are soft: they route to a human instead of failing the agent.
- **One-time memo challenges.** Each 402 response issues a unique memo;
  settlement requires amount + recipient + memo to match on Horizon, and a
  tx hash can be redeemed exactly once.

## What's real vs mocked (honest list)

Real:

- Testnet accounts, Friendbot funding, hot-wallet cap sweep.
- Approved payments are signed and submitted to Horizon testnet; hashes above.
- Paid-API verification reads the actual transaction and operations from
  Horizon; replay protection is enforced server-side.
- Policy engine, approval queue, audit log, dashboard.

Mocked / simplified for the hackathon:

- **Testnet only.** No mainnet, no real money, no KYC.
- Agent/owner authentication is absent — the dashboard and APIs assume a
  trusted local operator. Production needs signed agent requests and owner
  auth (e.g. wallet signature / passkeys).
- Policy, spent-today, approvals, and used-hash state are in memory;
  restarting resets the day. Production needs durable storage.
- The "merchant" and paid-API data are demos; the payment/verification path
  is the product.
- Hot-wallet cap is enforced by balance + policy, not yet by on-chain
  multisig thresholds (see roadmap).

## Security model

- The agent never holds owner keys; its hot wallet holds only the allowance,
  so worst-case loss is bounded by the cap, and by the daily limit in policy.
- Secrets are generated locally, written to `.env` with mode `600`, covered
  by `.gitignore`, and never printed or committed.
- Owner approval re-checks hard caps at approval time (state may have moved
  since the request was queued).
- Paid-API settlement cannot be replayed or redirected: recipient, amount,
  and one-time memo are all verified against Horizon.

## Roadmap

1. **On-chain enforcement**: Stellar multisig — agent key weight below the
   high threshold, owner co-signs large payments; time-bound allowance
   top-ups from owner via scheduled payments.
2. **Soroban policy contract**: daily limits and allowlists enforced by
   contract, not just by the agent's server.
3. **USDC support** via Stellar assets + anchors, so budgets are in dollars.
4. **Signed agent identity** and per-agent policies for fleets of agents.
5. **x402 facilitator compatibility**: accept standard x402 payment headers
   from third-party agents, settle on Stellar.

## License

MIT
