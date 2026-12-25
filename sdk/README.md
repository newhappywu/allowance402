# Allowance402 SDK + MCP tools

Minimal TypeScript SDK and MCP (Model Context Protocol) server for
Allowance402, the spending-limit / approval wallet for AI agents on Stellar
testnet.

Both use an **agent token** (`Authorization: Bearer <agentToken>`). An agent
token can only act for its own agent — check budget, get quotes, request
payments, and read its own orders. It cannot approve payments, change
policy, freeze the agent, or top up funds; those stay with the human owner.
Payments above the owner's approval threshold return `needs_approval` and
only settle after the owner approves.

## SDK

### Install / build

The SDK is a standalone package (`allowance402-sdk`, no runtime
dependencies, ESM with bundled `.d.ts` types). It is not yet published
to npm; build and pack it from this repo, then install the tarball
anywhere:

```sh
cd sdk
npm install                 # dev-only: typescript
npm run build               # emits dist/index.js + dist/index.d.ts
npm pack                    # allowance402-sdk-0.3.0.tgz (files whitelist:
                            # dist/, README.md, LICENSE only)

cd /path/to/your-app
npm install /path/to/allowance402-sdk-0.3.0.tgz
```

```ts
import { Allowance402Client } from 'allowance402-sdk';
```

Node 24 can also run the TypeScript source directly (type stripping), which
is handy for examples and tests:

```ts
import { Allowance402Client } from './sdk/src/index.ts';
```

A Python SDK with the same amounts, statuses, and error semantics lives
in [`../sdk-python/`](../sdk-python/README.md) (`pip install ./sdk-python`).

### Usage

```ts
import { Allowance402Client } from 'allowance402-sdk';

const client = new Allowance402Client({
  baseUrl: process.env.ALLOWANCE402_URL ?? 'http://127.0.0.1:4020',
  agentToken: process.env.AGENT_TOKEN!,
});

const budget = await client.getBudget();
console.log(`${budget.remainingToday} XLM left today`);

const quote = await client.getQuote(); // default merchant/resource
console.log(`Price: ${quote.amount} ${quote.asset.code}`);

// One-call purchase of the paid API resource, with a purchase contract:
// this purchase may cost at most 0.6 XLM for exactly the quoted
// asset/merchant/resource. A repriced quote above the cap is denied
// before any reservation/payment (result.contractViolation + result.quote),
// and owner approval cannot raise the cap. Omitting all contract fields
// keeps legacy behaviour (wallet policy limits only).
const result = await client.buyApi({
  taskId: 'my-task',
  maxAmountMinor: 6_000_000, // 0.6 XLM
  expectedAsset: quote.asset,
  expectedMerchant: quote.recipient,
  resource: quote.resource,
});
if (result.decision === 'approved') {
  console.log(result.apiResponse?.data);
} else if (result.decision === 'needs_approval') {
  console.log(`Waiting on owner approval ${result.approvalId}`);
  const order = await client.waitForOrder(result.orderId);
  console.log(order.status, order.delivery);
} else {
  console.log('Denied:', result.reasons);
}

// Or request an arbitrary payment within policy:
const payment = await client.requestPayment({
  amount: 0.05, // XLM
  recipient: 'G...',
  category: 'api',
  purpose: 'Paid data lookup',
  // idempotencyKey is auto-generated when omitted
});
```

Methods: `getBudget()`, `getQuote(input?)`, `requestPayment(input)`,
`buyApi(input?)`, `getOrderResult(orderId)`, `retryDelivery(orderId)`
(re-deliver a paid order without paying again),
`waitForOrder(orderId, { intervalMs, timeoutMs })`.

Business outcomes are returned, not thrown: `approved` (HTTP 200),
`needs_approval` (202) and `denied` (403 with a `decision` body). Other
HTTP/transport failures throw `Allowance402Error` with `status` and `body`.

### Example

```sh
ALLOWANCE402_URL=http://127.0.0.1:4020 AGENT_TOKEN=<agent-token> \
  node sdk/example.ts
```

## MCP server

`mcp/server.js` is a dependency-free MCP stdio server (JSON-RPC over
newline-delimited stdin/stdout) exposing exactly four agent-scoped tools:

| Tool              | Description                                             |
| ----------------- | ------------------------------------------------------- |
| `get_budget`      | Remaining daily/monthly allowance, limits, frozen flag  |
| `get_quote`       | Price quote for a merchant resource                     |
| `request_payment` | Request a payment (may return `needs_approval`/`denied`) |
| `get_order_result`| Status/result of one of the agent's orders               |

There are deliberately **no admin tools**: an MCP client holding an agent
token cannot approve its own payments or change policy.

Configuration via environment:

- `ALLOWANCE402_URL` — Allowance402 base URL (default `http://127.0.0.1:4020`)
- `AGENT_TOKEN` — required agent token; without it every tool call returns
  an `isError` result explaining the missing configuration.

Example MCP client configuration:

```json
{
  "mcpServers": {
    "allowance402": {
      "command": "node",
      "args": ["/path/to/allowance402/mcp/server.js"],
      "env": {
        "ALLOWANCE402_URL": "http://127.0.0.1:4020",
        "AGENT_TOKEN": "<agent-token>"
      }
    }
  }
}
```
