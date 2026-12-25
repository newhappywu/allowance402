/**
 * Allowance402 minimal TypeScript SDK.
 *
 * Talks to the agent-scoped Allowance402 API using an agent token
 * (`Authorization: Bearer <agentToken>`). An agent token can only act for
 * its own agent: it cannot approve payments, change policy, freeze the
 * agent, or top up funds — those stay with the human owner.
 *
 * Uses only erasable TypeScript syntax, so Node >= 22.6 type stripping
 * (and Node 24 by default) can run this file directly without a build.
 */

export interface Asset {
  code: string;
  issuer?: string | null;
  decimals?: number;
  network?: string;
}

export interface BudgetBalance {
  asset: string | Asset;
  amount?: number;
  balance?: number;
  [key: string]: unknown;
}

export interface Budget {
  agentId: string;
  name: string;
  frozen: boolean;
  walletMode: string;
  asset: 'XLM' | string;
  /** Amounts below are numbers denominated in XLM. */
  dailyLimit: number;
  spentToday: number;
  reservedToday: number;
  remainingToday: number;
  monthlyLimit: number;
  spentThisMonth: number;
  remainingThisMonth: number;
  approvalThreshold: number;
  perTxLimit: number;
  balances?: BudgetBalance[];
  [key: string]: unknown;
}

export interface Quote {
  merchantId: string;
  resource: string;
  /** Price in minor units (stroops for XLM). */
  priceMinor: number;
  /** Human-readable amount in the asset's major unit. */
  amount: number;
  asset: Asset;
  recipient: string;
  memo?: string;
  expiresAt: string;
  [key: string]: unknown;
}

export interface QuoteInput {
  merchantId?: string;
  resource?: string;
}

export interface PaymentInput {
  /** Amount in XLM (major unit). Provide either `amount` or `amountMinor`. */
  amount?: number;
  /** Amount in minor units (stroops for XLM). */
  amountMinor?: number;
  asset?: string | Asset;
  recipient?: string;
  merchantId?: string;
  category: string;
  purpose: string;
  taskId?: string;
  /** Auto-generated with crypto.randomUUID() when omitted. */
  idempotencyKey?: string;
}

export interface PurchaseContract {
  /** Authorized maximum price for this purchase, minor units. */
  maxAmountMinor: number | null;
  expectedAsset: Asset | null;
  merchantId: string | null;
  merchantAddress: string | null;
  resource: string | null;
}

export interface ContractViolation {
  code:
    | 'quote_above_max_amount'
    | 'asset_mismatch'
    | 'asset_network_mismatch'
    | 'merchant_mismatch'
    | 'resource_mismatch'
    | 'quote_expired';
  reason: string;
  maxAmountMinor?: number;
  quotePriceMinor?: number;
  /** How far above the authorized maximum the quote is, minor units. */
  overByMinor?: number;
  overBy?: string;
  [key: string]: unknown;
}

export interface BuyApiInput {
  merchantId?: string;
  taskId?: string;
  /**
   * Purchase contract: authorized maximum price for THIS purchase in
   * minor units (6000000 = 0.6 XLM). If the fresh merchant quote exceeds
   * it — or expectedAsset/expectedMerchant/resource no longer match —
   * the purchase is denied before any reservation or payment (never
   * queued for owner approval; approval cannot raise this cap), and the
   * result carries the new `quote` plus `contractViolation`. Omitting
   * all contract fields keeps legacy behaviour (wallet policy only).
   */
  maxAmountMinor?: number;
  /** Major-unit convenience for maxAmountMinor (e.g. 0.6). */
  maxAmount?: number;
  /** Asset authorized, from getQuote(); defaults to XLM/testnet with a cap. */
  expectedAsset?: Asset | string;
  /** Authorized merchant recipient address (quote.recipient). */
  expectedMerchant?: string;
  /** Authorized resource identifier (quote.resource). */
  resource?: string;
  /** Auto-generated with crypto.randomUUID() when omitted. */
  idempotencyKey?: string;
}

export type PaymentDecision = 'approved' | 'needs_approval' | 'denied';

export interface PaymentResult {
  decision: PaymentDecision;
  orderId: string;
  status?: OrderStatus;
  delivery?: unknown;
  hash?: string;
  explorerUrl?: string;
  approvalId?: string;
  reasons?: string[];
  /** Contract bound to the order (null for legacy purchases). */
  purchaseContract?: PurchaseContract | null;
  /** Fresh merchant quote evaluated for this purchase. */
  quote?: Quote;
  contractViolation?: ContractViolation;
  payment?: { hash?: string; [key: string]: unknown };
  apiResponse?: { data?: unknown; [key: string]: unknown };
  [key: string]: unknown;
}

export type OrderStatus =
  | 'pending_approval'
  | 'approved'
  | 'settled'
  | 'rejected'
  | 'denied'
  | 'expired'
  | 'unknown'
  | 'paid_pending_delivery'
  | 'delivered'
  | 'failed';

export interface Order {
  id: string;
  status: OrderStatus;
  decision?: PaymentDecision;
  amountMinor: number;
  asset: string | Asset;
  recipient?: string;
  category?: string;
  purpose?: string;
  taskId?: string;
  hash?: string;
  explorerUrl?: string;
  approvalId?: string;
  delivery?: unknown;
  reasons?: string[];
  purchaseContract?: PurchaseContract | null;
  createdAt: string;
  updatedAt: string;
  [key: string]: unknown;
}

