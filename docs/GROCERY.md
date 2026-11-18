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

## What differs

- Colours, logo, wording and the home page come from `lib/brand.js`, `public/grocery.css`, `public/grocery.js`, `views/landing-grocery.ejs` and `public/landing-grocery.*`.
- The starter library of restaurant dishes is hidden. The demo team's practice store is filled with grocery products.
- Printed QR stickers and standees still use the Food Lens artwork.
