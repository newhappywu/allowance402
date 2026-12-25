// Allowance402 server: owner dashboard + agent payment API + x402 paid API.
//
// Security/ledger model (optimization checklist P0):
//   01 Auth: admin bearer token for owner operations; per-agent bearer
//      tokens that can only spend/read as that agent. No credential -> 401,
//      agent token on an admin route -> 403. Server binds 127.0.0.1 by
//      default. Admin actions are audit-logged with actor + timestamp.
//   02 Ledger: SQLite (src/ledger.js) with JSON migration + backup;
//      corrupt state -> read-only mode, payments pause with 503 until an
//      admin restores a backup and reconciles.
//   03 Reservations + idempotency: every payment is an order row with a
//      unique idempotency key; budget is reserved in the same transaction
//      that checks settled+reserved against hard caps, so concurrent
//      requests cannot overspend and retries never double-pay.
//   04 Unknown chain outcomes: orders persist before submission; timeouts
//      park the order as 'unknown' with its reservation held until
//      reconciliation against the chain settles or fails it exactly once.
//   05 Paid-API approvals continue to delivery after owner approval, and
//      paid-but-undelivered orders can re-deliver without re-paying.
//   06 Per-agent wallets: each agent signs from its own capped testnet
//      account; shared-wallet fallback is labelled and reservation-bound.
import { createServer as httpCreateServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join, extname } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  createPolicy, evaluatePayment, evaluateOwnerApproval, fromStroops,
} from './policy.js';
import { chainFromEnv } from './chain.js';
import { costReport as costReportRows, ledgerCsv as ledgerCsvRows } from './reports.js';
import { createPresenters } from './presenters.js';
import { evaluateAnomalies } from './anomaly.js';
import { taskReport } from './reports.js';
import { Ledger, newId } from './ledger.js';
import { auditToCsv } from './audit-csv.js';
import { loadEnv, ROOT, ENV_PATH } from './env.js';
import { createAuthenticator, generateToken, agentTokensFromEnv } from './auth.js';
import {
  XLM_ASSET, amountToMinor, assetKey, minorToAmountString, normalizeAsset, usdAsset,
} from './assets.js';
import {
  createQuote, quoteTo402Body, parsePaymentCredential, encodePaymentCredential,
  verifySettlement,
} from './x402.js';
import {
  normalizePurchaseContract, evaluatePurchaseContract, samePurchaseContract,
} from './purchase-contract.js';

const PAID_API_PRICE_MINOR = 5_000_000; // 0.5 XLM
const DEFAULT_HOT_WALLET_CAP_MINOR = 100 * 1e7;
const STATIC = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const TERMINAL = ['settled', 'delivered', 'rejected', 'denied', 'expired', 'failed', 'cancelled'];

/** Append/update keys in the local .env (mode 600). Secrets never logged. */
function updateEnvFile(envPath, updates) {
  if (!envPath) return;
  let lines = existsSync(envPath) ? readFileSync(envPath, 'utf8').split('\n') : [];
  for (const [key, value] of Object.entries(updates)) {
    const line = `${key}=${value}`;
    const idx = lines.findIndex((l) => l.startsWith(`${key}=`));
    if (idx >= 0) lines[idx] = line;
    else lines.push(line);
  }
  writeFileSync(envPath, lines.join('\n').replace(/\n+$/, '\n'), { mode: 0o600 });
  chmodSync(envPath, 0o600);
}

