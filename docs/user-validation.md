# User validation — status: 待验证 / not yet validated

**As of 2026-12-26, no external user has tried Allowance402 yet.** There
are no participants, no quotes, no timings and no adoption numbers to
report, and none are claimed anywhere in this repository. The testnet
transactions in [judge.md](judge.md) and
[ai-task-demo.md](ai-task-demo.md) are the author's own simulated runs —
they prove the mechanism works, and are **not** user volume, traction or
revenue.

This page is the validation plan, written before recruiting, so the
results — including failures — can be recorded against it unchanged.

## Public trial invitation (open)

We are publicly looking for **2–3 developers** to try Allowance402 for
about **30 minutes** on Stellar **testnet** (no real funds). The three
tasks are the ones in the plan below: buy a dataset under a **0.6 XLM**
per-purchase cap, see a **0.7 XLM** price-rise purchase get denied with
no payment made, and recover a paid order after a simulated disconnect,
confirming exactly one charge.

- **Contact:** open an issue at
  https://github.com/yinjiangchong/allowance402/issues — there is a
  trial-feedback template for reporting how it went. Never paste secret
  keys or tokens into an issue.
- **Anonymous recording:** results are recorded here as P1/P2/P3;
  nothing with your name is published without your explicit permission.
- **No payment** is offered for testing; we are happy to return the
  favor and test your project instead.
- This invitation is open precisely because nobody external has tried
  it yet — it is not evidence of existing users or demand.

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

## Recruitment invite (draft — not yet sent to anyone)

English:

> Hi — I'm looking for 2–3 developers who are wiring an AI/research
> agent to pay-per-call APIs to try Allowance402, an open-source
> spending-limit + approval wallet for AI agents on Stellar **testnet**
> (no real funds, ~30 minutes). You'd clone the repo, give your agent a
> 0.6 XLM per-purchase cap, buy a dataset, see a price-rise purchase get
> denied, and recover a paid order after a simulated disconnect. I'm
> observing where it gets confusing — failures are as useful as
> successes. Results are recorded anonymously (P1/P2/P3); nothing with
> your name is published without your explicit permission. Interested?

中文：

> 你好，我在找 2–3 位正在把 AI/研究型 agent 接到按次付费 API 的开发者，
> 试用开源项目 Allowance402（Stellar **测试网**上的 AI agent 支出上限 +
> 人工审批钱包，无真实资金，约 30 分钟）。你需要克隆仓库，给 agent 设
> 0.6 XLM 的单次购买上限，买一份数据，经历一次涨价被拒绝，再在模拟断线
> 后找回已付款的订单。我主要观察哪里让人困惑——失败和成功同样有价值。
> 结果匿名记录（P1/P2/P3），未经你明确许可不会公开任何带你姓名的内容。
> 有兴趣吗？

## Participant task sheet (hand to each participant as-is)

Setup given: this repository and [judge.md](judge.md) only. Use your own
Stellar **testnet** accounts (`npm run setup:testnet`); never paste
secret keys or tokens into chat, issues or screenshots.

1. **Buy under a cap.** Configure a daily budget and buy the merchant
   dataset through the MCP `buy_api` tool with a per-purchase cap of
   **0.6 XLM** (`maxAmountMinor`). Done when: the data is delivered and
   you can open the transaction hash on Horizon. Note the time you
   started (clone) — time to first success is recorded.
2. **Explain a rejection.** Trigger the price-rise case (quote rises to
   **0.7 XLM**, above your 0.6 cap). In your own words: why was no
   payment made, what happened to your budget/reservation, and what
   would you change to proceed? (Owner approval raising the cap is not
   an option — check whether the product makes that clear.)
3. **Recover after a disconnect.** After a paid-but-undelivered order
   (simulated delivery outage), retrieve the data via `retry_delivery`
   / `get_order_result`. Done when: data delivered and you can confirm
   there is still exactly one payment / one transaction hash.

Think aloud while you work. The author observes and only helps if you
are fully stuck; every intervention is logged. Afterwards, five short
questions: where did you get stuck, what did you expect to happen, how
do you cap agent spend today (your current alternative), would you
integrate this again / keep using it (yes / no / conditional — why),
and may we quote you anonymously?

## Recording template (one row per participant, anonymous)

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
| Would integrate again / continue using? 是否愿再接入 (yes / no / conditional + why) | | | |
| Quote (only with explicit permission to publish) | | | |

## Results

_Not yet validated — no sessions have been run. This section will be
filled with the anonymous sample size, task outcomes (including
failures), before/after timings after the blocker fix, and at most one
permissioned quote. Until then, market demand for Allowance402 is an
untested hypothesis, and the README's "who it's for" list should be read
as intended audience, not evidence of adoption._
