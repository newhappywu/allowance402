# MCP client end-to-end purchase — terminal session (v0.3.0 checklist 03)

Recorded 2026-12-25T07:13:24.461Z against Stellar testnet, independent merchant process, MCP client over stdio. Secrets redacted (none printed).

```
[merchant] Allowance402 merchant: http://localhost:4023/insight (chain mode: testnet, price: 0.5 XLM, payTo: GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK)
Allowance402 server: http://127.0.0.1:33621 (chain: testnet)
Independent merchant: http://127.0.0.1:4023/insight (0.5 XLM)
MCP initialize: server=allowance402 v0.3.0
MCP tools: get_budget, get_quote, request_payment, buy_api, retry_delivery, get_order_result

=== Scenario A: budget 10 XLM, max 1/purchase -> auto-approved ===

[MCP client -> tools/call] get_budget {}
[MCP result] {
 "agentId": "default",
 "name": "Agent 1",
 "frozen": false,
 "walletMode": "independent",
 "publicKey": "GBJELGRGIQYG462XZZ3FTJ2WFDYXFHMGR65WNDGOREEYPXHA3H2GBJZC",
 "asset": "XLM",
 "dailyLimit": 10,
 "dailyLimitMinor": 100000000,
 "spentToday": 0,
 "spentTodayMinor": 0,
 "reservedToday": 0,
 "reservedTodayMinor": 0,
 "remainingToday": 10,
 "remainingTodayMinor": 100000000,
 "monthlyLimit": 100,
 "monthlyLimitMinor": 1000000000,
 "spentThisMonth": 0,
 "spentThisMonthMinor": 0,
 "reservedThisMonth": 0,
 "reservedThisMonthMinor": 0,
 "remainingThisMonth": 100,
 "remainingThisMonthMinor": 1000000000,
 "taskLimit": null,
 "approvalThreshold": 1,
 "perTxLimit": 1,
 "hotWalletCapXlm": 100
}

[MCP client -> tools/call] get_quote {}
[MCP result] {
 "resource": "/insight",
 "priceMinor": 5000000,
 "asset": {
  "code": "XLM",
  "issuer": null,
  "decimals": 7,
  "network": "stellar-testnet"
 },
 "recipient": "GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK",
 "memo": "a402-0822471484b3",
 "expiresAt": "2026-12-25T07:18:18.006Z",
 "merchantId": null,
 "merchantUrl": "http://127.0.0.1:4023",
 "agentId": "default"
}

[MCP client -> tools/call] buy_api {"idempotencyKey":"e2e-a-1798182798017"}
[MCP result] {
 "decision": "approved",
 "status": "delivered",
 "orderId": "ord-my2nlyxe-54c2adc3",
 "approvalId": null,
 "agentId": "default",
 "amountMinor": 5000000,
 "amount": 0.5,
 "amountXlm": 0.5,
 "asset": {
  "code": "XLM",
  "issuer": null,
  "decimals": 7,
  "network": "stellar-testnet"
 },
 "recipient": "GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK",
 "category": "api",
 "taskId": null,
 "hash": "d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77",
 "explorerUrl": "https://stellar.expert/explorer/testnet/tx/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77",
 "feeMinor": 100,
 "feeEstimatedMinor": 100,
 "feeActualMinor": 100,
 "feeAsset": "XLM",
 "feeStatus": "actual",
 "reasons": [
  "within policy: under threshold, allowlisted, budget available"
 ],
 "delivery": {
  "insight": "Stellar settles in ~5 seconds for a fraction of a cent, which makes per-request agent payments practical where card rails are not.",
  "source": "allowance402 independent merchant (testnet demo data)",
  "paidWithTx": "d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77"
 },
 "apiResponse": {
  "data": {
   "insight": "Stellar settles in ~5 seconds for 

[MCP client -> tools/call] get_order_result {"orderId":"ord-my2nlyxe-54c2adc3"}
[MCP result] {
 "decision": "approved",
 "status": "delivered",
 "orderId": "ord-my2nlyxe-54c2adc3",
 "approvalId": null,
 "agentId": "default",
 "amountMinor": 5000000,
 "amount": 0.5,
 "amountXlm": 0.5,
 "asset": {
  "code": "XLM",
  "issuer": null,
  "decimals": 7,
  "network": "stellar-testnet"
 },
 "recipient": "GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK",
 "category": "api",
 "taskId": null,
 "hash": "d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77",
 "explorerUrl": "https://stellar.expert/explorer/testnet/tx/d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77",
 "feeMinor": 100,
 "feeEstimatedMinor": 100,
 "feeActualMinor": 100,
 "feeAsset": "XLM",
 "feeStatus": "actual",
 "reasons": [
  "within policy: under threshold, allowlisted, budget available"
 ],
 "delivery": {
  "insight": "Stellar settles in ~5 seconds for a fraction of a cent, which makes per-request agent payments practical where card rails are not.",
  "source": "allowance402 independent merchant (testnet demo data)",
  "paidWithTx": "d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77"
 }
}

=== Scenario B: owner lowers threshold to 0.1 -> approval -> delivery ===
[owner] POST /api/agents/default/policy -> HTTP 200 {"agentId":"default","policy":{"dailyLimitXlm":10,"perTxLimitXlm":1,"monthlyLimitXlm":100,"taskLimitXlm":null,"approvalThresholdXlm":0.1,"allowedRecipients":[],"allowedCategories":["api","compute","data","tools"],"requireMerchantDirectory":true,"expiresAt":null}}

[MCP client -> tools/call] buy_api {"idempotencyKey":"e2e-b-1798182799778"}
[MCP result] {
 "decision": "needs_approval",
 "status": "pending_approval",
 "orderId": "ord-my2nm0ai-9258006b",
 "approvalId": "appr-my2nm0aj-5074530a",
 "agentId": "default",
 "amountMinor": 5000000,
 "amount": 0.5,
 "amountXlm": 0.5,
 "asset": {
  "code": "XLM",
  "issuer": null,
  "decimals": 7,
  "network": "stellar-testnet"
 },
 "recipient": "GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK",
 "category": "api",
 "taskId": null,
 "hash": null,
 "explorerUrl": null,
 "feeMinor": null,
 "feeEstimatedMinor": null,
 "feeActualMinor": null,
 "feeAsset": null,
 "feeStatus": null,
 "reasons": [
  "0.5 is above the 0.1 auto-approval threshold"
 ],
 "delivery": null
}
[owner] POST /api/approvals/appr-my2nm0aj-5074530a/approve -> HTTP 200 {"decision":"approved","status":"approved","orderId":"ord-my2nm0ai-9258006b","approvalId":"appr-my2nm0aj-5074530a","agentId":"default","amountMinor":5000000,"amount":0.5,"amountXlm":0.5,"asset":{"code":"XLM","issuer":null,"decimals":7,"network":"stellar-testnet"},"recipient":"GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK","category":"api","taskId":null,"hash":"8b1a1704de6f2fc052cd98ce43

[MCP client -> tools/call] retry_delivery {"orderId":"ord-my2nm0ai-9258006b"}
[MCP result] {
 "decision": "approved",
 "status": "delivered",
 "orderId": "ord-my2nm0ai-9258006b",
 "approvalId": "appr-my2nm0aj-5074530a",
 "agentId": "default",
 "amountMinor": 5000000,
 "amount": 0.5,
 "amountXlm": 0.5,
 "asset": {
  "code": "XLM",
  "issuer": null,
  "decimals": 7,
  "network": "stellar-testnet"
 },
 "recipient": "GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK",
 "category": "api",
 "taskId": null,
 "hash": "8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424",
 "explorerUrl": "https://stellar.expert/explorer/testnet/tx/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424",
 "feeMinor": 100,
 "feeEstimatedMinor": 100,
 "feeActualMinor": 100,
 "feeAsset": "XLM",
 "feeStatus": "actual",
 "reasons": [
  "0.5 is above the 0.1 auto-approval threshold"
 ],
 "delivery": {
  "insight": "Stellar settles in ~5 seconds for a fraction of a cent, which makes per-request agent payments practical where card rails are not.",
  "source": "allowance402 independent merchant (testnet demo data)",
  "paidWithTx": "8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424"
 }
}

[MCP client -> tools/call] get_order_result {"orderId":"ord-my2nm0ai-9258006b"}
[MCP result] {
 "decision": "approved",
 "status": "delivered",
 "orderId": "ord-my2nm0ai-9258006b",
 "approvalId": "appr-my2nm0aj-5074530a",
 "agentId": "default",
 "amountMinor": 5000000,
 "amount": 0.5,
 "amountXlm": 0.5,
 "asset": {
  "code": "XLM",
  "issuer": null,
  "decimals": 7,
  "network": "stellar-testnet"
 },
 "recipient": "GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK",
 "category": "api",
 "taskId": null,
 "hash": "8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424",
 "explorerUrl": "https://stellar.expert/explorer/testnet/tx/8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424",
 "feeMinor": 100,
 "feeEstimatedMinor": 100,
 "feeActualMinor": 100,
 "feeAsset": "XLM",
 "feeStatus": "actual",
 "reasons": [
  "0.5 is above the 0.1 auto-approval threshold"
 ],
 "delivery": {
  "insight": "Stellar settles in ~5 seconds for a fraction of a cent, which makes per-request agent payments practical where card rails are not.",
  "source": "allowance402 independent merchant (testnet demo data)",
  "paidWithTx": "8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424"
 }
}

=== Scenario C: owner lowers daily budget to 1.1 -> over-budget denied ===
[owner] POST /api/agents/default/policy -> HTTP 200 {"agentId":"default","policy":{"dailyLimitXlm":1.1,"perTxLimitXlm":1,"monthlyLimitXlm":100,"taskLimitXlm":null,"approvalThresholdXlm":0.1,"allowedRecipients":[],"allowedCategories":["api","compute","data","tools"],"requireMerchantDirectory":true,"expiresAt":null}}

[MCP client -> tools/call] buy_api {"idempotencyKey":"e2e-c-1798182804366"}
[MCP result] {
 "decision": "denied",
 "status": "denied",
 "orderId": "ord-my2nm3tx-0df88128",
 "approvalId": null,
 "agentId": "default",
 "amountMinor": 5000000,
 "amount": 0.5,
 "amountXlm": 0.5,
 "asset": {
  "code": "XLM",
  "issuer": null,
  "decimals": 7,
  "network": "stellar-testnet"
 },
 "recipient": "GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK",
 "category": "api",
 "taskId": null,
 "hash": null,
 "explorerUrl": null,
 "feeMinor": null,
 "feeEstimatedMinor": null,
 "feeActualMinor": null,
 "feeAsset": null,
 "feeStatus": null,
 "reasons": [
  "0.5 would exceed the daily limit of 1.1 (1 already spent or reserved today, 0.1 remaining)"
 ],
 "delivery": null
}

[MCP client -> tools/call] get_order_result {"orderId":"ord-my2nm3tx-0df88128"}
[MCP result] {
 "decision": "denied",
 "status": "denied",
 "orderId": "ord-my2nm3tx-0df88128",
 "approvalId": null,
 "agentId": "default",
 "amountMinor": 5000000,
 "amount": 0.5,
 "amountXlm": 0.5,
 "asset": {
  "code": "XLM",
  "issuer": null,
  "decimals": 7,
  "network": "stellar-testnet"
 },
 "recipient": "GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK",
 "category": "api",
 "taskId": null,
 "hash": null,
 "explorerUrl": null,
 "feeMinor": null,
 "feeEstimatedMinor": null,
 "feeActualMinor": null,
 "feeAsset": null,
 "feeStatus": null,
 "reasons": [
  "0.5 would exceed the daily limit of 1.1 (1 already spent or reserved today, 0.1 remaining)"
 ],
 "delivery": null
}

[MCP client -> tools/call] get_budget {}
[MCP result] {
 "agentId": "default",
 "name": "Agent 1",
 "frozen": false,
 "walletMode": "independent",
 "publicKey": "GBJELGRGIQYG462XZZ3FTJ2WFDYXFHMGR65WNDGOREEYPXHA3H2GBJZC",
 "asset": "XLM",
 "dailyLimit": 1.1,
 "dailyLimitMinor": 11000000,
 "spentToday": 1,
 "spentTodayMinor": 10000000,
 "reservedToday": 0,
 "reservedTodayMinor": 0,
 "remainingToday": 0.1,
 "remainingTodayMinor": 1000000,
 "monthlyLimit": 100,
 "monthlyLimitMinor": 1000000000,
 "spentThisMonth": 1,
 "spentThisMonthMinor": 10000000,
 "reservedThisMonth": 0,
 "reservedThisMonthMinor": 0,
 "remainingThisMonth": 99,
 "remainingThisMonthMinor": 990000000,
 "taskLimit": null,
 "approvalThreshold": 0.1,
 "perTxLimit": 1,
 "hotWalletCapXlm": 100
}

=== Reconciliation ===
| scenario | price (minor) | order | tx hash | status | fee actual (stroops) |
|---|---|---|---|---|---|
| A auto | 5000000 | ord-my2nlyxe-54c2adc3 | d725074eaa499f559e7dbb71da6190175fbdb05fdc2bd43781b83466be535f77 | delivered | 100 |
| B approval | 5000000 | ord-my2nm0ai-9258006b | 8b1a1704de6f2fc052cd98ce4369353a9f1e5c6053e199a80975430c58627424 | delivered | 100 |
| C denied | 5000000 | ord-my2nm3tx-0df88128 | (none) | denied | 不适用 |
Remaining today (XLM): 0.1 (1000000 stroops)
Asset: XLM on Stellar testnet. Stablecoin MCP purchase: PENDING acceptance (merchant quotes XLM).
```
