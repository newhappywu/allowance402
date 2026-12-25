// Allowance402 server: owner dashboard + agent payment API + x402-style
// paid API, all in one dependency-light Node http server.
//
// Multiple agents: each agent has its own policy, spent-today counter,
// hot-wallet cap and kill switch. On chain they share the one capped agent
// hot wallet from setup (a single secret in .env); per-agent limits are
// enforced by the policy engine + per-agent accounting, and the shared
// wallet balance still bounds total exposure. That tradeoff keeps new
// secrets out of the state file — see README "Multi-agent".
//
// State is durable: pass a dataFile (startServer defaults to
// data/state.json) and policies, counters, approvals, audit log, used
// payment hashes and open 402 challenges survive restarts.
//
// Routes
//   GET  /                              dashboard (public/)
//   GET  /api/state                     agents, policy, spent, approvals, audit
//   GET  /api/agents                    list agents
//   POST /api/agents                    create agent { name, policy?, hotWalletCapXlm? }
//   POST /api/policy                    update policy (body.agentId optional)
//   POST /api/agents/:id/policy         update one agent's policy
//   POST /api/agents/:id/freeze         kill switch { frozen: true|false }
//   POST /api/agents/:id/refill         owner tops hot wallet up to cap
//   POST /api/agent/pay                 agent payment (body.agentId optional)
//   POST /api/agent/buy-api             agent buys paid API (body.agentId optional)
//   POST /api/approvals/:id/approve | /reject
//   GET  /api/audit.csv                 audit log export (CSV download)
//   GET  /api/paid/insight              x402 demo: 402 until paid, then data
import { createServer as httpCreateServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createPolicy, evaluatePayment, evaluateOwnerApproval, toStroops, fromStroops } from './policy.js';
import { chainFromEnv } from './chain.js';
import { JsonStore } from './store.js';
import { auditToCsv } from './audit-csv.js';
import { loadEnv, ROOT } from './env.js';

const PAID_API_PRICE_XLM = 0.5;
const DEFAULT_HOT_WALLET_CAP_XLM = 100;
const AUDIT_LIMIT = 500;
const STATIC = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const todayUtc = () => new Date().toISOString().slice(0, 10);
const round7 = (n) => Math.round(n * 1e7) / 1e7;

