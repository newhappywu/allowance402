const $ = (id) => document.getElementById(id);
const fmt = (n) => (n === null || n === undefined ? '—' : `${Number(n).toLocaleString()} XLM`);
const short = (key) => (key && key.length > 16 ? `${key.slice(0, 8)}…${key.slice(-6)}` : key ?? '—');
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let selectedAgentId = null;
let currentAgents = [];
const activeAgent = () =>
  currentAgents.find((a) => a.id === selectedAgentId) ?? currentAgents[0];

const adminToken = () => sessionStorage.getItem('a402-admin-token') ?? '';
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(adminToken() ? { Authorization: `Bearer ${adminToken()}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
async function downloadCsv(path, filename) {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${adminToken()}` } });
  if (!res.ok) { showResult('Export', res.status, { error: 'sign in as admin first' }); return; }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

function showResult(label, status, json) {
  $('actionResult').textContent = `${label} -> HTTP ${status}\n${JSON.stringify(json, null, 2)}`;
}

async function refresh() {
  const { status, json: s } = await api('GET', '/api/state');
  if (status === 401) {
    $('authMsg').textContent = 'Not signed in — paste ADMIN_TOKEN from the local .env.';
    $('modeBadge').textContent = '🔒 sign-in required';
    return;
  }
  $('authMsg').textContent = 'Signed in as admin.';
  currentAgents = s.agents ?? [];
  if (!currentAgents.some((a) => a.id === selectedAgentId)) {
    selectedAgentId = currentAgents[0]?.id ?? null;
  }
  const agent = activeAgent();
  if (!agent) return;

  $('modeBadge').textContent =
    s.mode === 'testnet' ? '● Stellar testnet — live' : '○ Mock chain — run npm run setup:testnet';
  $('agentSelect').innerHTML = currentAgents
    .map(
      (a) =>
        `<option value="${esc(a.id)}" ${a.id === agent.id ? 'selected' : ''}>` +
        `${esc(a.name)}${a.frozen ? ' ❄ frozen' : ''} · spent ${a.spentTodayXlm}/${a.policy.dailyLimitXlm} XLM</option>`,
    )
    .join('');
  $('freezeAgent').textContent = agent.frozen
    ? `Unfreeze ${agent.name}`
    : `Freeze ${agent.name} (kill switch)`;
  $('agentBalance').textContent = fmt(agent.balanceXlm ?? s.balances.agent);
  $('ownerBalance').textContent = fmt(s.balances.owner);
  $('agentKey').textContent = agent.publicKey ?? s.accounts.agent;
  $('ownerKey').textContent = s.accounts.owner;
  $('agentHint').textContent =
    `${agent.name}: cap ${agent.hotWalletCapXlm} XLM · ` +
    (agent.walletMode === 'independent'
      ? 'independent wallet (own capped account)'
      : 'SHARED wallet balance, independent budget') +
    (agent.frozen ? ' · ❄ FROZEN — all payments denied' : '');
  $('spentToday').textContent = fmt(agent.spentTodayXlm);
  const pct = Math.min(100, (agent.spentTodayXlm / agent.policy.dailyLimitXlm) * 100 || 0);
  $('spentBar').style.width = `${pct}%`;
  $('dailyHint').textContent =
    `${agent.name} daily ${agent.policy.dailyLimitXlm} · monthly ${agent.policy.monthlyLimitXlm ?? '—'} · ` +
    `reserved today ${agent.reservedTodayXlm} · auto-approve up to ${agent.policy.approvalThresholdXlm} · ` +
    `per-tx hard cap ${agent.policy.perTxLimitXlm} XLM`;

  if (document.activeElement?.tagName !== 'INPUT') {
    $('dailyLimit').value = agent.policy.dailyLimitXlm;
    $('monthlyLimit').value = agent.policy.monthlyLimitXlm ?? '';
    $('taskLimit').value = agent.policy.taskLimitXlm ?? '';
    $('perTxLimit').value = agent.policy.perTxLimitXlm;
    $('approvalThreshold').value = agent.policy.approvalThresholdXlm;
    $('allowedCategories').value = agent.policy.allowedCategories.join(', ');
  }

  const authorizations = s.authorizations ?? [];
  $('authorizations').innerHTML = authorizations.length
    ? authorizations
        .map((a) => {
          const agentName = currentAgents.find((x) => x.id === a.agentId)?.name ?? a.agentId;
          const expired = a.status === 'active' && Date.now() >= new Date(a.expiresAt).getTime();
          const status = a.status === 'revoked' ? 'revoked' : expired ? 'expired' : 'active';
          return `<div class="item">
            <div><strong>${esc(a.taskId)}</strong> · ${esc(status)} · v${esc(a.version)}<br>
              <span class="hint">confirmed by ${esc(a.authorizer)} for ${esc(agentName)} ·
                merchant <span class="mono small">${short(a.merchantAddress)}</span>
                ${a.resource ? `· resource ${esc(a.resource)}` : ''} · ${esc(a.asset.code)}</span><br>
              <span class="hint">per-purchase cap ${esc(a.perPurchaseCap)} ${esc(a.asset.code)} ·
                total used ${esc(a.used)} / ${esc(a.totalCap)} ${esc(a.asset.code)}
                (remaining ${esc(a.remaining)}) · valid ${esc(a.validFrom)} to ${esc(a.expiresAt)}</span><br>
              <span class="mono small">${esc(a.id)}</span></div>
            <div class="row">
              ${a.status === 'active'
                ? `<button class="bad" onclick="revokeAuthorization('${esc(a.id)}')">Revoke</button>`
                : ''}
            </div></div>`;
        })
        .join('')
    : '<p class="hint">No task authorizations yet. Confirm one below; the agent then buys by referencing its id.</p>';
  // Verifiable explanation sentence assembled from real numbers: daily
  // budget remaining vs the user-confirmed per-purchase cap.
  const dailyRemaining = Math.max(
    0, agent.policy.dailyLimitXlm - agent.spentTodayXlm - (agent.reservedTodayXlm ?? 0),
  );
  const exampleAuth = authorizations.find((a) => a.status === 'active' && a.agentId === agent.id);
  const perCap = exampleAuth ? Number(exampleAuth.perPurchaseCap) : 0.6;
  const overQuote = Math.round((perCap + 0.1) * 1e7) / 1e7;
  $('authExample').textContent = exampleAuth
    ? `Check it yourself: daily budget still has ${dailyRemaining} XLM; you only approved ` +
      `up to ${perCap} XLM per purchase for task "${exampleAuth.taskId}" ` +
      `(total remaining ${exampleAuth.remaining} XLM); a quote of ${overQuote} XLM is 0.1 XLM ` +
      'above that cap, so it will not be reserved or paid.'
    : `Example: daily budget still has ${dailyRemaining} XLM; if you only approve up to ` +
      '0.6 XLM per purchase and the quote is 0.7 XLM, the purchase is 0.1 XLM above your ' +
      'cap and will not be reserved or paid.';
  if (!$('authMerchantAddress').value && s.merchants?.length) {
    $('authMerchantAddress').value = s.merchants[0].address;
  }

  const pending = s.approvals.filter((a) => a.status === 'pending');
  $('approvals').innerHTML = pending.length
    ? pending
        .map(
          (a) => `<div class="item">
            <div><strong>${a.request.amountXlm} XLM</strong> · ${esc(a.request.category)} ·
              ${esc(a.request.purpose)}<br>
              <span class="hint">${esc(a.reasons.join('; '))}</span><br>
              <span class="mono small">to ${short(a.request.recipient)}</span></div>
            <div class="row">
              <button class="good" onclick="decide('${a.id}','approve')">Approve &amp; pay</button>
              <button class="bad" onclick="decide('${a.id}','reject')">Reject</button>
            </div></div>`,
        )
        .join('')
    : '<p class="hint">Nothing waiting. Payments above the threshold will queue here.</p>';

  $('merchants').innerHTML = (s.merchants ?? []).length
    ? s.merchants.map((m) => `<div class="item"><div><strong>${esc(m.name)}</strong> · ${esc(m.category)} · ${esc(m.asset.code)}<br><span class="mono small">${esc(m.address)}</span></div></div>`).join('')
    : '<p class="hint">No trusted merchants.</p>';
  const report = await api('GET', '/api/reports/costs?groupBy=agent');
  $('report').innerHTML = report.json.groups?.length
    ? '<h3>Cost report by agent</h3>' + report.json.groups.map((g) =>
        `<div class="item"><div>${esc(g.group)} · ${esc(g.asset)} — settled ${esc(g.settled)}, reserved ${esc(g.reserved)}, fees ${esc(g.fees)}</div></div>`).join('')
    : '';

  const tasks = await api('GET', '/api/reports/tasks');
  $('tasks').innerHTML = tasks.json.tasks?.length
    ? '<h3>Task budgets</h3>' + tasks.json.tasks.map((t) =>
        `<div class="item"><div>${esc(t.taskId)} · ${esc(t.asset)} — settled ${esc(t.settled)}, reserved ${esc(t.reserved)}, available ${t.available ?? 'no cap'}, fees ${t.feesActualMinor} stroops, delivered ${t.delivered}, pending delivery ${t.paidPendingDelivery}</div></div>`).join('')
    : '';
  const alerts = await api('GET', '/api/alerts');
  const open = (alerts.json.alerts ?? []).filter((a) => !a.ack);
  $('alerts').innerHTML = open.length
    ? '<h3>Anomaly alerts (alert-only)</h3>' + open.map((a) =>
        `<div class="item"><div><strong>${esc(a.kind)}</strong> · ${esc(a.reason)}</div></div>`).join('')
    : '';

  $('audit').innerHTML = s.audit.length
    ? s.audit
        .map((e) => {
          const hash = e.hash
            ? e.explorerUrl
              ? `<a href="${e.explorerUrl}" target="_blank" rel="noreferrer" class="mono small">${short(e.hash)}</a>`
              : `<span class="mono small">${short(e.hash)}</span>`
            : '';
          const amount = e.amountXlm !== undefined ? `<strong>${e.amountXlm} XLM</strong> · ` : '';
          const detail = esc(e.purpose ?? e.reasons?.join('; ') ?? e.via ?? '');
          const who = e.agentName ? `${esc(e.agentName)} · ` : '';
          return `<div class="item"><div>
              <span class="pill ${esc(e.kind)}">${esc(e.kind.replaceAll('_', ' '))}</span>
              ${who}${amount}${detail}<br>
              <span class="hint">${new Date(e.at).toLocaleTimeString()} ${e.via ? '· ' + esc(e.via) : ''}</span>
            </div><div>${hash}</div></div>`;
        })
        .join('')
    : '<p class="hint">No activity yet.</p>';
}

