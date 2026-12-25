# User validation — status: 待验证 / not yet validated

**As of 2026-12-25, no external user has tried Allowance402 yet.** There
are no participants, no quotes, no timings and no adoption numbers to
report, and none are claimed anywhere in this repository. The testnet
transactions in [judge.md](judge.md) and
[ai-task-demo.md](ai-task-demo.md) are the author's own simulated runs —
they prove the mechanism works, and are **not** user volume, traction or
revenue.

This page is the validation plan, written before recruiting, so the
results — including failures — can be recorded against it unchanged.

## Target user

A developer who is wiring a research agent (or similar autonomous
assistant) to pay-per-call APIs and needs to cap what the agent may spend
per purchase and per day, with a human approval path for larger amounts.
Not "everyone with an AI assistant": the first cohort is the person who
would integrate the MCP tools / SDK themselves.

## Plan

- **Participants:** 2–3 developers who were not involved in building
  Allowance402. Anonymous in this document (P1, P2, P3); no names,
  employers or identifying details without explicit permission.
- **Setup given to each participant:** the public repository and
  [judge.md](judge.md) only. Their own Stellar **testnet** accounts via
  `npm run setup:testnet`; no real funds, no author credentials.
- **Same three tasks for everyone:**
  1. **Complete a purchase** — configure a budget and buy the merchant
     dataset through the MCP `buy_api` tool with a per-purchase cap
     (`maxAmountMinor`), ending with delivered data and a transaction
     hash they can open on Horizon.
  2. **Explain a rejection** — trigger the price-rise case (quote above
     their cap) and explain, in their own words, why no payment was made
     and what they would change to proceed.
  3. **Recover a paid order** — after a paid-but-undelivered order,
     retrieve the data via `retry_delivery` / `get_order_result` and
     confirm there is still exactly one payment.
- **Rules:** the author observes and does not help unless the participant
  is fully stuck; every intervention is logged as such. Sessions are
  recorded only with permission.
- **After the round:** fix the single most common blocker, then re-test
  the same tasks (same participant if willing, otherwise a new one) and
  record before/after timings. Failures and drop-offs are reported, not
  filtered out.

## Recording template (one row per participant)

| Field | P1 | P2 | P3 |
|---|---|---|---|
| Date | | | |
| Background (one line, anonymous) | | | |
| Task 1 purchase: success? | | | |
| Time to first success (from clone to delivered) | | | |
| Task 2 rejection explained correctly? | | | |
| Task 3 paid order recovered? | | | |
| Blockers / where they got stuck | | | |
| Author assistance needed? (what, how many times) | | | |
| Current alternative (how they cap agent spend today) | | | |
| Would continue integrating? (yes / no / conditional) | | | |
| Quote (only with explicit permission to publish) | | | |

## Results

_Not yet validated — no sessions have been run. This section will be
filled with the anonymous sample size, task outcomes (including
failures), before/after timings after the blocker fix, and at most one
permissioned quote. Until then, market demand for Allowance402 is an
untested hypothesis, and the README's "who it's for" list should be read
as intended audience, not evidence of adoption._
