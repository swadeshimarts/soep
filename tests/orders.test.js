// The ordering flow end to end: customer -> manager -> kitchen -> table supplier -> payment, with the safety rules.
const os = require('os');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'menucard-ord-'));
process.env.ADMIN_EMAIL = 'admin@test.com';
process.env.ADMIN_PASSWORD = 'AdminPass123';
process.env.BASE_URL = 'http://test.local';
process.env.LOGIN_RATE_LIMIT = '10000';
process.env.ORDER_RATE_LIMIT = '10000';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startMongo } = require('./helpers');

let base, server, mongo, db, payments;
test.before(async () => {
  mongo = await startMongo();
  db = require('../lib/db');
  payments = require('../lib/payments');
  const app = require('../app');
  await db.init();
  await new Promise(r => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }); });
});
test.after(async () => { server.close(); await db.close(); await mongo.stop(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

const call = async (method, url, { token, json, headers = {}, raw, sig } = {}) => {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (json || raw) h['content-type'] = 'application/json';
  if (sig) h['x-razorpay-signature'] = sig;
  const res = await fetch(base + url, { method, headers: h, body: raw ?? (json ? JSON.stringify(json) : undefined) });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
};
const login = async (identifier, password) => (await call('POST', '/api/v1/auth/login', { json: { identifier, password } })).body.token;
const until = async (fn, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise(r => setTimeout(r, 25)); } return false; };

// minimal Server-Sent Events client
const sse = (url, headers = {}) => new Promise((resolve, reject) => {
  const events = [];
  const req = http.get(base + url, { headers }, res => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(chunk)?.[1], data = /^data: (.+)$/m.exec(chunk)?.[1];
        if (ev) events.push({ ev, data: JSON.parse(data) });
      }
    });
    resolve({ events, status: res.statusCode, type: res.headers['content-type'], close: () => req.destroy() });
  });
  req.on('error', reject);
});

// ---- one restaurant with a full team, and a second one to prove they stay apart ----
const S = {};
async function setup(name, mobile, tag) {
  const admin = await login('admin@test.com', 'AdminPass123');
  const rest = (await call('POST', '/api/v1/admin/restaurants', { token: admin, json: { name, mobile, password: 'secret12' } })).body;
  const owner = await login(mobile, 'secret12');
  const cat = (await call('POST', '/api/v1/categories', { token: owner, json: { name: 'Mains' } })).body;
  const add = async (n, price) => (await call('POST', '/api/v1/items', { token: owner, json: { name: n, price, category_id: cat.id } })).body;
  const pizza = await add('Pizza', 320), cola = await add('Cola', 60.5);
  const staff = {};
  for (const role of ['manager', 'kitchen', 'waiter']) {
    const r = await call('POST', '/api/v1/team', { token: owner, json: { role, name: `${tag} ${role}`, mobile: `${mobile.slice(0, -2)}${{ manager: 11, kitchen: 22, waiter: 33 }[role]}`, password: 'staff123' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    staff[role] = await login(`${mobile.slice(0, -2)}${{ manager: 11, kitchen: 22, waiter: 33 }[role]}`, 'staff123');
  }
  return { rest, owner, slug: rest.slug, pizza, cola, staff };
}
test('setup: restaurants, menus and staff logins', async () => {
  S.a = await setup('Order Cafe', '9100000000', 'A');
  S.b = await setup('Other Cafe', '9200000000', 'B');
  assert.ok(S.a.staff.manager && S.a.staff.kitchen && S.a.staff.waiter);
});

const place = (r, extra = {}) => call('POST', `/api/v1/public/menu/${r.slug}/orders`, { json: { name: 'Asha', mobile: '9876543210', table: '7', items: [{ item_id: r.pizza.id, qty: 2 }, { item_id: r.cola.id, qty: 1 }], idem_key: crypto.randomUUID(), ...extra } });
const asCust = (o, token) => ({ headers: { 'x-order-token': token } });

test('ordering is off until the owner switches it on', async () => {
  let m = (await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body;
  assert.equal(m.restaurant.ordering, false);
  assert.equal((await place(S.a)).status, 403);
  const s = await call('PUT', '/api/v1/ordering/settings', { token: S.a.owner, json: { ordering_enabled: true, table_count: 12 } });
  assert.equal(s.body.ordering_enabled, true);
  await call('PUT', '/api/v1/ordering/settings', { token: S.b.owner, json: { ordering_enabled: true } });
  m = (await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body;
  assert.equal(m.restaurant.ordering, true); assert.equal(m.restaurant.table_count, 12); assert.equal(m.restaurant.pay_online, false);
});

test('customer places an order: totals come from the menu, a double tap makes one order', async () => {
  const key = crypto.randomUUID();
  // a tampered price / name in the request is ignored
  const r1 = await place(S.a, { idem_key: key, items: [{ item_id: S.a.pizza.id, qty: 2, price: 1, name: 'Free' }, { item_id: S.a.cola.id, qty: 1 }] });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.order.total, 700.5);        // 2 x 320 + 60.50
  assert.equal(r1.body.order.status, 'placed');
  assert.match(r1.body.order.number, /^#\d{3}$/);
  assert.ok(r1.body.token);
  const r2 = await place(S.a, { idem_key: key }); // the same tap arrives again
  assert.equal(r2.status, 200);
  assert.equal(r2.body.order.id, r1.body.order.id);
  assert.equal(r2.body.token, r1.body.token);
  assert.equal(await db.cols.orders.countDocuments({ restaurant_id: S.a.rest.id, idem_key: key }), 1);
  // two simultaneous submits with a fresh key: still exactly one order
  const k2 = crypto.randomUUID();
  const both = await Promise.all([place(S.a, { idem_key: k2 }), place(S.a, { idem_key: k2 })]);
  assert.equal(new Set(both.map(r => r.body.order.id)).size, 1);
  assert.equal(await db.cols.orders.countDocuments({ idem_key: k2 }), 1);
  // losing the race must not burn an order number: the next order is the very next number
  const numOf = r => Number(r.body.order.number.slice(1));
  const next = await place(S.a);
  assert.equal(numOf(next), numOf(both[0]) + 1, 'order numbers must not skip');
  await call('POST', `/api/v1/public/orders/${next.body.order.id}/cancel`, { headers: { 'x-order-token': next.body.token } });
  S.o1 = r1.body;
});

test('order input is validated', async () => {
  assert.equal((await place(S.a, { name: '' })).status, 400);
  assert.equal((await place(S.a, { mobile: 'abc' })).status, 400);
  assert.equal((await place(S.a, { table: '' })).status, 400);
  assert.equal((await place(S.a, { items: [] })).status, 400);
  assert.equal((await place(S.a, { items: [{ item_id: S.a.pizza.id, qty: 999 }] })).status, 400);
  assert.equal((await place(S.a, { items: [{ item_id: S.b.pizza.id, qty: 1 }] })).status, 409); // another restaurant's dish
  await call('PATCH', `/api/v1/items/${S.a.cola.id}/availability`, { token: S.a.owner, json: { available: false } });
  assert.equal((await place(S.a, { items: [{ item_id: S.a.cola.id, qty: 1 }] })).status, 409);   // sold out
  await call('PATCH', `/api/v1/items/${S.a.cola.id}/availability`, { token: S.a.owner, json: { available: true } });
});

test('only the customer holding the token can see or change an order', async () => {
  const { order, token } = S.o1;
  assert.equal((await call('GET', `/api/v1/public/orders/${order.id}`, asCust(order, token))).status, 200);
  assert.equal((await call('GET', `/api/v1/public/orders/${order.id}`, asCust(order, 'wrong'))).status, 404);
  assert.equal((await call('GET', `/api/v1/public/orders/${order.id}`)).status, 404);
  const other = await place(S.a);
  assert.equal((await call('GET', `/api/v1/public/orders/${order.id}`, asCust(order, other.body.token))).status, 404);
  assert.equal((await call('POST', `/api/v1/public/orders/${order.id}/cancel`, asCust(order, other.body.token))).status, 404);
  await call('POST', `/api/v1/public/orders/${other.body.order.id}/cancel`, asCust(other.body.order, other.body.token));
});

test('roles: each person sees and does only their part', async () => {
  const id = S.o1.order.id;
  const { manager, kitchen, waiter } = S.a.staff;
  // the manager sees it, with customer and money; the kitchen and table supplier do not see it yet
  const m = await call('GET', '/api/v1/staff/orders', { token: manager });
  const mo = m.body.orders.find(o => o.id === id);
  assert.equal(mo.customer.mobile, '9876543210'); assert.equal(mo.total, 700.5);
  assert.deepEqual((await call('GET', '/api/v1/staff/orders', { token: kitchen })).body.orders, []);
  // the table supplier takes new orders to the kitchen: he sees the dishes, never the customer or the money
  const wo = (await call('GET', '/api/v1/staff/orders', { token: waiter })).body.orders; assert.ok(wo.length >= 1 && wo.every(x => x.status === 'placed' && x.customer === undefined && x.total === undefined), 'new orders only, no customer and no money');
  // wrong role -> 403
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/confirm`, { token: kitchen, json: {} })).status, 403);
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/ready`, { token: waiter, json: {} })).status, 403);
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/served`, { token: kitchen, json: {} })).status, 403);
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/paid`, { token: waiter, json: { method: 'cash' } })).status, 403);
  assert.equal((await call('GET', '/api/v1/staff/menu', { token: kitchen })).status, 403);
  assert.equal((await call('GET', '/api/v1/staff/orders')).status, 401);
  // staff cannot use the owner's setup
  assert.equal((await call('GET', '/api/v1/team', { token: manager })).status, 403);
  assert.equal((await call('PUT', '/api/v1/ordering/settings', { token: manager, json: {} })).status, 403);
  // out of order is refused: it is not confirmed, so the kitchen cannot mark it ready
  const early = await call('POST', `/api/v1/staff/orders/${id}/ready`, { token: manager, json: {} });
  assert.equal(early.status, 409);
});

test('another restaurant cannot see or touch the order', async () => {
  const id = S.o1.order.id, mb = S.b.staff.manager;
  assert.deepEqual((await call('GET', '/api/v1/staff/orders', { token: mb })).body.orders.filter(o => o.id === id), []);
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/confirm`, { token: mb, json: {} })).status, 404);
  assert.equal((await call('PATCH', `/api/v1/staff/orders/${id}/items`, { token: mb, json: { items: [] } })).status, 404);
});

test('the manager edits the order, stale edits are refused, then confirms (KOT)', async () => {
  const id = S.o1.order.id, { manager, kitchen } = S.a.staff;
  let o = (await call('GET', '/api/v1/staff/orders', { token: manager })).body.orders.find(x => x.id === id);
  // remove the cola, make it 3 pizzas
  const edit = await call('PATCH', `/api/v1/staff/orders/${id}/items`, { token: manager, json: { version: o.version, items: [{ item_id: S.a.pizza.id, qty: 3 }] } });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  assert.equal(edit.body.order.total, 960); assert.equal(edit.body.order.items.length, 1);
  // someone else still holding the old version cannot overwrite it
  const stale = await call('PATCH', `/api/v1/staff/orders/${id}/items`, { token: manager, json: { version: o.version, items: [{ item_id: S.a.pizza.id, qty: 1 }] } });
  assert.equal(stale.status, 409); assert.equal(stale.body.order.total, 960); // and gets the current order back
  assert.equal((await call('PATCH', `/api/v1/staff/orders/${id}/items`, { token: manager, json: { version: edit.body.order.version, items: [] } })).status, 400);
  // the customer sees the change
  const c = (await call('GET', `/api/v1/public/orders/${id}`, { headers: { 'x-order-token': S.o1.token } })).body.order;
  assert.equal(c.total, 960); assert.equal(c.edited, true);
  // confirm sends the KOT; a stale version is refused
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/confirm`, { token: manager, json: { version: o.version } })).status, 409);
  const conf = await call('POST', `/api/v1/staff/orders/${id}/confirm`, { token: manager, json: { version: edit.body.order.version } });
  assert.equal(conf.status, 200); assert.equal(conf.body.order.status, 'confirmed'); assert.equal(conf.body.order.kot.no, S.o1.order.number);
  // the kitchen now sees it, without customer details or money
  const k = (await call('GET', '/api/v1/staff/orders', { token: kitchen })).body.orders.find(x => x.id === id);
  assert.equal(k.items[0].name, 'Pizza'); assert.equal(k.items[0].qty, 3);
  assert.equal(k.customer, undefined); assert.equal(k.total, undefined); assert.equal(k.items[0].price, undefined);
  // the manager can still change it while it is in the kitchen; the kitchen gets a change list
  const e2 = await call('PATCH', `/api/v1/staff/orders/${id}/items`, { token: manager, json: { version: conf.body.order.version, items: [{ item_id: S.a.pizza.id, qty: 3 }, { item_id: S.a.cola.id, qty: 2 }] } });
  assert.equal(e2.status, 200);
  const k2 = (await call('GET', '/api/v1/staff/orders', { token: kitchen })).body.orders.find(x => x.id === id);
  assert.equal(k2.kot.rev, 1); assert.deepEqual(k2.kot.changes.map(c => [c.type, c.name]), [['added', 'Cola']]);
});

