#!/usr/bin/env node
/**
 * Allowance402 MCP server (stdio, JSON-RPC, no dependencies).
 *
 * Exposes exactly six agent-scoped tools — get_budget, get_quote,
 * request_payment, buy_api, retry_delivery, get_order_result — backed by the Allowance402 agent API
 * using an agent token. There are deliberately NO admin tools: an MCP
 * client holding an agent token cannot approve its own payments, change
 * policy, freeze the agent, or top up funds. Likewise there is no tool
 * to create/modify/revoke a user-confirmed task authorization — tools
 * only reference one by authorizationId, and the server enforces its
 * confirmed terms (per-purchase + total caps, merchant/resource/asset,
 * validity window).
 *
 * Environment:
 *   ALLOWANCE402_URL  Base URL (default http://127.0.0.1:4020)
 *   AGENT_TOKEN       Required agent token. When missing, every tool call
 *                     returns an isError result explaining the problem.
 */
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

const BASE_URL = (process.env.ALLOWANCE402_URL || 'http://127.0.0.1:4020').replace(/\/+$/, '');
const AGENT_TOKEN = process.env.AGENT_TOKEN || '';

const TOOLS = [
  {
    name: 'get_budget',
    description:
      'Get this agent\'s remaining Allowance402 budget: daily/monthly limits, ' +
      'spent/reserved/remaining amounts (XLM), approval threshold, per-transaction ' +
      'limit, and whether the agent is frozen. Check this before spending.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'get_quote',
    description:
      'Get a price quote for a merchant resource before paying. Defaults to the ' +
      'server-configured merchant/resource when merchantId/resource are omitted.',
    inputSchema: {
      type: 'object',
      properties: {
        merchantId: { type: 'string', description: 'Merchant identifier (optional).' },
        resource: { type: 'string', description: 'Resource identifier/path (optional).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'request_payment',
    description:
      'Request a payment from this agent\'s Allowance402 wallet. Small payments ' +
      'within policy are approved and settled immediately; payments above the ' +
      'owner\'s approval threshold return decision "needs_approval" and only ' +
      'settle after the human owner approves (poll get_order_result). Payments ' +
      'that violate policy return decision "denied" with reasons. Managed ' +
      'purchase: pass authorizationId to buy under a user-confirmed task ' +
      'authorization; the server enforces its per-purchase/total caps, ' +
      'merchant, resource, asset and validity window; owner approval ' +
      'cannot raise the confirmed cap. This ' +
      'tool cannot approve payments, change limits, or create/modify an ' +
      'authorization.',
    inputSchema: {
      type: 'object',
      properties: {
        amount: {
          type: 'number',
          description: 'Amount in XLM (major unit). Provide either amount or amountMinor.',
        },
        amountMinor: {
          type: 'integer',
          description: 'Amount in minor units (stroops for XLM).',
        },
        asset: {
          type: 'string',
          description: 'Asset code, e.g. "XLM" (optional, defaults server-side).',
        },
        recipient: {
          type: 'string',
          description: 'Recipient Stellar account (G...). Optional for merchant payments.',
        },
        merchantId: { type: 'string', description: 'Merchant identifier (optional).' },
        category: {
          type: 'string',
          description: 'Spending category, e.g. "api", "data", "compute".',
        },
        purpose: {
          type: 'string',
          description: 'Human-readable purpose of this payment, shown to the owner.',
        },
        taskId: { type: 'string', description: 'Caller task identifier (optional; must match the authorization task when authorizationId is given, otherwise defaults to it).' },
        authorizationId: {
          type: 'string',
          description: 'User-confirmed task authorization to buy under (optional). Reference only: this tool cannot create, raise, extend or revoke an authorization.',
        },
        resource: {
          type: 'string',
          description: 'Resource identifier (optional; must match the authorization resource when one is bound).',
        },
        idempotencyKey: {
          type: 'string',
          description: 'Idempotency key; auto-generated when omitted. Reuse the same key when retrying the same payment.',
        },
      },
      required: ['category', 'purpose'],
      additionalProperties: false,
    },
  },

  {
    name: 'buy_api',
    description:
      'Buy a paid API resource end-to-end: fetch the merchant quote (HTTP 402), ' +
      'pay from this agent\'s allowance if policy allows, and return the delivered ' +
      'data. Above the approval threshold it returns decision "needs_approval" ' +
      'with orderId and approvalId; after the owner approves, poll ' +
      'get_order_result or call retry_delivery. If payment settles but ' +
      'delivery is interrupted it returns status "paid_pending_delivery" ' +
      'with the tx hash — call retry_delivery, never pay again. ' +
      'Reuse the same idempotencyKey ' +
      'when retrying the same purchase so it never double-pays. ' +
      'Purchase contract: pass maxAmountMinor (this purchase\'s authorized ' +
      'maximum, e.g. 6000000 = 0.6 XLM) plus expectedAsset/expectedMerchant/' +
      'resource from get_quote; if the fresh quote exceeds the maximum or ' +
      'the asset/merchant/resource changed, the purchase is denied before ' +
      'any reservation or payment, with the new quote and the amount above ' +
      'the authorized maximum in the result. Owner approval cannot raise ' +
      'maxAmountMinor. Managed purchase: pass authorizationId to buy under ' +
      'a user-confirmed task authorization (per-purchase + total caps, ' +
      'merchant/resource/asset and validity window enforced server-side; ' +
      'maxAmountMinor can only tighten the confirmed cap, and owner ' +
      'approval cannot raise it — only user reconfirmation can). This tool ' +
      'cannot create/modify/revoke an authorization. Omitting ' +
      'authorizationId and all contract fields keeps legacy behaviour ' +
      '(wallet policy limits only).',
    inputSchema: {
      type: 'object',
      properties: {
        merchantId: { type: 'string', description: 'Merchant identifier (optional).' },
        taskId: { type: 'string', description: 'Caller task identifier (optional; must match the authorization task when authorizationId is given, otherwise defaults to it).' },
        authorizationId: {
          type: 'string',
          description: 'User-confirmed task authorization to buy under (optional). Reference only: this tool cannot create, raise, extend or revoke an authorization.',
        },
        maxAmountMinor: {
          type: 'integer',
          description: 'Authorized maximum price for THIS purchase in minor units (stroops; 6000000 = 0.6 XLM). Quote above this is denied, not queued for approval.',
        },
        maxAmount: {
          type: 'number',
          description: 'Authorized maximum price in major units (e.g. 0.6). Prefer maxAmountMinor for exactness.',
        },
        expectedAsset: {
          type: 'object',
          description: 'Asset this purchase authorizes: {network, code, issuer} from get_quote. Same code with a different issuer is denied. Defaults to native XLM on stellar-testnet when only maxAmountMinor is given.',
          properties: {
            network: { type: 'string' },
            code: { type: 'string' },
            issuer: { type: ['string', 'null'] },
          },
          additionalProperties: true,
        },
        expectedMerchant: {
          type: 'string',
          description: 'Authorized merchant recipient address (payTo from get_quote). A different recipient is denied.',
        },
        resource: {
          type: 'string',
          description: 'Authorized resource identifier from get_quote. A different resource is denied.',
        },
        idempotencyKey: {
          type: 'string',
          description: 'Idempotency key; auto-generated when omitted. Reuse the same key when retrying the same purchase.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'retry_delivery',
    description:
      'Retry delivery of an already-paid paid-API order (e.g. after owner ' +
      'approval or a merchant outage). This never pays again; it only ' +
      're-requests the data with the existing payment proof.',
    inputSchema: {
      type: 'object',
      properties: {
        orderId: { type: 'string', description: 'Order id returned by buy_api.' },
      },
      required: ['orderId'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_order_result',
    description:
      'Get the current status and result of one of this agent\'s orders, e.g. to ' +
      'check whether a payment needing owner approval has settled/been delivered, ' +
      'or was rejected/denied/expired.',
    inputSchema: {
      type: 'object',
      properties: {
        orderId: { type: 'string', description: 'Order id returned by request_payment.' },
      },
      required: ['orderId'],
      additionalProperties: false,
    },
  },
];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function textResult(value, isError = false) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

async function apiRequest(method, path, body) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${AGENT_TOKEN}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  // 202 (needs approval), 403 with a business decision (denied) and 502
  // paid-but-delivery-failed are normal payment outcomes, returned to the
  // caller as regular results — the agent needs the orderId/hash from a
  // paid_pending_delivery result to call retry_delivery (guide 05).
  const isBusinessResult =
    parsed !== null && typeof parsed === 'object' && ('decision' in parsed || 'orderId' in parsed);
  if (res.ok || ([403, 410].includes(res.status) && isBusinessResult)
      || (res.status === 502 && isBusinessResult && parsed.status === 'paid_pending_delivery')) {
    return parsed;
  }
  const detail =
    parsed !== null && typeof parsed === 'object' ? JSON.stringify(parsed) : String(parsed ?? '');
  throw new Error(`Allowance402 ${method} ${path} failed with HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
}

async function callTool(name, args) {
  if (!AGENT_TOKEN) {
    return textResult(
      'AGENT_TOKEN is not configured for the Allowance402 MCP server. ' +
        'Set the AGENT_TOKEN environment variable to this agent\'s token ' +
        '(and optionally ALLOWANCE402_URL) in the MCP client configuration.',
      true,
    );
  }
  const input = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'get_budget': {
      return textResult(await apiRequest('GET', '/api/agent/budget'));
    }
    case 'get_quote': {
      const data = await apiRequest('POST', '/api/agent/quote', {
        ...(input.merchantId !== undefined ? { merchantId: input.merchantId } : {}),
        ...(input.resource !== undefined ? { resource: input.resource } : {}),
      });
      return textResult(data?.quote ?? data);
    }
    case 'request_payment': {
      const body = { ...input, idempotencyKey: input.idempotencyKey || randomUUID() };
      return textResult(await apiRequest('POST', '/api/agent/pay', body));
    }
    case 'buy_api': {
      const body = { ...input, idempotencyKey: input.idempotencyKey || randomUUID() };
      return textResult(await apiRequest('POST', '/api/agent/buy-api', body));
    }
    case 'retry_delivery': {
      if (!input.orderId) {
        return textResult('retry_delivery requires an orderId argument.', true);
      }
      return textResult(
        await apiRequest('POST', `/api/orders/${encodeURIComponent(input.orderId)}/deliver`, {}),
      );
    }
    case 'get_order_result': {
      if (!input.orderId) {
        return textResult('get_order_result requires an orderId argument.', true);
      }
      const data = await apiRequest('GET', `/api/orders/${encodeURIComponent(input.orderId)}`);
      return textResult(data?.order ?? data);
    }
    default:
      return textResult(`Unknown tool: ${name}`, true);
  }
}

async function handle(message) {
  const { id, method, params } = message;
  const isNotification = id === undefined || id === null;

  try {
    switch (method) {
      case 'initialize': {
        if (isNotification) return;
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'allowance402', version: '0.3.0' },
          },
        });
        return;
      }
      case 'notifications/initialized':
      case 'notifications/cancelled': {
        return; // notifications get no response
      }
      case 'ping': {
        if (!isNotification) send({ jsonrpc: '2.0', id, result: {} });
        return;
      }
      case 'tools/list': {
        if (!isNotification) send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        return;
      }
      case 'tools/call': {
        if (isNotification) return;
        let result;
        try {
          result = await callTool(params?.name, params?.arguments);
        } catch (err) {
          result = textResult(err instanceof Error ? err.message : String(err), true);
        }
        send({ jsonrpc: '2.0', id, result });
        return;
      }
      default: {
        if (!isNotification) {
          send({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          });
        }
      }
    }
  } catch (err) {
    if (!isNotification) {
      send({
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  // Handle sequentially per line; tool calls are short-lived HTTP requests.
  void handle(message);
});
