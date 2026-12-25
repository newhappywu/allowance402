# MCP client end-to-end purchase — terminal session (v0.3.0 checklist 03)

Recorded 2026-12-25T06:44:29.554Z against Stellar testnet, independent merchant process, MCP client over stdio. Secrets redacted (none printed).

```
[merchant] Allowance402 merchant: http://localhost:4023/insight (chain mode: testnet, price: 0.5 XLM, payTo: GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK)
Allowance402 server: http://127.0.0.1:34647 (chain: testnet)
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
 "spentToday": 0,
 "reservedToday": 0,
 "remainingToday": 10,
 "monthlyLimit": 100,
 "spentThisMonth": 0,
 "reservedThisMonth": 0,
 "remainingThisMonth": 100,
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
 "memo": "a402-eb61c21af2a2",
 "expiresAt": "2026-12-25T06:49:21.920Z",
 "merchantId": null,
 "merchantUrl": "http://127.0.0.1:4023",
 "agentId": "default"
}

[MCP client -> tools/call] buy_api {"idempotencyKey":"e2e-a-1798181061936"}
[MCP result] {
 "decision": "approved",
 "status": "delivered",
 "orderId": "ord-my2mkrd8-9d0b1ed2",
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
 "hash": "d1a71b8dea966976c8051acbcb62780dc74164ef9e35b196586e550e638dd209",
 "explorerUrl": "https://stellar.expert/explorer/testnet/tx/d1a71b8dea966976c8051acbcb62780dc74164ef9e35b196586e550e638dd209",
 "reasons": [
  "within policy: under threshold, allowlisted, budget available"
 ],
 "delivery": {
  "insight": "Stellar settles in ~5 seconds for a fraction of a cent, which makes per-request agent payments practical where card rails are not.",
  "source": "allowance402 independent merchant (testnet demo data)",
  "paidWithTx": "d1a71b8dea966976c8051acbcb62780dc74164ef9e35b196586e550e638dd209"
 },
 "apiResponse": {
  "data": {
   "insight": "Stellar settles in ~5 seconds for a fraction of a cent, which makes per-request agent payments practical where card rails are not.",
   "source": "

=== Scenario B: owner lowers threshold to 0.1 -> approval -> delivery ===
[owner] POST /api/agents/default/policy -> HTTP 200 {"agentId":"default","policy":{"dailyLimitXlm":10,"perTxLimitXlm":1,"monthlyLimitXlm":100,"taskLimitXlm":null,"approvalThresholdXlm":0.1,"allowedRecipients":[],"allowedCategories":["api","compute","data","tools"],"requireMerchantDirectory":true,"expiresAt":null}}

[MCP client -> tools/call] buy_api {"idempotencyKey":"e2e-b-1798181065630"}
[MCP result] {
 "decision": "needs_approval",
 "status": "pending_approval",
 "orderId": "ord-my2mku7k-946206f0",
 "approvalId": "appr-my2mku7k-ea11b80b",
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
 "reasons": [
  "0.5 is above the 0.1 auto-approval threshold"
 ],
 "delivery": null
}
[owner] POST /api/approvals/appr-my2mku7k-ea11b80b/approve -> HTTP 200 {"decision":"approved","status":"approved","orderId":"ord-my2mku7k-946206f0","approvalId":"appr-my2mku7k-ea11b80b","agentId":"default","amountMinor":5000000,"amount":0.5,"amountXlm":0.5,"asset":{"code":"XLM","issuer":null,"decimals":7,"network":"stellar-testnet"},"recipient":"GCUGDHXNQWFBKGZNBIESMLMAH6K3ID43ZATLBDCAA7E2HZQT37R4UTFK","category":"api","taskId":null,"hash":"370a8ea1196c46cf5ffff93e45

[MCP client -> tools/call] retry_delivery {"orderId":"ord-my2mku7k-946206f0"}
[MCP result] {
 "decision": "approved",
 "status": "delivered",
 "orderId": "ord-my2mku7k-946206f0",
 "approvalId": "appr-my2mku7k-ea11b80b",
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
 "hash": "370a8ea1196c46cf5ffff93e455593f01369eb2201bfdc3638a7f2b19ab9fbe5",
 "explorerUrl": "https://stellar.expert/explorer/testnet/tx/370a8ea1196c46cf5ffff93e455593f01369eb2201bfdc3638a7f2b19ab9fbe5",
 "reasons": [
  "0.5 is above the 0.1 auto-approval threshold"
 ],
 "delivery": {
  "insight": "Stellar settles in ~5 seconds for a fraction of a cent, which makes per-request agent payments practical where card rails are not.",
  "source": "allowance402 independent merchant (testnet demo data)",
  "paidWithTx": "370a8ea1196c46cf5ffff93e455593f01369eb2201bfdc3638a7f2b19ab9fbe5"
 }
}

=== Scenario C: owner lowers daily budget to 1.1 -> over-budget denied ===
[owner] POST /api/agents/default/policy -> HTTP 200 {"agentId":"default","policy":{"dailyLimitXlm":1.1,"perTxLimitXlm":1,"monthlyLimitXlm":100,"taskLimitXlm":null,"approvalThresholdXlm":0.1,"allowedRecipients":[],"allowedCategories":["api","compute","data","tools"],"requireMerchantDirectory":true,"expiresAt":null}}

[MCP client -> tools/call] buy_api {"idempotencyKey":"e2e-c-1798181069467"}
[MCP result] {
 "decision": "denied",
 "status": "denied",
 "orderId": "ord-my2mkx64-021d37e7",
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
 "spentToday": 1,
 "reservedToday": 0,
 "remainingToday": 0.10000000000000009,
 "monthlyLimit": 100,
 "spentThisMonth": 1,
 "reservedThisMonth": 0,
 "remainingThisMonth": 99,
 "taskLimit": null,
 "approvalThreshold": 0.1,
 "perTxLimit": 1,
 "hotWalletCapXlm": 100
}

=== Reconciliation ===
| scenario | price (minor) | order | tx hash | status | fee (minor) |
|---|---|---|---|---|---|
| A auto | 5000000 | ord-my2mkrd8-9d0b1ed2 | d1a71b8dea966976c8051acbcb62780dc74164ef9e35b196586e550e638dd209 | delivered |  |
| B approval | 5000000 | ord-my2mku7k-946206f0 | 370a8ea1196c46cf5ffff93e455593f01369eb2201bfdc3638a7f2b19ab9fbe5 | delivered |  |
| C denied | 5000000 | ord-my2mkx64-021d37e7 | (none) | denied |  |
Remaining today (XLM): 0.10000000000000009
Asset: XLM on Stellar testnet. Stablecoin MCP purchase: PENDING acceptance (merchant quotes XLM).
```
