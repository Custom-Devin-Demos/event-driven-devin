/* global document, localStorage, fetch */
(() => {
  const API = '/api/ea7a3763';
  const $ = id => document.getElementById(id);
  const usd = value => `$${Number(value).toLocaleString('en-US')}`;
  const identity = key => { try { return localStorage.getItem(key) || undefined; } catch { return undefined; } };
  const el = (tag, props = {}, children = []) => {
    const node = Object.assign(document.createElement(tag), props);
    for (const child of [].concat(children)) node.append(child);
    return node;
  };
  const SVG = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}, text) => {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  };

  let data = null;
  const labName = id => (data.labs.find(lab => lab.id === id) || { name: 'All labs' }).name;
  const selected = () => $('lab').value;
  const fleet = () => data.instruments.filter(item => selected() === 'all' || item.lab === selected());

  function renderKpis() {
    const items = fleet();
    const pct = n => (items.length ? `${Math.round((n / items.length) * 100)}%` : '');
    const low = items.filter(item => item.usage === 'low').length;
    const high = items.filter(item => item.usage === 'high').length;
    $('kpi-serviced').textContent = items.length;
    $('kpi-monitored').textContent = items.filter(item => item.monitored).length;
    $('kpi-low').textContent = low; $('kpi-low-pct').textContent = pct(low);
    $('kpi-high').textContent = high; $('kpi-high-pct').textContent = pct(high);
  }

  function renderChart() {
    const W = 760; const H = 320; const left = 46; const right = 20; const top = 18; const bottom = 40;
    const maxRepairs = 6;
    const x = util => left + (util / 100) * (W - left - right);
    const y = repairs => H - bottom - (repairs / maxRepairs) * (H - top - bottom);
    const nodes = [
      svg('line', { class: 'axis', x1: left, y1: H - bottom, x2: W - right, y2: H - bottom }),
      svg('line', { class: 'axis', x1: left, y1: top, x2: left, y2: H - bottom }),
      svg('line', { class: 'quad', x1: x(data.thresholds.highUsePct), y1: top, x2: x(data.thresholds.highUsePct), y2: H - bottom }),
      svg('line', { class: 'quad', x1: left, y1: y(2.5), x2: W - right, y2: y(2.5) }),
      svg('text', { class: 'quad-label', x: W - right - 6, y: top + 12, 'text-anchor': 'end' }, 'Busy and repair-prone'),
      svg('text', { class: 'quad-label', x: left + 8, y: top + 12 }, 'Repair-prone, under-used'),
      svg('text', { x: (W + left) / 2, y: H - 6, 'text-anchor': 'middle' }, 'Utilization, last 12 months (%)'),
      svg('text', { x: 12, y: (H - bottom + top) / 2, transform: `rotate(-90 12 ${(H - bottom + top) / 2})`, 'text-anchor': 'middle' }, 'Repairs'),
    ];
    for (let u = 0; u <= 100; u += 20) nodes.push(svg('text', { x: x(u), y: H - bottom + 16, 'text-anchor': 'middle' }, String(u)));
    for (let r = 0; r <= maxRepairs; r += 2) nodes.push(svg('text', { x: left - 8, y: y(r) + 4, 'text-anchor': 'end' }, String(r)));
    fleet().forEach((item, i) => {
      const dot = svg('circle', { class: item.usage, cx: x(item.utilization), cy: y(item.repairs12m) - (i % 3) * 3, r: 7, 'fill-opacity': 0.85 });
      dot.append(svg('title', {}, `${item.model} · ${item.serial} · ${labName(item.lab)}\n${item.utilization}% utilization · ${item.repairs12m} repairs`));
      nodes.push(dot);
    });
    $('chart').replaceChildren(...nodes);
  }

  function resetPlan() {
    $('plan-scope').textContent = labName(selected());
    $('plan').hidden = true;
    $('notice').hidden = true;
  }

  function renderPlan(plan) {
    const s = plan.summary;
    $('plan-summary').replaceChildren(
      el('span', { className: 'pill', textContent: `${s.replace} replace` }),
      el('span', { className: 'pill', textContent: `${s.redeploy} redeploy` }),
      el('span', { className: 'pill', textContent: `${s.retire} retire` }),
      el('span', { className: 'pill', textContent: `${s.keep} keep` }),
      el('span', { className: 'pill budget', textContent: `${plan.planYear} budget ${usd(s.budgetUsd)}` }),
    );
    $('plan-rows').replaceChildren(...plan.instruments.map(item => el('tr', {}, [
      el('td', { textContent: item.model }),
      el('td', { textContent: item.serial }),
      el('td', { textContent: labName(item.lab) }),
      el('td', { textContent: String(item.installed) }),
      el('td', { textContent: `${item.utilization}%` }),
      el('td', { textContent: String(item.repairs12m) }),
      el('td', {}, el('span', { className: `tag ${item.support.split(' ')[0]}`, textContent: item.support === 'Supported' ? `Through ${item.endOfSupport}` : `${item.support} (${item.endOfSupport})` })),
      el('td', {}, [el('span', { className: `tag ${item.action}`, textContent: item.action }), item.replaceWith ? ` → ${item.replaceWith}` : '']),
      el('td', { className: 'num', textContent: item.costUsd ? usd(item.costUsd) : '–' }),
    ])));
    $('plan').hidden = false;
  }

  async function generate() {
    const button = $('generate');
    const labId = selected();
    resetPlan();
    button.disabled = true; button.textContent = 'Generating…';
    $('lab').disabled = true;
    try {
      const response = await fetch(`${API}/refresh-plan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ labId, devinUserId: identity('devinUserId'), devinOrgId: identity('devinOrgId'), devinEmail: identity('devinEmail') }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.success) {
        const notice = $('notice');
        notice.replaceChildren(
          `We couldn't generate the refresh plan for ${labName(labId)}. Our team has been notified.`,
          el('small', { textContent: `Reference ${body.requestId || 'unavailable'} · HTTP ${response.status}` }),
        );
        notice.hidden = false;
        return;
      }
      renderPlan(body);
    } finally {
      button.disabled = false; button.textContent = 'Generate refresh plan';
      $('lab').disabled = false;
    }
  }

  async function init() {
    data = await (await fetch(`${API}/dashboard`)).json();
    $('org').textContent = `${data.organization.name} · ${data.organization.site}`;
    $('user').textContent = data.organization.user;
    $('lab').append(...data.labs.map(lab => el('option', { value: lab.id, textContent: lab.name })));
    $('lab').addEventListener('change', () => { renderKpis(); renderChart(); resetPlan(); });
    $('generate').addEventListener('click', generate);
    renderKpis(); renderChart(); resetPlan();
  }

  init();
})();
