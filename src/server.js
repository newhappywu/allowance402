// Allowance402 server: owner dashboard + agent payment API + x402-style
// paid API, all in one dependency-light Node http server.
//
// Routes
//   GET  /                        dashboard (public/)
//   GET  /api/state               policy, spent today, approvals, audit log
//   POST /api/policy              owner updates policy
//   POST /api/agent/pay           agent requests a payment (policy-gated)
//   POST /api/agent/buy-api       agent buys the paid API end to end (402 flow)
//   POST /api/approvals/:id/approve | /reject
//   GET  /api/paid/insight        x402 demo: 402 until paid, then data
import { createServer as httpCreateServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createPolicy, evaluatePayment, evaluateOwnerApproval } from './policy.js';
import { chainFromEnv } from './chain.js';
import { loadEnv, ROOT } from './env.js';

const PAID_API_PRICE_XLM = 0.5;
const STATIC = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

export function createApp({ chain, policy: initialPolicy } = {}) {
  const state = {
    policy: createPolicy(initialPolicy),
    spentTodayXlm: 0,
    approvals: new Map(), // id -> { id, request, reasons, status, createdAt }
    audit: [], // newest first
    challenges: new Map(), // memo -> { priceXlm, recipient, used }
    usedTxHashes: new Set(), // replay protection for paid API
  };
  let seq = 0;
  const nextId = (prefix) => `${prefix}-${++seq}-${randomBytes(3).toString('hex')}`;

  function log(entry) {
    state.audit.unshift({ id: nextId('evt'), at: new Date().toISOString(), ...entry });
    state.audit = state.audit.slice(0, 100);
  }

  async function executePayment(request, via) {
    const { hash, explorerUrl } = await chain.pay({
      amountXlm: request.amountXlm,
      destination: request.recipient,
      memo: request.memo ?? `a402:${request.category ?? 'pay'}`.slice(0, 28),
    });
    state.spentTodayXlm = Math.round((state.spentTodayXlm + Number(request.amountXlm)) * 1e7) / 1e7;
    log({
      kind: 'payment',
      via,
      amountXlm: Number(request.amountXlm),
      recipient: request.recipient,
      category: request.category,
      purpose: request.purpose,
      hash,
      explorerUrl,
    });
    return { hash, explorerUrl };
  }

  async function handleAgentPay(body) {
    const request = {
      amountXlm: Number(body.amountXlm),
      recipient: body.recipient || chain.accounts.merchant,
      category: body.category || 'api',
      purpose: body.purpose || 'agent payment',
      memo: body.memo,
    };
    const verdict = evaluatePayment(state.policy, request, {
      spentTodayXlm: state.spentTodayXlm,
    });
    if (verdict.decision === 'denied') {
      log({ kind: 'denied', ...request, reasons: verdict.reasons });
      return { status: 403, body: { decision: 'denied', reasons: verdict.reasons } };
    }
    if (verdict.decision === 'needs_approval') {
      const approval = {
        id: nextId('appr'),
        request,
        reasons: verdict.reasons,
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
      state.approvals.set(approval.id, approval);
      log({ kind: 'approval_requested', approvalId: approval.id, ...request, reasons: verdict.reasons });
      return {
        status: 202,
        body: { decision: 'needs_approval', approvalId: approval.id, reasons: verdict.reasons },
      };
    }
    const paid = await executePayment(request, 'auto-approved');
    return { status: 200, body: { decision: 'approved', reasons: verdict.reasons, ...paid } };
  }

  async function handleApproval(id, action) {
    const approval = state.approvals.get(id);
    if (!approval || approval.status !== 'pending') {
      return { status: 404, body: { error: 'pending approval not found' } };
    }
    if (action === 'reject') {
      approval.status = 'rejected';
      log({ kind: 'approval_rejected', approvalId: id, ...approval.request });
      return { status: 200, body: { status: 'rejected' } };
    }
    const hard = evaluateOwnerApproval(state.policy, approval.request, {
      spentTodayXlm: state.spentTodayXlm,
    });
    if (!hard.ok) {
      approval.status = 'blocked';
      log({ kind: 'approval_blocked', approvalId: id, ...approval.request, reasons: hard.reasons });
      return { status: 403, body: { status: 'blocked', reasons: hard.reasons } };
    }
    const paid = await executePayment(approval.request, 'owner-approved');
    approval.status = 'approved';
    approval.hash = paid.hash;
    return { status: 200, body: { status: 'approved', ...paid } };
  }

  // x402-style paid endpoint: unpaid -> 402 + payment instructions;
  // retry with X-Payment-Tx header -> verify on chain -> data (once only).
  async function handlePaidInsight(headers) {
    const txHash = headers['x-payment-tx'];
    if (!txHash) {
      const memo = `a402-${randomBytes(4).toString('hex')}`;
      state.challenges.set(memo, {
        priceXlm: PAID_API_PRICE_XLM,
        recipient: chain.accounts.merchant,
        used: false,
      });
      return {
        status: 402,
        body: {
          error: 'payment required',
          protocol: 'x402-style (Stellar testnet)',
          priceXlm: PAID_API_PRICE_XLM,
          recipient: chain.accounts.merchant,
          memo,
          network: chain.mode,
          howToPay:
            'Send a Stellar payment of priceXlm to recipient with this exact memo, ' +
            'then retry with header X-Payment-Tx: <tx hash>',
        },
      };
    }
    if (state.usedTxHashes.has(txHash)) {
      return { status: 409, body: { error: 'payment already redeemed (replay protection)' } };
    }
    // The memo inside the tx identifies which challenge it settles; verify
    // amount + recipient against Horizon, then match the memo to a challenge.
    const probe = await chain.verifyPayment({
      hash: txHash,
      amountXlm: PAID_API_PRICE_XLM,
      destination: chain.accounts.merchant,
      memo: undefined,
    });
    if (!probe.ok) {
      return { status: 402, body: { error: 'payment not verified', reasons: probe.reasons } };
    }
    // Re-verify including memo by finding the matching open challenge.
    let matchedMemo = null;
    for (const [memo, challenge] of state.challenges) {
      if (challenge.used) continue;
      const check = await chain.verifyPayment({
        hash: txHash,
        amountXlm: challenge.priceXlm,
        destination: challenge.recipient,
        memo,
      });
      if (check.ok) {
        matchedMemo = memo;
        break;
      }
    }
    if (!matchedMemo) {
      return {
        status: 402,
        body: { error: 'payment memo does not match any open challenge' },
      };
    }
    state.challenges.get(matchedMemo).used = true;
    state.usedTxHashes.add(txHash);
    log({
      kind: 'paid_api_redeemed',
      amountXlm: PAID_API_PRICE_XLM,
      recipient: chain.accounts.merchant,
      category: 'api',
      purpose: 'paid API: market insight',
      hash: txHash,
      explorerUrl: chain.mode === 'testnet' ? `https://stellar.expert/explorer/testnet/tx/${txHash}` : null,
    });
    return {
      status: 200,
      body: {
        data: {
          insight: 'Agent wallets with hard daily caps turn runaway API spend into a bounded, auditable budget.',
          generatedAt: new Date().toISOString(),
          paidWithTx: txHash,
        },
      },
    };
  }

  // Agent buys the paid API through the real HTTP flow against this server:
  // 402 challenge -> policy check -> on-chain payment -> retry with proof.
  async function handleBuyApi(baseUrl) {
    const first = await fetch(`${baseUrl}/api/paid/insight`);
    if (first.status !== 402) {
      return { status: 502, body: { error: `expected 402 challenge, got ${first.status}` } };
    }
    const challenge = await first.json();
    const request = {
      amountXlm: challenge.priceXlm,
      recipient: challenge.recipient,
      category: 'api',
      purpose: 'paid API: market insight',
      memo: challenge.memo,
    };
    const verdict = evaluatePayment(state.policy, request, {
      spentTodayXlm: state.spentTodayXlm,
    });
    if (verdict.decision !== 'approved') {
      log({ kind: verdict.decision === 'denied' ? 'denied' : 'approval_requested', ...request, reasons: verdict.reasons });
      return {
        status: verdict.decision === 'denied' ? 403 : 202,
        body: { decision: verdict.decision, reasons: verdict.reasons, challenge },
      };
    }
    const paid = await executePayment(request, 'auto-approved (x402)');
    const retry = await fetch(`${baseUrl}/api/paid/insight`, {
      headers: { 'X-Payment-Tx': paid.hash },
    });
    const data = await retry.json();
    return {
      status: retry.status,
      body: { decision: 'approved', challenge, payment: paid, apiResponse: data },
    };
  }

  async function publicState() {
    const balances = {};
    for (const [role, key] of Object.entries(chain.accounts)) {
      balances[role] = await chain.balance(key);
    }
    return {
      mode: chain.mode,
      accounts: chain.accounts,
      balances,
      policy: state.policy,
      spentTodayXlm: state.spentTodayXlm,
      approvals: [...state.approvals.values()].reverse(),
      audit: state.audit,
      paidApiPriceXlm: PAID_API_PRICE_XLM,
    };
  }

  const server = httpCreateServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(type === 'application/json' ? JSON.stringify(body, null, 2) : body);
    };
    const readBody = () =>
      new Promise((resolve) => {
        let data = '';
        req.on('data', (chunk) => (data += chunk));
        req.on('end', () => {
          try {
            resolve(data ? JSON.parse(data) : {});
          } catch {
            resolve({});
          }
        });
      });

    try {
      if (req.method === 'GET' && (url.pathname === '/' || STATIC[extname(url.pathname)])) {
        const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        if (file.includes('..')) return send(400, { error: 'bad path' });
        const content = await readFile(join(ROOT, 'public', file));
        return send(200, content, STATIC[extname(file)] ?? 'text/html');
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        return send(200, await publicState());
      }
      if (req.method === 'POST' && url.pathname === '/api/policy') {
        const body = await readBody();
        state.policy = createPolicy({ ...state.policy, ...body });
        log({ kind: 'policy_updated', policy: state.policy });
        return send(200, { policy: state.policy });
      }
      if (req.method === 'POST' && url.pathname === '/api/agent/pay') {
        const result = await handleAgentPay(await readBody());
        return send(result.status, result.body);
      }
      if (req.method === 'POST' && url.pathname === '/api/agent/buy-api') {
        const result = await handleBuyApi(`http://${req.headers.host}`);
        return send(result.status, result.body);
      }
      const approvalMatch = url.pathname.match(/^\/api\/approvals\/([\w-]+)\/(approve|reject)$/);
      if (req.method === 'POST' && approvalMatch) {
        const result = await handleApproval(approvalMatch[1], approvalMatch[2]);
        return send(result.status, result.body);
      }
      if (req.method === 'GET' && url.pathname === '/api/paid/insight') {
        const result = await handlePaidInsight(req.headers);
        return send(result.status, result.body);
      }
      return send(404, { error: 'not found' });
    } catch (err) {
      return send(500, { error: String(err?.message ?? err) });
    }
  });

  return { server, state };
}

export async function startServer({ port = Number(process.env.PORT || 4020) } = {}) {
  const chain = await chainFromEnv(loadEnv());
  const { server } = createApp({ chain });
  await new Promise((resolve) => server.listen(port, resolve));
  console.log(`Allowance402 dashboard: http://localhost:${port}  (chain mode: ${chain.mode})`);
  if (chain.mode === 'mock') {
    console.log('No .env found — running with MOCK chain. Run: npm run setup:testnet');
  }
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer();
}
