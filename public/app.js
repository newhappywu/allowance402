const $ = (id) => document.getElementById(id);
const fmt = (n) => (n === null || n === undefined ? '—' : `${Number(n).toLocaleString()} XLM`);
const short = (key) => (key && key.length > 16 ? `${key.slice(0, 8)}…${key.slice(-6)}` : key ?? '—');
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let selectedAgentId = null;
let currentAgents = [];
const activeAgent = () =>
  currentAgents.find((a) => a.id === selectedAgentId) ?? currentAgents[0];

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

function showResult(label, status, json) {
  $('actionResult').textContent = `${label} -> HTTP ${status}\n${JSON.stringify(json, null, 2)}`;
}

async function refresh() {
  const { json: s } = await api('GET', '/api/state');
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
  $('agentBalance').textContent = fmt(s.balances.agent);
  $('ownerBalance').textContent = fmt(s.balances.owner);
  $('agentKey').textContent = s.accounts.agent;
  $('ownerKey').textContent = s.accounts.owner;
  $('agentHint').textContent =
    `${agent.name}: cap ${agent.hotWalletCapXlm} XLM` +
    (agent.frozen ? ' · ❄ FROZEN — all payments denied' : ' · capped allowance, spends only from here');
  $('spentToday').textContent = fmt(agent.spentTodayXlm);
  const pct = Math.min(100, (agent.spentTodayXlm / agent.policy.dailyLimitXlm) * 100 || 0);
  $('spentBar').style.width = `${pct}%`;
  $('dailyHint').textContent =
    `${agent.name} daily limit ${agent.policy.dailyLimitXlm} XLM · auto-approve up to ` +
    `${agent.policy.approvalThresholdXlm} XLM · per-tx hard cap ${agent.policy.perTxLimitXlm} XLM`;

  if (document.activeElement?.tagName !== 'INPUT') {
    $('dailyLimit').value = agent.policy.dailyLimitXlm;
    $('perTxLimit').value = agent.policy.perTxLimitXlm;
    $('approvalThreshold').value = agent.policy.approvalThresholdXlm;
    $('allowedCategories').value = agent.policy.allowedCategories.join(', ');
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

refresh();
setInterval(refresh, 8000);