window.decide = async (id, action) => {
  const r = await api('POST', `/api/approvals/${id}/${action}`);
  showResult(`Owner ${action}`, r.status, r.json);
  refresh();
};

window.revokeAuthorization = async (id) => {
  const r = await api('POST', `/api/authorizations/${encodeURIComponent(id)}/revoke`, {});
  showResult('Revoke authorization', r.status, r.json);
  refresh();
};

$('createAuthorization').onclick = async () => {
  const body = {
    agentId: selectedAgentId,
    taskId: $('authTask').value.trim(),
    merchantAddress: $('authMerchantAddress').value.trim(),
    perPurchaseCap: $('authPerCap').value,
    totalCap: $('authTotalCap').value,
    expiresInHours: Number($('authValidHours').value),
  };
  if ($('authAuthorizer').value.trim()) body.authorizer = $('authAuthorizer').value.trim();
  if ($('authResource').value.trim()) body.resource = $('authResource').value.trim();
  const r = await api('POST', '/api/authorizations', body);
  $('authFormMsg').textContent = r.status === 201
    ? `Authorization ${r.json.authorization.id} confirmed (v${r.json.authorization.version}). ` +
      'The agent buys by passing this authorizationId.'
    : `Error: ${r.json.error}`;
  showResult('Confirm authorization', r.status, r.json);
  refresh();
};

