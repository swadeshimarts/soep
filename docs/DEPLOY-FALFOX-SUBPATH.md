# Deploy at https://falfox.com/digital-menu (shared server, nginx)

The app is served under a path of a domain that other things may also use. Set `BASE_URL=https://falfox.com/digital-menu`; the app then keeps every page, link, API call,
cookie and QR code under `/digital-menu` (see `lib/basepath.js`). Nothing else on the server is touched: own user, folders, service, port, database and one nginx `location`.

| Thing | Value |
|---|---|
| Code | `/opt/digital-menu` |
| Data (photos) | `/var/lib/digital-menu` |
| Env file | `/etc/digital-menu/env` (mode 600) |
| Service | `digital-menu.service`, user `digital-menu` |
| Local port | `3010` (check it is free: `ss -tlnp \| grep 3010`) |
| Database | its own MongoDB database `digitalmenu` |

## 1. Check first (read-only)
```bash
node -v                                   # needs >= 22.13 (install Node 24 below if missing or older)
ss -tlnp | grep -E ':3010\b' || echo "3010 free"
dig +short falfox.com                      # must show this server's IP
grep -rn "falfox" /etc/nginx/sites-enabled/ /etc/nginx/conf.d/ 2>/dev/null   # an existing falfox.com server block?
```

## 2. Node 24 (only if `node -v` is older than 22.13)
```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt -y install nodejs
```
Do this only if no other project on the server depends on an older Node.

## 3. Code and service user
```bash
useradd --system --create-home --shell /usr/sbin/nologin digital-menu
mkdir -p /opt/digital-menu /var/lib/digital-menu /etc/digital-menu
git clone https://github.com/falfoxbusiness/digital-menu.git /opt/digital-menu     # private repo: use a deploy key or token
cd /opt/digital-menu && npm ci --omit=dev
chown -R digital-menu:digital-menu /opt/digital-menu /var/lib/digital-menu
```

## 4. Settings (secrets go only in this file)
```bash
cat > /etc/digital-menu/env <<EOF2
NODE_ENV=production
PORT=3010
BASE_URL=https://falfox.com/digital-menu
DATA_DIR=/var/lib/digital-menu
MONGODB_URI=PASTE-YOUR-ATLAS-URI-HERE
MONGODB_DB=digitalmenu
SESSION_SECRET=$(openssl rand -hex 32)
ADMIN_EMAIL=CHANGE-ME@example.com
ADMIN_PASSWORD=CHANGE-ME-LONG-PASSWORD
EOF2
chmod 600 /etc/digital-menu/env
nano /etc/digital-menu/env      # set MONGODB_URI, ADMIN_EMAIL and ADMIN_PASSWORD
```
`BASE_URL` is encoded in every QR code: get it right before printing any. Atlas: add this server's IP under Network Access, and use a database user with read/write on `digitalmenu`.

## 5. Service
```bash
cat > /etc/systemd/system/digital-menu.service <<'EOF2'
[Unit]
Description=Digital Menu Card
After=network.target

[Service]
User=digital-menu
WorkingDirectory=/opt/digital-menu
EnvironmentFile=/etc/digital-menu/env
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=/var/lib/digital-menu

[Install]
WantedBy=multi-user.target
EOF2
systemctl daemon-reload && systemctl enable --now digital-menu
curl -s localhost:3010/health        # {"status":"ok"}
journalctl -u digital-menu -n 30 --no-pager
```

## 6. nginx: add to the existing `falfox.com` HTTPS `server { … }` block only
```nginx
    location = /digital-menu { return 301 /digital-menu/; }
    location ^~ /digital-menu/ {
        proxy_pass http://127.0.0.1:3010;      # no path after the port: the URL is passed on unchanged
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        client_max_body_size 30m;
    }
```
```bash
nginx -t && systemctl reload nginx
```
If falfox.com has no server block or certificate yet, create one for it (and `certbot --nginx -d falfox.com`) before adding the location.

Verify: `https://falfox.com/digital-menu/` (landing), `/digital-menu/login`, then sign in with the admin email and password from the env file.

## Updating later
```bash
cd /opt/digital-menu && git pull --ff-only && npm ci --omit=dev && systemctl restart digital-menu
```
