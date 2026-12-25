/**
 * Allowance402 SDK example: buy a small paid API resource with an agent
 * token. No token is hardcoded — provide both values via the environment:
 *
 *   ALLOWANCE402_URL=http://127.0.0.1:4020 AGENT_TOKEN=<agent-token> \
 *     node sdk/example.ts
 *
 * (Node 24 runs TypeScript directly via type stripping; with the compiled
 * SDK, import from './dist/index.js' instead of './src/index.ts'.)
 */
import { Allowance402Client } from './src/index.ts';

const baseUrl = process.env.ALLOWANCE402_URL;
const agentToken = process.env.AGENT_TOKEN;

if (!baseUrl || !agentToken) {
  console.error(
    'Set ALLOWANCE402_URL and AGENT_TOKEN environment variables first.',
  );
  process.exit(1);
}

const client = new Allowance402Client({ baseUrl, agentToken });

const budget = await client.getBudget();
console.log(
  `Agent ${budget.name} (${budget.agentId}): ` +
    `${budget.remainingToday} XLM left today, ` +
    `approval needed above ${budget.approvalThreshold} XLM.`,
);

const result = await client.buyApi({ taskId: 'sdk-example' });

if (result.decision === 'approved') {
  console.log('Purchase approved and delivered.');
  console.log('Payment hash:', result.payment?.hash ?? result.hash);
  console.log('API response:', JSON.stringify(result.apiResponse?.data, null, 2));
} else if (result.decision === 'needs_approval') {
  // Over the approval threshold: the human owner must approve in the
  // Allowance402 console. Poll until the order settles / is delivered
  // (or is rejected / expires).
  console.log(
    `Purchase needs owner approval. approvalId=${result.approvalId} ` +
      `orderId=${result.orderId}`,
  );
  console.log('Waiting for the approval decision and delivery...');
  const order = await client.waitForOrder(result.orderId, {
    intervalMs: 2000,
    timeoutMs: 5 * 60 * 1000,
  });
  console.log(`Final order status: ${order.status}`);
  if (order.hash) console.log('Payment hash:', order.hash);
  if (order.explorerUrl) console.log('Explorer:', order.explorerUrl);
  if (order.delivery !== undefined) {
    console.log('Delivery:', JSON.stringify(order.delivery, null, 2));
  }
  if (order.reasons?.length) console.log('Reasons:', order.reasons.join('; '));
} else {
  console.log('Purchase denied:', (result.reasons ?? []).join('; '));
  process.exitCode = 1;
}
