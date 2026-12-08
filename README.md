# Avela Profit Dashboard

Live profit tracking for the Avela store: Shopify sales minus Meta ad spend (AVELA campaign only), COGS, shipping and payment fees. Installable as a PWA on your phone.

## Deploy to Render

1. Push this folder to a GitHub repo.
2. In Render: **New → Blueprint**, pick the repo (it reads `render.yaml`), or **New → Web Service** with build `npm install` and start `node server.js`.
3. Set the environment variables:

| Variable | Value |
|---|---|
| `META_ACCESS_TOKEN` | Your Meta Marketing API access token |
| `META_CAMPAIGN_IDS` | `120251693414250245` (AVELA — Wave 1). Comma-separate to add more campaigns later |
| `SHOPIFY_STORE` | `vzyiuw-e0.myshopify.com` |
| `SHOPIFY_CLIENT_ID` | Client ID of your "Profit Dashboard" app (Dev Dashboard → app → Settings) |
| `SHOPIFY_CLIENT_SECRET` | Client secret from the same page |
| `DASH_PASSWORD` | Any password you choose. The site asks for it before showing anything (leave username blank). **Set this — the page shows your revenue and profit.** |

### Getting the Shopify credentials

1. In the Shopify **Dev Dashboard** (dev.shopify.com), create an app named e.g. "Profit Dashboard" with the `read_orders` scope, release a version, and install it on the store.
2. Open the app → **Settings** → copy the **Client ID** and **Client secret** into Render.
3. The server exchanges these for a ~24h Admin API token automatically (client credentials grant) and refreshes it before expiry — no manual token handling.

(Legacy alternative: if your store still has admin-created custom apps with a permanent `shpat_` token, you can set `SHOPIFY_ADMIN_TOKEN` instead; it takes precedence.)

### Meta token notes

Use a System User token from Business Settings if you want it to never expire; a regular user token from Graph API Explorer expires in ~60 days. It needs the `ads_read` permission on the Velour Perfumes ad account.

## What the numbers mean

- **Total Sales** — Shopify order totals (incl. shipping charged, minus refunds), AUD. Test and cancelled orders excluded.
- **Blended Spend** — Meta spend for the configured campaign IDs only (the rest of the ad account is ignored).
- **Adjusted COGS** — per-order landed cost from the supplier quote (1 jar $14.79 / 2 jars $19.49 / 3 jars $28.17 USD, shipping to AU included), converted at the USD→AUD rate in **Edit expenses**. Orders of 4+ jars use the cheapest tier combination.
- **Payment Gateway Costs** — default 1.75% + A$0.30 per order (Shopify Payments AU domestic). Adjust in **Edit expenses**.
- **Shipping Costs** — extra per-order shipping you pay (default A$0 because the supplier quote already includes delivery).
- **Net Profit** = Sales − Spend − COGS − Shipping − Gateway fees − daily fixed costs.

All assumptions are editable via **Edit expenses** (saved in your browser). Days follow Perth time, matching both the store and the ad account.

## Run locally

```
npm install
set META_ACCESS_TOKEN=... && set SHOPIFY_ADMIN_TOKEN=... && node server.js
```

Then open http://localhost:3000.
