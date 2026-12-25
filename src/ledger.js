// Recoverable SQLite ledger (checklist 02/03/04).
//
// The ledger is the single source of truth for agents, orders, budget
// reservations, approvals, merchant directory, redeemed payment hashes,
// open x402 challenges and the audit log. All money movement is modelled
// as an order row created *before* any chain submission, with a unique
// idempotency key and an active budget reservation, so:
//   - concurrent requests cannot collectively exceed a hard cap (the
//     reservation is inserted in the same IMMEDIATE transaction that
//     checks settled + reserved against the policy), and
//   - a crash or chain timeout never loses or double-counts a payment:
//     unknown orders keep their reservation until reconciliation against
//     the chain settles or definitively fails them.
//
// Storage is node:sqlite (built into Node >= 22.5) — no native dependency.
// Legacy JSON state (data/state.json) is migrated on first open: the JSON
// file is backed up first, then imported, and spent/pending totals are
// preserved as synthetic settled/pending orders so balances reconcile.
// A corrupt database or corrupt legacy JSON puts the ledger in read-only
// mode: reads keep working where possible, payments pause (503), and an
// admin must restore a backup + reconcile before paying again.
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { assetKey, XLM_ASSET } from './assets.js';
import { createPolicy } from './policy.js';

export const LEDGER_VERSION = 3;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, policy_json TEXT NOT NULL,
  frozen INTEGER NOT NULL DEFAULT 0, hot_cap_minor INTEGER NOT NULL,
  wallet_mode TEXT NOT NULL DEFAULT 'independent', public_key TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS merchants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL,
  category TEXT NOT NULL, service TEXT NOT NULL DEFAULT '',
  asset_code TEXT NOT NULL DEFAULT 'XLM', asset_issuer TEXT,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
  UNIQUE(address, category, service)
);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  kind TEXT NOT NULL DEFAULT 'payment',
  status TEXT NOT NULL,
  decision TEXT,
  amount_minor INTEGER NOT NULL,
  asset_code TEXT NOT NULL, asset_issuer TEXT, asset_decimals INTEGER NOT NULL,
  network TEXT NOT NULL,
  recipient TEXT NOT NULL, category TEXT, purpose TEXT, memo TEXT,
  task_id TEXT, merchant_id TEXT,
  quote_json TEXT, approval_id TEXT, purchase_contract_json TEXT,
  authorization_id TEXT, authorization_version INTEGER, authorization_json TEXT,
  tx_hash TEXT UNIQUE, explorer_url TEXT, fee_minor INTEGER,
  fee_estimated_minor INTEGER, fee_actual_minor INTEGER,
  fee_asset TEXT, fee_status TEXT,
  reasons_json TEXT, delivery_json TEXT, actor TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, settled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_agent ON orders(agent_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_settled ON orders(agent_id, settled_at);
CREATE TABLE IF NOT EXISTS reservations (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  agent_id TEXT NOT NULL, amount_minor INTEGER NOT NULL,
  asset_code TEXT NOT NULL, asset_issuer TEXT,
  status TEXT NOT NULL DEFAULT 'active', -- active | settled | released
  -- Budget-period attribution: the day/month this reservation counts
  -- against. Starts at order creation; owner approval of a cross-period
  -- order migrates it to the approval time (guide 03). NULL on legacy
  -- rows means "order creation time" (backfilled on open).
  attributed_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_authorizations (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  authorizer TEXT NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  task_id TEXT NOT NULL,
  merchant_id TEXT, merchant_address TEXT,
  resource TEXT,
  network TEXT NOT NULL, asset_code TEXT NOT NULL, asset_issuer TEXT,
  per_purchase_cap_minor INTEGER NOT NULL,
  total_cap_minor INTEGER NOT NULL,
  valid_from TEXT NOT NULL, expires_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active', -- active | revoked
  confirmed_by TEXT, confirmed_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_auth_agent ON task_authorizations(agent_id, status);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  agent_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  reasons_json TEXT, created_at TEXT NOT NULL,
  decided_at TEXT, decided_by TEXT
);
CREATE TABLE IF NOT EXISTS challenges (
  memo TEXT PRIMARY KEY, quote_json TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0, expires_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS used_tx (
  hash TEXT PRIMARY KEY, order_id TEXT, redeemed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS alert_acks (
  alert_id TEXT PRIMARY KEY, acked_by TEXT, acked_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  at TEXT NOT NULL, kind TEXT NOT NULL, agent_id TEXT, actor TEXT,
  order_id TEXT, payload_json TEXT NOT NULL
);
`;

const nowIso = () => new Date().toISOString();
export const newId = (prefix) => `${prefix}-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;

function rowToOrder(row) {
  if (!row) return null;
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    agentId: row.agent_id,
    kind: row.kind,
    status: row.status,
    decision: row.decision,
    amountMinor: row.amount_minor,
    amount: row.amount_minor / 10 ** row.asset_decimals,
    asset: {
      code: row.asset_code,
      issuer: row.asset_issuer,
      decimals: row.asset_decimals,
      network: row.network,
    },
    recipient: row.recipient,
    category: row.category,
    purpose: row.purpose,
    memo: row.memo,
    taskId: row.task_id,
    merchantId: row.merchant_id,
    quote: row.quote_json ? JSON.parse(row.quote_json) : null,
    purchaseContract: row.purchase_contract_json ? JSON.parse(row.purchase_contract_json) : null,
    authorizationId: row.authorization_id ?? null,
    authorizationVersion: row.authorization_version ?? null,
    // Snapshot of the user-confirmed task authorization terms + the
    // server decision reasons at order time (null for legacy purchases).
    authorization: row.authorization_json ? JSON.parse(row.authorization_json) : null,
    approvalId: row.approval_id,
    hash: row.tx_hash,
    explorerUrl: row.explorer_url,
    feeMinor: row.fee_minor,
    feeEstimatedMinor: row.fee_estimated_minor ?? null,
    feeActualMinor: row.fee_actual_minor ?? null,
    feeAsset: row.fee_asset ?? null,
    feeStatus: row.fee_status ?? (row.fee_minor != null ? 'estimated' : null),
    reasons: row.reasons_json ? JSON.parse(row.reasons_json) : [],
    delivery: row.delivery_json ? JSON.parse(row.delivery_json) : null,
    actor: row.actor,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    settledAt: row.settled_at,
  };
}

function rowToAgent(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    policy: createPolicy(JSON.parse(row.policy_json)), // fills defaults for legacy policies
    frozen: Boolean(row.frozen),
    hotWalletCapXlm: row.hot_cap_minor / 1e7,
    hotCapMinor: row.hot_cap_minor,
    walletMode: row.wallet_mode,
    publicKey: row.public_key,
    createdAt: row.created_at,
  };
}

function rowToAuthorization(row) {
  if (!row) return null;
  return {
    id: row.id,
    version: row.version,
    authorizer: row.authorizer,
    agentId: row.agent_id,
    taskId: row.task_id,
    merchantId: row.merchant_id,
    merchantAddress: row.merchant_address,
    resource: row.resource,
    network: row.network,
    asset: {
      code: row.asset_code, issuer: row.asset_issuer, decimals: 7,
      network: row.network,
    },
    assetCode: row.asset_code,
    assetIssuer: row.asset_issuer,
    perPurchaseCapMinor: row.per_purchase_cap_minor,
    totalCapMinor: row.total_cap_minor,
    validFrom: row.valid_from,
    expiresAt: row.expires_at,
    status: row.status,
    confirmedBy: row.confirmed_by,
    confirmedAt: row.confirmed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class Ledger {
  /**
   * @param {string|null} filePath SQLite path, legacy .json path (migrated),
   *   or null for in-memory (tests).
   */
  constructor(filePath) {
    this.filePath = filePath ?? null;
    this.readOnly = false;
    this.readOnlyReason = null;
    this.migratedFrom = null;
    this.backupPath = null;
    this.db = null;
    this._open();
  }

  _dbPath() {
    if (!this.filePath) return ':memory:';
    return this.filePath.endsWith('.json')
      ? this.filePath.replace(/\.json$/, '.db')
      : this.filePath;
  }

  _open() {
    const dbPath = this._dbPath();
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });

    // Legacy JSON migration: only when no SQLite ledger exists yet.
    let legacy = null;
    if (this.filePath?.endsWith('.json') && existsSync(this.filePath) && !existsSync(dbPath)) {
      try {
        legacy = JSON.parse(readFileSync(this.filePath, 'utf8'));
        if (!legacy || !Array.isArray(legacy.agents)) throw new Error('unexpected state shape');
      } catch (err) {
        // Corrupt legacy state: read-only, payments paused. The file is
        // left untouched for inspection/recovery (checklist 02).
        this.readOnly = true;
        this.readOnlyReason = `legacy state file is corrupt: ${err.message}`;
        this.db = new DatabaseSync(':memory:');
        this.db.exec(SCHEMA);
        return;
      }
      // Backup before migrating — recovery always has the original JSON.
      this.backupPath = `${this.filePath}.bak-${Date.now()}`;
      copyFileSync(this.filePath, this.backupPath);
      this.migratedFrom = this.filePath;
    }

    try {
      this.db = new DatabaseSync(dbPath);
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      const integrity = this.db.prepare('PRAGMA integrity_check').get();
      if (integrity && Object.values(integrity)[0] !== 'ok') {
        throw new Error(`integrity_check: ${Object.values(integrity)[0]}`);
      }
      this.db.exec(SCHEMA);
      this._migrateColumns();
      this.db
        .prepare('INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)')
        .run('version', String(LEDGER_VERSION));
    } catch (err) {
      // Corrupt SQLite file: keep it in place, serve read-only from an
      // empty in-memory schema, and pause all payments until recovery.
      try { this.db?.close(); } catch { /* already broken */ }
      this.readOnly = true;
      this.readOnlyReason = `ledger database is corrupt: ${err.message}`;
      this.db = new DatabaseSync(':memory:');
      this.db.exec(SCHEMA);
      return;
    }

    if (legacy) this._importLegacy(legacy);
  }

  /** Add columns introduced after a ledger was created; backfill defaults. */
  _migrateColumns() {
    // v0.3.0 fee columns on pre-existing ledgers (04).
    const orderCols = this.db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
    for (const [col, type] of [['fee_estimated_minor','INTEGER'],['fee_actual_minor','INTEGER'],['fee_asset','TEXT'],['fee_status','TEXT']]) {
      if (!orderCols.includes(col)) this.db.exec(`ALTER TABLE orders ADD COLUMN ${col} ${type}`);
    }
    // Purchase contract (guide 04): bound per-order buying conditions.
    if (!orderCols.includes('purchase_contract_json')) {
      this.db.exec('ALTER TABLE orders ADD COLUMN purchase_contract_json TEXT');
    }
    // User-confirmed task authorization (04): the task_authorizations
    // table itself is CREATE TABLE IF NOT EXISTS in SCHEMA, so old
    // ledgers gain it on open; orders gain the bound authorization
    // id/version/snapshot columns here.
    for (const [col, type] of [['authorization_id','TEXT'],['authorization_version','INTEGER'],['authorization_json','TEXT']]) {
      if (!orderCols.includes(col)) this.db.exec(`ALTER TABLE orders ADD COLUMN ${col} ${type}`);
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_orders_authorization ON orders(authorization_id, status)');
    // Reservation attribution (guide 03): legacy rows default to the
    // order's creation time.
    const resCols = this.db.prepare('PRAGMA table_info(reservations)').all().map((c) => c.name);
    if (!resCols.includes('attributed_at')) {
      this.db.exec('ALTER TABLE reservations ADD COLUMN attributed_at TEXT');
    }
    this.db.exec(
      `UPDATE reservations SET attributed_at = COALESCE(
         (SELECT created_at FROM orders WHERE orders.id = reservations.order_id),
         created_at)
       WHERE attributed_at IS NULL`,
    );
  }

  _importLegacy(legacy) {
    const at = nowIso();
    this.tx(() => {
      for (const saved of legacy.agents) {
        this.db.prepare(
          `INSERT OR IGNORE INTO agents(id,name,policy_json,frozen,hot_cap_minor,wallet_mode,public_key,created_at)
           VALUES (?,?,?,?,?,?,?,?)`,
        ).run(
          saved.id, saved.name, JSON.stringify(saved.policy), saved.frozen ? 1 : 0,
          Math.round((saved.hotWalletCapXlm ?? 100) * 1e7), 'shared', null,
          saved.createdAt ?? at,
        );
        // Preserve spent-today as a synthetic settled order so daily totals
        // reconcile exactly across the migration.
        const spentMinor = Math.round((saved.spentTodayXlm ?? 0) * 1e7);
        if (spentMinor > 0) {
          const orderId = newId('ord-migrated');
          this.db.prepare(
            `INSERT INTO orders(id,idempotency_key,agent_id,kind,status,decision,amount_minor,
               asset_code,asset_issuer,asset_decimals,network,recipient,category,purpose,
               created_at,updated_at,settled_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          ).run(
            orderId, `migrated-spent-${saved.id}-${saved.spentDate ?? at.slice(0, 10)}`,
            saved.id, 'migration', 'settled', 'approved', spentMinor,
            'XLM', null, 7, XLM_ASSET.network, 'migration', 'migration',
            'spent-today carried over from JSON state migration',
            at, at, `${saved.spentDate ?? at.slice(0, 10)}T00:00:00.000Z`,
          );
        }
      }
      for (const approval of legacy.approvals ?? []) {
        if (approval.status !== 'pending') continue;
        const req = approval.request ?? {};
        const orderId = newId('ord-migrated');
        const amountMinor = Math.round((req.amountXlm ?? 0) * 1e7);
        this.db.prepare(
          `INSERT INTO orders(id,idempotency_key,agent_id,kind,status,decision,amount_minor,
             asset_code,asset_issuer,asset_decimals,network,recipient,category,purpose,memo,
             approval_id,reasons_json,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          orderId, `migrated-approval-${approval.id}`, approval.agentId, 'payment',
          'pending_approval', 'needs_approval', amountMinor, 'XLM', null, 7,
          XLM_ASSET.network, req.recipient ?? '', req.category ?? null,
          req.purpose ?? null, req.memo ?? null, approval.id,
          JSON.stringify(approval.reasons ?? []), approval.createdAt ?? at, at,
        );
        this.db.prepare(
          `INSERT INTO approvals(id,order_id,agent_id,status,reasons_json,created_at)
           VALUES (?,?,?,?,?,?)`,
        ).run(approval.id, orderId, approval.agentId, 'pending',
          JSON.stringify(approval.reasons ?? []), approval.createdAt ?? at);
        this.db.prepare(
          `INSERT INTO reservations(order_id,agent_id,amount_minor,asset_code,asset_issuer,status,attributed_at,created_at,updated_at)
           VALUES (?,?,?,?,?,'active',?,?,?)`,
        ).run(orderId, approval.agentId, amountMinor, 'XLM', null, approval.createdAt ?? at, at, at);
      }
      for (const hash of legacy.usedTxHashes ?? []) {
        this.db.prepare('INSERT OR IGNORE INTO used_tx(hash,redeemed_at) VALUES (?,?)').run(hash, at);
      }
      for (const [memo, challenge] of Object.entries(legacy.challenges ?? {})) {
        this.db.prepare(
          'INSERT OR IGNORE INTO challenges(memo,quote_json,used,created_at) VALUES (?,?,?,?)',
        ).run(memo, JSON.stringify(challenge), challenge.used ? 1 : 0, at);
      }
      // Audit history, oldest first so seq order matches chronology.
      for (const entry of [...(legacy.audit ?? [])].reverse()) {
        this.db.prepare(
          'INSERT OR IGNORE INTO audit(id,at,kind,agent_id,actor,payload_json) VALUES (?,?,?,?,?,?)',
        ).run(entry.id ?? newId('evt'), entry.at ?? at, entry.kind ?? 'event',
          entry.agentId ?? null, entry.actor ?? null, JSON.stringify(entry));
      }
    });
  }

  /** Run fn in an IMMEDIATE transaction (serialises writers). */
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* no tx */ }
      throw err;
    }
  }

  assertWritable() {
    if (this.readOnly) {
      const err = new Error(
        `ledger is read-only (${this.readOnlyReason}); payments are paused until an admin restores a backup and reconciles`,
      );
      err.code = 'LEDGER_READ_ONLY';
      err.status = 503;
      throw err;
    }
  }

  // ---- agents -------------------------------------------------------------
  listAgents() {
    return this.db.prepare('SELECT * FROM agents ORDER BY created_at, id').all().map(rowToAgent);
  }
  getAgent(id) {
    return rowToAgent(this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id));
  }
  insertAgent(agent) {
    this.assertWritable();
    this.db.prepare(
      `INSERT INTO agents(id,name,policy_json,frozen,hot_cap_minor,wallet_mode,public_key,created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(agent.id, agent.name, JSON.stringify(agent.policy), agent.frozen ? 1 : 0,
      agent.hotCapMinor, agent.walletMode ?? 'independent', agent.publicKey ?? null,
      agent.createdAt ?? nowIso());
    return this.getAgent(agent.id);
  }
  updateAgent(id, patch) {
    this.assertWritable();
    const agent = this.getAgent(id);
    if (!agent) return null;
    const next = { ...agent, ...patch };
    this.db.prepare(
      `UPDATE agents SET name=?, policy_json=?, frozen=?, hot_cap_minor=?,
         wallet_mode=?, public_key=? WHERE id=?`,
    ).run(next.name, JSON.stringify(next.policy), next.frozen ? 1 : 0,
      next.hotCapMinor ?? Math.round(next.hotWalletCapXlm * 1e7),
      next.walletMode, next.publicKey ?? null, id);
    return this.getAgent(id);
  }

  // ---- merchants ----------------------------------------------------------
  listMerchants() {
    return this.db.prepare('SELECT * FROM merchants WHERE active = 1 ORDER BY created_at').all()
      .map((r) => ({
        id: r.id, name: r.name, address: r.address, category: r.category,
        service: r.service,
        asset: { code: r.asset_code, issuer: r.asset_issuer, decimals: 7, network: XLM_ASSET.network },
        createdAt: r.created_at,
      }));
  }
  insertMerchant(merchant) {
    this.assertWritable();
    const id = merchant.id ?? newId('merch');
    this.db.prepare(
      `INSERT INTO merchants(id,name,address,category,service,asset_code,asset_issuer,active,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)
       ON CONFLICT(address,category,service) DO UPDATE SET name=excluded.name, active=1`,
    ).run(id, merchant.name, merchant.address, merchant.category, merchant.service ?? '',
      merchant.asset?.code ?? 'XLM', merchant.asset?.issuer ?? null, 1, nowIso());
    return this.listMerchants().find(
      (m) => m.address === merchant.address && m.category === merchant.category && m.service === (merchant.service ?? ''),
    );
  }

  // ---- orders / reservations ---------------------------------------------
  getOrder(id) {
    return rowToOrder(this.db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
  }
  getOrderByIdempotencyKey(key) {
    return rowToOrder(
      this.db.prepare('SELECT * FROM orders WHERE idempotency_key = ?').get(key),
    );
  }
  listOrders({ agentId = null, limit = 200 } = {}) {
    const rows = agentId
      ? this.db.prepare('SELECT * FROM orders WHERE agent_id = ? ORDER BY created_at DESC LIMIT ?').all(agentId, limit)
      : this.db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT ?').all(limit);
    return rows.map(rowToOrder);
  }

  /**
   * Settled + reserved totals for an agent/asset over a window.
   * window: {day: 'YYYY-MM-DD'} | {month: 'YYYY-MM'} | {taskId} | {}
   * Reserved counts active reservations *attributed* to the window
   * (day/month; legacy rows fall back to order creation) or attached to
   * the task; settled counts by settled_at.
   */
  totals(agentId, asset, window = {}) {
    const key = assetKey(asset);
    // excludeOrderId: drop one order (and its reservation) by ID, so an
    // approval re-check never subtracts another order's reservation when
    // the approved order was created in a previous period (v0.3.0 01).
    const excl = window.excludeOrderId ?? null;
    const settled = this.db.prepare(
      `SELECT COALESCE(SUM(amount_minor),0) AS total FROM orders
       WHERE agent_id = ? AND status IN ('settled','delivered','paid_pending_delivery')
         AND (CASE WHEN asset_issuer IS NULL THEN asset_code ELSE asset_code || ':' || asset_issuer END) = ?
         ${window.day ? "AND substr(settled_at,1,10) = ?" : ''}
         ${window.month ? "AND substr(settled_at,1,7) = ?" : ''}
         ${window.taskId ? 'AND task_id = ?' : ''}
         ${excl ? 'AND id != ?' : ''}`,
    ).get(agentId, key, ...(window.day ? [window.day] : []),
      ...(window.month ? [window.month] : []), ...(window.taskId ? [window.taskId] : []),
      ...(excl ? [excl] : []));
    const reserved = this.db.prepare(
      `SELECT COALESCE(SUM(r.amount_minor),0) AS total FROM reservations r
       JOIN orders o ON o.id = r.order_id
       WHERE r.agent_id = ? AND r.status = 'active'
         AND (CASE WHEN r.asset_issuer IS NULL THEN r.asset_code ELSE r.asset_code || ':' || r.asset_issuer END) = ?
         ${window.day ? "AND substr(COALESCE(r.attributed_at, o.created_at),1,10) = ?" : ''}
         ${window.month ? "AND substr(COALESCE(r.attributed_at, o.created_at),1,7) = ?" : ''}
         ${window.taskId ? 'AND o.task_id = ?' : ''}
         ${excl ? 'AND r.order_id != ?' : ''}`,
    ).get(agentId, key, ...(window.day ? [window.day] : []),
      ...(window.month ? [window.month] : []), ...(window.taskId ? [window.taskId] : []),
      ...(excl ? [excl] : []));
    return { settledMinor: settled.total, reservedMinor: reserved.total };
  }

  /** Total active reservations across agents (shared-wallet bound, 06). */
  totalReservedMinor(asset, agentId = null) {
    const row = agentId
      ? this.db.prepare(
          `SELECT COALESCE(SUM(amount_minor),0) AS total FROM reservations
           WHERE status='active' AND agent_id=? AND asset_code=? AND asset_issuer IS ?`,
        ).get(agentId, asset.code, asset.issuer)
      : this.db.prepare(
          `SELECT COALESCE(SUM(amount_minor),0) AS total FROM reservations
           WHERE status='active' AND asset_code=? AND asset_issuer IS ?`,
        ).get(asset.code, asset.issuer);
    return row.total;
  }

  insertOrder(order) {
    const at = order.createdAt ?? nowIso();
    this.db.prepare(
      `INSERT INTO orders(id,idempotency_key,agent_id,kind,status,decision,amount_minor,
         asset_code,asset_issuer,asset_decimals,network,recipient,category,purpose,memo,
         task_id,merchant_id,quote_json,approval_id,purchase_contract_json,
         authorization_id,authorization_version,authorization_json,
         reasons_json,actor,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      order.id, order.idempotencyKey, order.agentId, order.kind ?? 'payment',
      order.status, order.decision ?? null, order.amountMinor,
      order.asset.code, order.asset.issuer, order.asset.decimals, order.asset.network,
      order.recipient, order.category ?? null, order.purpose ?? null, order.memo ?? null,
      order.taskId ?? null, order.merchantId ?? null,
      order.quote ? JSON.stringify(order.quote) : null, order.approvalId ?? null,
      order.purchaseContract ? JSON.stringify(order.purchaseContract) : null,
      order.authorizationId ?? null, order.authorizationVersion ?? null,
      order.authorization ? JSON.stringify(order.authorization) : null,
      JSON.stringify(order.reasons ?? []), order.actor ?? null, at, at,
    );
    return this.getOrder(order.id);
  }

  updateOrder(id, patch) {
    const fields = {
      status: 'status', decision: 'decision', approvalId: 'approval_id',
      hash: 'tx_hash', explorerUrl: 'explorer_url', feeMinor: 'fee_minor',
      feeEstimatedMinor: 'fee_estimated_minor', feeActualMinor: 'fee_actual_minor',
      feeAsset: 'fee_asset', feeStatus: 'fee_status',
      settledAt: 'settled_at', memo: 'memo',
    };
    const sets = [];
    const values = [];
    for (const [key, column] of Object.entries(fields)) {
      if (patch[key] !== undefined) { sets.push(`${column} = ?`); values.push(patch[key]); }
    }
    if (patch.reasons !== undefined) { sets.push('reasons_json = ?'); values.push(JSON.stringify(patch.reasons)); }
    if (patch.delivery !== undefined) { sets.push('delivery_json = ?'); values.push(JSON.stringify(patch.delivery)); }
    if (patch.quote !== undefined) { sets.push('quote_json = ?'); values.push(JSON.stringify(patch.quote)); }
    if (patch.purchaseContract !== undefined) { sets.push('purchase_contract_json = ?'); values.push(patch.purchaseContract ? JSON.stringify(patch.purchaseContract) : null); }
    if (patch.authorizationId !== undefined) { sets.push('authorization_id = ?'); values.push(patch.authorizationId); }
    if (patch.authorizationVersion !== undefined) { sets.push('authorization_version = ?'); values.push(patch.authorizationVersion); }
    if (patch.authorization !== undefined) { sets.push('authorization_json = ?'); values.push(patch.authorization ? JSON.stringify(patch.authorization) : null); }
    sets.push('updated_at = ?');
    values.push(nowIso(), id);
    this.db.prepare(`UPDATE orders SET ${sets.join(', ')} WHERE id = ?`).run(...values);
    return this.getOrder(id);
  }

  /** Atomic status transition; returns true only for the winning caller. */
  transitionOrder(id, fromStatuses, toStatus) {
    const placeholders = fromStatuses.map(() => '?').join(',');
    const result = this.db.prepare(
      `UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND status IN (${placeholders})`,
    ).run(toStatus, nowIso(), id, ...fromStatuses);
    return result.changes === 1;
  }

  insertReservation(order) {
    const at = nowIso();
    // Attribution starts at order creation (the caller's clock, which may
    // be injected in tests), not at wall-clock insert time.
    const attributedAt = order.createdAt ?? at;
    this.db.prepare(
      `INSERT INTO reservations(order_id,agent_id,amount_minor,asset_code,asset_issuer,status,attributed_at,created_at,updated_at)
       VALUES (?,?,?,?,?,'active',?,?,?)`,
    ).run(order.id, order.agentId, order.amountMinor, order.asset.code, order.asset.issuer, attributedAt, at, at);
  }

  getReservation(orderId) {
    const row = this.db.prepare('SELECT * FROM reservations WHERE order_id = ?').get(orderId);
    if (!row) return null;
    return {
      orderId: row.order_id, agentId: row.agent_id, amountMinor: row.amount_minor,
      status: row.status,
      attributedAt: row.attributed_at ?? this.getOrder(orderId)?.createdAt ?? row.created_at,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  /**
   * Move an active reservation's budget attribution to a new period.
   * Called inside the approval transaction so the hard-cap check, the
   * approval state change and the attribution move commit together;
   * the chain call happens after commit (guide 03).
   */
  migrateReservationAttribution(orderId, attributedAt) {
    const result = this.db.prepare(
      "UPDATE reservations SET attributed_at = ?, updated_at = ? WHERE order_id = ? AND status = 'active'",
    ).run(attributedAt, nowIso(), orderId);
    return result.changes === 1;
  }

  setReservationStatus(orderId, status) {
    this.db.prepare(
      'UPDATE reservations SET status = ?, updated_at = ? WHERE order_id = ? AND status = ?',
    ).run(status, nowIso(), orderId, 'active');
  }


  // ---- task authorizations (user-confirmed, 04) ---------------------------
  insertAuthorization(auth) {
    this.assertWritable();
    const at = auth.createdAt ?? nowIso();
    this.db.prepare(
      `INSERT INTO task_authorizations(id,version,authorizer,agent_id,task_id,
         merchant_id,merchant_address,resource,network,asset_code,asset_issuer,
         per_purchase_cap_minor,total_cap_minor,valid_from,expires_at,status,
         confirmed_by,confirmed_at,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      auth.id, auth.version ?? 1, auth.authorizer, auth.agentId, auth.taskId,
      auth.merchantId ?? null, auth.merchantAddress ?? null, auth.resource ?? null,
      auth.network, auth.asset.code, auth.asset.issuer ?? null,
      auth.perPurchaseCapMinor, auth.totalCapMinor, auth.validFrom, auth.expiresAt,
      auth.status ?? 'active', auth.confirmedBy ?? null, auth.confirmedAt ?? at,
      at, auth.updatedAt ?? at,
    );
    return this.getAuthorization(auth.id);
  }
  getAuthorization(id) {
    if (!id) return null;
    return rowToAuthorization(
      this.db.prepare('SELECT * FROM task_authorizations WHERE id = ?').get(id),
    );
  }
  listAuthorizations({ agentId = null } = {}) {
    const rows = agentId
      ? this.db.prepare('SELECT * FROM task_authorizations WHERE agent_id = ? ORDER BY created_at DESC, id').all(agentId)
      : this.db.prepare('SELECT * FROM task_authorizations ORDER BY created_at DESC, id').all();
    return rows.map(rowToAuthorization);
  }
  /** Patch mutable authorization terms (reconfirm/revoke). Caller validates. */
  updateAuthorization(id, patch) {
    this.assertWritable();
    const fields = {
      version: 'version', authorizer: 'authorizer', taskId: 'task_id',
      merchantId: 'merchant_id', merchantAddress: 'merchant_address',
      resource: 'resource',
      perPurchaseCapMinor: 'per_purchase_cap_minor',
      totalCapMinor: 'total_cap_minor',
      validFrom: 'valid_from', expiresAt: 'expires_at', status: 'status',
      confirmedBy: 'confirmed_by', confirmedAt: 'confirmed_at',
    };
    const sets = [];
    const values = [];
    for (const [key, column] of Object.entries(fields)) {
      if (patch[key] !== undefined) { sets.push(`${column} = ?`); values.push(patch[key]); }
    }
    if (patch.asset !== undefined) {
      sets.push('asset_code = ?', 'asset_issuer = ?', 'network = ?');
      values.push(patch.asset.code, patch.asset.issuer ?? null, patch.asset.network);
    }
    sets.push('updated_at = ?');
    values.push(patch.updatedAt ?? nowIso(), id);
    const result = this.db.prepare(
      `UPDATE task_authorizations SET ${sets.join(', ')} WHERE id = ?`,
    ).run(...values);
    return result.changes === 1 ? this.getAuthorization(id) : null;
  }
  /**
   * Cumulative usage of one authorization: settled orders
   * (settled/delivered/paid_pending_delivery) + active reservations,
   * each order counted once (a settled order's reservation is no longer
   * active; delivery retry never re-counts). excludeOrderId drops one
   * order (approval re-check excludes the order being approved, whose
   * reservation already holds its share of the total).
   */
  authorizationUsage(authorizationId, excludeOrderId = null) {
    const excl = excludeOrderId ?? null;
    const settled = this.db.prepare(
      `SELECT COALESCE(SUM(amount_minor),0) AS total FROM orders
       WHERE authorization_id = ?
         AND status IN ('settled','delivered','paid_pending_delivery')
         ${excl ? 'AND id != ?' : ''}`,
    ).get(authorizationId, ...(excl ? [excl] : []));
    const reserved = this.db.prepare(
      `SELECT COALESCE(SUM(r.amount_minor),0) AS total FROM reservations r
       JOIN orders o ON o.id = r.order_id
       WHERE o.authorization_id = ? AND r.status = 'active'
         ${excl ? 'AND r.order_id != ?' : ''}`,
    ).get(authorizationId, ...(excl ? [excl] : []));
    return {
      settledMinor: settled.total,
      reservedMinor: reserved.total,
      usedMinor: settled.total + reserved.total,
    };
  }

  // ---- approvals ----------------------------------------------------------
  insertApproval(approval) {
    this.db.prepare(
      `INSERT INTO approvals(id,order_id,agent_id,status,reasons_json,created_at)
       VALUES (?,?,?,'pending',?,?)`,
    ).run(approval.id, approval.orderId, approval.agentId,
      JSON.stringify(approval.reasons ?? []), approval.createdAt ?? nowIso());
    return this.getApproval(approval.id);
  }
  getApproval(id) {
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
    if (!row) return null;
    return {
      id: row.id, orderId: row.order_id, agentId: row.agent_id, status: row.status,
      reasons: row.reasons_json ? JSON.parse(row.reasons_json) : [],
      createdAt: row.created_at, decidedAt: row.decided_at, decidedBy: row.decided_by,
      order: this.getOrder(row.order_id),
    };
  }
  listApprovals() {
    return this.db.prepare('SELECT id FROM approvals ORDER BY created_at DESC').all()
      .map((r) => this.getApproval(r.id));
  }
  /** Exactly one caller wins a pending approval transition (03). */
  transitionApproval(id, toStatus, decidedBy) {
    const result = this.db.prepare(
      `UPDATE approvals SET status = ?, decided_at = ?, decided_by = ?
       WHERE id = ? AND status = 'pending'`,
    ).run(toStatus, nowIso(), decidedBy ?? null, id);
    return result.changes === 1;
  }
  reopenApproval(id) {
    this.db.prepare(
      "UPDATE approvals SET status='pending', decided_at=NULL, decided_by=NULL WHERE id=?",
    ).run(id);
  }

  // ---- challenges / replay ------------------------------------------------
  saveChallenge(memo, quote, expiresAt) {
    this.db.prepare(
      `INSERT INTO challenges(memo,quote_json,used,expires_at,created_at) VALUES (?,?,0,?,?)
       ON CONFLICT(memo) DO UPDATE SET quote_json=excluded.quote_json, expires_at=excluded.expires_at`,
    ).run(memo, JSON.stringify(quote), expiresAt ?? null, nowIso());
  }
  getChallenge(memo) {
    const row = this.db.prepare('SELECT * FROM challenges WHERE memo = ?').get(memo);
    if (!row) return null;
    return { memo: row.memo, quote: JSON.parse(row.quote_json), used: Boolean(row.used), expiresAt: row.expires_at };
  }
  listChallenges() {
    return this.db.prepare('SELECT memo FROM challenges').all().map((r) => this.getChallenge(r.memo));
  }
  markChallengeUsed(memo) {
    this.db.prepare('UPDATE challenges SET used = 1 WHERE memo = ?').run(memo);
  }
  isTxUsed(hash) {
    return Boolean(this.db.prepare('SELECT hash FROM used_tx WHERE hash = ?').get(hash));
  }
  markTxUsed(hash, orderId = null) {
    const result = this.db.prepare(
      'INSERT OR IGNORE INTO used_tx(hash,order_id,redeemed_at) VALUES (?,?,?)',
    ).run(hash, orderId, nowIso());
    return result.changes === 1;
  }

  // ---- audit --------------------------------------------------------------
  audit(entry) {
    const id = entry.id ?? newId('evt');
    const at = entry.at ?? nowIso();
    const payload = { ...entry, id, at };
    this.db.prepare(
      'INSERT INTO audit(id,at,kind,agent_id,actor,order_id,payload_json) VALUES (?,?,?,?,?,?,?)',
    ).run(id, at, entry.kind, entry.agentId ?? null, entry.actor ?? null,
      entry.orderId ?? null, JSON.stringify(payload));
    return payload;
  }
  listAudit(limit = 500) {
    return this.db.prepare('SELECT payload_json FROM audit ORDER BY seq DESC LIMIT ?')
      .all(limit).map((r) => JSON.parse(r.payload_json));
  }

  // ---- recovery / reconciliation -----------------------------------------
  /**
   * Restore from a backup (legacy JSON or SQLite file) and reconcile.
   * Only valid in read-only mode. Returns reconciliation totals; payments
   * stay paused until this succeeds (checklist 02).
   */
  recover(backupPath) {
    if (!this.readOnly) throw new Error('ledger is not read-only; recovery not needed');
    if (!backupPath || !existsSync(backupPath)) {
      throw new Error(`backup not found: ${backupPath}`);
    }
    const dbPath = this._dbPath();
    // Quarantine the corrupt file instead of deleting evidence.
    const quarantine = `${dbPath}.corrupt-${Date.now()}`;
    try { this.db.close(); } catch { /* ignore */ }
    if (dbPath !== ':memory:' && existsSync(dbPath)) renameSync(dbPath, quarantine);
    if (this.filePath?.endsWith('.json') && existsSync(this.filePath)) {
      renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
    }
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(dbPath + suffix)) renameSync(dbPath + suffix, quarantine + suffix);
    }
    if (backupPath.endsWith('.json')) {
      const legacy = JSON.parse(readFileSync(backupPath, 'utf8'));
      if (!legacy || !Array.isArray(legacy.agents)) throw new Error('backup JSON has unexpected shape');
      this.db = new DatabaseSync(dbPath);
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      this.db.exec(SCHEMA);
      this._migrateColumns();
      this._importLegacy(legacy);
    } else {
      copyFileSync(backupPath, dbPath);
      this.db = new DatabaseSync(dbPath);
      this.db.exec(SCHEMA);
      this._migrateColumns();
    }
    const report = this.reconcile();
    this.readOnly = false;
    this.readOnlyReason = null;
    return { quarantined: quarantine, ...report };
  }

  ackAlert(alertId, actor) {
    this.db.prepare('INSERT OR REPLACE INTO alert_acks(alert_id, acked_by, acked_at) VALUES (?,?,?)')
      .run(alertId, actor, nowIso());
  }
  listAlertAcks() {
    return new Map(this.db.prepare('SELECT * FROM alert_acks').all()
      .map((r) => [r.alert_id, { ackedBy: r.acked_by, ackedAt: r.acked_at }]));
  }

  /** Cross-check reservations vs orders; returns totals for the operator. */
  reconcile() {
    const agents = this.listAgents();
    const perAgent = agents.map((agent) => {
      const day = nowIso().slice(0, 10);
      const totals = this.totals(agent.id, XLM_ASSET, { day });
      const pending = this.db.prepare(
        "SELECT COUNT(*) AS n FROM approvals WHERE agent_id=? AND status='pending'",
      ).get(agent.id).n;
      return {
        agentId: agent.id,
        settledTodayMinor: totals.settledMinor,
        reservedMinor: totals.reservedMinor,
        pendingApprovals: pending,
      };
    });
    const orphanReservations = this.db.prepare(
      `SELECT COUNT(*) AS n FROM reservations r LEFT JOIN orders o ON o.id = r.order_id
       WHERE r.status='active' AND (o.id IS NULL OR o.status IN ('denied','rejected','failed','expired','cancelled'))`,
    ).get().n;
    return { agents: perAgent, orphanReservations, ok: orphanReservations === 0 };
  }

  close() {
    try { this.db?.close(); } catch { /* already closed */ }
  }
}
