# Deploy with GitHub Actions

`.github/workflows/deploy.yml` runs `npm test` on every push and pull request. When a push to `main`
passes, it logs in to the server over SSH and runs `/usr/local/bin/digital-menu-deploy` (pull, `npm ci`
if the lockfile changed, restart). Branches other than `main` are only tested, never deployed.

## One-time setup

**1. On the server (as root)**: a locked-down `deployer` user that can run only the deploy script:

```bash
sed -i '2i export HOME=/root' /usr/local/bin/digital-menu-deploy
useradd -m -s /bin/bash deployer
echo 'deployer ALL=(root) NOPASSWD: /usr/local/bin/digital-menu-deploy' > /etc/sudoers.d/deployer && chmod 440 /etc/sudoers.d/deployer
ssh-keygen -t ed25519 -N "" -C github-actions -f /root/gha_key
install -d -m 700 -o deployer -g deployer /home/deployer/.ssh
echo "command=\"sudo /usr/local/bin/digital-menu-deploy\",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding $(cat /root/gha_key.pub)" > /home/deployer/.ssh/authorized_keys
chown deployer:deployer /home/deployer/.ssh/authorized_keys && chmod 600 /home/deployer/.ssh/authorized_keys
cat /root/gha_key        # copy this whole block into the DEPLOY_SSH_KEY secret, then:
shred -u /root/gha_key /root/gha_key.pub
```

**2. On your computer**: the server's host key, to pin it:

```bash
ssh-keyscan -t ed25519 187.126.122.108
```

**3. In GitHub** (repo → Settings → Secrets and variables → Actions → New repository secret):

| Secret | Value |
|---|---|
| `DEPLOY_HOST` | `187.126.122.108` |
| `DEPLOY_USER` | `deployer` |
| `DEPLOY_SSH_KEY` | the private key printed in step 1 |
| `DEPLOY_KNOWN_HOSTS` | the line printed in step 2 |

**4. Optional**: once a push deploys through Actions, turn off the one-minute poller:
`systemctl disable --now digital-menu-deploy.timer`

Without the four secrets the workflow still runs the tests and skips the deploy step.
