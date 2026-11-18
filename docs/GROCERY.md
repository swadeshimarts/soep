# Grocery Lens (grocery.falfox.com)

The same code as Food Lens, started with `BRAND=grocery`. It gets the green design, grocery wording ("products", "store", "packing", "delivery partner"), the Grocery Lens logo and an online-shop home page. Without `BRAND` nothing changes, so Food Lens is served exactly as before.

It is a **separate site**: its own process, its own database and its own photos folder. Nothing is shared with Food Lens except the code.

## Set up once on the server

1. **DNS** (Cloudflare): add `grocery` pointing to the server, the same way as `foodlens`.
2. **Environment file** `/etc/grocery-lens/env` (copy `/etc/digital-menu/env`, then change these):
   ```
   BRAND=grocery
   PORT=3011
   BASE_URL=https://grocery.falfox.com
   MONGODB_DB=grocerylens            # a different database name: never share Food Lens data
   DATA_DIR=/var/lib/grocery-lens    # its own photos folder (create it, owned by the app user)
   SESSION_SECRET=<new, openssl rand -hex 32>
   ADMIN_EMAIL=<admin email for the grocery site>
   ADMIN_PASSWORD=<new strong password>
   ```
   Keep every key (Razorpay, Pine Labs, AI) in this file only, never in chat or git.
3. **Service** `/etc/systemd/system/grocery-lens.service`: the same as `digital-menu.service`, with `EnvironmentFile=/etc/grocery-lens/env` and the same `WorkingDirectory=/opt/digital-menu` (one copy of the code serves both).
   ```
   sudo systemctl daemon-reload && sudo systemctl enable --now grocery-lens
   ```
4. **nginx**: a `server` block for `grocery.falfox.com` like the Food Lens one, with `proxy_pass http://127.0.0.1:3011;`, and the Cloudflare origin certificate.

## Updating (both sites share the code)

```
cd /opt/digital-menu && git pull --ff-only && systemctl restart digital-menu grocery-lens
```

## The grocery order flow (only with `BRAND=grocery`; Food Lens keeps its table flow)

1. **Customer details first:** name, mobile, email, and for home delivery the address, a PIN code (chosen from the store's list) and a landmark. Or pickup.
2. **Delivery PIN codes** are set by the admin when onboarding a store (and can be edited), 6 digits each. A PIN outside the list cannot order delivery.
3. **Brand and weight:** each product has a brand (X when there is none, for example onion or tomato), a pack weight, and optional weight options with their own prices (250 g, 500 g, 1 kg ...). The customer picks the weight on the product card.
4. **Sequence:** the customer pays online or by UPI, or chooses pay on delivery / at pickup. Only then does the order reach the store manager. The manager marks it Paid or Pay on delivery and approves it to packing. The packing in-charge marks it packed, and the customer is told. For pickup the customer collects and the manager completes it. For delivery the delivery partner delivers, collects the money if needed and completes it.
5. **No tables:** table counts, table QR codes and the table filter are hidden; billing shows one tile per order.

## What differs

- Colours, logo, wording and the home page come from `lib/brand.js`, `public/grocery.css`, `public/grocery.js`, `views/landing-grocery.ejs` and `public/landing-grocery.*`.
- The starter library of restaurant dishes is hidden. The demo team's practice store is filled with grocery products.
- Printed QR stickers and standees still use the Food Lens artwork.
