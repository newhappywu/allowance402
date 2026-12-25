// Anomaly consumption alerts (v0.3.0 checklist 10). Alert-only: nothing
// here blocks payments. Pure evaluation over order rows so normal/abnormal
// replays can be tested and false positives measured before any future
// "route to approval" enforcement.
import { createHash } from 'node:crypto';

export const DEFAULT_ANOMALY_CONFIG = Object.freeze({
  duplicateWindowMinutes: 10, // same agent+recipient+amount+asset repeats
  frequencyWindowMinutes: 60,
  frequencyMaxOrders: 20, // per agent+merchant in window
  quoteIncreaseRatio: 1.5, // price vs previous quote for same merchant
  consecutiveFailures: 3,
});

const alertId = (kind, key) =>
  `alert-${createHash('sha256').update(`${kind}|${key}`).digest('hex').slice(0, 16)}`;

export function evaluateAnomalies(orders, config = {}) {
  const cfg = { ...DEFAULT_ANOMALY_CONFIG, ...config };
  const alerts = [];
  const sorted = [...orders].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  // Idempotent retries are one order row, so they never double-count.
  const paid = sorted.filter((o) => ['settled', 'delivered', 'paid_pending_delivery', 'pending_approval', 'reserved'].includes(o.status));

  // Duplicate purchases: same agent/recipient/amount/asset within window.
  const seen = new Map();
  for (const o of paid) {
    const key = `${o.agentId}|${o.recipient}|${o.amountMinor}|${o.asset.code}:${o.asset.issuer ?? ''}`;
    const prev = seen.get(key);
    if (prev && (new Date(o.createdAt) - new Date(prev.createdAt)) <= cfg.duplicateWindowMinutes * 60000) {
      alerts.push({
        id: alertId('duplicate_purchase', `${key}|${o.id}`),
        kind: 'duplicate_purchase', agentId: o.agentId, orderId: o.id,
        reason: `repeat purchase of ${o.amountMinor} minor to ${o.recipient} within ${cfg.duplicateWindowMinutes}m (previous order ${prev.id})`,
        at: o.createdAt,
      });
    }
    seen.set(key, o);
  }

  // Short-window frequency per agent+merchant/recipient.
  const buckets = new Map();
  for (const o of paid) {
    const key = `${o.agentId}|${o.merchantId ?? o.recipient}`;
    const list = (buckets.get(key) ?? []).filter(
      (t) => new Date(o.createdAt) - t <= cfg.frequencyWindowMinutes * 60000,
    );
    list.push(new Date(o.createdAt));
    buckets.set(key, list);
    if (list.length === cfg.frequencyMaxOrders + 1) {
      alerts.push({
        id: alertId('high_frequency', `${key}|${o.id}`),
        kind: 'high_frequency', agentId: o.agentId, orderId: o.id,
        reason: `${list.length} orders to ${o.merchantId ?? o.recipient} within ${cfg.frequencyWindowMinutes}m (threshold ${cfg.frequencyMaxOrders})`,
        at: o.createdAt,
      });
    }
  }

  // Quote price increases per merchant.
  const lastQuote = new Map();
  for (const o of sorted) {
    const price = o.quote?.priceMinor;
    if (!price) continue;
    const key = o.merchantId ?? o.recipient;
    const prev = lastQuote.get(key);
    if (prev && price > prev * cfg.quoteIncreaseRatio) {
      alerts.push({
        id: alertId('quote_increase', `${key}|${o.id}`),
        kind: 'quote_increase', agentId: o.agentId, orderId: o.id,
        reason: `quote price rose from ${prev} to ${price} minor (>${cfg.quoteIncreaseRatio}x) for ${key}`,
        at: o.createdAt,
      });
    }
    lastQuote.set(key, price);
  }

  // Consecutive failures per agent.
  const streak = new Map();
  for (const o of sorted) {
    if (['failed', 'denied', 'expired'].includes(o.status)) {
      const n = (streak.get(o.agentId) ?? 0) + 1;
      streak.set(o.agentId, n);
      if (n === cfg.consecutiveFailures) {
        alerts.push({
          id: alertId('consecutive_failures', `${o.agentId}|${o.id}`),
          kind: 'consecutive_failures', agentId: o.agentId, orderId: o.id,
          reason: `${n} consecutive failed/denied/expired orders for agent ${o.agentId}`,
          at: o.createdAt,
        });
      }
    } else if (['settled', 'delivered'].includes(o.status)) {
      streak.set(o.agentId, 0);
    }
  }
  return alerts;
}
