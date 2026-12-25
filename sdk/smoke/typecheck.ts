/**
 * Type-level smoke test for the *installed* allowance402-sdk package.
 * Run from the directory where the tarball was installed:
 *
 *   npx tsc --noEmit --strict --target ES2022 \
 *     --module NodeNext --moduleResolution NodeNext typecheck.ts
 *
 * It only needs to typecheck (the @ts-expect-error lines prove the
 * shipped .d.ts actually constrains callers); it is not executed.
 */
import {
  Allowance402Client,
  Allowance402Error,
  type Budget,
  type Order,
  type PaymentResult,
  type Quote,
} from 'allowance402-sdk';

const client = new Allowance402Client({
  baseUrl: 'http://127.0.0.1:4020',
  agentToken: 'smoke-agent-token',
});

async function check(): Promise<void> {
  const budget: Budget = await client.getBudget();
  const remaining: number = budget.remainingToday;

  const quote: Quote = await client.getQuote({ merchantId: 'merchant-1' });
  const priceMinor: number = quote.priceMinor;

  const bought: PaymentResult = await client.buyApi({ taskId: 'smoke-task' });
  const decision: 'approved' | 'needs_approval' | 'denied' = bought.decision;

  const payment: PaymentResult = await client.requestPayment({
    amount: 0.05,
    recipient: 'GRECIPIENT',
    category: 'api',
    purpose: 'Paid data lookup',
  });

  const order: Order = await client.getOrderResult(bought.orderId);
  const waited: Order = await client.waitForOrder(bought.orderId, {
    intervalMs: 10,
    timeoutMs: 1000,
  });
  const redelivered: PaymentResult = await client.retryDelivery(order.id);

  console.log(remaining, priceMinor, decision, payment.orderId,
    waited.status, redelivered.status);

  try {
    await client.getBudget();
  } catch (err) {
    if (err instanceof Allowance402Error) {
      const status: number = err.status;
      console.log(status, err.body);
    }
  }
}

void check();

// The shipped types must reject wrong shapes:
// @ts-expect-error amount must be a number (XLM), not a string
void client.requestPayment({ amount: '0.05', category: 'api', purpose: 'x' });

// @ts-expect-error agentToken is required
void new Allowance402Client({ baseUrl: 'http://127.0.0.1:4020' });
