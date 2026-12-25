# MCP client end-to-end purchase — terminal session (v0.3.0 checklist 03)

Recorded 2026-12-25T09:10:54.769Z against Stellar testnet, independent merchant process, MCP client over stdio. Secrets redacted (none printed).

```
[merchant] Allowance402 merchant: http://localhost:4023/insight (chain mode: testnet, price: 0.5 XLM, payTo: GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK)
Allowance402 server: http://127.0.0.1:40633 (chain: testnet)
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
 "memo": "a402-47287535e3a1",
 "expiresAt": "2026-12-25T09:15:47.814Z",
 "merchantId": null,
 "merchantUrl": "http://127.0.0.1:4023",
 "agentId": "default"
}

[MCP client -> tools/call] buy_api {"idempotencyKey":"e2e-a-1798189847824"}
[MCP result] {
 "decision": "approved",
 "status": "delivered",
 "orderId": "ord-my2rt2nl-6e813b67",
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
 "hash": "218319c3a183a4c2c01956711a00c39beee87cb24c18f59b6e87264a0d2a05e6",
 "explorerUrl": "https://stellar.expert/explorer/testnet/tx/218319c3a183a4c2c01956711a00c39beee87cb24c18f59b6e87264a0d2a05e6",
 "feeMinor": 100,
 "feeEstimatedMinor": 100,
 "feeActualMinor": 100,
 "feeAsset": "XLM",
 "feeStatus": "actual",
 "reasons": [
  "within policy: under threshold, allowlisted, budget available"
 ],
 "purchaseContract": null,
 "authorizationId": null,
 "authorizationVersion": null,
 "authorization": null,
 "delivery": {
  "dataset": "stellar-testnet recent transaction fees (Horizon)",
  "sample": false,
  "generatedAt": "2026-12-25T09:10:50.006Z",
  "source": {
   "name": "Stellar testnet Horizon",
   "url": "https://horizon-testnet.stellar.org/transactions?limit=20&order=desc"
  },
  "met

[MCP client -> tools/call] get_order_result {"orderId":"ord-my2rt2nl-6e813b67"}
[MCP result] {
 "decision": "approved",
 "status": "delivered",
 "orderId": "ord-my2rt2nl-6e813b67",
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
 "hash": "218319c3a183a4c2c01956711a00c39beee87cb24c18f59b6e87264a0d2a05e6",
 "explorerUrl": "https://stellar.expert/explorer/testnet/tx/218319c3a183a4c2c01956711a00c39beee87cb24c18f59b6e87264a0d2a05e6",
 "feeMinor": 100,
 "feeEstimatedMinor": 100,
 "feeActualMinor": 100,
 "feeAsset": "XLM",
 "feeStatus": "actual",
 "reasons": [
  "within policy: under threshold, allowlisted, budget available"
 ],
 "purchaseContract": null,
 "authorizationId": null,
 "authorizationVersion": null,
 "authorization": null,
 "delivery": {
  "dataset": "stellar-testnet recent transaction fees (Horizon)",
  "sample": false,
  "generatedAt": "2026-12-25T09:10:50.006Z",
  "source": {
   "name": "Stellar testnet Horizon",
   "url": "https://horizon-testnet.stellar.org/transactions?limit=20&order=desc"
  },
  "met

=== Scenario B: owner lowers threshold to 0.1 -> approval -> delivery ===
[owner] POST /api/agents/default/policy -> HTTP 200 {"agentId":"default","policy":{"dailyLimitXlm":10,"perTxLimitXlm":1,"monthlyLimitXlm":100,"taskLimitXlm":null,"approvalThresholdXlm":0.1,"allowedRecipients":[],"allowedCategories":["api","compute","data","tools"],"requireMerchantDirectory":true,"expiresAt":null}}

[MCP client -> tools/call] buy_api {"idempotencyKey":"e2e-b-1798189850664"}
[MCP result] {
 "decision": "needs_approval",
 "status": "pending_approval",
 "orderId": "ord-my2rt4ud-be8d5712",
 "approvalId": "appr-my2rt4ud-13545a35",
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
 "purchaseContract": null,
 "authorizationId": null,
 "authorizationVersion": null,
 "authorization": null,
 "delivery": null,
 "quote": {
  "resource": "/insight",
  "priceMinor": 5000000,
  "asset": {
   "code": "XLM",
   "issuer": null,
   "decimals": 7,
   "network": "stellar-testnet"
  },
  "recipient": "GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK",
  "memo": "a402-661453f79600",
  "expiresAt": "2026-12-25T09:15:50.667Z",
  "merchantId": null,
  "merchantUrl": "http://127.0.0.1:4023"
 },
 "challenge": {
  "resource": "/insight
[owner] POST /api/approvals/appr-my2rt4ud-13545a35/approve -> HTTP 200 {"decision":"approved","status":"approved","orderId":"ord-my2rt4ud-be8d5712","approvalId":"appr-my2rt4ud-13545a35","agentId":"default","amountMinor":5000000,"amount":0.5,"amountXlm":0.5,"asset":{"code":"XLM","issuer":null,"decimals":7,"network":"stellar-testnet"},"recipient":"GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK","category":"api","taskId":null,"hash":"a9a5a67529a37fd912dc4bf64a

[MCP client -> tools/call] retry_delivery {"orderId":"ord-my2rt4ud-be8d5712"}
[MCP result] {
 "decision": "approved",
 "status": "delivered",
 "orderId": "ord-my2rt4ud-be8d5712",
 "approvalId": "appr-my2rt4ud-13545a35",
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
 "hash": "a9a5a67529a37fd912dc4bf64ab366f48a349e7fce9cea0e2dcf59c87fa9cb7b",
 "explorerUrl": "https://stellar.expert/explorer/testnet/tx/a9a5a67529a37fd912dc4bf64ab366f48a349e7fce9cea0e2dcf59c87fa9cb7b",
 "feeMinor": 100,
 "feeEstimatedMinor": 100,
 "feeActualMinor": 100,
 "feeAsset": "XLM",
 "feeStatus": "actual",
 "reasons": [
  "0.5 is above the 0.1 auto-approval threshold"
 ],
 "purchaseContract": null,
 "authorizationId": null,
 "authorizationVersion": null,
 "authorization": null,
 "delivery": {
  "dataset": "stellar-testnet recent transaction fees (Horizon)",
  "sample": false,
  "generatedAt": "2026-12-25T09:10:54.456Z",
  "source": {
   "name": "Stellar testnet Horizon",
   "url": "https://horizon-testnet.stellar.org/transactions?limit=20&order=desc"
  },
  "

[MCP client -> tools/call] get_order_result {"orderId":"ord-my2rt4ud-be8d5712"}
[MCP result] {
 "decision": "approved",
 "status": "delivered",
 "orderId": "ord-my2rt4ud-be8d5712",
 "approvalId": "appr-my2rt4ud-13545a35",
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
 "hash": "a9a5a67529a37fd912dc4bf64ab366f48a349e7fce9cea0e2dcf59c87fa9cb7b",
 "explorerUrl": "https://stellar.expert/explorer/testnet/tx/a9a5a67529a37fd912dc4bf64ab366f48a349e7fce9cea0e2dcf59c87fa9cb7b",
 "feeMinor": 100,
 "feeEstimatedMinor": 100,
 "feeActualMinor": 100,
 "feeAsset": "XLM",
 "feeStatus": "actual",
 "reasons": [
  "0.5 is above the 0.1 auto-approval threshold"
 ],
 "purchaseContract": null,
 "authorizationId": null,
 "authorizationVersion": null,
 "authorization": null,
 "delivery": {
  "dataset": "stellar-testnet recent transaction fees (Horizon)",
  "sample": false,
  "generatedAt": "2026-12-25T09:10:54.456Z",
  "source": {
   "name": "Stellar testnet Horizon",
   "url": "https://horizon-testnet.stellar.org/transactions?limit=20&order=desc"
  },
  "

=== Scenario C: owner lowers daily budget to 1.1 -> over-budget denied ===
[owner] POST /api/agents/default/policy -> HTTP 200 {"agentId":"default","policy":{"dailyLimitXlm":1.1,"perTxLimitXlm":1,"monthlyLimitXlm":100,"taskLimitXlm":null,"approvalThresholdXlm":0.1,"allowedRecipients":[],"allowedCategories":["api","compute","data","tools"],"requireMerchantDirectory":true,"expiresAt":null}}

[MCP client -> tools/call] buy_api {"idempotencyKey":"e2e-c-1798189854603"}
[MCP result] {
 "decision": "denied",
 "status": "denied",
 "orderId": "ord-my2rt7vs-bdfdf6a5",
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
 "purchaseContract": null,
 "authorizationId": null,
 "authorizationVersion": null,
 "authorization": null,
 "delivery": null,
 "quote": {
  "resource": "/insight",
  "priceMinor": 5000000,
  "asset": {
   "code": "XLM",
   "issuer": null,
   "decimals": 7,
   "network": "stellar-testnet"
  },
  "recipient": "GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK",
  "memo": "a402-2b94961a15ed",
  "expiresAt": "2026-12-25T09:15:54.606Z",
  "merchantId": null,
  "merchantUrl": "http://127.0.0.1:4023"
 },
 "challenge": {
  "resource": "

[MCP client -> tools/call] get_order_result {"orderId":"ord-my2rt7vs-bdfdf6a5"}
[MCP result] {
 "decision": "denied",
 "status": "denied",
 "orderId": "ord-my2rt7vs-bdfdf6a5",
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
 "purchaseContract": null,
 "authorizationId": null,
 "authorizationVersion": null,
 "authorization": null,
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
| A auto | 5000000 | ord-my2rt2nl-6e813b67 | 218319c3a183a4c2c01956711a00c39beee87cb24c18f59b6e87264a0d2a05e6 | delivered | 100 |
| B approval | 5000000 | ord-my2rt4ud-be8d5712 | a9a5a67529a37fd912dc4bf64ab366f48a349e7fce9cea0e2dcf59c87fa9cb7b | delivered | 100 |
| C denied | 5000000 | ord-my2rt7vs-bdfdf6a5 | (none) | denied | 不适用 |
Remaining today (XLM): 0.1 (1000000 stroops)
Asset: XLM on Stellar testnet. Stablecoin MCP purchase: PENDING acceptance (merchant quotes XLM).
```
