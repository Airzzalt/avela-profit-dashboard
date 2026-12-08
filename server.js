const express = require('express');
const path = require('path');

const app = express();

const META_ACCESS_TOKEN = process.env.META_ACCESS_TOKEN || '';
const META_CAMPAIGN_IDS = (process.env.META_CAMPAIGN_IDS || '120251693414250245')
  .split(',').map(s => s.trim()).filter(Boolean);
const SHOPIFY_STORE = process.env.SHOPIFY_STORE || 'vzyiuw-e0.myshopify.com';
const SHOPIFY_ADMIN_TOKEN = process.env.SHOPIFY_ADMIN_TOKEN || ''; // optional: legacy permanent shpat_ token
const SHOPIFY_CLIENT_ID = process.env.SHOPIFY_CLIENT_ID || '';
const SHOPIFY_CLIENT_SECRET = process.env.SHOPIFY_CLIENT_SECRET || '';
const DASH_PASSWORD = process.env.DASH_PASSWORD || '';
const PORT = process.env.PORT || 3000;

// --- Simple password gate (HTTP Basic). Set DASH_PASSWORD on Render. ---
app.use((req, res, next) => {
  if (!DASH_PASSWORD) return next();
  const header = req.headers.authorization || '';
  const b64 = header.startsWith('Basic ') ? header.slice(6) : '';
  let pass = '';
  try {
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    pass = decoded.includes(':') ? decoded.slice(decoded.indexOf(':') + 1) : decoded;
  } catch (_) { /* fall through */ }
  if (pass === DASH_PASSWORD) return next();
  res.set('WWW-Authenticate', 'Basic realm="Avela Dashboard"');
  res.status(401).send('Authentication required');
});

app.use(express.static(path.join(__dirname, 'public')));