export interface Allowance402ClientOptions {
  baseUrl: string;
  agentToken: string;
  /** Injectable for tests / non-standard runtimes. Defaults to global fetch. */
  fetch?: typeof fetch;
}

export interface WaitForOrderOptions {
  intervalMs?: number;
  timeoutMs?: number;
}

/** Thrown for transport/HTTP errors that are not business results. */
export class Allowance402Error extends Error {
  status: number;
  body: unknown;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'Allowance402Error';
    this.status = status;
    this.body = body;
  }
}

const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  'settled',
  'delivered',
  'rejected',
  'denied',
  'expired',
  'failed',
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class Allowance402Client {
  private baseUrl: string;
  private agentToken: string;
  private fetchFn: typeof fetch;

  constructor(options: Allowance402ClientOptions) {
    if (!options || !options.baseUrl) {
      throw new Error('Allowance402Client: baseUrl is required');
    }
    if (!options.agentToken) {
      throw new Error('Allowance402Client: agentToken is required');
    }
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.agentToken = options.agentToken;
    const fetchFn = options.fetch ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new Error('Allowance402Client: no fetch implementation available');
    }
    this.fetchFn = fetchFn;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.agentToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    // 202 (needs approval) and 403 with a business `decision` (denied) are
    // normal payment outcomes, not errors — return them to the caller.
    const isBusinessResult =
      parsed !== null &&
      typeof parsed === 'object' &&
      'decision' in (parsed as Record<string, unknown>);
    if (res.ok || (res.status === 403 && isBusinessResult)) {
      return parsed as T;
    }

    const detail =
      parsed !== null && typeof parsed === 'object'
        ? JSON.stringify(parsed)
        : String(parsed ?? '');
    throw new Allowance402Error(
      `Allowance402 ${method} ${path} failed with HTTP ${res.status}${detail ? `: ${detail}` : ''}`,
      res.status,
      parsed,
    );
  }

  /** Current budget / remaining allowance for this agent. */
  async getBudget(): Promise<Budget> {
    return this.request<Budget>('GET', '/api/agent/budget');
  }

  /** Price quote for a merchant resource (defaults to the server's merchant). */
  async getQuote(input: QuoteInput = {}): Promise<Quote> {
    const data = await this.request<{ quote: Quote }>(
      'POST',
      '/api/agent/quote',
      input,
    );
    return data.quote;
  }

  /**
   * Request a payment. Returns the business decision:
   * approved (200), needs_approval (202) or denied (403).
   */
  async requestPayment(input: PaymentInput): Promise<PaymentResult> {
    const body: PaymentInput = {
      ...input,
      idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
    };
    return this.request<PaymentResult>('POST', '/api/agent/pay', body);
  }

  /**
   * Buy the (paid) API resource in one call: quote + pay + delivery.
   * Approved results include `apiResponse.data`; over-threshold purchases
   * return needs_approval and deliver later once the owner approves.
   * Pass `maxAmountMinor` (+ expectedAsset/expectedMerchant/resource from
   * getQuote) as a purchase contract: a quote above the authorized
   * maximum is denied outright with the new quote in the result.
   */
  async buyApi(input: BuyApiInput = {}): Promise<PaymentResult> {
    const body: BuyApiInput = {
      ...input,
      idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
    };
    return this.request<PaymentResult>('POST', '/api/agent/buy-api', body);
  }

  /** Fetch one order belonging to this agent. */
  async getOrderResult(orderId: string): Promise<Order> {
    const data = await this.request<{ order: Order }>(
      'GET',
      `/api/orders/${encodeURIComponent(orderId)}`,
    );
    return data.order;
  }

  /**
   * Retry delivery for a paid order (`paid_pending_delivery`) without
   * paying again: the server replays the original payment credential to
   * the merchant. Resolves with the delivered order result; if delivery
   * still fails (HTTP 502) or the order is not awaiting delivery
   * (HTTP 409), an Allowance402Error is thrown with the order result as
   * `body`, and retrying later remains safe.
   */
  async retryDelivery(orderId: string): Promise<PaymentResult> {
    return this.request<PaymentResult>(
      'POST',
      `/api/orders/${encodeURIComponent(orderId)}/deliver`,
      {},
    );
  }

  /**
   * Poll an order until it reaches a terminal status
   * (settled/delivered/rejected/denied/expired/failed) or the timeout
   * elapses, in which case an Allowance402Error (status 0) is thrown with
   * the last seen order as `body`.
   */
  async waitForOrder(
    orderId: string,
    options: WaitForOrderOptions = {},
  ): Promise<Order> {
    const intervalMs = options.intervalMs ?? 1000;
    const timeoutMs = options.timeoutMs ?? 60000;
    const deadline = Date.now() + timeoutMs;
    let last: Order | undefined;

    for (;;) {
      last = await this.getOrderResult(orderId);
      if (TERMINAL_STATUSES.has(last.status)) {
        return last;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Allowance402Error(
          `Timed out after ${timeoutMs}ms waiting for order ${orderId} (last status: ${last.status})`,
          0,
          last,
        );
      }
      await sleep(Math.min(intervalMs, remaining));
    }
  }
}

export default Allowance402Client;
