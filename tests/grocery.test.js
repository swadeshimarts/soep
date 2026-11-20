// The grocery store (BRAND=grocery): delivery PIN codes, brand and weight, customer details, and the order sequence
// customer pays or chooses pay-on-delivery -> store manager approves -> packing -> delivery partner / pickup -> complete.
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.BRAND = 'grocery';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'grocery-'));
process.env.ADMIN_EMAIL = 'admin@test.com';
process.env.ADMIN_PASSWORD = 'AdminPass123';
process.env.BASE_URL = 'http://test.local';
process.env.LOGIN_RATE_LIMIT = '10000';
process.env.ORDER_RATE_LIMIT = '10000';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startMongo } = require('./helpers');

let base, server, mongo, db;
test.before(async () => {
  mongo = await startMongo(); db = require('../lib/db');
  const app = require('../app'); await db.init();
  await new Promise(r => { server = app.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }); });
});
test.after(async () => { server.close(); await db.close(); await mongo.stop(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });
const call = async (method, url, { token, json } = {}) => {
  const h = {}; if (token) h.authorization = `Bearer ${token}`; if (json) h['content-type'] = 'application/json';
  const res = await fetch(base + url, { method, headers: h, body: json ? JSON.stringify(json) : undefined });
  return { status: res.status, body: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null };
};
const login = async (id, pw) => (await call('POST', '/api/v1/auth/login', { json: { identifier: id, password: pw } })).body.token;
const S = {};

test('onboarding: the admin picks the PIN codes the store delivers to; products carry brand and weight options', async () => {
  const admin = await login('admin@test.com', 'AdminPass123');
  const bad = await call('POST', '/api/v1/admin/restaurants', { token: admin, json: { name: 'Bad Pins', mobile: '9100000009', password: 'secret12', delivery_pins: '60001' } });
  assert.equal(bad.status, 400);
  const made = await call('POST', '/api/v1/admin/restaurants', { token: admin, json: { name: 'Fresh Mart', mobile: '9100000000', password: 'secret12', delivery_pins: '600001, 600002\n600001' } });
  assert.equal(made.status, 201, JSON.stringify(made.body)); assert.deepEqual(made.body.delivery_pins, ['600001', '600002']);
  assert.deepEqual((await call('PATCH', `/api/v1/admin/restaurants/${made.body.id}`, { token: admin, json: { delivery_pins: ['600003', '600001'] } })).body.delivery_pins, ['600001', '600003']);
  await call('PATCH', `/api/v1/admin/restaurants/${made.body.id}`, { token: admin, json: { delivery_pins: '600001 600002' } });
  S.slug = made.body.slug; S.owner = await login('9100000000', 'secret12');
  const cat = (await call('POST', '/api/v1/categories', { token: S.owner, json: { name: 'Vegetables' } })).body;
  const tomato = (await call('POST', '/api/v1/items', { token: S.owner, json: { name: 'Tomato', price: 40, category_id: cat.id, weight: '1 kg', weights: [{ label: '250 g', price: 12 }, { label: '500 g', price: 22 }, { label: '1 kg', price: 40 }] } })).body;
  assert.equal(tomato.brand, 'X', 'no brand stays X'); assert.equal(tomato.weights.length, 3);
  assert.equal((await call('POST', '/api/v1/items', { token: S.owner, json: { name: 'Bad', price: 1, category_id: cat.id, weights: [{ label: '', price: 1 }] } })).status, 400);
  const atta = (await call('POST', '/api/v1/items', { token: S.owner, json: { name: 'Atta', price: 245, brand: 'Aashirvaad', weight: '5 kg', category_id: cat.id } })).body;
  assert.equal(atta.brand, 'Aashirvaad');
  S.tomato = tomato; S.atta = atta;
  await call('PUT', '/api/v1/ordering/settings', { token: S.owner, json: { ordering_enabled: true } });
  await call('PUT', '/api/v1/payment/settings', { token: S.owner, json: { upi_id: 'freshmart@okhdfcbank' } });
  S.staff = {};
  for (const [role, n] of [['manager', 11], ['kitchen', 22], ['waiter', 33]]) {
    await call('POST', '/api/v1/team', { token: S.owner, json: { role, name: `S ${role}`, mobile: `91000000${n}`, password: 'staff123' } });
    S.staff[role] = await login(`91000000${n}`, 'staff123');
  }
  const menu = (await call('GET', `/api/v1/public/menu/${S.slug}`)).body.restaurant;
  assert.equal(menu.grocery, true); assert.deepEqual(menu.delivery_pins, ['600001', '600002']);
});

const guest = { name: 'Asha', mobile: '9876543210', email: 'asha@example.com' };
const place = (extra = {}) => call('POST', `/api/v1/public/menu/${S.slug}/orders`, { json: { ...guest, fulfil: 'delivery', address: '12 Park Road, T Nagar', pin: '600001', landmark: 'Near the temple', pay: 'cod', items: [{ item_id: S.tomato.id, wt: '500 g', qty: 2 }], ...extra } });

test('before ordering: email, address with PIN code and landmark are needed; only served PIN codes are delivered to', async () => {
  assert.equal((await place({ email: '' })).status, 400);
  assert.equal((await place({ email: 'nope' })).status, 400);
  assert.equal((await place({ address: '' })).status, 400);
  assert.equal((await place({ pin: '' })).status, 400);
  const far = await place({ pin: '999999' }); assert.equal(far.status, 400); assert.match(far.body.error, /do not deliver/);
  assert.equal((await place({ landmark: '' })).status, 400);
  assert.equal((await place({ fulfil: undefined })).status, 400); assert.equal((await place({ pay: undefined })).status, 400);
  assert.equal((await place({ pay: 'online' })).status, 400, 'online payment is not set up here');
  assert.equal((await place({ items: [{ item_id: S.tomato.id, wt: '3 kg', qty: 1 }] })).status, 409, 'a weight the product does not offer');
  assert.equal((await place({ items: [{ item_id: S.atta.id, wt: '1 kg', qty: 1 }] })).status, 409, 'a product with no weight options takes none');
});

test('weights: the customer picks the weight; each weight is its own line at its own price', async () => {
  const r = await place({ items: [{ item_id: S.tomato.id, wt: '500 g', qty: 2 }, { item_id: S.tomato.id, wt: '1 kg', qty: 1 }, { item_id: S.atta.id, qty: 1 }, { item_id: S.tomato.id, qty: 1 }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const it = r.body.order.items; assert.equal(it.length, 4);
  assert.equal(r.body.order.total, 2 * 22 + 40 + 245 + 12, 'the default (first) weight is 250 g');
  assert.equal(it.find(i => i.name === 'Atta').brand, 'Aashirvaad'); assert.equal(it.find(i => i.wt === '500 g').qty, 2);
  await call('POST', `/api/v1/public/orders/${r.body.order.id}/cancel`, { json: { token: r.body.token } });
});

const desk = async (t, id) => (await call('GET', '/api/v1/staff/orders', { token: t })).body.orders.find(o => o.id === id);
const staff = (t, id, act, json = {}) => call('POST', `/api/v1/staff/orders/${id}/${act}`, { token: t, json });

test('pay on delivery: manager approves, packing packs, the delivery partner delivers, collects the money and completes', async () => {
  const { manager, kitchen, waiter } = S.staff;
  const r = await place(), id = r.body.order.id, tok = r.body.token;
  assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.order.status, 'placed'); assert.equal(r.body.order.total, 44); assert.equal(r.body.order.address.pin, '600001'); assert.equal(r.body.order.fulfil, 'delivery');
  const m = await desk(manager, id); assert.equal(m.customer.email, 'asha@example.com'); assert.equal(m.address.landmark, 'Near the temple'); assert.equal(m.payment.requested, 'cod');
  assert.equal(await desk(waiter, id), undefined, 'the delivery partner sees nothing before packing'); assert.equal(await desk(kitchen, id), undefined);
  assert.equal((await staff(waiter, id, 'confirm')).status, 403, 'the delivery partner does not approve orders');
  assert.equal((await staff(kitchen, id, 'confirm')).status, 403);
  const ok = await staff(manager, id, 'confirm', { paid: false }); assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.order.status, 'confirmed');
  assert.ok(await desk(kitchen, id), 'packing has the list now'); assert.equal(await desk(waiter, id), undefined, 'not yet packed');
  assert.equal((await staff(waiter, id, 'ready')).status, 403);
  assert.equal((await staff(kitchen, id, 'ready')).status, 200);
  assert.equal((await call('GET', `/api/v1/public/orders/${id}?t=${tok}`)).body.order.status, 'ready', 'the customer is told it is packed');
  const w = await desk(waiter, id); assert.equal(w.address.line, '12 Park Road, T Nagar'); assert.equal(w.customer.mobile, '9876543210'); assert.equal(w.collect.total, 44); assert.equal(w.items[0].price, undefined);
  assert.equal((await staff(waiter, id, 'complete')).status, 400, 'money must be recorded when it is collected');
  const done = await staff(waiter, id, 'complete', { method: 'cash' }); assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.order.status, 'paid'); assert.equal(done.body.order.payment.method, 'cash');
  assert.equal(await desk(waiter, id), undefined, 'it leaves the delivery partner');
});

test('pay now by UPI: the store sees the order only after the customer says they paid; the manager marks it paid and approves; pickup is completed at the store', async () => {
  const { manager, kitchen, waiter } = S.staff;
  const r = await place({ fulfil: 'pickup', address: undefined, pin: undefined, landmark: undefined, pay: 'upi' }), id = r.body.order.id, tok = r.body.token;
  assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.order.status, 'awaiting'); assert.equal(r.body.order.address, null);
  assert.equal(await desk(manager, id), undefined, 'not paid yet: the store does not see it');
  const G = (p) => call('POST', `/api/v1/public/orders/${id}/${p}`, { json: { token: tok } });
  assert.equal((await G('pay/upi')).status, 200);
  assert.equal(await desk(manager, id), undefined, 'still waiting for "I have paid"');
  const claimed = await G('pay/upi/claim'); assert.equal(claimed.status, 200); assert.equal(claimed.body.order.status, 'placed');
  const m = await desk(manager, id); assert.equal(m.payment.claimed, true);
  assert.equal((await staff(manager, id, 'confirm', { paid: true })).body.order.payment.status, 'paid');
  await staff(kitchen, id, 'ready');
  assert.equal(await desk(waiter, id), undefined, 'a pickup order never goes to the delivery partner');
  assert.equal((await staff(waiter, id, 'complete')).status, 403);
  const done = await staff(manager, id, 'complete'); assert.equal(done.status, 200, JSON.stringify(done.body)); assert.equal(done.body.order.status, 'paid');
});

