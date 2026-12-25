const $ = (id) => document.getElementById(id);
const fmt = (n) => (n === null || n === undefined ? '—' : `${Number(n).toLocaleString()} XLM`);
const short = (key) => (key && key.length > 16 ? `${key.slice(0, 8)}…${key.slice(-6)}` : key ?? '—');
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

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
  $('modeBadge').textContent =
    s.mode === 'testnet' ? '● Stellar testnet — live' : '○ Mock chain — run npm run setup:testnet';
  $('agentBalance').textContent = fmt(s.balances.agent);
  $('ownerBalance').textContent = fmt(s.balances.owner);
  $('agentKey').textContent = s.accounts.agent;
  $('ownerKey').textContent = s.accounts.owner;
  $('spentToday').textContent = fmt(s.spentTodayXlm);
  const pct = Math.min(100, (s.spentTodayXlm / s.policy.dailyLimitXlm) * 100 || 0);
  $('spentBar').style.width = `${pct}%`;
  $('dailyHint').textContent =
    `Daily limit ${s.policy.dailyLimitXlm} XLM · auto-approve up to ${s.policy.approvalThresholdXlm} XLM · ` +
    `per-tx hard cap ${s.policy.perTxLimitXlm} XLM`;

  if (document.activeElement?.tagName !== 'INPUT') {
    $('dailyLimit').value = s.policy.dailyLimitXlm;
    $('perTxLimit').value = s.policy.perTxLimitXlm;
    $('approvalThreshold').value = s.policy.approvalThresholdXlm;
    $('allowedCategories').value = s.policy.allowedCategories.join(', ');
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
          return `<div class="item"><div>
              <span class="pill ${esc(e.kind)}">${esc(e.kind.replaceAll('_', ' '))}</span>
              ${amount}${detail}<br>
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

$('savePolicy').onclick = async () => {
  const r = await api('POST', '/api/policy', {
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
    amountXlm: Number($('payAmount').value),
    category: $('payCategory').value,
    purpose: $('payPurpose').value,
  });
  showResult('Agent payment', r.status, r.json);
  refresh();
};

$('buyApi').onclick = async () => {
  showResult('Agent buying paid API', '…', { note: '402 challenge -> policy check -> testnet payment -> retry' });
  const r = await api('POST', '/api/agent/buy-api');
  showResult('Agent buying paid API', r.status, r.json);
  refresh();
};

refresh();
setInterval(refresh, 8000);