export function createApp({
  chain,
  policy: initialPolicy,
  dataFile = null,
  auth = null,
  now = () => new Date(),
  merchantUrl = null,
  envPath = null,
  fetchImpl = fetch,
} = {}) {
  const ledger = new Ledger(dataFile);
  const nowDate = () => new Date(now());
  const nowIso = () => nowDate().toISOString();
  const today = () => nowIso().slice(0, 10);
  const thisMonth = () => nowIso().slice(0, 7);

  // Credentials: explicit config, or ephemeral tokens for in-process use
  // (demo/tests). startServer always passes tokens from .env.
  const authTokens = {
    adminToken: auth?.adminToken ?? generateToken('admin'),
    agentTokens: { ...(auth?.agentTokens ?? {}) },
  };
  if (!authTokens.agentTokens.default) authTokens.agentTokens.default = generateToken('agent');
  const authenticator = createAuthenticator(authTokens);

  // Seed default agent + trusted merchant directory (demo merchant).
  if (ledger.listAgents().length === 0 && !ledger.readOnly) {
    ledger.insertAgent({
      id: 'default',
      name: 'Agent 1',
      policy: createPolicy(initialPolicy),
      frozen: false,
      hotCapMinor: DEFAULT_HOT_WALLET_CAP_MINOR,
      walletMode: chain.walletModeFor?.('default') ?? 'independent',
      publicKey: chain.agentAccount?.('default') ?? chain.accounts.agent,
      createdAt: nowIso(),
    });
  }
  for (const agent of ledger.listAgents()) {
    if (chain.mode === 'mock') {
      chain.registerAgentWallet(agent.id, null, agent.publicKey ?? undefined);
    }
    if (!authTokens.agentTokens[agent.id]) {
      // Agent created in a previous run without a persisted token: mint one
      // and persist it to .env so the owner can hand it to the agent.
      authTokens.agentTokens[agent.id] = generateToken('agent');
      authenticator.registerAgentToken(agent.id, authTokens.agentTokens[agent.id]);
      persistAgentToken(agent.id, authTokens.agentTokens[agent.id]);
    }
  }
  if (!ledger.readOnly && ledger.listMerchants().length === 0) {
    for (const category of ['api', 'data', 'compute', 'tools']) {
      ledger.insertMerchant({
        name: category === 'api' ? 'Allowance402 paid API (demo merchant)' : `Demo merchant (${category})`,
        address: chain.accounts.merchant,
        category,
        service: category === 'api' ? 'paid-insight' : '',
        asset: XLM_ASSET,
      });
    }
  }

  function persistAgentToken(agentId, token) {
    if (!envPath) return;
    const env = loadEnv(envPath);
    let map = {};
    try { map = JSON.parse(env.AGENT_TOKENS_JSON ?? '{}'); } catch { map = {}; }
    map[agentId] = token;
    updateEnvFile(envPath, { AGENT_TOKENS_JSON: JSON.stringify(map) });
  }
  function persistAgentSecret(agentId, secret) {
    if (!envPath || !secret) return;
    const env = loadEnv(envPath);
    let map = {};
    try { map = JSON.parse(env.AGENT_SECRETS_JSON ?? '{}'); } catch { map = {}; }
    map[agentId] = secret;
    updateEnvFile(envPath, { AGENT_SECRETS_JSON: JSON.stringify(map) });
  }

  function log(entry) {
    if (ledger.readOnly) return null;
    return ledger.audit({ at: nowIso(), ...entry });
  }
  const agentTag = (agent) => ({ agentId: agent.id, agentName: agent.name });

  // Budget periods are UTC calendar day/month. Settled spend counts by
  // settled_at; active reservations count by their attribution time
  // (order creation, migrated to approval time for cross-period
  // approvals — guide 03). Task budgets span the task lifetime.
  // Minor-unit totals ride along so display math subtracts in stroops,
  // never floats (guide 02).
  function totalsFor(agentId, asset, taskId = null, excludeOrderId = null) {
    const day = ledger.totals(agentId, asset, { day: today(), excludeOrderId });
    const month = ledger.totals(agentId, asset, { month: thisMonth(), excludeOrderId });
    const task = taskId ? ledger.totals(agentId, asset, { taskId, excludeOrderId }) : { settledMinor: 0, reservedMinor: 0 };
    return {
      spentTodayXlm: fromStroops(day.settledMinor),
      reservedTodayXlm: fromStroops(day.reservedMinor),
      spentMonthXlm: fromStroops(month.settledMinor),
      reservedMonthXlm: fromStroops(month.reservedMinor),
      spentTaskXlm: fromStroops(task.settledMinor),
      reservedTaskXlm: fromStroops(task.reservedMinor),
      spentTodayMinor: day.settledMinor,
      reservedTodayMinor: day.reservedMinor,
      spentMonthMinor: month.settledMinor,
      reservedMonthMinor: month.reservedMinor,
      spentTaskMinor: task.settledMinor,
      reservedTaskMinor: task.reservedMinor,
    };
  }

  const { orderResult, publicAgent, publicApproval, budgetFor } =
    createPresenters({ totalsFor, chain });

  /** Trusted merchant directory verdict (07). */
  function merchantMatch({ recipient, category, asset, merchantId }) {
    const merchants = ledger.listMerchants();
    if (merchantId) {
      const merchant = merchants.find((m) => m.id === merchantId);
      if (!merchant) return { ok: false, reasons: [`merchant ${merchantId} is not in the trusted directory`], merchant: null };
      const reasons = [];
      if (merchant.address !== recipient) {
        reasons.push(
          `recipient ${recipient} does not match trusted merchant "${merchant.name}" address ${merchant.address} (address may have changed)`,
        );
      }
      if (category && merchant.category !== category) {
        reasons.push(`category "${category}" does not match trusted merchant "${merchant.name}" category "${merchant.category}"`);
      }
      if (assetKey(merchant.asset) !== assetKey(asset)) {
        reasons.push(`asset ${assetKey(asset)} does not match trusted merchant asset ${assetKey(merchant.asset)}`);
      }
      return { ok: reasons.length === 0, reasons, merchant };
    }
    const byAddress = merchants.filter((m) => m.address === recipient);
    if (byAddress.length === 0) {
      return {
        ok: false,
        reasons: ['recipient is not in the trusted merchant directory'],
        merchant: null,
      };
    }
    const match = byAddress.find(
      (m) => m.category === category && assetKey(m.asset) === assetKey(asset),
    );
    if (!match) {
      const cats = [...new Set(byAddress.map((m) => m.category))].join(', ');
      return {
        ok: false,
        reasons: [
          category
            ? `category "${category}" does not match trusted merchant categories for this recipient (${cats})`
            : `category is missing; trusted merchant for this recipient serves: ${cats}`,
        ],
        merchant: byAddress[0],
      };
    }
    return { ok: true, reasons: [], merchant: match };
  }

  async function walletBalanceMinor(agent, asset) {
    const pub = agent.walletMode === 'independent'
      ? (agent.publicKey ?? chain.agentAccount(agent.id))
      : chain.accounts.agent;
    const balance = await chain.balance(pub, asset);
    return balance === null ? null : Math.round(balance * 1e7);
  }

  /**
   * Create an order with reservation + idempotency, then execute when
   * auto-approved. Returns {status, body}.
   */
  async function createOrder(agent, input, actor) {
    ledger.assertWritable();
    const asset = normalizeAsset(input.asset);
    if (!asset) return { status: 400, body: { error: 'invalid asset identity (non-native assets need code + issuer, testnet)' } };
    const amountMinor = Number.isSafeInteger(input.amountMinor)
      ? input.amountMinor
      : amountToMinor(input.amount ?? input.amountXlm, asset.decimals);
    if (amountMinor === null || amountMinor <= 0) {
      return {
        status: 400,
        body: { error: 'amount must be a positive decimal within asset precision (7 decimals); over-precision amounts are rejected' },
      };
    }
    const recipient = input.recipient || chain.accounts.merchant;
    const category = input.category ?? null;
    const idempotencyKey = input.idempotencyKey || newId('idem');
    // Purchase contract (guide 04): per-purchase conditions (max price,
    // expected asset/merchant/resource) evaluated against the fresh quote
    // before any reservation. No contract fields = legacy behaviour.
    const { contract: purchaseContract, error: contractError } =
      normalizePurchaseContract(input);
    if (contractError) return { status: 400, body: { error: contractError } };
    const contractQuote = input.quote ?? {
      priceMinor: amountMinor, asset, recipient,
      resource: input.resource ?? null, expiresAt: null,
      merchantId: input.merchantId ?? null,
    };
    const contractVerdict = evaluatePurchaseContract(
      purchaseContract, contractQuote, { now: nowDate() },
    );

    const existing = ledger.getOrderByIdempotencyKey(idempotencyKey);
    if (existing) {
      if (
        existing.agentId !== agent.id ||
        existing.amountMinor !== amountMinor ||
        existing.recipient !== recipient ||
        assetKey(existing.asset) !== assetKey(asset) ||
        !samePurchaseContract(existing.purchaseContract, purchaseContract)
      ) {
        return { status: 409, body: { error: 'idempotency key already used with different payment details', orderId: existing.id } };
      }
      // Safe retry: same order, never a second payment.
      return { status: existing.status === 'pending_approval' ? 202 : 200, body: orderResult(existing, { idempotentReplay: true }) };
    }

    const match = agent.policy.requireMerchantDirectory
      ? merchantMatch({ recipient, category, asset, merchantId: input.merchantId })
      : { ok: true, reasons: [], merchant: null };
    const balanceMinor = await walletBalanceMinor(agent, asset);

    let order;
    let verdict;
    ledger.tx(() => {
      // Re-check inside the transaction: a concurrent retry may have won.
      const raced = ledger.getOrderByIdempotencyKey(idempotencyKey);
      if (raced) { order = raced; verdict = { decision: raced.decision, reasons: raced.reasons }; return; }

      const totals = totalsFor(agent.id, asset, input.taskId ?? null);
      const request = {
        amountMinor,
        amountXlm: fromStroops(amountMinor),
        recipient, category, taskId: input.taskId ?? null,
        merchantMatch: match,
      };
      // Contract first: a violated per-purchase cap is denied outright —
      // never reserved, never queued for owner approval (approval is not
      // authorization to raise the user's cap).
      verdict = !contractVerdict.ok
        ? { decision: 'denied', reasons: contractVerdict.reasons }
        : agent.frozen
          ? { decision: 'denied', reasons: [`agent "${agent.name}" is frozen by the owner kill switch`] }
          : evaluatePayment(agent.policy, request, { ...totals, now: nowDate() });

      // Wallet bound: total active reservations can never exceed the
      // (shared or per-agent) wallet balance (06).
      if (verdict.decision !== 'denied' && balanceMinor !== null) {
        const reservedTotal = agent.walletMode === 'independent'
          ? ledger.totalReservedMinor(asset, agent.id)
          : ledger.totalReservedMinor(asset);
        if (reservedTotal + amountMinor > balanceMinor) {
          verdict = {
            decision: 'denied',
            reasons: [
              `insufficient ${agent.walletMode} wallet balance for reservation: ` +
              `${minorToAmountString(reservedTotal)} already reserved of ${minorToAmountString(balanceMinor)} ${asset.code}`,
            ],
          };
        }
      }

      const status = verdict.decision === 'denied'
        ? 'denied'
        : verdict.decision === 'needs_approval'
          ? 'pending_approval'
          : 'reserved';
      const orderId = newId('ord');
      order = ledger.insertOrder({
        id: orderId,
        idempotencyKey,
        agentId: agent.id,
        kind: input.kind ?? 'payment',
        status,
        decision: verdict.decision,
        amountMinor,
        asset,
        recipient,
        category,
        purpose: input.purpose ?? 'agent payment',
        memo: input.memo ?? `a402:${orderId}`.slice(0, 28),
        taskId: input.taskId ?? null,
        merchantId: match.merchant?.id ?? input.merchantId ?? null,
        quote: input.quote ?? null,
        purchaseContract,
        reasons: verdict.reasons,
        actor,
        createdAt: nowIso(),
      });
      if (status !== 'denied') ledger.insertReservation(order);
      if (status === 'pending_approval') {
        const approval = ledger.insertApproval({
          id: newId('appr'), orderId: order.id, agentId: agent.id,
          reasons: verdict.reasons, createdAt: nowIso(),
        });
        order = ledger.updateOrder(order.id, { approvalId: approval.id });
      }
    });

    log({
      kind: order.status === 'denied' ? 'denied' : order.status === 'pending_approval' ? 'approval_requested' : 'order_reserved',
      ...agentTag(agent), actor, orderId: order.id,
      amountXlm: order.asset.code === 'XLM' ? order.amount : undefined,
      amountMinor: order.amountMinor, asset: assetKey(order.asset),
      recipient: order.recipient, category: order.category, purpose: order.purpose,
      taskId: order.taskId, merchantId: order.merchantId,
      approvalId: order.approvalId, reasons: verdict.reasons,
    });

    if (order.status === 'denied') {
      return {
        status: 403,
        body: orderResult(order, contractVerdict.ok ? {} : {
          contractViolation: contractVerdict.violations[0],
          contractViolations: contractVerdict.violations,
        }),
      };
    }
    if (order.status === 'pending_approval') {
      return { status: 202, body: orderResult(order) };
    }
    if (order.status !== 'reserved') {
      return { status: 200, body: orderResult(order, { idempotentReplay: true }) };
    }
    return executeOrder(order, actor);
  }


  /** Payment simulation (07): same policy verdict as createOrder, no
   * order/reservation/balance mutation, no signing. Not a promise —
   * formal submission re-validates against the latest state. */
  async function simulatePayment(agent, input) {
    const asset = normalizeAsset(input.asset);
    if (!asset) return { status: 400, body: { error: 'invalid asset identity (non-native assets need code + issuer, testnet)' } };
    const amountMinor = Number.isSafeInteger(input.amountMinor)
      ? input.amountMinor
      : amountToMinor(input.amount ?? input.amountXlm, asset.decimals);
    if (amountMinor === null || amountMinor <= 0) {
      return { status: 400, body: { error: 'amount must be a positive decimal within asset precision (7 decimals)' } };
    }
    const recipient = input.recipient || chain.accounts.merchant;
    const category = input.category ?? null;
    const match = agent.policy.requireMerchantDirectory
      ? merchantMatch({ recipient, category, asset, merchantId: input.merchantId })
      : { ok: true, reasons: [], merchant: null };
    const { contract: purchaseContract, error: contractError } =
      normalizePurchaseContract(input);
    if (contractError) return { status: 400, body: { error: contractError } };
    const contractVerdict = evaluatePurchaseContract(purchaseContract, {
      priceMinor: amountMinor, asset, recipient,
      resource: input.resource ?? null,
      expiresAt: input.quote?.expiresAt ?? null,
      merchantId: input.merchantId ?? null,
    }, { now: nowDate() });
    const totals = totalsFor(agent.id, asset, input.taskId ?? null);
    let verdict = !contractVerdict.ok
      ? { decision: 'denied', reasons: contractVerdict.reasons }
      : agent.frozen
      ? { decision: 'denied', reasons: [`agent "${agent.name}" is frozen by the owner kill switch`] }
      : evaluatePayment(agent.policy, {
          amountMinor, amountXlm: fromStroops(amountMinor), recipient, category,
          taskId: input.taskId ?? null, merchantMatch: match,
        }, { ...totals, now: nowDate() });
    const balanceMinor = await walletBalanceMinor(agent, asset);
    if (verdict.decision !== 'denied' && balanceMinor !== null) {
      const reservedTotal = agent.walletMode === 'independent'
        ? ledger.totalReservedMinor(asset, agent.id)
        : ledger.totalReservedMinor(asset);
      if (reservedTotal + amountMinor > balanceMinor) {
        verdict = { decision: 'denied', reasons: [`insufficient ${agent.walletMode} wallet balance for reservation`] };
      }
    }
    return {
      status: 200,
      body: {
        simulated: true,
        decision: verdict.decision,
        reasons: verdict.reasons,
        amountMinor, asset: assetKey(asset), recipient, category,
        remainingTodayXlm: verdict.remainingTodayXlm ?? null,
        remainingMonthXlm: verdict.remainingMonthXlm ?? null,
        estimatedFeeMinor: 100, feeAsset: 'XLM',
        quoteExpiresAt: input.quote?.expiresAt ?? null,
        purchaseContract,
        contractViolation: contractVerdict.ok ? null : contractVerdict.violations[0],
        note: 'simulation only; formal submission re-validates policy and budget',
      },
    };
  }

  /** Submit a reserved order to the chain exactly once. */
  async function executeOrder(order, actor) {
    const agent = ledger.getAgent(order.agentId);
    if (!ledger.transitionOrder(order.id, ['reserved', 'pending_approval'], 'submitting')) {
      const current = ledger.getOrder(order.id);
      return { status: 200, body: orderResult(current, { idempotentReplay: true }) };
    }
    order = ledger.getOrder(order.id);
    try {
      const paid = await chain.pay({
        agentId: order.agentId,
        amountMinor: order.amountMinor,
        asset: order.asset,
        destination: order.recipient,
        memo: order.memo,
      });
      return settleOrder(order, paid, actor);
    } catch (err) {
      if (err.code === 'CHAIN_FAILED') {
        ledger.tx(() => {
          ledger.updateOrder(order.id, { status: 'failed', reasons: [err.message] });
          ledger.setReservationStatus(order.id, 'released');
        });
        log({
          kind: 'payment_failed', ...agentTag(agent), actor, orderId: order.id,
          amountMinor: order.amountMinor, asset: assetKey(order.asset),
          recipient: order.recipient, reasons: [err.message],
        });
        return { status: 502, body: orderResult(ledger.getOrder(order.id)) };
      }
      // Unknown outcome: hold the reservation, reconcile later (04).
      ledger.updateOrder(order.id, {
        status: 'unknown',
        hash: err.txHash ?? undefined,
        reasons: [`chain outcome unknown: ${err.message}; reservation held pending reconciliation`],
      });
      log({
        kind: 'payment_unknown', ...agentTag(agent), actor, orderId: order.id,
        amountMinor: order.amountMinor, asset: assetKey(order.asset),
        recipient: order.recipient, hash: err.txHash ?? null, reasons: [err.message],
      });
      return { status: 202, body: orderResult(ledger.getOrder(order.id)) };
    }
  }

  function settleOrder(order, paid, actor) {
    const agent = ledger.getAgent(order.agentId);
    let settled;
    ledger.tx(() => {
      settled = ledger.updateOrder(order.id, {
        status: order.kind === 'paid_api' ? 'paid_pending_delivery' : 'settled',
        decision: 'approved',
        hash: paid.hash,
        explorerUrl: paid.explorerUrl ?? null,
        feeMinor: paid.feeActualMinor ?? paid.feeMinor ?? paid.feeEstimatedMinor ?? 100,
        feeEstimatedMinor: paid.feeEstimatedMinor ?? 100,
        feeActualMinor: paid.feeActualMinor ?? null,
        feeAsset: paid.feeAsset ?? 'XLM',
        feeStatus: paid.feeActualMinor != null ? 'actual' : 'pending_reconcile',
        settledAt: nowIso(),
      });
      ledger.setReservationStatus(order.id, 'settled');
    });
    log({
      kind: 'payment', ...agentTag(agent), actor, orderId: order.id,
      via: actor === 'admin' ? 'owner-approved' : 'auto-approved',
      amountXlm: order.asset.code === 'XLM' ? order.amount : undefined,
      amountMinor: order.amountMinor, asset: assetKey(order.asset),
      feeMinor: paid.feeActualMinor ?? paid.feeMinor ?? 100,
      feeEstimatedMinor: paid.feeEstimatedMinor ?? 100,
      feeActualMinor: paid.feeActualMinor ?? null,
      feeAsset: paid.feeAsset ?? 'XLM',
      feeStatus: paid.feeActualMinor != null ? 'actual' : 'pending_reconcile',
      recipient: order.recipient, category: order.category, purpose: order.purpose,
      taskId: order.taskId, merchantId: order.merchantId,
      hash: paid.hash, explorerUrl: paid.explorerUrl ?? null,
    });
    return { status: 200, body: orderResult(settled) };
  }

  /** Reconcile an unknown/submitting order against the chain (04). */
  async function reconcileOrder(order, actor) {
    if (!['unknown', 'submitting'].includes(order.status)) {
      return { status: 200, body: orderResult(order) };
    }
    const agent = ledger.getAgent(order.agentId);
    const from = agent.walletMode === 'independent'
      ? (agent.publicKey ?? chain.agentAccount(agent.id))
      : chain.accounts.agent;
    let lookup;
    if (order.hash && chain.mode === 'testnet') {
      const check = await chain.verifyPayment({
        hash: order.hash, amountMinor: order.amountMinor, asset: order.asset,
        destination: order.recipient, memo: order.memo, from,
      });
      lookup = check.ok
        ? { status: 'found', hash: order.hash, explorerUrl: `https://stellar.expert/explorer/testnet/tx/${order.hash}`,
            feeActualMinor: check.feeActualMinor ?? null, feeEstimatedMinor: check.feeEstimatedMinor ?? 100, feeAsset: check.feeAsset ?? 'XLM' }
        : { status: 'pending', reasons: check.reasons };
    } else {
      lookup = await chain.lookupPayment({
        from, destination: order.recipient, amountMinor: order.amountMinor,
        asset: order.asset, memo: order.memo,
      });
    }
    if (lookup.status === 'found') {
      // Settle exactly once: only the caller that wins the transition logs.
      if (!ledger.transitionOrder(order.id, ['unknown', 'submitting'], 'settling')) {
        return { status: 200, body: orderResult(ledger.getOrder(order.id)) };
      }
      const result = settleOrder(
        { ...order, status: 'settling' },
        { hash: lookup.hash, explorerUrl: lookup.explorerUrl ?? null,
          feeActualMinor: lookup.feeActualMinor ?? null,
          feeEstimatedMinor: lookup.feeEstimatedMinor ?? 100,
          feeAsset: lookup.feeAsset ?? 'XLM' },
        actor,
      );
      log({
        kind: 'order_reconciled', ...agentTag(agent), actor, orderId: order.id,
        hash: lookup.hash, purpose: 'unknown-outcome order found on chain; settled once',
      });
      return result;
    }
    if (lookup.status === 'not_found') {
      // Definitive absence releases the reservation; never re-pay blindly.
      ledger.tx(() => {
        ledger.updateOrder(order.id, {
          status: 'failed',
          reasons: ['reconciliation: payment not found on chain; reservation released'],
        });
        ledger.setReservationStatus(order.id, 'released');
      });
      log({
        kind: 'order_reconciled', ...agentTag(agent), actor, orderId: order.id,
        purpose: 'unknown-outcome order not found on chain; reservation released',
      });
      return { status: 200, body: orderResult(ledger.getOrder(order.id)) };
    }
    return { status: 202, body: orderResult(order, { reconcile: 'pending', reasons: lookup.reasons ?? [] }) };
  }

  async function reconcileUnknownOrders(actor = 'system') {
    const pending = ledger.listOrders({ limit: 500 })
      .filter((o) => ['unknown', 'submitting'].includes(o.status));
    const results = [];
    for (const order of pending) results.push(await reconcileOrder(order, actor));
    return results;
  }

  // ---- paid API (x402) ----------------------------------------------------
  function internalQuote() {
    const memo = `a402-${randomBytes(6).toString('hex')}`;
    const expiresAt = new Date(nowDate().getTime() + 5 * 60 * 1000).toISOString();
    const quote = createQuote({
      resource: '/api/paid/insight',
      priceMinor: PAID_API_PRICE_MINOR,
      asset: XLM_ASSET,
      recipient: chain.accounts.merchant,
      memo,
      expiresAt,
      network: XLM_ASSET.network,
    });
    ledger.saveChallenge(memo, quote, expiresAt);
    return quote;
  }

  async function fetchQuote(merchantId) {
    if (merchantUrl) {
      const res = await fetchImpl(`${merchantUrl.replace(/\/$/, '')}/insight`);
      if (res.status !== 402) throw new Error(`merchant expected 402, got ${res.status}`);
      const body = await res.json();
      const accept = body.accepts?.[0] ?? {};
      return {
        resource: accept.resource ?? '/insight',
        priceMinor: accept.amountMinor ?? amountToMinor(body.priceXlm),
        asset: normalizeAsset(accept.asset) ?? XLM_ASSET,
        recipient: accept.payTo ?? body.recipient,
        memo: accept.memo ?? body.memo,
        expiresAt: accept.expiresAt ?? null,
        merchantId: merchantId ?? null,
        merchantUrl,
      };
    }
    const quote = internalQuote();
    return { ...quote, merchantId: merchantId ?? null, merchantUrl: null };
  }

  async function deliverOrder(order, actor) {
    // Retry delivery reuses the order's original quote + purchase
    // contract (guide 04): it never re-quotes, so a later price rise
    // cannot change the terms of an already-paid purchase, and it never
    // pays again — the original hash is the only payment.
    if (order.status === 'delivered') return { status: 200, body: orderResult(order) };
    if (order.status !== 'paid_pending_delivery') {
      return { status: 409, body: { error: `order is ${order.status}; delivery requires a paid order`, ...orderResult(order) } };
    }
    const base = order.quote?.merchantUrl ?? merchantUrl;
    const resource = order.quote?.resource ?? '/api/paid/insight';
    const url = base
      ? `${base.replace(/\/$/, '')}${resource.startsWith('/') ? resource : `/${resource}`}`
      : `http://127.0.0.1:${server.address()?.port}${resource}`;
    try {
      const res = await fetchImpl(url, {
        headers: { 'X-PAYMENT': encodePaymentCredential({ txHash: order.hash, memo: order.memo }) },
      });
      const body = await res.json().catch(() => ({}));
      if (res.status !== 200) {
        log({
          kind: 'delivery_failed', agentId: order.agentId, actor, orderId: order.id,
          hash: order.hash, reasons: [`merchant returned HTTP ${res.status}`],
        });
        return {
          status: 502,
          body: { error: 'paid but delivery failed; retry delivery without re-paying', merchantStatus: res.status, ...orderResult(order) },
        };
      }
      const delivered = ledger.updateOrder(order.id, { status: 'delivered', delivery: body.data ?? body });
      log({
        kind: 'paid_api_delivered', agentId: order.agentId, actor, orderId: order.id,
        hash: order.hash, purpose: 'paid API data delivered',
      });
      return { status: 200, body: orderResult(delivered, { apiResponse: body, payment: { hash: order.hash, explorerUrl: order.explorerUrl } }) };
    } catch (err) {
      return {
        status: 502,
        body: { error: `paid but delivery failed (${err.message}); retry delivery without re-paying`, ...orderResult(order) },
      };
    }
  }

  async function handleBuyApi(agent, body, actor) {
    ledger.assertWritable();
    // Validate the purchase contract before quoting so malformed caps
    // fail fast (400) instead of burning a merchant challenge.
    const { error: contractError } = normalizePurchaseContract(body);
    if (contractError) return { status: 400, body: { error: contractError } };
    const quote = await fetchQuote(body.merchantId ?? null);
    const result = await createOrder(agent, {
      kind: 'paid_api',
      amountMinor: quote.priceMinor,
      asset: quote.asset,
      recipient: quote.recipient,
      category: 'api',
      purpose: 'paid API: market insight',
      memo: quote.memo,
      merchantId: body.merchantId ?? undefined,
      taskId: body.taskId ?? null,
      idempotencyKey: body.idempotencyKey,
      quote,
      // Purchase contract (guide 04), checked against this fresh quote
      // inside createOrder before any reservation/payment.
      maxAmountMinor: body.maxAmountMinor,
      maxAmount: body.maxAmount,
      expectedAsset: body.expectedAsset,
      expectedMerchant: body.expectedMerchant,
      expectedMerchantId: body.expectedMerchantId,
      expectedResource: body.expectedResource,
      resource: body.resource,
      purchaseContract: body.purchaseContract,
    }, actor);
    // Always return the fresh quote: on a contract denial the caller sees
    // the new price that exceeded its authorized maximum.
    const withQuote = { ...result, body: { ...result.body, quote, challenge: quote } };
    if (result.status !== 200 || result.body.status !== 'paid_pending_delivery') return withQuote;
    const order = ledger.getOrder(result.body.orderId);
    const delivered = await deliverOrder(order, actor);
    return { ...delivered, body: { ...delivered.body, decision: 'approved', quote, challenge: quote } };
  }

  async function handleApproval(id, action, actor) {
    ledger.assertWritable();
    const approval = ledger.getApproval(id);
    if (!approval) return { status: 404, body: { error: 'approval not found' } };
    const order = approval.order;
    const agent = ledger.getAgent(approval.agentId);
    if (approval.status !== 'pending') {
      // Duplicate decision: report the existing outcome, never re-pay (03).
      return {
        status: 200,
        body: { status: approval.status, duplicate: true, ...orderResult(order) },
      };
    }
    if (action === 'reject') {
      const won = ledger.tx(() => {
        if (!ledger.transitionApproval(id, 'rejected', actor)) return false;
        ledger.updateOrder(order.id, { status: 'rejected', decision: 'rejected' });
        ledger.setReservationStatus(order.id, 'released');
        return true;
      });
      if (!won) {
        return { status: 200, body: { status: ledger.getApproval(id).status, duplicate: true } };
      }
      log({
        kind: 'approval_rejected', ...agentTag(agent), actor, orderId: order.id,
        approvalId: id, amountMinor: order.amountMinor, asset: assetKey(order.asset),
        recipient: order.recipient, category: order.category, purpose: order.purpose,
      });
      return { status: 200, body: { status: 'rejected', ...orderResult(ledger.getOrder(order.id)) } };
    }
    // Approve path.
    if (agent.frozen) {
      log({
        kind: 'approval_blocked', ...agentTag(agent), actor, orderId: order.id, approvalId: id,
        reasons: [`agent "${agent.name}" is frozen by the owner kill switch`],
      });
      return { status: 403, body: { status: 'blocked', reasons: ['agent is frozen by the owner kill switch'] } };
    }
    if (order.quote?.expiresAt && nowDate() >= new Date(order.quote.expiresAt)) {
      ledger.tx(() => {
        ledger.transitionApproval(id, 'expired', actor);
        ledger.updateOrder(order.id, { status: 'expired', reasons: ['quote expired before approval; no payment made'] });
        ledger.setReservationStatus(order.id, 'released');
      });
      log({
        kind: 'approval_expired', ...agentTag(agent), actor, orderId: order.id, approvalId: id,
        reasons: ['quote expired before approval; no payment made'],
      });
      return { status: 410, body: { status: 'expired', ...orderResult(ledger.getOrder(order.id)) } };
    }
    // One transaction (guide 03): re-check current-period hard caps
    // excluding this order by ID (not by subtracting its amount, which
    // would eat other orders' reservations), change the approval state,
    // and migrate the reservation's budget attribution to the approval
    // time. The order keeps its original creation time. From commit
    // until the chain settles or definitively fails, today's budget
    // shows this amount as reserved — including unknown outcomes.
    // The network call (executeOrder) stays outside the transaction.
    // Re-check the bound purchase contract (guide 04): owner approval
    // waives soft policy rules, never the user's per-purchase cap or the
    // authorized asset/merchant/resource. Expiry was handled above (410).
    const contractVerdict = evaluatePurchaseContract(order.purchaseContract, {
      priceMinor: order.amountMinor, asset: order.asset,
      recipient: order.recipient,
      resource: order.quote?.resource ?? order.purchaseContract?.resource ?? null,
      merchantId: order.merchantId,
      expiresAt: null,
    }, { now: nowDate(), checkExpiry: false });
    const outcome = ledger.tx(() => {
      if (!contractVerdict.ok) {
        if (!ledger.transitionApproval(id, 'blocked', actor)) return { kind: 'duplicate' };
        ledger.updateOrder(order.id, { status: 'denied', reasons: contractVerdict.reasons });
        ledger.setReservationStatus(order.id, 'released');
        return { kind: 'blocked', reasons: contractVerdict.reasons };
      }
      const freshAgent = ledger.getAgent(agent.id) ?? agent;
      const totals = totalsFor(freshAgent.id, order.asset, order.taskId, order.id);
      const hard = evaluateOwnerApproval(
        freshAgent.policy,
        { amountMinor: order.amountMinor, taskId: order.taskId },
        { ...totals, now: nowDate() },
      );
      if (!hard.ok) {
        if (!ledger.transitionApproval(id, 'blocked', actor)) return { kind: 'duplicate' };
        ledger.updateOrder(order.id, { status: 'denied', reasons: hard.reasons });
        ledger.setReservationStatus(order.id, 'released');
        return { kind: 'blocked', reasons: hard.reasons };
      }
      if (!ledger.transitionApproval(id, 'approved', actor)) return { kind: 'duplicate' };
      ledger.migrateReservationAttribution(order.id, nowIso());
      return { kind: 'approved' };
    });
    if (outcome.kind === 'duplicate') {
      return { status: 200, body: { status: ledger.getApproval(id).status, duplicate: true, ...orderResult(ledger.getOrder(order.id)) } };
    }
    if (outcome.kind === 'blocked') {
      log({
        kind: 'approval_blocked', ...agentTag(agent), actor, orderId: order.id,
        approvalId: id, reasons: outcome.reasons,
      });
      return { status: 403, body: { status: 'blocked', reasons: outcome.reasons } };
    }
    log({
      kind: 'approval_approved', ...agentTag(agent), actor, orderId: order.id, approvalId: id,
      amountMinor: order.amountMinor, asset: assetKey(order.asset),
      purpose: `owner approved queued payment for "${agent.name}"`,
    });
    const result = await executeOrder(ledger.getOrder(order.id), actor);
    if (result.body.status === 'paid_pending_delivery') {
      const delivered = await deliverOrder(ledger.getOrder(order.id), actor);
      return { ...delivered, body: { ...delivered.body, status: 'approved' } };
    }
    return { ...result, body: { ...result.body, status: result.body.status === 'settled' ? 'approved' : result.body.status } };
  }

  // ---- admin operations ---------------------------------------------------
  async function handleCreateAgent(body, actor) {
    ledger.assertWritable();
    const name = String(body.name ?? '').trim();
    if (!name) return { status: 400, body: { error: 'name is required' } };
    if (ledger.listAgents().some((a) => a.name.toLowerCase() === name.toLowerCase())) {
      return { status: 409, body: { error: `agent "${name}" already exists` } };
    }
    const capXlm = body.hotWalletCapXlm === undefined ? 100 : Number(body.hotWalletCapXlm);
    if (!Number.isFinite(capXlm) || capXlm <= 0) {
      return { status: 400, body: { error: 'hotWalletCapXlm must be a positive number' } };
    }
    const id = newId('agent');
    let walletMode = 'independent';
    let publicKey = null;
    let walletNote = null;
    try {
      const wallet = await chain.createAgentWallet(id, {
        capMinor: Math.round(capXlm * 1e7),
        usdIssuer: chain.usdIssuer ?? undefined,
      });
      publicKey = wallet.publicKey;
      if (wallet.secret) persistAgentSecret(id, wallet.secret);
    } catch (err) {
      // Honest fallback: shared wallet, labelled everywhere (06).
      walletMode = 'shared';
      publicKey = chain.accounts.agent;
      walletNote = `independent wallet creation failed (${err.message}); using shared hot wallet with independent budget`;
    }
    const agent = ledger.insertAgent({
      id, name,
      policy: createPolicy(body.policy),
      frozen: false,
      hotCapMinor: Math.round(capXlm * 1e7),
      walletMode, publicKey, createdAt: nowIso(),
    });
    const token = generateToken('agent');
    authTokens.agentTokens[id] = token;
    authenticator.registerAgentToken(id, token);
    persistAgentToken(id, token);
    log({
      kind: 'agent_created', ...agentTag(agent), actor,
      purpose: `agent "${name}" created, cap ${capXlm} XLM, wallet ${walletMode}${walletNote ? ` (${walletNote})` : ''}`,
    });
    return {
      status: 201,
      body: { agent: publicAgent(agent), agentToken: token, walletMode, walletNote },
    };
  }

  async function handleRefill(agent, body, actor) {
    ledger.assertWritable();
    const destination = agent.walletMode === 'independent'
      ? (agent.publicKey ?? chain.agentAccount(agent.id))
      : chain.accounts.agent;
    const balance = await chain.balance(destination);
    if (balance === null) {
      return { status: 502, body: { error: 'could not read hot wallet balance from chain' } };
    }
    const capXlm = agent.hotCapMinor / 1e7;
    const headroomMinor = agent.hotCapMinor - Math.round(balance * 1e7);
    let amountMinor = body.amountXlm === undefined
      ? headroomMinor
      : amountToMinor(body.amountXlm);
    if (amountMinor === null || amountMinor < 0) {
      return { status: 400, body: { error: 'amountXlm must be a non-negative amount within precision' } };
    }
    amountMinor = Math.min(amountMinor, Math.max(0, headroomMinor));
    if (amountMinor <= 0) {
      return {
        status: 200,
        body: { agentId: agent.id, refilledXlm: 0, balanceXlm: balance, capXlm, walletMode: agent.walletMode, note: 'hot wallet already at cap' },
      };
    }
    const paid = await chain.refill({
      amountMinor, destination, memo: `a402:refill:${agent.id}`.slice(0, 28),
    });
    log({
      kind: 'refill', ...agentTag(agent), actor, via: 'owner refill',
      amountXlm: fromStroops(amountMinor), amountMinor, asset: 'XLM',
      recipient: destination, category: 'allowance',
      purpose: `owner refilled "${agent.name}" ${agent.walletMode} wallet toward ${capXlm} XLM cap`,
      hash: paid.hash, explorerUrl: paid.explorerUrl,
    });
    return {
      status: 200,
      body: {
        agentId: agent.id, refilledXlm: fromStroops(amountMinor), capXlm,
        balanceBeforeXlm: balance, walletMode: agent.walletMode, destination, ...paid,
      },
    };
  }

  async function publicState() {
    const agents = ledger.listAgents().map(publicAgent);
    const balances = {};
    for (const role of ['owner', 'agent', 'merchant']) {
      balances[role] = await chain.balance(chain.accounts[role]);
    }
    for (const agent of agents) {
      agent.balanceXlm = await chain.balance(agent.publicKey);
    }
    const primary = agents[0];
    return {
      mode: chain.mode,
      accounts: chain.accounts,
      balances,
      agents,
      walletMode: agents.every((a) => a.walletMode === 'independent') ? 'independent' : 'shared',
      policy: primary?.policy,
      spentTodayXlm: primary?.spentTodayXlm ?? 0,
      approvals: ledger.listApprovals().map(publicApproval),
      orders: ledger.listOrders({ limit: 100 }),
      merchants: ledger.listMerchants(),
      audit: ledger.listAudit(),
      paidApiPriceXlm: PAID_API_PRICE_MINOR / 1e7,
      persistent: Boolean(dataFile),
      ledger: {
        readOnly: ledger.readOnly,
        readOnlyReason: ledger.readOnlyReason,
        migratedFrom: ledger.migratedFrom,
        backupPath: ledger.backupPath,
      },
      usdAsset: chain.usdIssuer ? usdAsset(chain.usdIssuer) : null,
    };
  }

  const costReport = (groupBy) => costReportRows(ledger.listOrders({ limit: 10000 }), groupBy);
  const ledgerCsv = () => ledgerCsvRows(ledger.listOrders({ limit: 10000 }));

  // ---- HTTP layer ---------------------------------------------------------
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
          try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); }
        });
      });
    const principal = authenticator.authenticate(req.headers);
    const requireAdmin = () => {
      if (!principal) { send(401, { error: 'authentication required' }); return false; }
      if (principal.role !== 'admin') {
        send(403, { error: 'admin credential required for this operation' });
        return false;
      }
      return true;
    };
    const requireAgentOrAdmin = () => {
      if (!principal) { send(401, { error: 'authentication required' }); return false; }
      return true;
    };
    // Resolve which agent a spend/read acts as; agent tokens are pinned.
    const resolveSpendAgent = (body) => {
      if (principal.role === 'agent') {
        if (body?.agentId && body.agentId !== principal.id) {
          return { error: { status: 403, body: { error: 'agent credential cannot act for another agent' } } };
        }
        const agent = ledger.getAgent(principal.id);
        return agent ? { agent } : { error: { status: 404, body: { error: 'agent not found' } } };
      }
      const agent = body?.agentId ? ledger.getAgent(body.agentId) : ledger.listAgents()[0];
      return agent
        ? { agent }
        : { error: { status: 404, body: { error: `unknown agentId: ${body?.agentId}` } } };
    };

    try {
      if (req.method === 'GET' && url.pathname === '/api/health') {
        return send(200, { ok: true, mode: chain.mode, ledgerReadOnly: ledger.readOnly });
      }
      if (req.method === 'GET' && (url.pathname === '/' || STATIC[extname(url.pathname)])) {
        const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        if (file.includes('..')) return send(400, { error: 'bad path' });
        const content = await readFile(join(ROOT, 'public', file));
        return send(200, content, STATIC[extname(file)] ?? 'text/html');
      }
      // x402 demo merchant endpoint: public by design (payment is the auth).
      if (req.method === 'GET' && url.pathname === '/api/paid/insight') {
        const credential = parsePaymentCredential(req.headers);
        if (!credential) {
          const quote = internalQuote();
          return send(402, quoteTo402Body(quote));
        }
        if (ledger.isTxUsed(credential.txHash)) {
          return send(409, { error: 'payment already redeemed (replay protection)' });
        }
        const candidates = credential.memo
          ? [ledger.getChallenge(credential.memo)].filter(Boolean)
          : ledger.listChallenges().filter((c) => !c.used);
        let matched = null;
        let lastReasons = ['payment memo does not match any open challenge'];
        for (const challenge of candidates) {
          if (challenge.used) { lastReasons = ['challenge already redeemed']; continue; }
          const check = await verifySettlement({
            chain, quote: challenge.quote, credential, now: nowDate(),
          });
          if (check.ok) { matched = challenge; break; }
          lastReasons = check.reasons;
        }
        if (!matched) return send(402, { error: 'payment not verified', reasons: lastReasons });
        ledger.markChallengeUsed(matched.memo);
        ledger.markTxUsed(credential.txHash);
        log({
          kind: 'paid_api_redeemed', actor: 'merchant',
          amountXlm: PAID_API_PRICE_MINOR / 1e7, amountMinor: PAID_API_PRICE_MINOR,
          asset: 'XLM', recipient: chain.accounts.merchant, category: 'api',
          purpose: 'paid API: market insight', hash: credential.txHash,
          explorerUrl: chain.mode === 'testnet'
            ? `https://stellar.expert/explorer/testnet/tx/${credential.txHash}` : null,
        });
        return send(200, {
          data: {
            insight: 'Agent wallets with hard daily caps turn runaway API spend into a bounded, auditable budget.',
            generatedAt: nowIso(),
            paidWithTx: credential.txHash,
          },
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/state') {
        if (!requireAdmin()) return;
        return send(200, await publicState());
      }
      if (req.method === 'GET' && url.pathname === '/api/agents') {
        if (!requireAdmin()) return;
        return send(200, { agents: ledger.listAgents().map(publicAgent) });
      }
      if (req.method === 'POST' && url.pathname === '/api/agents') {
        if (!requireAdmin()) return;
        const result = await handleCreateAgent(await readBody(), principal.id);
        return send(result.status, result.body);
      }
      if (req.method === 'GET' && url.pathname === '/api/merchants') {
        if (!requireAgentOrAdmin()) return;
        return send(200, { merchants: ledger.listMerchants() });
      }
      if (req.method === 'POST' && url.pathname === '/api/merchants') {
        if (!requireAdmin()) return;
        ledger.assertWritable();
        const body = await readBody();
        if (!body.name || !body.address || !body.category) {
          return send(400, { error: 'name, address and category are required' });
        }
        const asset = normalizeAsset(body.asset);
        if (!asset) return send(400, { error: 'invalid asset identity' });
        const merchant = ledger.insertMerchant({ ...body, asset });
        log({
          kind: 'merchant_upserted', actor: principal.id, merchantId: merchant.id,
          purpose: `trusted merchant "${merchant.name}" bound to ${merchant.address} / ${merchant.category}`,
        });
        return send(201, { merchant });
      }
      if (req.method === 'GET' && (url.pathname === '/api/audit.csv' || url.pathname === '/api/audit/export.csv')) {
        if (!requireAdmin()) return;
        return send(200, auditToCsv(ledger.listAudit(10000)), 'text/csv; charset=utf-8', {
          'Content-Disposition': 'attachment; filename="allowance402-audit.csv"',
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/ledger.csv') {
        if (!requireAdmin()) return;
        return send(200, ledgerCsv(), 'text/csv; charset=utf-8', {
          'Content-Disposition': 'attachment; filename="allowance402-ledger.csv"',
        });
      }
      if (req.method === 'GET' && url.pathname === '/api/reports/costs') {
        if (!requireAdmin()) return;
        const groupBy = url.searchParams.get('groupBy') ?? 'agent';
        if (!['agent', 'task', 'merchant'].includes(groupBy)) {
          return send(400, { error: 'groupBy must be agent, task or merchant' });
        }
        return send(200, { groupBy, groups: costReport(groupBy), reconcile: ledger.reconcile() });
      }
      if (req.method === 'GET' && url.pathname === '/api/reports/tasks') {
        if (!requireAdmin()) return;
        const limits = {};
        for (const a of ledger.listAgents()) {
          limits[a.id] = a.policy.taskLimitXlm === null ? null : Math.round(a.policy.taskLimitXlm * 1e7);
        }
        return send(200, { tasks: taskReport(ledger.listOrders({ limit: 10000 }), limits) });
      }
      if (req.method === 'GET' && url.pathname === '/api/alerts') {
        if (!requireAdmin()) return;
        const acks = ledger.listAlertAcks();
        const alerts = evaluateAnomalies(ledger.listOrders({ limit: 10000 }))
          .map((a) => ({ ...a, ack: acks.get(a.id) ?? null }));
        return send(200, { alerts, mode: 'alert-only' });
      }
      const ackMatch = url.pathname.match(/^\/api\/alerts\/([\w-]+)\/ack$/);
      if (req.method === 'POST' && ackMatch) {
        if (!requireAdmin()) return;
        ledger.ackAlert(ackMatch[1], principal.id);
        log({ kind: 'alert_acked', actor: principal.id, purpose: `alert ${ackMatch[1]} acknowledged` });
        return send(200, { acked: ackMatch[1] });
      }
      if (req.method === 'POST' && url.pathname === '/api/admin/ledger/recover') {
        if (!requireAdmin()) return;
        const body = await readBody();
        const report = ledger.recover(body.backupPath);
        if (ledger.listMerchants().length === 0) {
          for (const category of ['api', 'data', 'compute', 'tools']) {
            ledger.insertMerchant({
              name: category === 'api' ? 'Allowance402 paid API (demo merchant)' : `Demo merchant (${category})`,
              address: chain.accounts.merchant, category,
              service: category === 'api' ? 'paid-insight' : '', asset: XLM_ASSET,
            });
          }
        }
        log({
          kind: 'ledger_recovered', actor: principal.id,
          purpose: `ledger restored from backup ${body.backupPath}; reconciliation ok=${report.ok}`,
        });
        return send(200, { recovered: true, ...report });
      }
      if (req.method === 'GET' && url.pathname === '/api/agent/budget') {
        if (!requireAgentOrAdmin()) return;
        const { agent, error } = resolveSpendAgent({});
        if (error) return send(error.status, error.body);
        return send(200, budgetFor(agent));
      }
      if (req.method === 'POST' && url.pathname === '/api/agent/quote') {
        if (!requireAgentOrAdmin()) return;
        const body = await readBody();
        const { agent, error } = resolveSpendAgent(body);
        if (error) return send(error.status, error.body);
        const quote = await fetchQuote(body.merchantId ?? null);
        return send(200, { quote: { ...quote, agentId: agent.id } });
      }
      if (req.method === 'POST' && url.pathname === '/api/agent/pay') {
        if (!requireAgentOrAdmin()) return;
        ledger.assertWritable();
        const body = await readBody();
        const { agent, error } = resolveSpendAgent(body);
        if (error) return send(error.status, error.body);
        const result = await createOrder(agent, {
          ...body,
          idempotencyKey: body.idempotencyKey ?? req.headers['idempotency-key'],
        }, principal.role === 'admin' ? 'admin' : `agent:${agent.id}`);
        return send(result.status, result.body);
      }
      if (req.method === 'POST' && url.pathname === '/api/agent/simulate') {
        if (!requireAgentOrAdmin()) return;
        const body = await readBody();
        const { agent, error } = resolveSpendAgent(body);
        if (error) return send(error.status, error.body);
        const result = await simulatePayment(agent, body);
        return send(result.status, result.body);
      }
      if (req.method === 'POST' && url.pathname === '/api/agent/buy-api') {
        if (!requireAgentOrAdmin()) return;
        ledger.assertWritable();
        const body = await readBody();
        const { agent, error } = resolveSpendAgent(body);
        if (error) return send(error.status, error.body);
        const result = await handleBuyApi(agent, {
          ...body,
          idempotencyKey: body.idempotencyKey ?? req.headers['idempotency-key'],
        }, principal.role === 'admin' ? 'admin' : `agent:${agent.id}`);
        return send(result.status, result.body);
      }
      const orderMatch = url.pathname.match(/^\/api\/orders\/([\w-]+)(\/(deliver|reconcile))?$/);
      if (orderMatch && (req.method === 'GET' || req.method === 'POST')) {
        if (!requireAgentOrAdmin()) return;
        const order = ledger.getOrder(orderMatch[1]);
        if (!order) return send(404, { error: 'order not found' });
        if (principal.role === 'agent' && order.agentId !== principal.id) {
          return send(403, { error: 'agent credential cannot access another agent\'s order' });
        }
        const actor = principal.role === 'admin' ? 'admin' : `agent:${principal.id}`;
        if (req.method === 'GET') return send(200, { order: orderResult(order) });
        if (orderMatch[3] === 'deliver') {
          const result = await deliverOrder(order, actor);
          return send(result.status, result.body);
        }
        if (orderMatch[3] === 'reconcile') {
          const result = await reconcileOrder(order, actor);
          return send(result.status, result.body);
        }
        return send(404, { error: 'not found' });
      }
      const agentAction = url.pathname.match(/^\/api\/agents\/([\w-]+)\/(policy|freeze|unfreeze|refill)$/);
      if (req.method === 'POST' && agentAction) {
        if (!requireAdmin()) return;
        ledger.assertWritable();
        const agent = ledger.getAgent(agentAction[1]);
        if (!agent) return send(404, { error: `unknown agentId: ${agentAction[1]}` });
        const body = await readBody();
        if (agentAction[2] === 'policy') {
          const policy = createPolicy({ ...agent.policy, ...body });
          ledger.updateAgent(agent.id, { policy });
          log({ kind: 'policy_updated', ...agentTag(agent), actor: principal.id, policy });
          return send(200, { agentId: agent.id, policy });
        }
        if (agentAction[2] === 'freeze' || agentAction[2] === 'unfreeze') {
          const frozen = agentAction[2] === 'unfreeze' ? false : body.frozen !== false;
          ledger.updateAgent(agent.id, { frozen });
          log({
            kind: frozen ? 'agent_frozen' : 'agent_unfrozen',
            ...agentTag(agent), actor: principal.id,
            purpose: frozen
              ? `kill switch: "${agent.name}" frozen, all payments denied`
              : `kill switch released: "${agent.name}" can pay within policy again`,
          });
          return send(200, { agentId: agent.id, frozen });
        }
        const result = await handleRefill(agent, body, principal.id);
        return send(result.status, result.body);
      }
      if (req.method === 'POST' && url.pathname === '/api/policy') {
        if (!requireAdmin()) return;
        ledger.assertWritable();
        const body = await readBody();
        const agent = body.agentId ? ledger.getAgent(body.agentId) : ledger.listAgents()[0];
        if (!agent) return send(404, { error: `unknown agentId: ${body.agentId}` });
        const { agentId: _ignored, ...policyInput } = body;
        const policy = createPolicy({ ...agent.policy, ...policyInput });
        ledger.updateAgent(agent.id, { policy });
        log({ kind: 'policy_updated', ...agentTag(agent), actor: principal.id, policy });
        return send(200, { agentId: agent.id, policy });
      }
      const approvalMatch = url.pathname.match(/^\/api\/approvals\/([\w-]+)\/(approve|reject)$/);
      if (req.method === 'POST' && approvalMatch) {
        if (!requireAdmin()) return;
        const result = await handleApproval(approvalMatch[1], approvalMatch[2], principal.id);
        return send(result.status, result.body);
      }
      return send(404, { error: 'not found' });
    } catch (err) {
      return send(err.status ?? 500, { error: String(err?.message ?? err) });
    }
  });

  // Startup reconciliation for orders left unknown by a previous crash.
  const ready = ledger.readOnly
    ? Promise.resolve([])
    : reconcileUnknownOrders('system').catch(() => []);

  const state = {
    get agents() { return new Map(ledger.listAgents().map((a) => [a.id, a])); },
    get approvals() { return new Map(ledger.listApprovals().map((a) => [a.id, a])); },
    get audit() { return ledger.listAudit(); },
    get policy() { return ledger.listAgents()[0]?.policy; },
    get spentTodayXlm() {
      const agent = ledger.listAgents()[0];
      return agent ? totalsFor(agent.id, XLM_ASSET).spentTodayXlm : 0;
    },
  };

  return { server, state, ledger, authTokens, ready, reconcileUnknownOrders };
}

export async function startServer({
  port = Number(process.env.PORT || 4020),
  host = process.env.HOST || '127.0.0.1',
} = {}) {
  const env = loadEnv();
  // Ensure credentials exist in .env (generated once, mode 600).
  const updates = {};
  if (!env.ADMIN_TOKEN) updates.ADMIN_TOKEN = generateToken('admin');
  if (!env.AGENT_TOKEN) updates.AGENT_TOKEN = generateToken('agent');
  if (Object.keys(updates).length > 0) {
    updateEnvFile(ENV_PATH, updates);
    Object.assign(env, updates);
    console.log('Generated ADMIN_TOKEN / AGENT_TOKEN in local .env (not printed).');
    console.log('Dashboard: paste ADMIN_TOKEN from .env when prompted.');
  }
  const chain = await chainFromEnv(env);
  const dataFile = env.DATA_FILE || process.env.DATA_FILE || join(ROOT, 'data', 'ledger.db');
  const legacyJson = join(ROOT, 'data', 'state.json');
  const { server, ledger } = createApp({
    chain,
    dataFile: !env.DATA_FILE && !process.env.DATA_FILE && existsSync(legacyJson) && !existsSync(dataFile)
      ? legacyJson
      : dataFile,
    auth: { adminToken: env.ADMIN_TOKEN, agentTokens: agentTokensFromEnv(env) },
    merchantUrl: env.MERCHANT_URL || null,
    envPath: ENV_PATH,
  });
  await new Promise((resolve) => server.listen(port, host, resolve));
  console.log(`Allowance402 dashboard: http://${host}:${port}  (chain mode: ${chain.mode})`);
  console.log(`Ledger: ${dataFile}${ledger.migratedFrom ? ` (migrated from ${ledger.migratedFrom}, backup ${ledger.backupPath})` : ''}`);
  if (ledger.readOnly) {
    console.log(`WARNING: ledger read-only — ${ledger.readOnlyReason}. Payments paused.`);
  }
  if (chain.mode === 'mock') {
    console.log('No .env testnet accounts found — running with MOCK chain. Run: npm run setup:testnet');
  }
  return server;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer();
}