test('two people pressing the same button: one wins, the other is told', async () => {
  const fresh = (await place(S.a)).body.order;
  const m = S.a.staff.manager;
  const v = (await call('GET', '/api/v1/staff/orders', { token: m })).body.orders.find(o => o.id === fresh.id).version;
  const rs = await Promise.all([1, 2, 3, 4].map(() => call('POST', `/api/v1/staff/orders/${fresh.id}/confirm`, { token: m, json: { version: v } })));
  assert.deepEqual(rs.map(r => r.status).sort(), [200, 409, 409, 409]);
  const lose = rs.find(r => r.status === 409);
  assert.equal(lose.body.order.status, 'confirmed');
  // reject vs confirm race on a new order
  const o2 = (await place(S.a)).body.order;
  const rr = await Promise.all([call('POST', `/api/v1/staff/orders/${o2.id}/confirm`, { token: m, json: {} }), call('POST', `/api/v1/staff/orders/${o2.id}/reject`, { token: m, json: { reason: 'Out of stock' } })]);
  assert.equal(rr.filter(r => r.status === 200).length >= 1, true);
  const final = await db.cols.orders.findOne({ _id: o2.id });
  assert.ok(['confirmed', 'cancelled'].includes(final.status));
});

test('kitchen: Food Ready, then the table supplier delivers; customer is told', async () => {
  const id = S.o1.order.id, { kitchen, waiter } = S.a.staff;
  const stream = await sse(`/api/v1/public/orders/${id}/stream?t=${S.o1.token}`);
  assert.match(stream.type, /text\/event-stream/);
  await until(() => stream.events.some(e => e.ev === 'hello'));
  const ready = await call('POST', `/api/v1/staff/orders/${id}/ready`, { token: kitchen, json: {} });
  assert.equal(ready.status, 200); assert.equal(ready.body.order.status, 'ready');
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/ready`, { token: kitchen, json: {} })).status, 409); // pressed twice
  // the customer's open page receives "food ready" by itself
  assert.ok(await until(() => stream.events.some(e => e.ev === 'order' && e.data.order.status === 'ready')), 'customer was not told');
  const w = (await call('GET', '/api/v1/staff/orders', { token: waiter })).body.orders.find(o => o.id === id);
  assert.ok(w); assert.equal(w.table, '7'); assert.equal(w.customer, undefined);
  assert.equal((await call('GET', '/api/v1/staff/orders', { token: kitchen })).body.orders.some(o => o.id === id), false); // it left the kitchen board
  const served = await call('POST', `/api/v1/staff/orders/${id}/served`, { token: waiter, json: {} });
  assert.equal(served.body.order.status, 'served');
  assert.ok(await until(() => stream.events.some(e => e.ev === 'order' && e.data.order.status === 'served')));
  stream.close();
});

test('payment: tip, pay at the counter, manager records it', async () => {
  const id = S.o1.order.id, t = S.o1.token, m = S.a.staff.manager;
  const H = { headers: { 'x-order-token': t } };
  const tip = await call('PATCH', `/api/v1/public/orders/${id}/tip`, { ...H, json: { tip: 50 } });
  assert.equal(tip.body.order.tip, 50); assert.equal(tip.body.order.total, 1131); // 3 pizza 960 + 2 cola 121 + tip 50
  assert.equal((await call('PATCH', `/api/v1/public/orders/${id}/tip`, { ...H, json: { tip: -5 } })).status, 400);
  assert.equal((await call('PATCH', `/api/v1/public/orders/${id}/tip`, { ...H, json: { tip: 'lots' } })).status, 400);
  // online payment is not set up at this restaurant
  assert.equal((await call('POST', `/api/v1/public/orders/${id}/pay/online`, H)).status, 409);
  // "I will pay at the counter" alerts the manager
  const mgr = await sse('/api/v1/staff/stream', { authorization: `Bearer ${S.a.staff.manager}` });
  const ktc = await sse('/api/v1/staff/stream', { authorization: `Bearer ${S.a.staff.kitchen}` });
  await until(() => mgr.events.length && ktc.events.length);
  const req = await call('POST', `/api/v1/public/orders/${id}/pay/counter`, H);
  assert.equal(req.body.order.payment.requested, 'counter');
  assert.ok(await until(() => mgr.events.some(e => e.ev === 'attention' && e.data.kind === 'pay-counter')));
  await new Promise(r => setTimeout(r, 100));
  assert.equal(ktc.events.some(e => e.ev === 'attention'), false, 'the kitchen must not get payment alerts');
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/paid`, { token: m, json: { method: 'bitcoin' } })).status, 400);
  const paid = await call('POST', `/api/v1/staff/orders/${id}/paid`, { token: m, json: { method: 'pos', tip: 80 } });
  assert.equal(paid.status, 200); assert.equal(paid.body.order.status, 'paid'); assert.equal(paid.body.order.total, 1161); assert.equal(paid.body.order.payment.method, 'pos');
  // paid is final: nothing moves, nothing is paid twice, the tip is locked
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/paid`, { token: m, json: { method: 'cash' } })).status, 409);
  assert.equal((await call('PATCH', `/api/v1/public/orders/${id}/tip`, { ...H, json: { tip: 1 } })).status, 409);
  assert.equal((await call('PATCH', `/api/v1/staff/orders/${id}/items`, { token: m, json: { version: paid.body.order.version, items: [{ item_id: S.a.pizza.id, qty: 1 }] } })).status, 409);
  mgr.close(); ktc.close();
});

test('online payment with Razorpay: verified signature, webhook, wrong amount ignored', async () => {
  const KEY = 'rzp_test_abc123', SECRET = 'key_secret_value', HOOK = 'hook_secret_value';
  const bad = await call('PUT', '/api/v1/ordering/settings', { token: S.a.owner, json: { razorpay_key_id: 'nonsense' } });
  assert.equal(bad.status, 400);
  const set = await call('PUT', '/api/v1/ordering/settings', { token: S.a.owner, json: { razorpay_key_id: KEY, razorpay_key_secret: SECRET, razorpay_webhook_secret: HOOK } });
  assert.equal(set.body.can_pay_online, true); assert.equal(set.body.has_razorpay_secret, true);
  assert.equal(JSON.stringify(set.body).includes(SECRET), false, 'secrets must never be sent back');
  assert.equal((await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body.restaurant.pay_online, true);

  let created = 0;
  payments.setCreateOrder(async ({ keyId, secret, amount }) => { created++; assert.equal(keyId, KEY); assert.equal(secret, SECRET); return { id: 'order_T' + created, amount }; });
  const flow = async () => {
    const o = (await place(S.a)).body, id = o.order.id, H = { headers: { 'x-order-token': o.token } };
    const m = S.a.staff.manager;
    await call('POST', `/api/v1/staff/orders/${id}/confirm`, { token: m, json: {} });
    await call('POST', `/api/v1/staff/orders/${id}/ready`, { token: S.a.staff.kitchen, json: {} });
    await call('POST', `/api/v1/staff/orders/${id}/served`, { token: S.a.staff.waiter, json: {} });
    return { id, H };
  };
  // too early: the bill cannot be paid before the food is served
  const early = (await place(S.a)).body;
  assert.equal((await call('POST', `/api/v1/public/orders/${early.order.id}/pay/online`, { headers: { 'x-order-token': early.token } })).status, 409);

  const { id, H } = await flow();
  await call('PATCH', `/api/v1/public/orders/${id}/tip`, { ...H, json: { tip: 30 } });
  const start = await call('POST', `/api/v1/public/orders/${id}/pay/online`, H);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  assert.equal(start.body.amount, 70050 + 3000); assert.equal(start.body.key_id, KEY); assert.equal(start.body.currency, 'INR');
  const rzOrder = start.body.razorpay_order_id;
  const sign = (o, p, k = SECRET) => crypto.createHmac('sha256', k).update(`${o}|${p}`).digest('hex');
  // a forged signature does not pay
  const forged = await call('POST', `/api/v1/public/orders/${id}/pay/online/confirm`, { ...H, json: { razorpay_order_id: rzOrder, razorpay_payment_id: 'pay_1', razorpay_signature: sign(rzOrder, 'pay_1', 'wrong') } });
  assert.equal(forged.status, 400);
  assert.equal((await call('GET', `/api/v1/public/orders/${id}`, H)).body.order.status, 'served');
  // a signature for a different Razorpay order does not pay this one
  assert.equal((await call('POST', `/api/v1/public/orders/${id}/pay/online/confirm`, { ...H, json: { razorpay_order_id: 'order_other', razorpay_payment_id: 'pay_1', razorpay_signature: sign('order_other', 'pay_1') } })).status, 400);
  const ok = await call('POST', `/api/v1/public/orders/${id}/pay/online/confirm`, { ...H, json: { razorpay_order_id: rzOrder, razorpay_payment_id: 'pay_1', razorpay_signature: sign(rzOrder, 'pay_1') } });
  assert.equal(ok.status, 200); assert.equal(ok.body.order.status, 'paid'); assert.equal(ok.body.order.payment.method, 'online');
  // the browser retrying the same confirmation is harmless
  assert.equal((await call('POST', `/api/v1/public/orders/${id}/pay/online/confirm`, { ...H, json: { razorpay_order_id: rzOrder, razorpay_payment_id: 'pay_1', razorpay_signature: sign(rzOrder, 'pay_1') } })).status, 200);

  // webhook: the customer closed the page right after paying
  const w = await flow();
  const st = (await call('POST', `/api/v1/public/orders/${w.id}/pay/online`, w.H)).body;
  const body = (amount, extra = {}) => JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_W', order_id: st.razorpay_order_id, amount, ...extra } } } });
  const hook = (raw, key = HOOK) => call('POST', `/api/v1/webhooks/razorpay/${S.a.rest.id}`, { raw, sig: crypto.createHmac('sha256', key).update(raw).digest('hex') });
  assert.equal((await hook(body(70050), 'wrong-secret')).status, 400);                  // bad signature
  assert.equal((await call('POST', `/api/v1/webhooks/razorpay/${S.a.rest.id}`, { raw: body(70050) })).status, 400); // no signature
  await hook(body(1));                                                                   // wrong amount is ignored
  assert.equal((await call('GET', `/api/v1/public/orders/${w.id}`, w.H)).body.order.status, 'served');
  assert.equal((await hook(body(70050))).status, 200);
  assert.equal((await call('GET', `/api/v1/public/orders/${w.id}`, w.H)).body.order.status, 'paid');
  assert.equal((await hook(body(70050))).status, 200);                                  // delivered twice: still fine
  assert.equal(await db.cols.orders.countDocuments({ _id: w.id, status: 'paid' }), 1);
  // a tip change after a Razorpay order exists forces a fresh one (no stale amount)
  const t = await flow();
  const s1 = (await call('POST', `/api/v1/public/orders/${t.id}/pay/online`, t.H)).body;
  await call('PATCH', `/api/v1/public/orders/${t.id}/tip`, { ...t.H, json: { tip: 99 } });
  assert.equal((await db.cols.orders.findOne({ _id: t.id })).payment.razorpay_order_id, null);
  assert.equal((await call('POST', `/api/v1/public/orders/${t.id}/pay/online/confirm`, { ...t.H, json: { razorpay_order_id: s1.razorpay_order_id, razorpay_payment_id: 'pay_2', razorpay_signature: sign(s1.razorpay_order_id, 'pay_2') } })).status, 400);
});

test('live updates: staff screens get only what their role may see', async () => {
  const mgr = await sse('/api/v1/staff/stream', { authorization: `Bearer ${S.a.staff.manager}` });
  const ktc = await sse('/api/v1/staff/stream', { authorization: `Bearer ${S.a.staff.kitchen}` });
  const wtr = await sse('/api/v1/staff/stream', { authorization: `Bearer ${S.a.staff.waiter}` });
  const other = await sse('/api/v1/staff/stream', { authorization: `Bearer ${S.b.staff.manager}` });
  await until(() => [mgr, ktc, wtr, other].every(s => s.events.length));
  const o = (await place(S.a)).body;
  assert.ok(await until(() => mgr.events.some(e => e.ev === 'order' && e.data.order.id === o.order.id && e.data.order.customer)), 'manager not told');
  assert.ok(mgr.events.some(e => e.ev === 'attention' && e.data.kind === 'new-order'));
  await new Promise(r => setTimeout(r, 150));
  assert.equal(ktc.events.filter(e => e.ev === 'order').length, 0, 'the kitchen must not see an order that is not confirmed');
  assert.ok(wtr.events.some(e => e.ev === 'order' && e.data.order.id === o.order.id && !e.data.order.customer), 'the table supplier is told of the new order, without customer details');
  assert.equal(other.events.some(e => e.ev === 'order'), false, 'another restaurant must see nothing');
  await call('POST', `/api/v1/staff/orders/${o.order.id}/confirm`, { token: S.a.staff.manager, json: {} });
  assert.ok(await until(() => ktc.events.some(e => e.ev === 'order' && e.data.order.id === o.order.id)));
  const kev = ktc.events.find(e => e.ev === 'order').data.order;
  assert.equal(kev.customer, undefined); assert.equal(kev.total, undefined);
  [mgr, ktc, wtr, other].forEach(s => s.close());
  // a stream needs a login (staff) or the order token (customer)
  assert.equal((await call('GET', '/api/v1/staff/stream')).status, 401);
  assert.equal((await call('GET', `/api/v1/public/orders/${o.order.id}/stream?t=nope`)).status, 404);
});

test('cancel: the customer can until the manager confirms; the manager can reject', async () => {
  const a = (await place(S.a)).body;
  const c = await call('POST', `/api/v1/public/orders/${a.order.id}/cancel`, { headers: { 'x-order-token': a.token } });
  assert.equal(c.body.order.status, 'cancelled');
  const b = (await place(S.a)).body;
  await call('POST', `/api/v1/staff/orders/${b.order.id}/confirm`, { token: S.a.staff.manager, json: {} });
  const late = await call('POST', `/api/v1/public/orders/${b.order.id}/cancel`, { headers: { 'x-order-token': b.token } });
  assert.equal(late.status, 409); assert.equal(late.body.order.status, 'confirmed');
  const rej = await call('POST', `/api/v1/staff/orders/${b.order.id}/reject`, { token: S.a.staff.manager, json: { reason: 'Kitchen closed' } });
  assert.equal(rej.body.order.status, 'cancelled'); assert.equal(rej.body.order.cancel_reason, 'Kitchen closed');
  assert.equal((await call('POST', `/api/v1/staff/orders/${b.order.id}/ready`, { token: S.a.staff.kitchen, json: {} })).status, 409);
});

test('staff accounts: owner manages them; disabled, deleted or other restaurants lose access', async () => {
  const dup = await call('POST', '/api/v1/team', { token: S.a.owner, json: { role: 'waiter', name: 'Dup', mobile: '9100000011', password: 'abcdef' } });
  assert.equal(dup.status, 409);
  assert.equal((await call('POST', '/api/v1/team', { token: S.a.owner, json: { role: 'admin', name: 'X', mobile: '9100000099' } })).status, 400);
  const made = await call('POST', '/api/v1/team', { token: S.a.owner, json: { role: 'waiter', name: 'Temp', mobile: '9100000055' } });
  assert.equal(made.status, 201); assert.ok(made.body.generated_password);
  const tok = await login('9100000055', made.body.generated_password);
  assert.equal((await call('GET', '/api/v1/staff/orders', { token: tok })).status, 200);
  assert.equal((await call('PATCH', `/api/v1/team/${made.body.id}`, { token: S.b.owner, json: { disabled: true } })).status, 404); // not their staff
  await call('PATCH', `/api/v1/team/${made.body.id}`, { token: S.a.owner, json: { disabled: true } });
  assert.equal((await call('GET', '/api/v1/staff/orders', { token: tok })).status, 401);
  assert.equal((await call('POST', '/api/v1/auth/login', { json: { identifier: '9100000055', password: made.body.generated_password } })).status, 403);
  const listed = await call('GET', '/api/v1/team', { token: S.a.owner });
  assert.equal(listed.body.staff.length, 4); assert.equal(listed.body.staff.some(s => s.password_hash), false);
  assert.equal((await call('DELETE', `/api/v1/team/${made.body.id}`, { token: S.a.owner })).status, 204);
  // switching the restaurant off locks its staff out and hides the menu ordering
  const admin = await login('admin@test.com', 'AdminPass123');
  await call('PATCH', `/api/v1/admin/restaurants/${S.b.rest.id}`, { token: admin, json: { active: false } });
  assert.equal((await call('GET', '/api/v1/staff/orders', { token: S.b.staff.manager })).status, 401);
  assert.equal((await place(S.b)).status, 404);
});

test('table QR codes carry the table number', async () => {
  const r = await call('GET', '/api/v1/ordering/table-qr.png?table=5', { token: S.a.owner });
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal((await call('GET', '/api/v1/ordering/table-qr.png?table=5')).status, 401);
});

test('pay with the order: paid while it is cooked, closes when served', async () => {
  const o = S.a.owner, m = S.a.staff.manager;
  assert.equal((await call('PUT', '/api/v1/ordering/settings', { token: o, json: { pay_mode: 'sometime' } })).status, 400);
  const set = await call('PUT', '/api/v1/ordering/settings', { token: o, json: { pay_mode: 'now' } });
  assert.equal(set.body.pay_mode, 'now');
  assert.equal((await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body.restaurant.pay_mode, 'now');
  const placed = (await call('POST', `/api/v1/public/menu/${S.a.slug}/orders`, { json: { name: 'Pre', mobile: '9811122233', table: '4', idem_key: 'prepay-1', items: [{ item_id: S.a.pizza.id, qty: 1 }] } })).body;
  const id = placed.order.id, H = { headers: { 'x-order-token': placed.token } };
  assert.equal(placed.order.pay_when, 'now');
  assert.equal((await call('POST', `/api/v1/public/orders/${id}/pay/counter`, H)).body.order.payment.requested, 'counter'); // allowed before the food is served
  const paid = await call('POST', `/api/v1/staff/orders/${id}/paid`, { token: m, json: { method: 'cash' } });
  assert.equal(paid.status, 200); assert.equal(paid.body.order.status, 'placed'); assert.equal(paid.body.order.payment.status, 'paid');
  assert.equal((await call('POST', `/api/v1/public/orders/${id}/cancel`, H)).status, 409); // paid orders are cancelled by the restaurant
  await call('POST', `/api/v1/staff/orders/${id}/confirm`, { token: m, json: { version: paid.body.order.version } });
  await call('POST', `/api/v1/staff/orders/${id}/ready`, { token: S.a.staff.kitchen });
  const served = await call('POST', `/api/v1/staff/orders/${id}/served`, { token: S.a.staff.waiter });
  assert.equal(served.body.order.status, 'paid'); // already paid, so serving closes it
  await call('PUT', '/api/v1/ordering/settings', { token: o, json: { pay_mode: 'later' } });
});

test('non table based ordering (tea shop): no table needed, shown as pickup', async () => {
  const o = S.a.owner;
  assert.equal((await call('PUT', '/api/v1/ordering/settings', { token: o, json: { order_type: 'dining' } })).status, 400);
  assert.equal((await call('PUT', '/api/v1/ordering/settings', { token: o, json: { order_type: 'counter' } })).body.order_type, 'counter');
  assert.equal((await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body.restaurant.order_type, 'counter');
  const r = await call('POST', `/api/v1/public/menu/${S.a.slug}/orders`, { json: { name: 'Tea', mobile: '9811100011', idem_key: 'counter-1', items: [{ item_id: S.a.cola.id, qty: 2 }] } });
  assert.equal(r.status, 201); assert.equal(r.body.order.table, ''); assert.equal(r.body.order.order_type, 'counter');
  await call('PUT', '/api/v1/ordering/settings', { token: o, json: { order_type: 'table' } });
  assert.equal((await call('POST', `/api/v1/public/menu/${S.a.slug}/orders`, { json: { name: 'Tea', mobile: '9811100011', idem_key: 'counter-2', items: [{ item_id: S.a.cola.id, qty: 1 }] } })).status, 400);
});

test('billing: counter bills for walk-ins and the bill history', async () => {
  const o = S.a.owner;
  const bad = await call('POST', '/api/v1/billing/bills', { token: o, json: { method: 'gold', items: [{ item_id: S.a.cola.id, qty: 1 }] } });
  assert.equal(bad.status, 400);
  assert.equal((await call('POST', '/api/v1/billing/bills', { token: o, json: { method: 'cash', items: [] } })).status, 400);
  const make = (extra = {}) => call('POST', '/api/v1/billing/bills', { token: o, json: { method: 'pos', items: [{ item_id: S.a.cola.id, qty: 3 }], ...extra } });
  const b = await make({ idem_key: 'bill-1', name: 'Ravi', mobile: '9811100022' });
  assert.equal(b.status, 201); assert.equal(b.body.bill.source, 'counter'); assert.match(b.body.bill.number, /^#\d+$/);
  assert.equal(b.body.bill.total, 181.5); assert.equal(b.body.bill.method, 'pos');
  assert.equal((await make({ method: 'upi' })).status, 400, 'only cash and POS are accepted'); assert.equal((await make({ method: 'card' })).status, 400);
  assert.equal((await make({ idem_key: 'bill-1' })).body.bill.id, b.body.bill.id, 'a double tap does not make a second bill');
  const h = await call('GET', '/api/v1/billing/bills', { token: o });
  assert.equal(h.status, 200);
  assert.ok(h.body.bills.some(x => x.id === b.body.bill.id));
  assert.equal(h.body.summary.count, h.body.bills.length);
  assert.ok(h.body.summary.by_method.pos >= 181.5);
  assert.equal((await call('GET', '/api/v1/billing/bills?from=2020-02-01&to=2019-01-01', { token: o })).status, 400);
  assert.equal((await call('GET', '/api/v1/billing/bills', { token: S.a.staff.kitchen })).status, 403);
});

test('track by mobile number: status only, no secrets, only this restaurant and the last day', async () => {
  const mob = '98700' + String(Math.floor(Math.random() * 90000) + 10000);
  const placed = (await place(S.a, { mobile: mob, idem_key: 'look-1' })).body;
  const r = await call('GET', `/api/v1/public/menu/${S.a.slug}/orders/lookup?mobile=${encodeURIComponent('+91 ' + mob)}`);
  assert.equal(r.status, 200); assert.equal(r.body.orders.length, 1);
  const o = r.body.orders[0];
  assert.equal(o.id, placed.order.id); assert.equal(o.status, 'placed'); assert.ok(o.items.length);
  assert.equal(JSON.stringify(r.body).includes(placed.token), false); assert.equal('customer' in o, false); assert.equal('mobile' in o, false);
  assert.equal((await call('GET', `/api/v1/public/menu/${S.a.slug}/orders/lookup?mobile=123`)).status, 400);
  assert.deepEqual((await call('GET', `/api/v1/public/menu/${S.a.slug}/orders/lookup?mobile=${mob}`)).body.orders.map(x => x.id), [placed.order.id]);
  const other = await call('GET', `/api/v1/public/menu/${S.b.slug}/orders/lookup?mobile=${mob}`);
  assert.ok(other.status !== 200 || other.body.orders.length === 0, 'another restaurant never sees these orders');
});

test('table QR downloads are named after the restaurant, and one zip holds every table', async () => {
  const o = S.a.owner;
  const one = await fetch(`${base}/api/v1/ordering/table-qr.png?table=3&download=1`, { headers: { authorization: `Bearer ${o}` } });
  const disp = one.headers.get('content-disposition');
  assert.match(disp, /attachment; filename="[A-Za-z0-9-]+-Table-3\.png"/);
  const z = await fetch(`${base}/api/v1/ordering/table-qr.zip?count=3`, { headers: { authorization: `Bearer ${o}` } });
  assert.equal(z.status, 200); assert.match(z.headers.get('content-disposition'), /Table-QR-Codes\.zip/);
  const buf = Buffer.from(await z.arrayBuffer());
  assert.equal(buf.readUInt32LE(0), 0x04034b50); assert.equal(buf.readUInt16LE(buf.length - 22 + 10), 3, 'three files in the archive');
  for (const t of [1, 2, 3]) assert.ok(buf.includes(Buffer.from(`-Table-${t}.png`)));
  assert.equal((await call('GET', '/api/v1/ordering/table-qr.zip?count=0', { token: o })).status, 400);
});

test('starter menu library: seeded once, hidden from customers, offered in Add menu, and importable', async () => {
  const { seedCatalog, CATALOG } = require('../lib/catalog');
  const total = Object.values(CATALOG).reduce((n, d) => n + d.length, 0);
  const first = await seedCatalog();
  assert.equal(first.added, total);
  assert.equal((await seedCatalog()).added, 0, 'seeding again adds nothing');
  const staleCategory = await db.cols.categories.findOne({ restaurant_id: S.a.rest.id });
  await db.cols.items.insertOne({ _id: 990001, restaurant_id: S.a.rest.id, category_id: staleCategory._id, name: 'Dragon Chicken', description: '', price: 220, image: 'lib-d-dragon-chicken.jpg', available: true });
  await seedCatalog();
  assert.equal((await db.cols.items.findOne({ _id: 990001 })).image, 'lib-d-dragon-chicken-ai.jpg', 'existing Food Lens-managed photos refresh after a library replacement');
  const sys = await db.cols.restaurants.findOne({ slug: 'food-lens-library' });
  assert.equal(await db.cols.items.countDocuments({ restaurant_id: sys._id, image: null }), 0, 'every starter dish has a picture');
  const admin = await login(process.env.ADMIN_EMAIL || 'admin@test.com', process.env.ADMIN_PASSWORD || 'AdminPass123');
  assert.ok(admin, 'admin can log in');
  const list = await call('GET', '/api/v1/admin/restaurants', { token: admin });
  assert.equal(list.body.restaurants.some(r => r.slug === 'food-lens-library'), false, 'not listed as a customer');
  assert.equal((await call('GET', '/api/v1/public/menu/food-lens-library')).status, 404, 'not a public menu');
  const cats = await call('GET', '/api/v1/library/categories', { token: S.a.owner });
  assert.ok(cats.body.categories.some(c => c.name === 'Pizza' && c.restaurant === 'Food Lens Menu Library'));
  const items = await call('GET', '/api/v1/library/items?category=Pizza&q=margherita', { token: S.a.owner });
  const dish = items.body.items.find(i => i.name === 'Margherita Pizza');
  assert.ok(dish && dish.image, 'a dish with a matching photo carries it');
  const cat = cats.body.categories.find(c => c.name === 'Tea & Coffee');
  const imp = await call('POST', '/api/v1/library/import', { token: S.a.owner, json: { items: [dish.id], categories: [{ category_id: cat.category_id, with_items: true }] } });
  assert.equal(imp.status, 200); assert.ok(imp.body.added_items > 10);
  // what is already on the menu is no longer offered
  const after = await call('GET', '/api/v1/library/items?category=Pizza&q=margherita', { token: S.a.owner });
  assert.ok(!after.body.items.some(i => i.name === 'Margherita Pizza'), 'an added dish is not offered again');
  assert.equal(after.body.total, after.body.items.length);
  assert.ok(!(await call('GET', '/api/v1/library/categories', { token: S.a.owner })).body.categories.some(c => c.name === 'Tea & Coffee' && c.restaurant === 'Food Lens Menu Library'), 'a category with everything added is not offered');
  const again = await call('POST', '/api/v1/library/import', { token: S.a.owner, json: { items: [dish.id], categories: [] } });
  assert.equal(again.body.added_items, 0, 'importing it again still adds nothing');
});

test('AR: a dish can carry a .glb model; only real glb files are accepted; it reaches the guest menu', async () => {
  const o = S.a.owner, id = S.a.pizza.id;
  const send = (name, bytes) => { const fd = new FormData(); fd.append('model', new Blob([bytes]), name); return fetch(`${base}/api/v1/items/${id}/model`, { method: 'POST', headers: { authorization: `Bearer ${o}` }, body: fd }); };
  assert.equal((await send('pizza.glb', Buffer.from('this is not a model'))).status, 400, 'a fake glb is refused');
  assert.equal((await send('pizza.txt', Buffer.from('glTF'))).status, 400, 'only .glb files');
  const glb = Buffer.alloc(20); glb.write('glTF', 0, 'latin1'); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(20, 8);
  const ok = await send('pizza.glb', glb);
  assert.equal(ok.status, 200); const item = await ok.json(); assert.match(item.model, /\/uploads\/[\w-]+\.glb$/);
  const menu = (await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body;
  assert.equal(menu.categories.flatMap(c => c.items).find(i => i.id === id).model, item.model);
  const file = await fetch(base + item.model); assert.equal(file.status, 200); assert.match(file.headers.get('content-type'), /model\/gltf-binary|octet-stream/);
  assert.equal((await call('DELETE', `/api/v1/items/${id}/model`, { token: o })).body.model, null);
  assert.equal((await fetch(base + item.model)).status, 404, 'the file is removed with the model');
});

test('3D from a photo: queued at the 3D service, finished by polling, saved as the dish model; refuses non-photos', async () => {
  const model3d = require('../lib/model3d');
  const o = S.a.owner;
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  const mk = (extra = {}) => call('POST', '/api/v1/items', { token: o, json: { name: '3D Dish ' + Math.random(), price: 10, category_id: S.a.pizza.category_id, image: png, ...extra } });
  // switched off (no FAL_KEY): a ticked box does nothing and the dashboard is told so
  delete process.env.FAL_KEY;
  assert.equal((await call('GET', '/api/v1/items', { token: o })).body.model3d, false);
  assert.equal((await mk({ make_3d: true })).body.model_status, null);

  process.env.FAL_KEY = 'test-key';
  const glb = Buffer.alloc(20); glb.write('glTF', 0, 'latin1'); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(20, 8);
  let polls = 0, submitted = null;
  model3d.setFetch(async (url, opts = {}) => {
    const json = body => ({ ok: true, status: 200, json: async () => body });
    if (url === 'https://queue.fal.run/fal-ai/triposr') {
      assert.equal(opts.headers.Authorization, 'Key test-key'); submitted = JSON.parse(opts.body);
      return json({ request_id: 'r1', status_url: 'https://queue.fal.run/fal-ai/triposr/requests/r1/status', response_url: 'https://queue.fal.run/fal-ai/triposr/requests/r1' });
    }
    if (url.endsWith('/status')) return json({ status: ++polls < 2 ? 'IN_PROGRESS' : 'COMPLETED' });
    if (url.endsWith('/requests/r1')) return json({ model_mesh: { url: 'https://v3.fal.media/files/x/model.glb' } });
    if (url.startsWith('https://v3.fal.media/')) return { ok: true, status: 200, arrayBuffer: async () => glb };
    throw new Error('unexpected ' + url);
  });
  const made = (await mk({ make_3d: true })).body;
  assert.equal(made.model_status, 'processing'); assert.equal(made.model, null);
  assert.match(submitted.image_url, /^data:image\/png;base64,/); assert.equal(submitted.output_format, 'glb');
  const first = await call('GET', `/api/v1/items/${made.id}/model/job`, { token: o });
  assert.equal(first.body.model_status, 'processing', 'still working on the first check');
  const done = await call('GET', `/api/v1/items/${made.id}/model/job`, { token: o });
  assert.equal(done.body.model_status, 'done'); assert.match(done.body.model, /\.glb$/);
  assert.equal((await fetch(base + done.body.model)).status, 200);
  assert.equal((await call('GET', '/api/v1/items', { token: o })).body.model3d, true);
  // no photo to work from
  const plain = await call('POST', '/api/v1/items', { token: o, json: { name: 'No photo ' + Math.random(), price: 5, category_id: S.a.pizza.category_id, make_3d: true } });
  assert.equal(plain.body.model_status, null);
  delete process.env.FAL_KEY; model3d.setFetch((...a) => fetch(...a));
});

test('3D from a photo via Hyper3D Rodin: button starts it, progress is reported, the .glb is saved', async () => {
  const model3d = require('../lib/model3d');
  const o = S.a.owner;
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  const dish = (await call('POST', '/api/v1/items', { token: o, json: { name: 'Rodin Dish ' + Math.random(), price: 10, category_id: S.a.pizza.category_id, image: png } })).body;
  process.env.RODIN_API_KEY = 'rodin-test';
  const glb = Buffer.alloc(20); glb.write('glTF', 0, 'latin1'); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(20, 8);
  let polls = 0, form = null;
  model3d.setFetch(async (url, opts = {}) => {
    const json = body => ({ ok: true, status: 201, json: async () => body });
    if (opts.headers?.Authorization) assert.equal(opts.headers.Authorization, 'Bearer rodin-test');
    if (url === 'https://api.hyper3d.com/api/v2/rodin') { form = opts.body; return json({ uuid: 'task1', jobs: { uuids: ['j1'], subscription_key: 'sub1' } }); }
    if (url.endsWith('/status')) { assert.equal(JSON.parse(opts.body).subscription_key, 'sub1'); return json({ jobs: [{ uuid: 'j1', status: ++polls < 2 ? 'Generating' : 'Done' }] }); }
    if (url.endsWith('/download')) { assert.equal(JSON.parse(opts.body).task_uuid, 'task1'); return json({ list: [{ name: 'model.glb', url: 'https://files.hyper3d.com/x/model.glb' }] }); }
    if (url.startsWith('https://files.hyper3d.com/')) return { ok: true, status: 200, arrayBuffer: async () => glb };
    throw new Error('unexpected ' + url);
  });
  const started = (await call('POST', `/api/v1/items/${dish.id}/model/generate`, { token: o })).body;
  assert.equal(started.model_status, 'processing'); assert.ok(started.model_progress > 0 && started.model_progress < 100);
  assert.equal(form.get('tier'), 'Gen-2.5-Low'); assert.ok(form.get('images'));
  assert.equal((await call('GET', `/api/v1/items/${dish.id}/model/job`, { token: o })).body.model_status, 'processing');
  const done = (await call('GET', `/api/v1/items/${dish.id}/model/job`, { token: o })).body;
  assert.equal(done.model_status, 'done'); assert.equal(done.model_progress, 100); assert.match(done.model, /\.glb$/);
  assert.equal((await fetch(base + done.model)).status, 200);
  delete process.env.RODIN_API_KEY; model3d.setFetch((...a) => fetch(...a));
});

test('bulk delete: several dishes are removed in one call; bad input is refused; other restaurants are untouched', async () => {
  const o = S.a.owner;
  const mk = async n => (await call('POST', '/api/v1/items', { token: o, json: { name: `Bulk ${n} ${Math.random()}`, price: 10, category_id: S.a.pizza.category_id } })).body.id;
  const [a, b, c] = [await mk(1), await mk(2), await mk(3)];
  assert.equal((await call('POST', '/api/v1/items/bulk-delete', { token: o, json: { ids: [] } })).status, 400);
  const r = await call('POST', '/api/v1/items/bulk-delete', { token: o, json: { ids: [a, b, 999999] } });
  assert.equal(r.status, 200); assert.equal(r.body.deleted, 2);
  const left = (await call('GET', '/api/v1/items', { token: o })).body.items.map(i => i.id);
  assert.ok(!left.includes(a) && !left.includes(b) && left.includes(c));
  const foreign = await call('POST', '/api/v1/items/bulk-delete', { token: o, json: { ids: [S.b.pizza.id] } });
  assert.equal(foreign.body.deleted, 0, 'a restaurant cannot delete another restaurant\'s dish');
  assert.ok((await call('GET', '/api/v1/items', { token: o })).body.items.some(i => i.id === c));
});

test('QR standee requests: designs, validation, Razorpay payment, admin moves it to printing and delivered', async () => {
  const o = S.a.owner, payments = require('../lib/payments');
  const admin = await login('admin@test.com', 'AdminPass123');
  const addr = { name: 'Asha', phone: '9876543210', line: '12 Main Road', city: 'Chennai', pincode: '600001' };
  const prods = (await call('GET', '/api/v1/standee/designs', { token: o })).body.designs;
  assert.equal(prods.length, 6); assert.equal(prods.filter(d => d.kind === 'sticker').length, 2, 'stickers are offered too');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';
  const pid = (id) => prods.find(p => p.id === id).pid;
  assert.equal((await call('POST', '/api/v1/admin/standee-products', { token: o, json: { name: 'X', price: 5, image: png } })).status, 403, 'only the admin manages the products');
  assert.equal((await call('PUT', `/api/v1/admin/standee-products/${pid('dark')}`, { token: admin, json: { price: -5 } })).status, 400);
  assert.equal((await call('PUT', `/api/v1/admin/standee-products/${pid('dark')}`, { token: admin, json: { price: 400 } })).body.price, 400, 'price changed');
  assert.equal((await call('POST', '/api/v1/admin/standee-products', { token: admin, json: { name: 'No picture', price: 100 } })).status, 400, 'a new product needs a picture');
  assert.equal((await call('POST', '/api/v1/admin/standee-products', { token: admin, json: { name: 'Bad kind', kind: 'poster', price: 100, image: png } })).status, 400);
  const mine = (await call('POST', '/api/v1/admin/standee-products', { token: admin, json: { name: 'Teak Table Stand', kind: 'standee', desc: 'Solid wood', price: 799, image: png } })).body;
  assert.match(mine.image, /\/uploads\/[\w-]+\.png$/); assert.equal(mine.design, null); assert.match(mine.id, /^p\d+$/);
  assert.equal((await call('GET', '/api/v1/standee/designs', { token: o })).body.designs.find(p => p.id === mine.id).price, 799, 'restaurants see it with its picture');
  assert.equal((await call('PUT', `/api/v1/admin/standee-products/${mine.pid}`, { token: admin, json: { remove_image: true } })).status, 400, 'a product of your own must keep its picture');
  assert.equal((await call('PUT', `/api/v1/admin/standee-products/${pid('sticker-round')}`, { token: admin, json: { price: 99 } })).body.price, 99);
  delete process.env.RAZORPAY_KEY_ID; delete process.env.RAZORPAY_KEY_SECRET;
  assert.equal((await call('POST', '/api/v1/standee/orders', { token: o, json: { design: 'classic', qty: 2, address: addr } })).status, 501, 'no platform keys: not available');
  process.env.RAZORPAY_KEY_ID = 'rzp_test_x'; process.env.RAZORPAY_KEY_SECRET = 'sekret';
  payments.setCreateOrder(async ({ amount }) => ({ id: 'order_' + amount }));
  const bad = (json) => call('POST', '/api/v1/standee/orders', { token: o, json });
  assert.equal((await bad({ design: 'nope', qty: 1, address: addr })).status, 400);
  assert.equal((await bad({ design: 'classic', qty: 0, address: addr })).status, 400);
  assert.equal((await bad({ design: 'classic', qty: 1, address: { ...addr, pincode: 'x' } })).status, 400);
  const made = (await bad({ design: 'dark', qty: 3, address: addr })).body;
  assert.equal(made.request.amount, 400 * 3, 'the price set by the admin is used'); assert.equal(made.checkout.amount, 400 * 3 * 100); assert.equal(made.request.status, 'awaiting_payment');
  const own = await bad({ design: mine.id, qty: 2, style: 'dark', address: addr }); assert.equal(own.body.request.amount, 1598); assert.equal(own.body.request.design_name, 'Teak Table Stand'); assert.equal(own.body.request.style, null, 'a product with its own picture has no sticker colour');
  const stk = (await bad({ design: 'sticker-round', qty: 1, address: addr })).body; assert.equal(stk.request.amount, 99); assert.equal(stk.request.design_name, 'Round Stickers (pack of 10)'); assert.equal(stk.request.style, 'classic', 'stickers default to the classic colours');
  const stk2 = (await bad({ design: 'sticker-square', qty: 1, style: 'dark', address: addr })).body.request; assert.equal(stk2.style_name, 'Premium Dark', 'stickers can wear a standee colour scheme');
  assert.equal((await bad({ design: 'dark', qty: 1, style: 'dark', address: addr })).body.request.style, null, 'standees have no sticker colour');
  const id = made.request.id;
  assert.equal((await call('POST', `/api/v1/standee/orders/${id}/confirm`, { token: o, json: { payment_id: 'pay_1', signature: 'wrong' } })).status, 400, 'bad signature refused');
  assert.equal((await call('PATCH', `/api/v1/admin/standee-orders/${id}`, { token: admin, json: { status: 'printing' } })).status, 409, 'not paid yet');
  const sig = payments.hmac('sekret', `${made.checkout.order_id}|pay_1`);
  const ok = await call('POST', `/api/v1/standee/orders/${id}/confirm`, { token: o, json: { payment_id: 'pay_1', signature: sig } });
  assert.equal(ok.body.status, 'paid');
  assert.ok([401, 403, 404].includes((await call('POST', `/api/v1/standee/orders/${id}/confirm`, { token: S.b.owner, json: { payment_id: 'pay_1', signature: sig } })).status), 'another restaurant cannot touch it');
  const list = (await call('GET', '/api/v1/admin/standee-orders', { token: admin })).body.orders;
  assert.ok(list.find(x => x.id === id && x.restaurant === 'Order Cafe' && x.status === 'paid'));
  assert.equal((await call('PATCH', `/api/v1/admin/standee-orders/${id}`, { token: admin, json: { status: 'printing' } })).body.status, 'printing');
  assert.equal((await call('PATCH', `/api/v1/admin/standee-orders/${id}`, { token: admin, json: { status: 'delivered' } })).body.status, 'delivered');
  assert.equal((await call('GET', '/api/v1/standee/orders', { token: o })).body.orders.find(x => x.id === id).status, 'delivered');
  assert.equal((await call('GET', '/api/v1/admin/standee-orders', { token: o })).status, 403, 'owners cannot see all requests');
  const qr = await call('GET', `/api/v1/admin/standee-orders/${id}/qr.png`, { token: admin }); assert.equal(qr.status, 200);
  assert.equal((await call('DELETE', `/api/v1/admin/standee-products/${mine.pid}`, { token: admin })).status, 204);
  assert.ok(!(await call('GET', '/api/v1/standee/designs', { token: o })).body.designs.some(p => p.id === mine.id), 'removed products are no longer offered');
  assert.equal((await call('GET', '/api/v1/standee/orders', { token: o })).body.orders.find(x => x.id === own.body.request.id).design_name, 'Teak Table Stand', 'an earlier order keeps the product name');
  delete process.env.RAZORPAY_KEY_ID; delete process.env.RAZORPAY_KEY_SECRET; payments.setCreateOrder(async () => { throw new Error('no network in tests'); });
});

test('held counter bills: hold, list, resume data, delete; only own dishes; capped', async () => {
  const o = S.a.owner;
  const hold = (json) => call('POST', '/api/v1/billing/holds', { token: o, json });
  assert.equal((await hold({ items: [] })).status, 400, 'nothing to hold');
  assert.equal((await hold({ items: [{ item_id: S.b.pizza.id, qty: 1 }] })).status, 400, 'another restaurant\'s dish is refused');
  const made = await hold({ items: [{ item_id: S.a.pizza.id, qty: 2 }, { item_id: S.a.cola.id, qty: 1 }], name: 'Table 4', mobile: '9000000001', method: 'pos' });
  assert.equal(made.status, 201); assert.equal(made.body.items.length, 2); assert.equal(made.body.method, 'pos');
  const list = (await call('GET', '/api/v1/billing/holds', { token: o })).body.holds;
  assert.ok(list.some(h => h.id === made.body.id && h.name === 'Table 4'));
  assert.equal((await call('DELETE', `/api/v1/billing/holds/${made.body.id}`, { token: o })).status, 204);
  assert.ok(!(await call('GET', '/api/v1/billing/holds', { token: o })).body.holds.some(h => h.id === made.body.id));
  for (let i = 0; i < 20; i++) assert.equal((await hold({ items: [{ item_id: S.a.cola.id, qty: 1 }] })).status, 201);
  assert.equal((await hold({ items: [{ item_id: S.a.cola.id, qty: 1 }] })).status, 409, 'at most 20 held bills');
  for (const h of (await call('GET', '/api/v1/billing/holds', { token: o })).body.holds) await call('DELETE', `/api/v1/billing/holds/${h.id}`, { token: o });
});

test('bulk hide / show: many dishes at once, only this restaurant\'s', async () => {
  const o = S.a.owner;
  const mk = async n => (await call('POST', '/api/v1/items', { token: o, json: { name: `Vis ${n} ${Math.random()}`, price: 10, category_id: S.a.pizza.category_id } })).body.id;
  const [a, b] = [await mk(1), await mk(2)];
  const set = (ids, available) => call('POST', '/api/v1/items/bulk-availability', { token: o, json: { ids, available } });
  assert.equal((await set([], false)).status, 400); assert.equal((await set([a], 'yes')).status, 400, 'available must be true or false');
  assert.equal((await set([a, b, S.b.pizza.id], false)).body.updated, 2, 'another restaurant\'s dish is not touched');
  const hidden = (await call('GET', '/api/v1/items', { token: o })).body.items.filter(i => [a, b].includes(i.id));
  assert.ok(hidden.length === 2 && hidden.every(i => i.available === false));
  assert.equal((await set([a, b], true)).body.updated, 2);
  assert.ok((await call('GET', '/api/v1/items', { token: o })).body.items.filter(i => [a, b].includes(i.id)).every(i => i.available === true));
});

test('restaurant details: legal, hours, contact, Wi-Fi saved and shown on the guest menu; GST and service charge reach bills and orders', async () => {
  const o = S.a.owner, patch = (json) => call('PATCH', '/api/v1/restaurant', { token: o, json: { name: 'Order Cafe', ...json } });
  assert.equal((await patch({ gst_number: 'bad' })).status, 400); assert.equal((await patch({ fssai_number: '123' })).status, 400);
  assert.equal((await patch({ gst_percent: 90 })).status, 400); assert.equal((await patch({ website: 'javascript:alert(1)' })).status, 400, 'only https links');
  assert.equal((await patch({ hours: { mon: { open: '25:00', close: '22:00' } } })).status, 400);
  const hours = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => [d, d === 'sun' ? { closed: true } : { open: '09:00', close: '22:30' }]));
  const ok = await patch({ gst_number: '33aaaaa0000a1z5', fssai_number: '12345678901234', bill_footer: 'Thank you!', public_email: 'hi@cafe.test', whatsapp: '+91 98765 43210', instagram: '@ordercafe', maps_url: 'https://maps.google.com/?q=x', website: 'https://cafe.test', wifi_name: 'CafeWifi', wifi_password: 'pass1234', gst_percent: 5, service_percent: 5, hours });
  assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.gst_number, '33AAAAA0000A1Z5'); assert.equal(ok.body.instagram, 'https://instagram.com/ordercafe'); assert.equal(ok.body.whatsapp, '+919876543210');
  const pub = (await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body.restaurant;
  assert.equal(pub.wifi_name, 'CafeWifi'); assert.equal(pub.hours.sun.closed, true); assert.equal(pub.hours.mon.close, '22:30'); assert.equal(pub.gst_percent, 5);
  // 3 x 60.50 = 181.50; service 5% = 9.075 -> 9.08; GST 5% of 190.58 = 9.529 -> 9.53; total 200.11
  const bill = (await call('POST', '/api/v1/billing/bills', { token: o, json: { method: 'cash', items: [{ item_id: S.a.cola.id, qty: 3 }] } })).body.bill;
  assert.equal(bill.subtotal, 181.5); assert.equal(bill.service, 9.08); assert.equal(bill.gst, 9.53); assert.equal(bill.total, 200.11);
  assert.equal(bill.service_percent, 5);
  const placed = await call('POST', `/api/v1/public/menu/${S.a.slug}/orders`, { json: { items: [{ item_id: S.a.cola.id, qty: 1 }], name: 'Tax Test', mobile: '9876500001', table: '4', idem_key: 'tax-test-1' } });
  const ord = placed.body.order; assert.equal(ord.subtotal, 60.5); assert.equal(ord.service, 3.03); assert.equal(ord.gst, 3.18); assert.equal(ord.total, 66.71);
  await patch({ gst_percent: 0, service_percent: 0 });
  assert.equal((await call('POST', '/api/v1/billing/bills', { token: o, json: { method: 'cash', items: [{ item_id: S.a.cola.id, qty: 1 }] } })).body.bill.total, 60.5, 'with no charges set, totals are unchanged');
  assert.equal((await call('GET', `/api/v1/public/orders/${ord.id}`, { headers: { 'x-order-token': placed.body.token } })).body.order.total, 66.71, 'an order keeps the rates it was placed with');
});

test('Pine Labs POS machine: set up, send a bill to the machine, refresh until approved, bill recorded with machine details; cancel; orders too', async () => {
  const pine = require('../lib/pinelabs'), o = S.a.owner;
  // not set up: refused
  assert.equal((await call('POST', '/api/v1/billing/pos', { token: o, json: { items: [{ item_id: S.a.cola.id, qty: 1 }] } })).status, 409);
  assert.equal((await call('PUT', '/api/v1/pinelabs/settings', { token: o, json: { merchant_id: 'abc', store_id: '1', security_token: 't' } })).status, 400, 'ids are numbers');
  assert.equal((await call('PUT', '/api/v1/pinelabs/settings', { token: o, json: { merchant_id: '1234', store_id: '77' } })).status, 400, 'token required the first time');
  const saved = (await call('PUT', '/api/v1/pinelabs/settings', { token: o, json: { merchant_id: '1234', store_id: '77', client_id: '9', security_token: 'tok-secret', env: 'uat' } })).body;
  assert.equal(saved.configured, true); assert.equal(saved.has_token, true); assert.ok(!JSON.stringify(saved).includes('tok-secret'), 'the token is never sent back');
  assert.equal((await call('GET', '/api/v1/staff/me', { token: o })).body.pos_machine, true);

  let uploads = [], approveAfter = 2, statusCalls = 0, cancelled = [];
  pine.setFetch(async (url, opts) => {
    const body = JSON.parse(opts.body), json = j => ({ ok: true, status: 200, json: async () => j });
    assert.equal(body.MerchantID, 1234); assert.equal(body.SecurityToken, 'tok-secret');
    if (url === 'https://www.plutuscloudserviceuat.in:8201/API/CloudBasedIntegration/V1/UploadBilledTransaction') { uploads.push(body); return json({ ResponseCode: 0, ResponseMessage: 'APPROVED', PlutusTransactionReferenceID: 5000 + uploads.length }); }
    if (url.endsWith('/GetCloudBasedTxnStatus')) { statusCalls++; return json(statusCalls < approveAfter ? { ResponseCode: 1001, ResponseMessage: 'TXN UPLOADED' } : { ResponseCode: 0, ResponseMessage: 'TXN APPROVED', PlutusTransactionReferenceID: body.PlutusTransactionReferenceID, TransactionData: [{ Tag: 'RRN', Value: '123456789012' }, { Tag: 'ApprovalCode', Value: 'A1B2C3' }, { Tag: 'PaymentMode', Value: 'Card' }, { Tag: 'Card Type', Value: 'VISA' }, { Tag: 'Card Number', Value: '411111XXXXXX1234' }, { Tag: 'TID', Value: '55001' }] }); }
    if (url.endsWith('/CancelTransaction')) { cancelled.push(body); return json({ ResponseCode: 0, ResponseMessage: 'CANCELLED' }); }
    throw new Error('unexpected ' + url);
  });
  // counter bill: 3 x 60.50 = 181.50
  const started = await call('POST', '/api/v1/billing/pos', { token: o, json: { items: [{ item_id: S.a.cola.id, qty: 3 }], name: 'Ravi', mobile: '9000000011' } });
  assert.equal(started.status, 201); assert.equal(started.body.status, 'sent'); assert.equal(started.body.amount, 181.5);
  assert.equal(uploads[0].Amount, 18150); assert.equal(uploads[0].AllowedPaymentMode, '0', 'the machine offers every mode it has'); assert.equal(uploads[0].StoreId, 77); assert.equal(uploads[0].ClientId, 9);
  const id = started.body.id;
  assert.equal((await call('GET', `/api/v1/billing/pos/${id}`, { token: o })).body.status, 'sent', 'still waiting on the machine');
  const done = (await call('GET', `/api/v1/billing/pos/${id}`, { token: o })).body;
  assert.equal(done.status, 'approved'); assert.equal(done.bill.total, 181.5); assert.equal(done.bill.method, 'pos');
  assert.equal(done.bill.pos.rrn, '123456789012'); assert.equal(done.bill.pos.card_last4, '1234'); assert.equal(done.bill.pos.card_type, 'VISA');
  const again = (await call('GET', `/api/v1/billing/pos/${id}`, { token: o })).body; assert.equal(again.bill.number, done.bill.number, 'refreshing again does not make a second bill');
  // cancel before it is paid
  statusCalls = -5; const second = (await call('POST', '/api/v1/billing/pos', { token: o, json: { items: [{ item_id: S.a.cola.id, qty: 1 }] } })).body;
  const c = await call('POST', `/api/v1/billing/pos/${second.id}/cancel`, { token: o }); assert.equal(c.body.status, 'cancelled'); assert.equal(cancelled[0].Amount, 6050); assert.equal(cancelled[0].StoreID, 77);
  // an order at the table, paid on the machine with a tip
  const mgr = S.a.staff.manager, placed = await call('POST', `/api/v1/public/menu/${S.a.slug}/orders`, { json: { items: [{ item_id: S.a.pizza.id, qty: 1 }], name: 'Table Two', mobile: '9000000022', table: '2', idem_key: 'pos-order-1' } });
  const oid = placed.body.order.id; await call('POST', `/api/v1/staff/orders/${oid}/confirm`, { token: mgr, json: {} }); await call('POST', `/api/v1/staff/orders/${oid}/ready`, { token: S.a.staff.kitchen, json: {} }); await call('POST', `/api/v1/staff/orders/${oid}/served`, { token: S.a.staff.waiter, json: {} });
  const ps = await call('POST', `/api/v1/staff/orders/${oid}/pos`, { token: mgr, json: { tip: 20 } }); assert.equal(ps.status, 201); assert.equal(ps.body.amount, 340);
  statusCalls = 5; approveAfter = 1;
  const pd = (await call('GET', `/api/v1/staff/pos/${ps.body.id}`, { token: mgr })).body; assert.equal(pd.status, 'approved');
  const paid = (await call('GET', '/api/v1/staff/orders', { token: mgr })).body.orders.find(x => x.id === oid);
  assert.equal(paid.payment.status, 'paid'); assert.equal(paid.payment.method, 'pos'); assert.equal(paid.tip, 20); assert.equal(paid.total, 340);
  assert.equal((await call('POST', `/api/v1/staff/orders/${oid}/pos`, { token: mgr, json: {} })).status, 409, 'an already paid order cannot be sent again');
  assert.equal((await call('PUT', '/api/v1/pinelabs/settings', { token: S.a.staff.kitchen, json: { merchant_id: '1', store_id: '1', security_token: 'x' } })).status, 403, 'only the owner sets it up');
  await call('PUT', '/api/v1/pinelabs/settings', { token: o, json: { remove: true } });
  pine.setFetch((...a) => fetch(...a));
});

test('Pine Labs wired machine: the bridge program talks the documented PADController packets, and Food Lens hands payments to it', async () => {
  const net = require('net'), bridge = require('../public/pos-bridge/pos-bridge.js'), o = S.a.owner;
  // ---- packets exactly as in Pine Labs' wired document ----
  const f = bridge.frame('4001,TX1234567890,215400,,,,,,,,,');
  assert.equal(f.toString('hex'), '10000997002134303031' + '2c' + Buffer.from('TX1234567890,215400,,,,,,,,,').toString('hex') + 'ff', 'source id, function 0x0997, length 0x21, ASCII CSV, ETX 0xFF');
  assert.equal(bridge.saleCsv('TX1234567890', 215400), '4001,TX1234567890,215400,,,,,,,,,');
  const sample = '105,"7261A9","APPROVED"," ************2802","0406","AMITMOHAN","VISA",11,2,"30000001",1,"PROCESSED","Acquiring Bank 1","000100090015607"," 624615343002",1,1," HPCL Area 18"," Kamala Mills"," Noida","1.51 ICICI BANK",02';
  const resp = (csv, valid = 1) => { const d = Buffer.from(csv, 'latin1'), h = Buffer.alloc(8); h.writeUInt16BE(0x1000, 0); h.writeUInt16BE(0x0997, 2); h.writeUInt16BE(valid, 4); h.writeUInt16BE(d.length, 6); return Buffer.concat([h, d, Buffer.from([0xff])]); };
  assert.equal(bridge.parseResponse(resp(sample).subarray(0, 20)), null, 'waits for the whole packet');
  const read = bridge.readSale(bridge.parseResponse(resp(sample)).csv);
  assert.equal(read.ok, true); assert.equal(read.approval_code, '7261A9'); assert.equal(read.card_type, 'VISA'); assert.equal(read.rrn, '624615343002'); assert.equal(read.terminal_id, '30000001'); assert.match(read.card_number, /2802$/);
  assert.equal(bridge.readSale('105,"","DECLINED"').ok, false, 'no approval code means not charged');
  // ---- a pretend PADController on a local port ----
  let seen = [], answer = sample;
  const pad = net.createServer((sock) => { let b = Buffer.alloc(0); sock.on('data', (d) => { b = Buffer.concat([b, d]); if (b[b.length - 1] === 0xff) { seen.push(b.subarray(6, b.length - 1).toString()); sock.write(resp(answer)); } }); });
  await new Promise(r => pad.listen(0, '127.0.0.1', r)); const port = pad.address().port;
  const ok = await bridge.runSale('127.0.0.1', port, 'FL1X9', 18150, 3000);
  assert.equal(seen[0], '4001,FL1X9,18150,,,,,,,,,'); assert.equal(ok.approval_code, '7261A9');
  answer = '105,"","DECLINED","","","","",0,0,"","","DECLINED"'; assert.equal((await bridge.runSale('127.0.0.1', port, 'FL1X10', 100, 3000)).ok, false);
  pad.close(); await assert.rejects(bridge.runSale('127.0.0.1', port, 'x', 1, 1000), /Could not reach the machine software/);

  // ---- Food Lens side: queue, bridge picks up, reports ----
  const start = () => call('POST', '/api/v1/billing/pos', { token: o, json: { items: [{ item_id: S.a.cola.id, qty: 2 }], name: 'Wired Test' } });
  assert.equal((await call('PUT', '/api/v1/pinelabs/settings', { token: o, json: { mode: 'wired' } })).body.configured, false, 'wired needs a bridge key first');
  const key = (await call('POST', '/api/v1/pinelabs/bridge-key', { token: o })).body.key; assert.ok(key.length >= 40);
  assert.equal((await call('GET', '/api/v1/pinelabs/settings', { token: o })).body.configured, true);
  assert.ok(!JSON.stringify((await call('GET', '/api/v1/pinelabs/settings', { token: o })).body).includes(key), 'the key is shown once, never again');
  const br = (path, method = 'GET', json, k = key) => call(method, '/api/v1/pos-bridge' + path, { headers: { authorization: 'Bearer ' + k }, json });
  assert.equal((await br('/next', 'GET', undefined, 'wrong-key-wrong-key-wrong-key')).status, 401);
  const st1 = (await call('GET', '/api/v1/pinelabs/status', { token: o })).body; assert.equal(st1.configured, true); assert.equal(st1.ready, false); assert.match(st1.message, /bridge is not running/);
  assert.equal((await start()).status, 409, 'the bridge has not been seen yet: it is not running');
  assert.equal((await br('/next')).status, 204, 'nothing queued; this also tells Food Lens the bridge is alive');
  assert.equal((await call('GET', '/api/v1/pinelabs/status', { token: o })).body.ready, true, 'the status now shows it ready');
  assert.equal((await call('GET', '/api/v1/staff/pos-status', { token: S.a.staff.manager })).body.ready, true);
  const q = (await start()).body; assert.equal(q.status, 'queued'); assert.equal(q.amount, 121);
  assert.equal((await call('GET', `/api/v1/billing/pos/${q.id}`, { token: o })).body.status, 'queued');
  const job = (await br('/next')).body; assert.equal(job.id, q.id); assert.equal(job.amount_paise, 12100); assert.match(job.ref, /^FL\d+X\d+$/);
  assert.equal((await br('/next')).status, 204, 'taken once');
  assert.equal((await call('POST', `/api/v1/billing/pos/${q.id}/cancel`, { token: o })).status, 409, 'once on the machine it is cancelled on the machine');
  const res = await br(`/${job.id}/result`, 'POST', { ok: true, approval_code: '7261A9', card_number: '************2802', card_type: 'VISA', rrn: '624615343002', terminal_id: '30000001' });
  assert.equal(res.body.status, 'approved');
  const done = (await call('GET', `/api/v1/billing/pos/${q.id}`, { token: o })).body; assert.equal(done.bill.total, 121); assert.equal(done.bill.pos.rrn, '624615343002'); assert.equal(done.bill.pos.card_last4, '2802');
  assert.equal((await br(`/${job.id}/result`, 'POST', { ok: true, approval_code: 'ZZZ' })).body.status, 'approved', 'a second report changes nothing');
  // declined on the machine, and cancel while still queued
  const q2 = (await start()).body; const j2 = (await br('/next')).body; await br(`/${j2.id}/result`, 'POST', { ok: false, host_response: 'DECLINED' });
  assert.equal((await call('GET', `/api/v1/billing/pos/${q2.id}`, { token: o })).body.status, 'failed');
  const q3 = (await start()).body; assert.equal((await call('POST', `/api/v1/billing/pos/${q3.id}/cancel`, { token: o })).body.status, 'cancelled');
  // Pine Labs' post-back (cloud): form text; it only triggers a status check
  await call('PUT', '/api/v1/pinelabs/settings', { token: o, json: { remove: true } });
  const pb = await fetch(`${base}/api/v1/webhooks/pinelabs/${S.a.rest.id}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'ResponseCode=0,ResponseMessage=APPROVED,PlutusTransactionReferenceID=999' });
  assert.equal(pb.status, 200); assert.equal(await pb.text(), 'OK');
});