// --- Meta Ads: daily spend/purchases for the configured campaign(s) only ---
app.get('/api/meta', async (req, res) => {
  try {
    const { since, until } = req.query;
    if (!since || !until) return res.status(400).json({ error: 'since and until (YYYY-MM-DD) required' });
    if (!META_ACCESS_TOKEN) return res.status(500).json({ error: 'META_ACCESS_TOKEN not set on the server' });

    const days = {}; // date -> { spend, purchases, purchase_value, impressions, clicks }
    for (const campaignId of META_CAMPAIGN_IDS) {
      const url = new URL(`https://graph.facebook.com/v21.0/${campaignId}/insights`);
      url.searchParams.set('fields', 'spend,impressions,inline_link_clicks,actions,action_values');
      url.searchParams.set('time_increment', '1');
      url.searchParams.set('time_range', JSON.stringify({ since, until }));
      url.searchParams.set('limit', '500');
      url.searchParams.set('access_token', META_ACCESS_TOKEN);

      const r = await fetch(url);
      const data = await r.json();
      if (data.error) return res.status(502).json({ error: 'Meta API: ' + data.error.message });

      for (const row of data.data || []) {
        const d = row.date_start;
        if (!days[d]) days[d] = { spend: 0, purchases: 0, purchase_value: 0, impressions: 0, clicks: 0 };
        days[d].spend += parseFloat(row.spend || 0);
        days[d].impressions += parseInt(row.impressions || 0, 10);
        days[d].clicks += parseInt(row.inline_link_clicks || 0, 10);
        const purch = (row.actions || []).find(a => a.action_type === 'purchase' || a.action_type === 'omni_purchase');
        const purchVal = (row.action_values || []).find(a => a.action_type === 'purchase' || a.action_type === 'omni_purchase');
        if (purch) days[d].purchases += parseFloat(purch.value || 0);
        if (purchVal) days[d].purchase_value += parseFloat(purchVal.value || 0);
      }
    }
    res.json({ days });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

// --- Shopify auth: permanent token, or client credentials grant (Dev Dashboard apps) ---
// Dev Dashboard apps get no permanent shpat_ token; we exchange client_id+client_secret
// for a ~24h token and cache it, refreshing 10 minutes before expiry.
let cachedToken = null; // { token, expiresAt }

async function getShopifyToken() {
  if (SHOPIFY_ADMIN_TOKEN) return SHOPIFY_ADMIN_TOKEN;
  if (!SHOPIFY_CLIENT_ID || !SHOPIFY_CLIENT_SECRET) {
    throw new Error('Set SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET (or SHOPIFY_ADMIN_TOKEN) on the server');
  }
  if (cachedToken && Date.now() < cachedToken.expiresAt) return cachedToken.token;

  const shop = SHOPIFY_STORE.replace(/\.myshopify\.com$/, '');
  const r = await fetch(`https://${shop}.myshopify.com/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: SHOPIFY_CLIENT_ID,
      client_secret: SHOPIFY_CLIENT_SECRET,
      grant_type: 'client_credentials',
    }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) {
    throw new Error('Shopify token exchange failed: ' + (data.error_description || data.error || r.status));
  }
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + Math.max((data.expires_in || 86399) - 600, 60) * 1000,
  };
  return cachedToken.token;
}

// --- Shopify: orders in range (Admin GraphQL) ---
app.get('/api/shopify', async (req, res) => {
  try {
    const { since, until } = req.query; // YYYY-MM-DD, interpreted as Perth days
    if (!since || !until) return res.status(400).json({ error: 'since and until (YYYY-MM-DD) required' });
    const token = await getShopifyToken();

    const search = `created_at:>='${since}T00:00:00+08:00' AND created_at:<='${until}T23:59:59+08:00'`;
    const orders = [];
    let cursor = null;

    for (let page = 0; page < 10; page++) {
      const query = `
        query($search: String!, $cursor: String) {
          orders(first: 250, after: $cursor, query: $search, sortKey: CREATED_AT) {
            pageInfo { hasNextPage endCursor }
            nodes {
              name
              createdAt
              test
              cancelledAt
              displayFinancialStatus
              totalPriceSet { shopMoney { amount } }
              totalShippingPriceSet { shopMoney { amount } }
              totalRefundedSet { shopMoney { amount } }
              lineItems(first: 20) { nodes { quantity } }
            }
          }
        }`;
      const r = await fetch(`https://${SHOPIFY_STORE}/admin/api/2025-01/graphql.json`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Access-Token': token,
        },
        body: JSON.stringify({ query, variables: { search, cursor } }),
      });
      const data = await r.json();
      if (data.errors) return res.status(502).json({ error: 'Shopify API: ' + JSON.stringify(data.errors) });

      const conn = data.data.orders;
      for (const o of conn.nodes) {
        if (o.test || o.cancelledAt) continue;
        orders.push({
          name: o.name,
          createdAt: o.createdAt,
          financialStatus: o.displayFinancialStatus,
          total: parseFloat(o.totalPriceSet.shopMoney.amount),
          shippingCharged: parseFloat(o.totalShippingPriceSet.shopMoney.amount),
          refunded: parseFloat(o.totalRefundedSet.shopMoney.amount),
          units: o.lineItems.nodes.reduce((s, li) => s + li.quantity, 0),
        });
      }
      if (!conn.pageInfo.hasNextPage) break;
      cursor = conn.pageInfo.endCursor;
    }
    res.json({ orders });
  } catch (err) {
    res.status(500).json({ error: String(err.message || err) });
  }
});

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    meta: !!META_ACCESS_TOKEN,
    shopify: !!(SHOPIFY_ADMIN_TOKEN || (SHOPIFY_CLIENT_ID && SHOPIFY_CLIENT_SECRET)),
    campaigns: META_CAMPAIGN_IDS,
    store: SHOPIFY_STORE,
  });
});

app.listen(PORT, () => console.log(`Avela profit dashboard on :${PORT}`));
