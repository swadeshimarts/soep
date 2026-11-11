// The app served under a sub-path of a shared domain: BASE_URL=http://test.local/digital-menu
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'menucard-base-'));
process.env.ADMIN_EMAIL = 'admin@test.com';
process.env.ADMIN_PASSWORD = 'AdminPass123';
process.env.BASE_URL = 'http://test.local/digital-menu';
process.env.LOGIN_RATE_LIMIT = '10000';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startMongo } = require('./helpers');

let base, server, mongo, db;
test.before(async () => {
  mongo = await startMongo();
  db = require('../lib/db');
  const app = require('../app');
  await db.init();
  await new Promise(r => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }); });
});
test.after(async () => { server.close(); await db.close(); await mongo.stop(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

const get = (p, headers) => fetch(base + p, { headers, redirect: 'manual' });

test('pages, scripts and styles carry the prefix; nothing is served outside it', async () => {
  const landing = await (await get('/digital-menu/')).text();
  assert.match(landing, /href="\/digital-menu\/style\.css(\?v=[0-9a-z]+)?"/);
  assert.match(landing, /href="\/digital-menu\/login"/);
  assert.doesNotMatch(landing, /(href|src)="\/(?!digital-menu)/);
  const login = await (await get('/digital-menu/login')).text();
  assert.match(login, /src="\/digital-menu\/app\.js(\?v=[0-9a-z]+)?"/);
  assert.match(login, /'\/digital-menu\/dashboard'/);
  const appjs = await get('/digital-menu/app.js');
  assert.match(appjs.headers.get('content-type'), /javascript/);
  assert.match(await appjs.text(), /location\.href = '\/digital-menu\/login'/);
  assert.match(await (await get('/digital-menu/style.css')).text(), /url\(\/digital-menu\/fonts\//);
  assert.equal((await get('/digital-menu/fonts/inter-latin.woff2')).status, 200);
  assert.equal((await get('/login')).status, 404);
  assert.equal((await get('/app.js')).status, 404);
  assert.equal((await get('/health')).status, 200);               // the host's own probe, at the root
  assert.equal((await get('/digital-menu/health')).status, 200);
});

test('api, login cookie, menu link and docs all live under the prefix', async () => {
  const login = await fetch(base + '/digital-menu/api/v1/auth/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@test.com', password: 'AdminPass123' }) });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /Path=\/digital-menu/);
  const cookie = setCookie.split(';')[0];
  const made = await fetch(base + '/digital-menu/api/v1/admin/restaurants', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ name: 'Sub Path Cafe', mobile: '9222200001', password: 'secret12' }) });
  const r = await made.json();
  assert.equal(made.status, 201);
  assert.equal(r.menu_url, `http://test.local/digital-menu/m/${r.slug}`);   // what the QR code encodes
  const menu = await get(`/digital-menu/m/${r.slug}`);
  assert.equal(menu.status, 200);
  assert.match(await menu.text(), /src="\/digital-menu\/app\.js(\?v=[0-9a-z]+)?"/);
  assert.equal((await get('/digital-menu/m/nope-nope')).status, 404);
  const spec = await (await get('/digital-menu/api/v1/openapi.json')).json();
  assert.equal(spec.servers[0].url, '/digital-menu/api/v1');
  assert.match(await (await get('/digital-menu/api/docs')).text(), /\/digital-menu\/api\/docs\/assets\/swagger-ui-bundle\.js/);
  const out = await fetch(base + '/digital-menu/api/v1/auth/session', { method: 'DELETE', headers: { cookie } });
  assert.equal(out.status, 204);
  assert.match(out.headers.get('set-cookie'), /Path=\/digital-menu/);        // so the browser really drops it
});