test('an unpaid "pay now" order can be cancelled by the customer and never reaches the store', async () => {
  const r = await place({ pay: 'upi' }), id = r.body.order.id;
  assert.equal((await call('POST', `/api/v1/public/orders/${id}/cancel`, { json: { token: r.body.token } })).body.order.status, 'cancelled');
  assert.equal(await desk(S.staff.manager, id), undefined);
});

test('rack: a product carries a rack number (numbers only) that travels with every order line', async () => {
  const cat = (await call('GET', '/api/v1/categories', { token: S.owner })).body.categories[0];
  const add = (rack) => call('POST', '/api/v1/items', { token: S.owner, json: { name: `Rack item ${rack}`, price: 10, category_id: cat.id, rack } });
  for (const bad of ['abc', '1.5', '-2', '0', '12345']) assert.equal((await add(bad)).status, 400, `rack ${bad}`);
  const r3 = (await add('3')).body, r1 = (await add(1)).body, none = (await add('')).body;
  assert.equal(r3.rack, 3); assert.equal(r1.rack, 1); assert.equal(none.rack, null);
  assert.equal((await call('PUT', `/api/v1/items/${r3.id}`, { token: S.owner, json: { name: r3.name, price: 10, category_id: cat.id, rack: 7 } })).body.rack, 7, 'edit changes the rack');
  const o = await place({ fulfil: 'pickup', address: undefined, pin: undefined, landmark: undefined, items: [{ item_id: r3.id, qty: 1 }, { item_id: r1.id, qty: 2 }, { item_id: none.id, qty: 1 }] });
  assert.equal(o.status, 201, JSON.stringify(o.body));
  const m = await desk(S.staff.manager, o.body.order.id); assert.deepEqual(m.items.map(i => i.rack), [7, 1, undefined]);
  await staff(S.staff.manager, o.body.order.id, 'confirm', { paid: false });
  const k = await desk(S.staff.kitchen, o.body.order.id); assert.equal(k.items.find(i => i.name === 'Rack item 1').rack, 1, 'packing sees the racks');
});

test('the grocery library: grocery categories and products with picture tiles, brand and weights; no restaurant dishes', async () => {
  await require('../lib/catalog').seedCatalog();
  const cats = (await call('GET', '/api/v1/library/categories', { token: S.owner })).body.categories.map(c => c.name);
  assert.ok(cats.includes('Fruits') && cats.includes('Vegetables') && cats.includes('Dairy & Eggs'), JSON.stringify(cats));
  assert.ok(!cats.some(c => /Starters|Biryani|Desserts/.test(c)), 'no restaurant dishes');
  const all = (await call('GET', '/api/v1/library/items?limit=100', { token: S.owner })).body; assert.ok(all.total > 80, `total ${all.total}`);
  const tomato = (await call('GET', '/api/v1/library/items?q=Apple', { token: S.owner })).body.items.find(i => i.name === 'Apple Shimla');
  assert.ok(tomato && tomato.image, 'a picture tile'); assert.match(tomato.image, /\.svg$/);
});