$('agentSelect').onchange = () => {
  selectedAgentId = $('agentSelect').value;
  refresh();
};

$('addAgent').onclick = async () => {
  const r = await api('POST', '/api/agents', {
    name: $('newAgentName').value,
    hotWalletCapXlm: Number($('newAgentCap').value),
  });
  $('agentMsg').textContent =
    r.status === 201 ? `Agent "${r.json.agent.name}" created with its own policy and cap.` : `Error: ${r.json.error}`;
  if (r.status === 201) {
    selectedAgentId = r.json.agent.id;
    $('newAgentName').value = '';
  }
  refresh();
};

$('freezeAgent').onclick = async () => {
  const agent = activeAgent();
  const r = await api('POST', `/api/agents/${agent.id}/freeze`, { frozen: !agent.frozen });
  showResult(r.json.frozen ? 'Kill switch ON' : 'Kill switch released', r.status, r.json);
  refresh();
};

$('refillAgent').onclick = async () => {
  const agent = activeAgent();
  showResult('Refilling allowance', '…', { note: `owner -> hot wallet, up to ${agent.hotWalletCapXlm} XLM cap` });
  const r = await api('POST', `/api/agents/${agent.id}/refill`, {});
  showResult('Refill allowance', r.status, r.json);
  refresh();
};

$('savePolicy').onclick = async () => {
  const r = await api('POST', '/api/policy', {
    agentId: selectedAgentId,
    dailyLimitXlm: Number($('dailyLimit').value),
    monthlyLimitXlm: $('monthlyLimit').value === '' ? null : Number($('monthlyLimit').value),
    taskLimitXlm: $('taskLimit').value === '' ? null : Number($('taskLimit').value),
    perTxLimitXlm: Number($('perTxLimit').value),
    approvalThresholdXlm: Number($('approvalThreshold').value),
    allowedCategories: $('allowedCategories').value.split(',').map((s) => s.trim()).filter(Boolean),
  });
  $('policyMsg').textContent =
    r.status === 200 ? 'Policy saved. The agent is bound by it immediately.' : `Error: ${r.json.error}`;
  refresh();
};

$('agentPay').onclick = async () => {
  const r = await api('POST', '/api/agent/pay', {
    agentId: selectedAgentId,
    amountXlm: Number($('payAmount').value),
    category: $('payCategory').value,
    purpose: $('payPurpose').value,
  });
  showResult('Agent payment', r.status, r.json);
  refresh();
};

$('buyApi').onclick = async () => {
  showResult('Agent buying paid API', '…', { note: '402 challenge -> policy check -> testnet payment -> retry' });
  const r = await api('POST', '/api/agent/buy-api', { agentId: selectedAgentId });
  showResult('Agent buying paid API', r.status, r.json);
  refresh();
};

$('saveToken').onclick = () => {
  sessionStorage.setItem('a402-admin-token', $('adminToken').value.trim());
  $('adminToken').value = '';
  refresh();
};
$('exportCsv').onclick = () => downloadCsv('/api/audit.csv', 'allowance402-audit.csv');
$('exportLedger').onclick = () => downloadCsv('/api/ledger.csv', 'allowance402-ledger.csv');
refresh();
setInterval(refresh, 8000);