test('setup control: platform switches and per-restaurant overrides really turn features off (routes, guest menu, tax)', async () => {
  const o = S.a.owner, admin = await login('admin@test.com', 'AdminPass123'), rid = S.a.rest.id;
  const setup = () => call('GET', '/api/v1/admin/setup', { token: admin });
  const over = (features) => call('PUT', `/api/v1/admin/restaurants/${rid}/features`, { token: admin, json: { features } });
  const defaults = (flags, limits) => call('PUT', '/api/v1/admin/setup', { token: admin, json: { flags, limits } });
  const v = (await setup()).body; assert.ok(v.registry.length >= 20); assert.ok(v.registry.some(f => f.key === 'billing' && f.area === 'dashboard')); assert.ok(v.registry.some(f => f.key === 'menu_wifi' && f.area === 'menu'));
  assert.equal(v.defaults.billing, true, 'everything is on until switched off');
  assert.equal((await call('GET', '/api/v1/admin/setup', { token: o })).status, 403, 'only the admin');
  assert.equal((await call('GET', '/api/v1/restaurant', { token: o })).body.features.billing, true, 'the dashboard learns its features');
  const bill = () => call('POST', '/api/v1/billing/bills', { token: o, json: { method: 'cash', items: [{ item_id: S.a.cola.id, qty: 1 }] } });

  // one restaurant switched off, the rest unaffected
  await over({ billing: false }); const off = await bill(); assert.equal(off.status, 403); assert.match(off.body.error, /Counter billing is switched off/);
  assert.equal((await call('GET', '/api/v1/restaurant', { token: o })).body.features.billing, false);
  await over({ billing: null }); assert.equal((await bill()).status, 201, 'cleared: back to the platform default');
  // platform default off, one restaurant allowed
  assert.equal((await call('GET', '/api/v1/standee/designs', { token: o })).status, 200);
  await defaults({ standee_requests: false }); assert.equal((await call('GET', '/api/v1/standee/designs', { token: o })).status, 403);
  await over({ standee_requests: true }); assert.equal((await call('GET', '/api/v1/standee/designs', { token: o })).status, 200, 'the restaurant\'s own setting wins');
  await over({ standee_requests: null }); await defaults({ standee_requests: true });
  assert.equal((await defaults({ billing: 'maybe' })).status, 400);
  // the guest menu: switched-off pieces are not even sent; ordering off refuses orders
  await call('PATCH', '/api/v1/restaurant', { token: o, json: { name: 'Order Cafe', wifi_name: 'CafeWifi', wifi_password: 'pass1234', whatsapp: '+919876543210' } });
  const pub = async () => (await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body.restaurant;
  assert.equal((await pub()).wifi_name, 'CafeWifi');
  await over({ menu_wifi: false, menu_contact: false, menu_search: false }); let p = await pub();
  assert.equal(p.wifi_name, ''); assert.equal(p.whatsapp, ''); assert.equal(p.features.search, false); assert.equal(p.features.layout, true);
  await over({ menu_wifi: null, menu_contact: null, menu_search: null });
  const place = (k) => call('POST', `/api/v1/public/menu/${S.a.slug}/orders`, { json: { items: [{ item_id: S.a.cola.id, qty: 1 }], name: 'Setup Test', mobile: '9876500777', table: '3', idem_key: k } });
  assert.equal((await place('feat-1')).status, 201, 'ordering is on');
  await over({ ordering: false }); assert.equal((await place('feat-2')).status, 403); assert.equal((await pub()).ordering, false);
  await over({ ordering: null });
  // tax stops being added while Bills & tax is off
  await call('PATCH', '/api/v1/restaurant', { token: o, json: { name: 'Order Cafe', gst_percent: 5, service_percent: 0 } });
  assert.equal((await bill()).body.bill.total, 63.53, 'GST added'); // 60.50 + 5% = 63.525 -> 63.53
  await over({ bills_tax: false }); assert.equal((await bill()).body.bill.total, 60.5, 'no tax while the feature is off'); await over({ bills_tax: null });
  await call('PATCH', '/api/v1/restaurant', { token: o, json: { name: 'Order Cafe', gst_percent: 0, service_percent: 0 } });
  // limits
  assert.equal((await defaults({}, { model3d_daily: -1 })).status, 400);
  const lim = (await defaults({}, { model3d_daily: 7 })).body.limits.find(l => l.key === 'model3d_daily'); assert.equal(lim.value, 7); assert.equal(lim.custom, true);
  await defaults({}, { model3d_daily: 30 });
});

test('cities: the admin controls the list; onboarding and editing accept only listed cities', async () => {
  const admin = await login('admin@test.com', 'AdminPass123'), o = S.a.owner;
  const cities = (await call('GET', '/api/v1/admin/cities', { token: admin })).body.cities; assert.ok(cities.includes('Chennai'), 'a starter list is there');
  assert.equal((await call('GET', '/api/v1/admin/cities', { token: o })).status, 403, 'only the admin');
  const mk = (city, mobile) => call('POST', '/api/v1/admin/restaurants', { token: admin, json: { name: 'City Test ' + mobile, mobile, password: 'secret12', city } });
  const bad = await mk('Atlantis', '9400000001'); assert.equal(bad.status, 400); assert.match(bad.body.error, /choose the city from the list/);
  const ok = await mk('chennai', '9400000002'); assert.equal(ok.status, 201); assert.equal(ok.body.city, 'Chennai', 'stored as the list spells it');
  assert.equal((await mk('', '9400000003')).status, 201, 'a city is optional');
  const saved = (await call('PUT', '/api/v1/admin/cities', { token: admin, json: { cities: ['Madurai', ' Atlantis ', 'madurai', ''] } })).body.cities; assert.deepEqual(saved, ['Atlantis', 'Madurai'], 'trimmed, no duplicates, sorted');
  assert.equal((await mk('Atlantis', '9400000004')).status, 201, 'a city the admin added can be used');
  assert.equal((await mk('Chennai', '9400000005')).status, 400, 'a city taken off the list cannot be chosen');
  const keep = await call('PATCH', `/api/v1/admin/restaurants/${ok.body.id}`, { token: admin, json: { price_paid: 500 } }); assert.equal(keep.status, 200); assert.equal(keep.body.city, 'Chennai', 'its old city stays until it is changed');
  await call('PUT', '/api/v1/admin/cities', { token: admin, json: { cities } });
});

test('website: the home page shows the pricing plans with monthly and yearly prices', async () => {
  const html = await (await fetch(base + '/')).text();
  assert.match(html, /id="pricing"/); assert.match(html, /href="#pricing"/, 'a Pricing link in the menu');
  for (const name of ['Basic', 'Standard', 'Professional', 'Premium']) assert.ok(html.includes(`<h3>${name}</h3>`), name + ' plan');
  assert.match(html, /data-m="99" data-y="79"/); assert.ok(!html.includes('<h3>Free</h3>'), 'no Free plan any more'); assert.match(html, /data-m="599" data-y="499"/); assert.match(html, /data-m="1899" data-y="1599"/); assert.match(html, /Most popular/);
  assert.match(html, /wa\.me\/\d+\?text=Hi%20Falfox%20team%2C%20I%20would%20like%20the%20Standard%20plan/, 'each paid plan opens a WhatsApp enquiry for that plan');
  assert.match(html, /exclude GST/);
});

test('plans: a restaurant on a plan gets exactly that plan\'s features; the admin edits plans and prices; the website follows', async () => {
  const admin = await login('admin@test.com', 'AdminPass123');
  const A = (m, u, json) => call(m, '/api/v1/admin' + u, { token: admin, json });
  const pl = (await A('GET', '/plans')).body; assert.deepEqual(pl.plans.map(p => p.id), ['basic', 'standard', 'professional', 'premium']);
  assert.equal((await call('GET', '/api/v1/admin/plans', { token: S.a.owner })).status, 403, 'only the admin');
  const mk = async (plan, mobile) => { const r = await A('POST', '/restaurants', { name: 'Plan ' + plan + mobile, mobile, password: 'secret12', plan }); assert.equal(r.status, 201, JSON.stringify(r.body)); return { rest: r.body, token: await login(mobile, 'secret12') }; };
  assert.equal((await A('POST', '/restaurants', { name: 'Bad plan', mobile: '9500000009', password: 'secret12', plan: 'gold' })).status, 400);
  const basic = await mk('basic', '9500000001'), prem = await mk('premium', '9500000002');
  const feats = async (t) => (await call('GET', '/api/v1/restaurant', { token: t })).body.features;
  let f = await feats(basic.token);
  assert.equal(f.menu_search, true, 'Basic has the menu basics'); assert.equal(f.billing, false); assert.equal(f.ordering, false); assert.equal(f.pos_machine, false); assert.equal(f.library, false);
  assert.equal((await call('POST', '/api/v1/billing/bills', { token: basic.token, json: { method: 'cash', items: [] } })).status, 403, 'billing is refused on Basic');
  f = await feats(prem.token); assert.equal(f.pos_machine, true); assert.equal(f.menu_ar, true); assert.equal(f.billing, true);
  assert.equal((await call('GET', '/api/v1/restaurant', { token: basic.token })).body.plan, 'basic');
  // the admin moves a restaurant to another plan, or gives it one extra
  assert.equal((await A('PATCH', `/restaurants/${basic.rest.id}`, { plan: 'standard' })).body.plan, 'standard');
  f = await feats(basic.token); assert.equal(f.billing, true, 'Standard adds billing'); assert.equal(f.ordering, false);
  await A('PUT', `/restaurants/${basic.rest.id}/features`, { features: { ordering: true } }); assert.equal((await feats(basic.token)).ordering, true, 'its own setting beats the plan');
  await A('PUT', `/restaurants/${basic.rest.id}/features`, { features: { ordering: null } });
  await A('PUT', '/setup', { flags: { billing: false } }); assert.equal((await feats(prem.token)).billing, false, 'a platform switch that is off beats the plan'); await A('PUT', '/setup', { flags: { billing: true } });
  // editing plans
  const edit = pl.plans.map(p => (p.id === 'standard' ? { ...p, monthly: 649, yearly: 549, includes: [...p.includes, 'ordering'] } : p));
  assert.equal((await A('PUT', '/plans', { plans: edit.map(p => (p.id === 'basic' ? { ...p, yearly: 999 } : p)) })).status, 400, 'yearly cannot cost more than monthly');
  assert.equal((await A('PUT', '/plans', { plans: edit.filter(p => p.id !== 'standard') })).status, 409, 'a plan in use cannot be removed');
  assert.equal((await A('PUT', '/plans', { plans: edit })).status, 200);
  assert.equal((await feats(basic.token)).ordering, true, 'the plan change reaches its restaurants at once');
  const html = await (await fetch(base + '/')).text();
  assert.match(html, /data-m="649" data-y="549"/, 'the website shows the new price'); assert.match(html, /Digital menu with photos and prices/); assert.match(html, /Counter billing with printing and bill history/); assert.match(html, /Priority support and set-up help/);
  assert.match(html, /Everything in Basic \+/); assert.match(html, /Everything in Standard \+/);
  await A('PUT', '/plans', { plans: pl.plans }); // put the starting plans back
  assert.equal((await feats(basic.token)).ordering, false);
});

test('QR sticker: the admin uploads the logo; the sticker needs it, shows the menu QR and the logo, and is admin only', async () => {
  const sharp = require('sharp');
  const admin = await login('admin@test.com', 'AdminPass123');
  const id = S.b.rest.id, A = (m, u, json) => call(m, '/api/v1/admin' + u, { token: admin, json });
  assert.equal((await A('GET', `/restaurants/${id}`)).body.logo, null);
  assert.equal((await A('GET', `/restaurants/${id}/sticker.png`)).status, 400, 'no logo, no sticker');
  const logo = 'data:image/png;base64,' + (await sharp({ create: { width: 400, height: 200, channels: 4, background: { r: 20, g: 90, b: 60, alpha: 1 } } }).png().toBuffer()).toString('base64');
  const up = await A('PATCH', `/restaurants/${id}`, { logo });
  assert.equal(up.status, 200, JSON.stringify(up.body)); assert.match(up.body.logo, /\/uploads\/.+\.png$/);
  assert.equal((await A('GET', '/restaurants')).body.restaurants.find(r => r.id === id).logo, up.body.logo, 'the list tells the page a logo exists');
  const full = await A('GET', `/restaurants/${id}/sticker.png?download=1`);
  assert.equal(full.status, 200); assert.equal(full.headers.get('content-type'), 'image/png'); assert.match(full.headers.get('content-disposition'), /qr-sticker\.png/);
  const meta = await sharp(full.body).metadata(); assert.equal(meta.width, 2508); assert.equal(meta.height, 2508);
  const small = await sharp((await A('GET', `/restaurants/${id}/sticker.png?size=600`)).body).metadata(); assert.equal(small.width, 600);
  // the logo really is drawn at the top left, left of the divider
  const px = await sharp(full.body).extract({ left: 2 * 300, top: 2 * 105, width: 1, height: 1 }).raw().toBuffer();
  assert.deepEqual([...px].slice(0, 3), [20, 90, 60]);
  assert.equal((await call('GET', `/api/v1/admin/restaurants/${id}/sticker.png`, { token: S.a.owner })).status, 403, 'owners cannot use the admin sticker route');
  const gone = await A('PATCH', `/restaurants/${id}`, { remove_logo: true });
  assert.equal(gone.body.logo, null); assert.equal((await A('GET', `/restaurants/${id}/sticker.png`)).status, 400);
});

test('UPI payment: the owner saves a UPI ID and QR code; the menu offers it; "Paying by UPI" alerts the manager and the team marks it paid by UPI', async () => {
  const sharp = require('sharp');
  const o = S.a.owner, m = S.a.staff.manager;
  const get = () => call('GET', '/api/v1/payment/settings', { token: o }), put = json => call('PUT', '/api/v1/payment/settings', { token: o, json });
  assert.deepEqual((await get()).body, { upi_id: '', qr: null, payee: S.a.rest.name });
  assert.equal((await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body.restaurant.upi, null, 'nothing set up: the menu offers no UPI');
  assert.equal((await put({ upi_id: 'not a upi id' })).status, 400); assert.equal((await put({ upi_id: 'cafe@' })).status, 400);
  assert.equal((await put({ qr: 'data:text/html;base64,PGI+' })).status, 400, 'only pictures');
  const png = 'data:image/png;base64,' + (await sharp({ create: { width: 200, height: 200, channels: 3, background: '#fff' } }).png().toBuffer()).toString('base64');
  const saved = await put({ upi_id: ' ordercafe@okhdfcbank ', qr: png });
  assert.equal(saved.status, 200, JSON.stringify(saved.body)); assert.equal(saved.body.upi_id, 'ordercafe@okhdfcbank'); assert.match(saved.body.qr, /\/uploads\/.+\.png$/);
  const guest = (await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body.restaurant;
  assert.equal(guest.upi.id, 'ordercafe@okhdfcbank'); assert.equal(guest.upi.qr, saved.body.qr);
  assert.equal((await call('GET', `/api/v1/payment/settings`, { token: S.a.staff.manager })).status, 403, 'only the owner sets it up');
  // a guest orders (paying with the order, so the bill can be paid at once), then says they are paying by UPI
  assert.equal((await call('PUT', '/api/v1/ordering/settings', { token: o, json: { pay_mode: 'now' } })).status, 200);
  const placed = await place(S.a, { idem_key: 'upi-1' }); assert.equal(placed.status, 201, JSON.stringify(placed.body));
  const id = placed.body.order.id, H = { headers: { 'x-order-token': placed.body.token } };
  const mgr = await sse('/api/v1/staff/stream', { authorization: `Bearer ${m}` });
  try {
    await until(() => mgr.events.length);
    const req = await call('POST', `/api/v1/public/orders/${id}/pay/upi`, H);
    assert.equal(req.status, 200, JSON.stringify(req.body)); assert.equal(req.body.order.payment.requested, 'upi'); assert.equal(req.body.order.payment.status, 'unpaid');
    assert.ok(await until(() => mgr.events.some(e => e.ev === 'attention' && e.data.kind === 'pay-upi')), 'the manager is told');
  } finally { mgr.close(); }
  assert.ok([401, 403, 404].includes((await call('POST', `/api/v1/public/orders/${id}/pay/upi`, { headers: { 'x-order-token': 'wrong' } })).status), 'a wrong order token is refused');
  const paid = await call('POST', `/api/v1/staff/orders/${id}/paid`, { token: m, json: { method: 'upi' } });
  assert.equal(paid.status, 200, JSON.stringify(paid.body)); assert.equal(paid.body.order.payment.method, 'upi'); assert.equal(paid.body.order.payment.status, 'paid');
  // removing the QR and the ID takes the option off the menu; the admin switch hides it too
  assert.equal((await put({ upi_id: '', remove_qr: true })).body.qr, null);
  assert.equal((await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body.restaurant.upi, null);
  const placed2 = await place(S.a, { idem_key: 'upi-2' });
  assert.equal((await call('POST', `/api/v1/public/orders/${placed2.body.order.id}/pay/upi`, { headers: { 'x-order-token': placed2.body.token } })).status, 409, 'not set up: pay at the counter');
  await call('PUT', '/api/v1/ordering/settings', { token: o, json: { pay_mode: 'later' } });
});

test('demo team: the admin adds a marketing member; their practice restaurant is full of sample data, edits stay inside it, and it is hidden from real numbers', async () => {
  const admin = await login('admin@test.com', 'AdminPass123');
  const A = (m, u, json) => call(m, '/api/v1/admin' + u, { token: admin, json });
  const realBefore = (await A('GET', '/restaurants')).body.restaurants.length, sumBefore = (await A('GET', '/summary')).body;
  const libBefore = (await call('GET', '/api/v1/library/items?limit=1', { token: S.a.owner })).body.total;
  assert.equal((await A('POST', '/demo-members', { name: '', mobile: '9876500001' })).status, 400);
  const made = await A('POST', '/demo-members', { name: 'Marketing Meera', mobile: '9876500001', email: 'meera@falfox.test' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const m = made.body; assert.ok(m.password.length >= 6); assert.equal(m.name, 'Marketing Meera'); assert.ok(m.counts.items >= 25, 'a menu with photos'); assert.ok(m.counts.orders >= 10, 'orders'); assert.ok(m.counts.bills >= 10, 'bills');
  assert.equal(m.staff.length, 3); assert.equal((await A('POST', '/demo-members', { name: 'Dup', mobile: '9876500001' })).status, 409, 'the mobile is already used');
  // signs in like any restaurant owner, and sees a full dashboard
  const t = await login('9876500001', m.password); assert.ok(t, 'the marketing member can sign in');
  const prof = (await call('GET', '/api/v1/restaurant', { token: t })).body; assert.equal(prof.demo, true); assert.match(prof.name, /Demo/);
  const items = (await call('GET', '/api/v1/items', { token: t })).body.items; assert.ok(items.length >= 25); assert.ok(items.filter(i => i.image).length >= 25, 'dishes come with photos');
  const cats = (await call('GET', '/api/v1/categories', { token: t })).body.categories; assert.ok(cats.length >= 8);
  const staffTok = await login(m.staff[0].email, 'demo1234'); assert.ok(staffTok, 'a demo staff login works (manager)');
  const desk = (await call('GET', '/api/v1/staff/orders', { token: staffTok })).body.orders; assert.ok(desk.some(o => o.status === 'placed') && desk.some(o => o.status === 'ready') && desk.some(o => o.status === 'served'), 'orders at every stage');
  assert.ok((await call('GET', '/api/v1/billing/bills', { token: t })).body.bills.length >= 5, 'the bill history is not empty');
  // edits stay inside the practice restaurant
  const added = await call('POST', '/api/v1/items', { token: t, json: { name: 'Presenter Special', price: 99, category_id: cats[0].id } }); assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.equal((await call('GET', '/api/v1/items', { token: S.a.owner })).body.items.some(i => i.name === 'Presenter Special'), false, 'a real restaurant never sees it');
  // the profile menu: name + designation for the presenter, demo staff and admin
  const me1 = (await call('GET', '/api/v1/auth/me', { token: t })).body.user; assert.equal(me1.name, 'Marketing Meera'); assert.match(me1.designation, /Marketing/);
  const me2 = (await call('GET', '/api/v1/auth/me', { token: staffTok })).body.user; assert.ok(me2.name); assert.equal(me2.designation, 'Restaurant manager'); assert.match(me2.restaurant_name, /Demo/);
  assert.equal((await call('GET', '/api/v1/auth/me', { token: S.a.owner })).body.user.designation, 'Owner');
  // the presenter can change the logo and the details; it only shows in the practice restaurant
  const PNGD = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const edit = await call('PATCH', '/api/v1/restaurant', { token: t, json: { name: 'Presenter Bistro', city: 'Goa', logo: PNGD } });
  assert.equal(edit.status, 200, JSON.stringify(edit.body)); assert.ok(edit.body.logo, 'the demo restaurant takes a logo');
  assert.notEqual((await call('GET', '/api/v1/restaurant', { token: S.a.owner })).body.name, 'Presenter Bistro');
  // hidden from the real numbers and from the Add menu library
  assert.equal((await A('GET', '/restaurants')).body.restaurants.length, realBefore); assert.deepEqual((await A('GET', '/summary')).body, sumBefore);
  assert.equal((await call('GET', '/api/v1/library/items?limit=1', { token: S.a.owner })).body.total, libBefore, 'the demo menu is not offered to real restaurants');
  // nothing that costs money or reaches the admin runs from a practice restaurant
  assert.equal((await call('POST', '/api/v1/standee/orders', { token: t, json: { design: 'x', qty: 1 } })).status, 403);
  // reset puts the sample information back
  const again = await A('POST', `/demo-members/${m.id}/reset`); assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal((await call('GET', '/api/v1/items', { token: t })).body.items.some(i => i.name === 'Presenter Special'), false, 'reset removes what the presenter added');
  assert.ok(again.body.counts.items >= 25 && again.body.counts.orders >= 10);
  assert.equal((await call('POST', '/api/v1/demo/reset', { token: S.a.owner })).status, 403, 'only a demo restaurant can be reset');
  assert.equal((await call('POST', '/api/v1/demo/reset', { token: t })).status, 200, 'the presenter can reset their own demo');
  // admin controls: edit, deactivate, delete
  const ed = await A('PATCH', `/demo-members/${m.id}`, { name: 'Meera K', password: 'NewPass123' }); assert.equal(ed.status, 200); assert.equal(ed.body.name, 'Meera K');
  assert.ok(await login('9876500001', 'NewPass123'), 'the new password works');
  assert.equal((await A('PATCH', `/demo-members/${m.id}`, { active: false })).body.active, false);
  assert.equal((await call('POST', '/api/v1/auth/login', { json: { identifier: '9876500001', password: 'NewPass123' } })).status, 403, 'a deactivated member cannot sign in');
  assert.equal((await A('DELETE', `/demo-members/${m.id}`)).status, 204);
  assert.equal((await A('GET', '/demo-members')).body.members.some(x => x.id === m.id), false);
  assert.equal((await call('POST', '/api/v1/auth/login', { json: { identifier: '9876500001', password: 'NewPass123' } })).status, 401);
  assert.equal((await call('GET', '/api/v1/admin/demo-members', { token: S.a.owner })).status, 403, 'admin only');
});

test('final flow: the table supplier confirms and edits, the guest adds to the same bill, the manager hides a dish', async () => {
  const { manager, kitchen, waiter } = S.a.staff;
  const o = (await place(S.a)).body, id = o.order.id, tok = o.token;
  const A = (path, body) => call('POST', `/api/v1/public/orders/${id}/${path}`, { json: { ...body, token: tok } });
  // the table supplier edits the new order (no prices), then confirms it to the kitchen
  const menu = (await call('GET', '/api/v1/staff/menu', { token: waiter })); assert.equal(menu.status, 200);
  const ed = await call('PATCH', `/api/v1/staff/orders/${id}/items`, { token: waiter, json: { version: o.order.version, items: [{ item_id: S.a.cola.id, qty: 2 }] } });
  assert.equal(ed.status, 200, JSON.stringify(ed.body)); assert.equal(ed.body.order.total, undefined); assert.equal(ed.body.order.items.length, 1);
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/reject`, { token: waiter, json: {} })).status, 403, 'rejecting stays with the manager');
  const cf = await call('POST', `/api/v1/staff/orders/${id}/confirm`, { token: waiter, json: {} }); assert.equal(cf.status, 200, JSON.stringify(cf.body)); assert.equal(cf.body.order.status, 'confirmed');
  assert.ok((await call('GET', '/api/v1/staff/orders', { token: kitchen })).body.orders.some(x => x.id === id), 'the kitchen has the KOT');
  assert.equal((await call('GET', '/api/v1/staff/orders', { token: waiter })).body.orders.some(x => x.id === id), false, 'it leaves the supplier until the food is ready');
  // the guest adds a dish after the kitchen has the order: it goes to the table supplier only, never straight to the kitchen
  const more = await A('items', { items: [{ item_id: S.a.pizza.id, qty: 1 }, { item_id: S.a.cola.id, qty: 1 }] });
  assert.equal(more.status, 200, JSON.stringify(more.body)); assert.equal(more.body.order.id, id, 'the same bill'); assert.equal(more.body.order.items.length, 1, 'not on the bill until the supplier sends it'); assert.equal(more.body.order.pending.length, 2);
  let kv = (await call('GET', '/api/v1/staff/orders', { token: kitchen })).body.orders.find(x => x.id === id); assert.equal(kv.kot.rev, 0, 'the kitchen has not been told'); assert.equal(kv.pending, undefined);
  const wv = (await call('GET', '/api/v1/staff/orders', { token: waiter })).body.orders.find(x => x.id === id); assert.equal(wv.pending.length, 2, 'the table supplier sees the request');
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/add/approve`, { token: kitchen, json: {} })).status, 403, 'the kitchen cannot approve it');
  const ok = await call('POST', `/api/v1/staff/orders/${id}/add/approve`, { token: waiter, json: {} }); assert.equal(ok.status, 200, JSON.stringify(ok.body));
  kv = (await call('GET', '/api/v1/staff/orders', { token: kitchen })).body.orders.find(x => x.id === id); assert.equal(kv.kot.rev, 1); assert.ok(kv.kot.changes.some(c => c.type === 'added')); assert.equal(kv.items.find(i => i.item_id === S.a.cola.id).qty, 3);
  assert.equal((await call('GET', `/api/v1/public/orders/${id}?t=${tok}`)).body.order.pending, null);
  // a request the supplier turns down; empty and wrong-token requests are refused
  await A('items', { items: [{ item_id: S.a.pizza.id, qty: 1 }] });
  const no = await call('POST', `/api/v1/staff/orders/${id}/add/decline`, { token: waiter, json: {} }); assert.equal(no.status, 200); assert.equal((await call('GET', `/api/v1/public/orders/${id}?t=${tok}`)).body.order.add_declined, true);
  assert.equal((await A('items', { items: [] })).status, 400);
  assert.equal((await call('POST', `/api/v1/public/orders/${id}/items`, { json: { token: 'nope', items: [{ item_id: S.a.cola.id, qty: 1 }] } })).status, 404);
  // food was ready: a request still waits for the supplier, and approving sends it back to the kitchen; once paid the bill is closed
  await call('POST', `/api/v1/staff/orders/${id}/ready`, { token: kitchen, json: {} });
  await A('items', { items: [{ item_id: S.a.pizza.id, qty: 1 }] });
  const again = await call('POST', `/api/v1/staff/orders/${id}/add/approve`, { token: waiter, json: {} }); assert.equal(again.status, 200); assert.equal(again.body.order.status, 'confirmed');
  await call('POST', `/api/v1/staff/orders/${id}/ready`, { token: kitchen, json: {} }); await call('POST', `/api/v1/staff/orders/${id}/served`, { token: waiter, json: {} });
  await call('POST', `/api/v1/staff/orders/${id}/paid`, { token: manager, json: { method: 'cash' } });
  assert.equal((await A('items', { items: [{ item_id: S.a.cola.id, qty: 1 }] })).status, 409, 'a paid bill takes no more dishes');
  // the kitchen in-charge (and the owner) hide a dish that has run out, and show it again; the manager and the supplier cannot
  assert.equal((await call('GET', '/api/v1/staff/dishes', { token: kitchen })).status, 200);
  assert.equal((await call('GET', '/api/v1/staff/dishes', { token: manager })).status, 403);
  assert.equal((await call('PATCH', `/api/v1/staff/dishes/${S.a.cola.id}`, { token: waiter, json: { available: false } })).status, 403);
  assert.equal((await call('PATCH', `/api/v1/staff/dishes/${S.a.cola.id}`, { token: manager, json: { available: false } })).status, 403);
  assert.equal((await call('PATCH', `/api/v1/staff/dishes/${S.a.cola.id}`, { token: kitchen, json: { available: false } })).status, 200);
  assert.equal((await place(S.a, { items: [{ item_id: S.a.cola.id, qty: 1 }] })).status, 409, 'a hidden dish cannot be ordered');
  assert.equal((await call('PATCH', `/api/v1/staff/dishes/${S.a.cola.id}`, { token: S.a.owner, json: { available: true } })).status, 200);
});

test('menu prices include tax: the guest sees and pays only the menu price (owner option)', async () => {
  const o = S.a.owner;
  await call('PATCH', '/api/v1/restaurant', { token: o, json: { name: 'Order Cafe', gst_percent: 5, service_percent: 10 } });
  const taxed = (await place(S.a)).body.order; assert.ok(taxed.total > taxed.subtotal, 'tax is added by default');
  const set = await call('PATCH', '/api/v1/restaurant', { token: o, json: { name: 'Order Cafe', tax_inclusive: true } }); assert.equal(set.status, 200); assert.equal(set.body.tax_inclusive, true);
  const menu = (await call('GET', `/api/v1/public/menu/${S.a.slug}`)).body.restaurant; assert.equal(menu.gst_percent, 0); assert.equal(menu.service_percent, 0);
  const flat = (await place(S.a)).body.order; assert.equal(flat.total, flat.subtotal, 'only the menu price'); assert.equal(flat.gst, 0);
  await call('PATCH', '/api/v1/restaurant', { token: o, json: { name: 'Order Cafe', tax_inclusive: false, gst_percent: 0, service_percent: 0 } });
});

test('UPI approval: "I have paid" waits in the order desk; approving completes the order, "not received" sends the guest back', async () => {
  const { manager, kitchen, waiter } = S.a.staff;
  await call('PUT', '/api/v1/payment/settings', { token: S.a.owner, json: { upi_id: 'ordercafe@okhdfcbank' } });
  const o = (await place(S.a)).body, id = o.order.id, tok = o.token;
  const G = (path, method = 'POST') => call(method, `/api/v1/public/orders/${id}/${path}`, { json: { token: tok } });
  for (const [who, act] of [[waiter, 'confirm'], [kitchen, 'ready'], [waiter, 'served']]) { const r = await call('POST', `/api/v1/staff/orders/${id}/${act}`, { token: who, json: {} }); assert.equal(r.status, 200, act + JSON.stringify(r.body)); }
  assert.equal((await G('pay/upi/claim')).status, 409, 'open the UPI payment first');
  assert.equal((await G('pay/upi')).status, 200);
  const claimed = await G('pay/upi/claim'); assert.equal(claimed.status, 200); assert.equal(claimed.body.order.payment.claimed, true);
  const seen = (await call('GET', '/api/v1/staff/orders', { token: manager })).body.orders.find(x => x.id === id); assert.equal(seen.payment.claimed, true, 'the desk shows it to approve');
  assert.equal((await call('POST', `/api/v1/staff/orders/${id}/pay/reject`, { token: waiter, json: {} })).status, 403);
  const no = await call('POST', `/api/v1/staff/orders/${id}/pay/reject`, { token: manager, json: {} }); assert.equal(no.status, 200);
  const back = (await call('GET', `/api/v1/public/orders/${id}?t=${tok}`)).body.order; assert.equal(back.payment.rejected, true); assert.equal(back.payment.claimed, false); assert.equal(back.status, 'served');
  await G('pay/upi'); await G('pay/upi/claim');
  const ok = await call('POST', `/api/v1/staff/orders/${id}/paid`, { token: manager, json: { method: 'upi' } }); assert.equal(ok.status, 200); assert.equal(ok.body.order.status, 'paid');
  assert.equal((await call('GET', `/api/v1/public/orders/${id}?t=${tok}`)).body.order.status, 'paid', 'process completed');
});

test('table billing: pay at the counter and "paid by UPI" show to the table supplier (table and amount) and to the owner', async () => {
  const { manager, waiter } = S.a.staff;
  await call('PUT', '/api/v1/payment/settings', { token: S.a.owner, json: { upi_id: 'ordercafe@okhdfcbank' } });
  const o = (await place(S.a)).body, id = o.order.id, tok = o.token;
  const G = (path) => call('POST', `/api/v1/public/orders/${id}/${path}`, { json: { token: tok } });
  const desk = async (t) => (await call('GET', '/api/v1/staff/orders', { token: t })).body.orders.find(x => x.id === id);
  await call('POST', `/api/v1/staff/orders/${id}/confirm`, { token: waiter, json: {} }); await call('POST', `/api/v1/staff/orders/${id}/ready`, { token: S.a.staff.kitchen, json: {} }); await call('POST', `/api/v1/staff/orders/${id}/served`, { token: waiter, json: {} });
  assert.equal((await desk(waiter)), undefined, 'served and unpaid with no request: nothing for the supplier to collect');
  await G('pay/counter');
  const w1 = await desk(waiter); assert.equal(w1.bill.method, 'counter'); assert.equal(w1.bill.total, 700.5); assert.equal(w1.customer, undefined, 'still no customer details');
  await G('pay/upi'); await G('pay/upi/claim');
  assert.equal((await desk(waiter)).bill.claimed, true);
  assert.equal((await desk(S.a.owner)).payment.claimed, true, 'the owner sees it too');
  await call('POST', `/api/v1/staff/orders/${id}/paid`, { token: manager, json: { method: 'upi' } });
  assert.equal((await desk(waiter)), undefined, 'paid: it leaves the supplier\'s list');
});