export function createApp({ chain, policy: initialPolicy, dataFile = null } = {}) {
  const store = new JsonStore(dataFile);
  const persisted = store.load();

  const makeAgent = ({ id, name, policy, hotWalletCapXlm }) => ({
    id,
    name,
    policy: createPolicy(policy),
    spentTodayXlm: 0,
    spentDate: todayUtc(),
    frozen: false,
    hotWalletCapXlm: hotWalletCapXlm ?? DEFAULT_HOT_WALLET_CAP_XLM,
    createdAt: new Date().toISOString(),
  });

  const state = {
    agents: new Map(),
    approvals: new Map(), // id -> { id, agentId, request, reasons, status, createdAt }
    audit: [], // newest first
    challenges: new Map(), // memo -> { priceXlm, recipient, used }
    usedTxHashes: new Set(), // replay protection for paid API
    seq: 0,
  };

  if (persisted) {
    for (const saved of persisted.agents) {
      const agent = { ...makeAgent(saved), ...saved, policy: createPolicy(saved.policy) };
      state.agents.set(agent.id, agent);
    }
    for (const approval of persisted.approvals ?? []) state.approvals.set(approval.id, approval);
    state.audit = persisted.audit ?? [];
    for (const [memo, challenge] of Object.entries(persisted.challenges ?? {})) {
      state.challenges.set(memo, challenge);
    }
    state.usedTxHashes = new Set(persisted.usedTxHashes ?? []);
    state.seq = persisted.seq ?? 0;
  }
  if (state.agents.size === 0) {
    const agent = makeAgent({ id: 'default', name: 'Agent 1', policy: initialPolicy });
    state.agents.set(agent.id, agent);
  }

  const nextId = (prefix) => `${prefix}-${++state.seq}-${randomBytes(3).toString('hex')}`;

  function persist() {
    store.save({
      agents: [...state.agents.values()],
      approvals: [...state.approvals.values()],
      audit: state.audit,
      challenges: Object.fromEntries(state.challenges),
      usedTxHashes: [...state.usedTxHashes],
      seq: state.seq,
    });
  }

  function log(entry) {
    state.audit.unshift({ id: nextId('evt'), at: new Date().toISOString(), ...entry });
    state.audit = state.audit.slice(0, AUDIT_LIMIT);
    persist();
  }

  // Daily counters roll over at UTC midnight; checked lazily on every use
  // so a long-running server never needs a cron to reset the day.
  function rollDay(agent) {
    if (agent.spentDate !== todayUtc()) {
      agent.spentTodayXlm = 0;
      agent.spentDate = todayUtc();
    }
  }

  function resolveAgent(agentId) {
    if (!agentId) return [...state.agents.values()][0];
    return state.agents.get(agentId) ?? null;
  }

  const agentTag = (agent) => ({ agentId: agent.id, agentName: agent.name });

  function frozenVerdict(agent) {
    return {
      status: 403,
      body: {
        decision: 'denied',
        agentId: agent.id,
        reasons: [`agent "${agent.name}" is frozen by the owner kill switch`],
      },
    };
  }

  async function executePayment(agent, request, via) {
    const { hash, explorerUrl } = await chain.pay({
      amountXlm: request.amountXlm,
      destination: request.recipient,
      memo: request.memo ?? `a402:${request.category ?? 'pay'}`.slice(0, 28),
    });
    rollDay(agent);
    agent.spentTodayXlm = round7(agent.spentTodayXlm + Number(request.amountXlm));
    log({
      kind: 'payment',
      ...agentTag(agent),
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
    const agent = resolveAgent(body.agentId);
    if (!agent) return { status: 404, body: { error: `unknown agentId: ${body.agentId}` } };
    const request = {
      amountXlm: Number(body.amountXlm),
      recipient: body.recipient || chain.accounts.merchant,
      category: body.category || 'api',
      purpose: body.purpose || 'agent payment',
      memo: body.memo,
    };
    if (agent.frozen) {
      log({ kind: 'denied', ...agentTag(agent), ...request, reasons: frozenVerdict(agent).body.reasons });
      return frozenVerdict(agent);
    }
    rollDay(agent);
    const verdict = evaluatePayment(agent.policy, request, {
      spentTodayXlm: agent.spentTodayXlm,
    });
    if (verdict.decision === 'denied') {
      log({ kind: 'denied', ...agentTag(agent), ...request, reasons: verdict.reasons });
      return { status: 403, body: { decision: 'denied', agentId: agent.id, reasons: verdict.reasons } };
    }
    if (verdict.decision === 'needs_approval') {
      const approval = {
        id: nextId('appr'),
        agentId: agent.id,
        request,
        reasons: verdict.reasons,
        status: 'pending',
        createdAt: new Date().toISOString(),
      };
      state.approvals.set(approval.id, approval);
      log({
        kind: 'approval_requested',
        ...agentTag(agent),
        approvalId: approval.id,
        ...request,
        reasons: verdict.reasons,
      });
      return {
        status: 202,
        body: { decision: 'needs_approval', agentId: agent.id, approvalId: approval.id, reasons: verdict.reasons },
      };
    }
    const paid = await executePayment(agent, request, 'auto-approved');
    return { status: 200, body: { decision: 'approved', agentId: agent.id, reasons: verdict.reasons, ...paid } };
  }

  async function handleApproval(id, action) {
    const approval = state.approvals.get(id);
    if (!approval || approval.status !== 'pending') {
      return { status: 404, body: { error: 'pending approval not found' } };
    }
    const agent = resolveAgent(approval.agentId) ?? [...state.agents.values()][0];
    if (action === 'reject') {
      approval.status = 'rejected';
      log({ kind: 'approval_rejected', ...agentTag(agent), approvalId: id, ...approval.request });
      return { status: 200, body: { status: 'rejected' } };
    }
    // Kill switch beats the queue: a frozen agent's pending payments cannot
    // execute. The approval stays pending so unfreezing can still allow it.
    if (agent.frozen) {
      log({
        kind: 'approval_blocked',
        ...agentTag(agent),
        approvalId: id,
        ...approval.request,
        reasons: frozenVerdict(agent).body.reasons,
      });
      return { status: 403, body: { status: 'blocked', reasons: frozenVerdict(agent).body.reasons } };
    }
    rollDay(agent);
    const hard = evaluateOwnerApproval(agent.policy, approval.request, {
      spentTodayXlm: agent.spentTodayXlm,
    });
    if (!hard.ok) {
      approval.status = 'blocked';
      log({ kind: 'approval_blocked', ...agentTag(agent), approvalId: id, ...approval.request, reasons: hard.reasons });
      return { status: 403, body: { status: 'blocked', reasons: hard.reasons } };
    }
    const paid = await executePayment(agent, approval.request, 'owner-approved');
    approval.status = 'approved';
    approval.hash = paid.hash;
    persist();
    return { status: 200, body: { status: 'approved', ...paid } };
  }

  function handleCreateAgent(body) {
    const name = String(body.name ?? '').trim();
    if (!name) return { status: 400, body: { error: 'name is required' } };
    if ([...state.agents.values()].some((a) => a.name.toLowerCase() === name.toLowerCase())) {
      return { status: 409, body: { error: `agent "${name}" already exists` } };
    }
    const cap = body.hotWalletCapXlm === undefined ? DEFAULT_HOT_WALLET_CAP_XLM : Number(body.hotWalletCapXlm);
    if (!Number.isFinite(cap) || cap <= 0) {
      return { status: 400, body: { error: 'hotWalletCapXlm must be a positive number' } };
    }
    const agent = makeAgent({
      id: nextId('agent'),
      name,
      policy: body.policy,
      hotWalletCapXlm: cap,
    });
    state.agents.set(agent.id, agent);
    log({ kind: 'agent_created', ...agentTag(agent), purpose: `agent "${name}" created, cap ${cap} XLM` });
    return { status: 201, body: { agent: publicAgent(agent) } };
  }

  function handleFreeze(agent, body) {
    const frozen = body.frozen === undefined ? true : Boolean(body.frozen);
    agent.frozen = frozen;
    log({
      kind: frozen ? 'agent_frozen' : 'agent_unfrozen',
      ...agentTag(agent),
      purpose: frozen
        ? `kill switch: "${agent.name}" frozen, all payments denied`
        : `kill switch released: "${agent.name}" can pay within policy again`,
    });
    return { status: 200, body: { agentId: agent.id, frozen } };
  }

  // Owner tops the shared hot wallet up toward this agent's cap. Explicit
  // amountXlm is honoured but never beyond the cap headroom; omitted amount
  // refills exactly to the cap. Already at/above cap is a no-op (no tx).
  async function handleRefill(agent, body) {
    const balance = await chain.balance(chain.accounts.agent);
    if (balance === null) {
      return { status: 502, body: { error: 'could not read hot wallet balance from chain' } };
    }
    const headroom = fromStroops(toStroops(agent.hotWalletCapXlm) - toStroops(balance));
    let amount = body.amountXlm === undefined ? headroom : Number(body.amountXlm);
    if (!Number.isFinite(amount) || amount < 0) {
      return { status: 400, body: { error: 'amountXlm must be a non-negative number' } };
    }
    amount = round7(Math.min(amount, Math.max(0, headroom)));
    if (amount <= 0) {
      return {
        status: 200,
        body: { agentId: agent.id, refilledXlm: 0, balanceXlm: balance, capXlm: agent.hotWalletCapXlm, note: 'hot wallet already at cap' },
      };
    }
    const paid = await chain.refill({
      amountXlm: amount,
      destination: chain.accounts.agent,
      memo: `a402:refill:${agent.id}`.slice(0, 28),
    });
    log({
      kind: 'refill',
      ...agentTag(agent),
      via: 'owner refill',
      amountXlm: amount,
      recipient: chain.accounts.agent,
      category: 'allowance',
      purpose: `owner refilled "${agent.name}" hot wallet toward ${agent.hotWalletCapXlm} XLM cap`,
      hash: paid.hash,
      explorerUrl: paid.explorerUrl,
    });
    return {
      status: 200,
      body: {
        agentId: agent.id,
        refilledXlm: amount,
        capXlm: agent.hotWalletCapXlm,
        balanceBeforeXlm: balance,
        ...paid,
      },
    };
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
      persist();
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
  async function handleBuyApi(baseUrl, body) {
    const agent = resolveAgent(body?.agentId);
    if (!agent) return { status: 404, body: { error: `unknown agentId: ${body.agentId}` } };
    if (agent.frozen) {
      log({
        kind: 'denied',
        ...agentTag(agent),
        amountXlm: PAID_API_PRICE_XLM,
        category: 'api',
        purpose: 'paid API: market insight',
        reasons: frozenVerdict(agent).body.reasons,
      });
      return frozenVerdict(agent);
    }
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
    rollDay(agent);
    const verdict = evaluatePayment(agent.policy, request, {
      spentTodayXlm: agent.spentTodayXlm,
    });
    if (verdict.decision !== 'approved') {
      log({
        kind: verdict.decision === 'denied' ? 'denied' : 'approval_requested',
        ...agentTag(agent),
        ...request,
        reasons: verdict.reasons,
      });
      return {
        status: verdict.decision === 'denied' ? 403 : 202,
        body: { decision: verdict.decision, agentId: agent.id, reasons: verdict.reasons, challenge },
      };
    }
    const paid = await executePayment(agent, request, 'auto-approved (x402)');
    const retry = await fetch(`${baseUrl}/api/paid/insight`, {
      headers: { 'X-Payment-Tx': paid.hash },
    });
    const data = await retry.json();
    return {
      status: retry.status,
      body: { decision: 'approved', agentId: agent.id, challenge, payment: paid, apiResponse: data },
    };
  }

  function publicAgent(agent) {
    rollDay(agent);
    return {
      id: agent.id,
      name: agent.name,
      frozen: agent.frozen,
      policy: agent.policy,
      spentTodayXlm: agent.spentTodayXlm,
      hotWalletCapXlm: agent.hotWalletCapXlm,
      createdAt: agent.createdAt,
    };
  }

  async function publicState() {
    const balances = {};
    for (const [role, key] of Object.entries(chain.accounts)) {
      balances[role] = await chain.balance(key);
    }
    const agents = [...state.agents.values()].map(publicAgent);
    const primary = agents[0];
    return {
      mode: chain.mode,
      accounts: chain.accounts,
      balances,
      agents,
      // Back-compat top-level fields mirror the first (default) agent.
      policy: primary.policy,
      spentTodayXlm: primary.spentTodayXlm,
      approvals: [...state.approvals.values()].reverse(),
      audit: state.audit,
      paidApiPriceXlm: PAID_API_PRICE_XLM,
      persistent: Boolean(dataFile),
    };
  }

  const server = httpCreateServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body, type = 'application/json', headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, ...headers });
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
      if (req.method === 'GET' && url.pathname === '/api/agents') {
        return send(200, { agents: [...state.agents.values()].map(publicAgent) });
      }
      if (req.method === 'POST' && url.pathname === '/api/agents') {
        const result = handleCreateAgent(await readBody());
        return send(result.status, result.body);
      }
      if (req.method === 'GET' && (url.pathname === '/api/audit.csv' || url.pathname === '/api/audit/export.csv')) {
        return send(200, auditToCsv(state.audit), 'text/csv; charset=utf-8', {
          'Content-Disposition': 'attachment; filename="allowance402-audit.csv"',
        });
      }
      const agentAction = url.pathname.match(/^\/api\/agents\/([\w-]+)\/(policy|freeze|unfreeze|refill)$/);
      if (req.method === 'POST' && agentAction) {
        const agent = state.agents.get(agentAction[1]);
        if (!agent) return send(404, { error: `unknown agentId: ${agentAction[1]}` });
        const body = await readBody();
        if (agentAction[2] === 'policy') {
          agent.policy = createPolicy({ ...agent.policy, ...body });
          log({ kind: 'policy_updated', ...agentTag(agent), policy: agent.policy });
          return send(200, { agentId: agent.id, policy: agent.policy });
        }
        if (agentAction[2] === 'freeze' || agentAction[2] === 'unfreeze') {
          const result = handleFreeze(agent, {
            frozen: agentAction[2] === 'unfreeze' ? false : body.frozen,
          });
          return send(result.status, result.body);
        }
        const result = await handleRefill(agent, body);
        return send(result.status, result.body);
      }
      if (req.method === 'POST' && url.pathname === '/api/policy') {
        const body = await readBody();
        const agent = resolveAgent(body.agentId);
        if (!agent) return send(404, { error: `unknown agentId: ${body.agentId}` });
        const { agentId: _ignored, ...policyInput } = body;
        agent.policy = createPolicy({ ...agent.policy, ...policyInput });
        log({ kind: 'policy_updated', ...agentTag(agent), policy: agent.policy });
        return send(200, { agentId: agent.id, policy: agent.policy });
      }
      if (req.method === 'POST' && url.pathname === '/api/agent/pay') {
        const result = await handleAgentPay(await readBody());
        return send(result.status, result.body);
      }
      if (req.method === 'POST' && url.pathname === '/api/agent/buy-api') {
        const result = await handleBuyApi(`http://${req.headers.host}`, await readBody());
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

  // Expose the legacy single-agent view alongside the multi-agent state.
  Object.defineProperty(state, 'policy', {
    get: () => [...state.agents.values()][0].policy,
  });
  Object.defineProperty(state, 'spentTodayXlm', {
    get: () => [...state.agents.values()][0].spentTodayXlm,
  });

  return { server, state };
}

export async function startServer({ port = Number(process.env.PORT || 4020) } = {}) {
  const env = loadEnv();
  const chain = await chainFromEnv(env);
  const dataFile = env.DATA_FILE || process.env.DATA_FILE || join(ROOT, 'data', 'state.json');
  const { server } = createApp({ chain, dataFile });
  await new Promise((resolve) => server.listen(port, resolve));
  console.log(`Allowance402 dashboard: http://localhost:${port}  (chain mode: ${chain.mode})`);
  console.log(`State persisted to ${dataFile}`);
  if (chain.mode === 'mock') {
    console.log('No .env found — running with MOCK chain. Run: npm run setup:testnet');
  }
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer();
}
