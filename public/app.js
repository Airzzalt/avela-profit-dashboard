/* Avela Profit Dashboard */

const DEFAULTS = {
  fx: 1.53,            // USD -> AUD
  cogs1: 14.79,        // USD landed, 1 jar order
  cogs2: 19.49,        // USD landed, 2 jar order
  cogs3: 28.17,        // USD landed, 3 jar order
  feePct: 1.75,        // Shopify Payments AU domestic %
  feeFix: 0.30,        // + A$0.30 per transaction
  ship: 0,             // extra A$ shipping per order (supplier quote includes shipping)
  fixed: 0,            // other fixed costs per day (apps, etc.)
};

let settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('avela_settings') || '{}') };
let currentRange = '7d';

const $ = (s) => document.querySelector(s);
const fmt$ = (n) => 'A$' + n.toLocaleString('en-AU', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
const fmt$2 = (n) => 'A$' + n.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---- Perth-time date helpers (store + ad account run on Australia/Perth) ----
function perthToday() {
  const s = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Perth' }).format(new Date());
  return s; // YYYY-MM-DD
}
function addDays(ymd, n) {
  const d = new Date(ymd + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function datesBetween(since, until) {
  const out = [];
  for (let d = since; d <= until; d = addDays(d, 1)) out.push(d);
  return out;
}
function perthDateOf(isoUtc) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Perth' }).format(new Date(isoUtc));
}
function rangeDates(range) {
  const today = perthToday();
  if (range === 'today') return [today, today];
  if (range === 'yesterday') { const y = addDays(today, -1); return [y, y]; }
  const n = parseInt(range, 10); // 7d / 14d / 30d
  return [addDays(today, -(n - 1)), today];
}

// ---- COGS: cheapest tier combination for an order of q jars ----
function cogsUsdFor(q) {
  const t = [null, settings.cogs1, settings.cogs2, settings.cogs3];
  if (q <= 0) return 0;
  if (q <= 3) return t[q];
  const dp = new Array(q + 1).fill(Infinity);
  dp[0] = 0;
  for (let i = 1; i <= q; i++)
    for (let j = 1; j <= 3 && j <= i; j++)
      dp[i] = Math.min(dp[i], dp[i - j] + t[j]);
  return dp[q];
}

function orderCosts(o) {
  const cogs = cogsUsdFor(o.units) * settings.fx;
  const fees = o.total > 0 ? o.total * settings.feePct / 100 + settings.feeFix : 0;
  const ship = settings.ship;
  const margin = o.total - o.refunded - cogs - fees - ship;
  return { cogs, fees, ship, margin };
}

// ---- data fetch ----
async function getJSON(url) {
  const r = await fetch(url);
  const data = await r.json();
  if (!r.ok || data.error) throw new Error(data.error || r.statusText);
  return data;
}

async function fetchPeriod(since, until) {
  const [meta, shop] = await Promise.all([
    getJSON(`/api/meta?since=${since}&until=${until}`).catch(e => ({ error: e.message, days: {} })),
    getJSON(`/api/shopify?since=${since}&until=${until}`).catch(e => ({ error: e.message, orders: [] })),
  ]);
  return { meta, shop, since, until };
}

// ---- aggregation ----
function aggregate({ meta, shop, since, until }) {
  const dates = datesBetween(since, until);
  const daily = {};
  for (const d of dates) daily[d] = { sales: 0, orders: 0, spend: 0, cogs: 0, ship: 0, fees: 0, fixed: settings.fixed };

  for (const [d, m] of Object.entries(meta.days || {})) {
    if (daily[d]) daily[d].spend += m.spend;
  }
  for (const o of shop.orders || []) {
    const d = perthDateOf(o.createdAt);
    if (!daily[d]) continue;
    const c = orderCosts(o);
    daily[d].sales += o.total - o.refunded;
    daily[d].orders += 1;
    daily[d].cogs += c.cogs;
    daily[d].ship += c.ship;
    daily[d].fees += c.fees;
  }

  const sum = (k) => dates.reduce((s, d) => s + daily[d][k], 0);
  const totals = {
    sales: sum('sales'), orders: sum('orders'), spend: sum('spend'),
    cogs: sum('cogs'), ship: sum('ship'), fees: sum('fees'), fixed: sum('fixed'),
  };
  totals.profit = totals.sales - totals.spend - totals.cogs - totals.ship - totals.fees - totals.fixed;
  totals.roas = totals.spend > 0 ? totals.sales / totals.spend : 0;
  totals.margin = totals.sales > 0 ? totals.profit / totals.sales * 100 : 0;

  const series = (k) => dates.map(d => daily[d][k]);
  const profitSeries = dates.map(d => {
    const x = daily[d];
    return x.sales - x.spend - x.cogs - x.ship - x.fees - x.fixed;
  });
  return { dates, daily, totals, series, profitSeries };
}

// ---- rendering ----
function spark(values) {
  const w = 240, h = 60, pad = 4;
  const min = Math.min(...values, 0), max = Math.max(...values, 1);
  const span = max - min || 1;
  const pts = values.map((v, i) => {
    const x = values.length === 1 ? w / 2 : pad + i * (w - 2 * pad) / (values.length - 1);
    const y = h - pad - (v - min) / span * (h - 2 * pad);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}"/></svg>`;
}

function deltaHtml(cur, prev, invert = false) {
  if (prev === 0 || !isFinite(prev)) return '';
  const pct = (cur - prev) / Math.abs(prev) * 100;
  const up = pct >= 0;
  const good = invert ? !up : up;
  const arrow = up ? '&#8593;' : '&#8595;';
  return `<span class="delta ${good ? 'up' : 'down'}">${arrow} ${Math.abs(pct).toFixed(2)}%</span>`;
}

const SHOPIFY_ICON = '<img alt="" src="icons/shopify.svg">';
const META_ICON = '<img alt="" src="icons/meta.svg">';
const CALC_ICON = '<img alt="" src="icons/calc.svg">';

function tile({ label, icon, value, series, delta, highlight }) {
  return `<div class="tile ${highlight ? 'highlight' : ''}">
    <div class="head">${icon}<span>${label}</span>${delta || ''}</div>
    <div class="value">${value}</div>
    ${spark(series)}
  </div>`;
}

function render(cur, prev) {
  const t = cur.totals, p = prev.totals;
  $('#grid').innerHTML = [
    tile({ label: 'Total Sales', icon: SHOPIFY_ICON, value: fmt$(t.sales), series: cur.series('sales'), delta: deltaHtml(t.sales, p.sales) }),
    tile({ label: 'Orders', icon: SHOPIFY_ICON, value: t.orders, series: cur.series('orders'), delta: deltaHtml(t.orders, p.orders) }),
    tile({ label: 'Blended Spend', icon: META_ICON, value: fmt$(t.spend), series: cur.series('spend'), delta: deltaHtml(t.spend, p.spend, true) }),
    tile({ label: 'Adjusted COGS', icon: CALC_ICON, value: fmt$(t.cogs), series: cur.series('cogs'), delta: deltaHtml(t.cogs, p.cogs, true) }),
    tile({ label: 'Shipping Costs', icon: CALC_ICON, value: fmt$(t.ship), series: cur.series('ship'), delta: deltaHtml(t.ship, p.ship, true) }),
    tile({ label: 'Payment Gateway Costs', icon: CALC_ICON, value: fmt$(t.fees), series: cur.series('fees'), delta: deltaHtml(t.fees, p.fees, true) }),
    tile({ label: 'Blended ROAS', icon: CALC_ICON, value: t.roas.toFixed(2), series: cur.dates.map(d => cur.daily[d].spend > 0 ? cur.daily[d].sales / cur.daily[d].spend : 0), delta: deltaHtml(t.roas, p.roas) }),
    tile({ label: 'Net Margin', icon: CALC_ICON, value: t.margin.toFixed(2) + '%', series: cur.dates.map(d => { const x = cur.daily[d]; return x.sales > 0 ? (x.sales - x.spend - x.cogs - x.ship - x.fees - x.fixed) / x.sales * 100 : 0; }), delta: deltaHtml(t.margin, p.margin) }),
    tile({ label: 'Net Profit', icon: CALC_ICON, value: fmt$(t.profit), series: cur.profitSeries, delta: deltaHtml(t.profit, p.profit), highlight: true }),
  ].join('');
}

function renderOrders(orders) {
  const rows = orders
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 30)
    .map(o => {
      const c = orderCosts(o);
      const when = new Date(o.createdAt).toLocaleString('en-AU', { timeZone: 'Australia/Perth', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      return `<tr>
        <td>${o.name}</td><td>${when}</td><td>${o.units}</td>
        <td>${fmt$2(o.total)}</td><td>${fmt$2(o.shippingCharged)}</td>
        <td>${fmt$2(c.cogs)}</td><td>${fmt$2(c.fees)}</td>
        <td class="${c.margin >= 0 ? 'pos' : 'neg'}">${fmt$2(c.margin)}</td>
      </tr>`;
    }).join('');
  $('#ordersTable tbody').innerHTML = rows || '<tr><td colspan="8">No orders in this period</td></tr>';
}

let lastData = null;

async function refresh() {
  const [since, until] = rangeDates(currentRange);
  const len = datesBetween(since, until).length;
  const prevUntil = addDays(since, -1);
  const prevSince = addDays(prevUntil, -(len - 1));

  $('#status').classList.add('hidden');
  try {
    const [curRaw, prevRaw] = await Promise.all([fetchPeriod(since, until), fetchPeriod(prevSince, prevUntil)]);
    lastData = { curRaw, prevRaw };
    const problems = [curRaw.meta.error && 'Meta: ' + curRaw.meta.error, curRaw.shop.error && 'Shopify: ' + curRaw.shop.error].filter(Boolean);
    if (problems.length) {
      $('#status').textContent = problems.join(' — ');
      $('#status').classList.remove('hidden');
      $('#status').classList.add('error');
    }
    recompute();
  } catch (e) {
    $('#status').textContent = 'Could not load data: ' + e.message;
    $('#status').classList.remove('hidden', 'error');
    $('#status').classList.add('error');
  }
}

function recompute() {
  if (!lastData) return;
  const cur = aggregate(lastData.curRaw);
  const prev = aggregate(lastData.prevRaw);
  render(cur, prev);
  renderOrders(lastData.curRaw.shop.orders || []);
}

// ---- settings dialog ----
const dlg = $('#settings');
$('#settingsBtn').addEventListener('click', () => {
  for (const k of Object.keys(DEFAULTS)) $('#s_' + k).value = settings[k];
  dlg.showModal();
});
dlg.addEventListener('close', () => {
  if (dlg.returnValue !== 'save') return;
  for (const k of Object.keys(DEFAULTS)) {
    const v = parseFloat($('#s_' + k).value);
    if (!isNaN(v)) settings[k] = v;
  }
  localStorage.setItem('avela_settings', JSON.stringify(settings));
  recompute();
});

// ---- range buttons ----
$('#ranges').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-range]');
  if (!b) return;
  document.querySelectorAll('#ranges button').forEach(x => x.classList.remove('active'));
  b.classList.add('active');
  currentRange = b.dataset.range;
  refresh();
});

// ---- PWA ----
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');

refresh();
setInterval(refresh, 5 * 60 * 1000); // auto-refresh every 5 min
