// Ordering API: customer (public, proved by an order token), staff (manager / kitchen / table supplier, login), owner setup.
const express = require('express');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');
const { BASE_URL } = require('../lib/config');
const svc = require('../lib/service');
const { HttpError } = svc;
const orders = require('../lib/orders');
const team = require('../lib/team');
const realtime = require('../lib/realtime');
const { cols } = require('../lib/db');
const features = require('../lib/features');
const upi = require('../lib/upi');
const gate = features.gate;

module.exports = function ordersRoutes(auth) {
  const router = express.Router();
  const placeLimiter = rateLimit({
    // many guests share a restaurant's Wi-Fi (one IP), so this only stops abuse, not a busy evening
    windowMs: 10 * 60 * 1000, limit: Number(process.env.ORDER_RATE_LIMIT) || 300, standardHeaders: true, legacyHeaders: false,
    message: { error: 'Too many orders from this network. Please wait a few minutes.' },
  });
  const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };
  const tokenOf = req => String(req.get('x-order-token') || req.query.t || req.body?.token || '');
  const id = req => Number(req.params.id);

  // A 409 carries the order as it is NOW, so the screen can refresh instead of showing a stale card.
  const withConflict = (viewer, fn) => async (req, res, next) => {
    try { await fn(req, res); }
    catch (e) {
      if (e.order) return res.status(e.status || 409).json({ error: e.message, order: orders.view(viewer(req), e.order) });
      next(e);
    }
  };

  // ======== customer ========
  router.post('/public/menu/:slug/orders', placeLimiter, noStore, async (req, res) => {
    const { order, token, duplicate } = await orders.placeOrder(req.params.slug, req.body || {});
    res.status(duplicate ? 200 : 201).json({ order: orders.customerView(order), token });
  });
  const lookupLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many checks. Please wait a few minutes.' } });
  router.get('/public/menu/:slug/guest-name', lookupLimiter, noStore, async (req, res) => res.json(await orders.nameByMobile(req.params.slug, req.query.mobile)));
  router.get('/public/menu/:slug/orders/lookup', lookupLimiter, noStore, async (req, res) => res.json({ orders: await orders.lookupByMobile(req.params.slug, req.query.mobile) }));
  router.get('/public/orders/:id', noStore, async (req, res) => res.json({ order: orders.customerView(await orders.ofCustomer(req.params.id, tokenOf(req))) }));
  router.get('/public/orders/:id/stream', async (req, res) => {
    const o = await orders.ofCustomer(req.params.id, tokenOf(req));
    realtime.subscribe(`o:${o._id}`, req, res, { role: 'customer' });
  });
  const cust = viewer => withConflict(() => 'customer', viewer);
  router.post('/public/orders/:id/cancel', noStore, cust(async (req, res) => res.json({ order: orders.customerView(await orders.cancelByCustomer(req.params.id, tokenOf(req))) })));
  router.post('/public/orders/:id/items', noStore, cust(async (req, res) => res.json({ order: orders.customerView(await orders.addItemsByCustomer(req.params.id, tokenOf(req), req.body.items)) })));
  router.patch('/public/orders/:id/tip', noStore, cust(async (req, res) => res.json({ order: orders.customerView(await orders.setTip(req.params.id, tokenOf(req), req.body.tip)) })));
  router.post('/public/orders/:id/pay/counter', noStore, cust(async (req, res) => res.json({ order: orders.customerView(await orders.requestCounterPayment(req.params.id, tokenOf(req))) })));
  router.post('/public/orders/:id/pay/upi', noStore, cust(async (req, res) => res.json({ order: orders.customerView(await orders.requestUpiPayment(req.params.id, tokenOf(req))) })));
  router.post('/public/orders/:id/pay/upi/claim', noStore, cust(async (req, res) => res.json({ order: orders.customerView(await orders.claimUpiPayment(req.params.id, tokenOf(req))) })));
  router.post('/public/orders/:id/pay/online', noStore, cust(async (req, res) => res.json(await orders.startOnlinePayment(req.params.id, tokenOf(req)))));
  router.post('/public/orders/:id/pay/online/confirm', noStore, cust(async (req, res) => res.json({ order: orders.customerView(await orders.confirmOnlinePayment(req.params.id, tokenOf(req), req.body || {})) })));

  // Razorpay calls this itself (signed with the restaurant's webhook secret), so it has no login.
  router.post('/webhooks/razorpay/:rid', async (req, res) => {
    if (!req.rawBody) throw new HttpError(400, 'Empty body');
    res.json(await orders.razorpayWebhook(Number(req.params.rid), req.rawBody, req.get('x-razorpay-signature')));
  });

  // ======== staff ========
  const STAFF = auth(['owner', 'manager', 'kitchen', 'waiter']);
  const viewRole = req => (req.user.role === 'owner' ? 'manager' : req.user.role); // the owner sees what a manager sees
  const need = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : next(new HttpError(403, 'Your role cannot do this')));
  const MANAGE = ['owner', 'manager'];
  const GROCERY = require('../lib/brand').GROCERY, CONFIRMERS = GROCERY ? MANAGE : [...MANAGE, 'waiter']; // grocery: the store manager approves orders, the delivery partner does not
  const staffAct = (roles, fn) => [STAFF, need(...roles), noStore, withConflict(viewRole, fn)];
  const rid = req => req.user.restaurant_id;

  router.get('/staff/me', STAFF, noStore, async (req, res) => {
    const r = await cols.restaurants.findOne({ _id: rid(req) });
    res.json({
      user: { id: req.user.id, name: req.user.name || '', role: req.user.role },
      grocery: require('../lib/brand').GROCERY,
      restaurant: { name: r.name, slug: r.slug, ordering_enabled: !!r.ordering_enabled, theme_color: r.theme_color },
      can_manage: MANAGE.includes(req.user.role), pos_machine: (await require('../lib/pinelabs').getSettings(rid(req))).configured,
    });
  });
  router.get('/staff/orders', STAFF, noStore, async (req, res) => res.json({ orders: await orders.listFor(rid(req), viewRole(req)), now: Date.now() }));
  router.get('/staff/stream', STAFF, async (req, res) => realtime.subscribe(`r:${rid(req)}`, req, res, { role: viewRole(req) }));
  router.get('/staff/menu', STAFF, need(...CONFIRMERS), noStore, async (req, res) => {
    const cats = await svc.listCategories(rid(req));
    const items = await svc.listItems(rid(req));
    res.json({ categories: cats.map(c => ({ id: c.id, name: c.name, items: items.filter(i => i.category_id === c.id && i.available).map(i => ({ id: i.id, name: i.name, price: i.price })) })).filter(c => c.items.length) });
  });
  // the kitchen in-charge (or the owner) hides a dish that has run out and shows it again later
  router.get('/staff/dishes', STAFF, need('owner', 'kitchen'), noStore, async (req, res) => {
    const cats = await svc.listCategories(rid(req)), items = await svc.listItems(rid(req));
    res.json({ categories: cats.map(c => ({ id: c.id, name: c.name, items: items.filter(i => i.category_id === c.id).map(i => ({ id: i.id, name: i.name, price: i.price, image: svc.itemOut(i).image, available: !!i.available })) })).filter(c => c.items.length) });
  });
  router.patch('/staff/dishes/:id', STAFF, need('owner', 'kitchen'), noStore, async (req, res) => {
    if (typeof req.body.available !== 'boolean') throw new HttpError(400, 'Say whether to show or hide the dish');
    const i = await svc.setItemAvailable(rid(req), id(req), req.body.available); res.json({ id: i.id, available: !!i.available });
  });
  router.post('/staff/orders/:id/confirm', ...staffAct(CONFIRMERS, async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.confirm(req.user, id(req), req.body.version, { paid: req.body.paid })) })));
  router.post('/staff/orders/:id/complete', ...staffAct([...MANAGE, 'waiter'], async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.complete(req.user, id(req), req.body)) })));
  router.post('/staff/orders/:id/add/approve', ...staffAct(CONFIRMERS, async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.approveAdd(req.user, id(req))) })));
  router.post('/staff/orders/:id/add/decline', ...staffAct(CONFIRMERS, async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.declineAdd(req.user, id(req))) })));
  router.post('/staff/orders/:id/reject', ...staffAct(MANAGE, async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.reject(req.user, id(req), req.body.reason)) })));
  router.patch('/staff/orders/:id/items', ...staffAct(CONFIRMERS, async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.editItems(req.user, id(req), req.body.version, req.body.items)) })));
  router.post('/staff/orders/:id/ready', ...staffAct(['owner', 'manager', 'kitchen'], async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.foodReady(req.user, id(req))) })));
  router.post('/staff/orders/:id/item-done', ...staffAct(['owner', 'manager', 'kitchen'], async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.itemDone(req.user, id(req), req.body.index, req.body.done)) })));
  router.post('/staff/orders/:id/served', ...staffAct(['owner', 'manager', 'waiter', 'kitchen'], async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.delivered(req.user, id(req))) })));
  router.post('/staff/orders/:id/pay/reject', ...staffAct(MANAGE, async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.rejectUpiPayment(req.user, id(req))) })));
  router.post('/staff/orders/:id/paid', ...staffAct(MANAGE, async (req, res) => res.json({ order: orders.view(viewRole(req), await orders.markPaidAtCounter(req.user, id(req), req.body)) })));

  // ======== owner setup ========
  const OWNER = auth('owner');
  router.get('/ordering/settings', OWNER, noStore, async (req, res) => res.json(await team.getSettings(rid(req))));
  router.put('/ordering/settings', OWNER, gate('ordering'), async (req, res) => res.json(await team.updateSettings(rid(req), req.body)));
  router.get('/payment/settings', OWNER, gate('upi_pay'), noStore, async (req, res) => res.json(await upi.getSettings(rid(req))));
  router.put('/payment/settings', OWNER, gate('upi_pay'), async (req, res) => res.json(await upi.saveSettings(rid(req), req.body)));
  router.get('/billing/bills', OWNER, gate('billing'), noStore, async (req, res) => {
    const r = await cols.restaurants.findOne({ _id: rid(req) });
    res.json({ ...(await orders.listBills(rid(req), req.query.from, req.query.to)), restaurant: { name: r.name, address: r.address || '', phone: r.contact_phone || '', city: r.city || '' } });
  });
  router.post('/billing/bills', OWNER, gate('billing'), async (req, res) => res.status(201).json({ bill: orders.billOut(await orders.createBill(req.user, req.body)) }));
  // ---- Pine Labs POS machine: settings, then send / refresh / cancel a payment on the machine ----
  const pine = require('../lib/pinelabs');
  router.get('/pinelabs/settings', OWNER, gate('pos_machine'), noStore, async (req, res) => res.json(await pine.getSettings(rid(req))));
  router.get('/pinelabs/status', OWNER, gate('pos_machine'), noStore, async (req, res) => res.json(await pine.status(rid(req))));
  router.get('/staff/pos-status', STAFF, need(...MANAGE), gate('pos_machine'), noStore, async (req, res) => res.json(await pine.status(rid(req))));
  router.put('/pinelabs/settings', OWNER, gate('pos_machine'), async (req, res) => res.json(await pine.saveSettings(rid(req), req.body)));
  router.post('/pinelabs/bridge-key', OWNER, gate('pos_machine'), noStore, async (req, res) => res.status(201).json(await pine.makeBridgeKey(rid(req))));
  // the bridge program on the counter PC (wired machines) signs in with its key, takes queued payments and reports what the machine said
  const bridge = async (req) => { const r = await pine.bridgeRestaurant((req.get('authorization') || '').replace(/^Bearer\s+/i, '')); if (!r) throw new HttpError(401, 'Unknown bridge key'); return r; };
  router.get('/pos-bridge/next', noStore, async (req, res) => { const job = await pine.bridgeNext(await bridge(req)); job ? res.json(job) : res.status(204).end(); });
  router.post('/pos-bridge/:id/result', noStore, async (req, res) => res.json(await pine.bridgeResult(await bridge(req), req.params.id, req.body)));
  // Pine Labs posts the result of a cloud payment here (key=value text, not signed): it only makes us ask Pine Labs for the real status
  router.post('/webhooks/pinelabs/:rid', express.text({ type: () => true, limit: '20kb' }), async (req, res) => {
    const m = /PlutusTransactionReferenceID=(\d+)/i.exec(String(req.body || '')); if (m) await pine.onPostback(Number(req.params.rid), m[1]).catch(() => {});
    res.type('text').send('OK');
  });
  router.post('/billing/pos', OWNER, gate('billing', 'pos_machine'), noStore, async (req, res) => res.status(201).json(await pine.start(req.user, 'bill', req.body)));
  router.get('/billing/pos/:id', OWNER, gate('billing', 'pos_machine'), noStore, async (req, res) => res.json(await pine.refresh(req.user, req.params.id)));
  router.post('/billing/pos/:id/cancel', OWNER, gate('billing', 'pos_machine'), noStore, async (req, res) => res.json(await pine.cancel(req.user, req.params.id)));
  router.post('/staff/orders/:id/pos', STAFF, need(...MANAGE), gate('pos_machine'), noStore, async (req, res) => res.status(201).json(await pine.start(req.user, 'order', { order_id: req.params.id, tip: req.body.tip })));
  router.get('/staff/pos/:id', STAFF, need(...MANAGE), noStore, async (req, res) => res.json(await pine.refresh(req.user, req.params.id)));
  router.post('/staff/pos/:id/cancel', STAFF, need(...MANAGE), noStore, async (req, res) => res.json(await pine.cancel(req.user, req.params.id)));
  router.get('/billing/holds', OWNER, gate('billing', 'bill_holds'), noStore, async (req, res) => res.json({ holds: await orders.listHolds(rid(req)) }));
  router.post('/billing/holds', OWNER, gate('billing', 'bill_holds'), async (req, res) => res.status(201).json(await orders.createHold(rid(req), req.body)));
  router.delete('/billing/holds/:id', OWNER, gate('billing', 'bill_holds'), async (req, res) => { await orders.deleteHold(rid(req), req.params.id); res.status(204).end(); });
  // "Spice Garden" -> "Spice-Garden": the restaurant's own name in every downloaded file
  const fileBase = r => String(r.name || r.slug).normalize('NFKD').replace(/[^\w]+/g, '-').replace(/^-+|-+$/g, '') || r.slug;
  router.get('/ordering/table-qr.png', OWNER, gate('table_qr'), async (req, res) => {
    const r = await cols.restaurants.findOne({ _id: rid(req) });
    const table = svc.text(req.query.table, 20);
    const url = `${BASE_URL}/m/${r.slug}${table ? `?table=${encodeURIComponent(table)}` : ''}`;
    res.type('png').set('Content-Disposition', req.query.download ? `attachment; filename="${fileBase(r)}-Table-${table.replace(/[^\w-]+/g, '') || 'any'}.png"` : 'inline');
    res.send(await QRCode.toBuffer(url, { width: Math.min(Math.max(Number(req.query.size) || 800, 128), 2048), margin: 2, errorCorrectionLevel: 'M' }));
  });
  // every table's QR code in one zip: Spice-Garden-Table-1.png ... Spice-Garden-Table-12.png
  router.get('/ordering/table-qr.zip', OWNER, gate('table_qr'), async (req, res) => {
    const r = await cols.restaurants.findOne({ _id: rid(req) });
    const n = Math.floor(Number(req.query.count));
    if (!Number.isFinite(n) || n < 1 || n > 300) throw new HttpError(400, 'Number of tables must be between 1 and 300');
    const files = [];
    for (let t = 1; t <= n; t++) files.push({ name: `${fileBase(r)}-Table-${t}.png`, data: await QRCode.toBuffer(`${BASE_URL}/m/${r.slug}?table=${t}`, { width: 800, margin: 2, errorCorrectionLevel: 'M' }) });
    res.type('application/zip').set('Content-Disposition', `attachment; filename="${fileBase(r)}-Table-QR-Codes.zip"`);
    res.send(require('../lib/zip').zip(files));
  });
  router.get('/team', OWNER, gate('staff_team'), noStore, async (req, res) => res.json({ staff: await team.listStaff(rid(req)), roles: team.ROLES }));
  router.post('/team', OWNER, gate('staff_team'), async (req, res) => res.status(201).json(await team.createStaff(rid(req), req.body)));
  router.patch('/team/:id', OWNER, gate('staff_team'), async (req, res) => res.json(await team.updateStaff(rid(req), id(req), req.body)));
  router.delete('/team/:id', OWNER, gate('staff_team'), async (req, res) => { await team.deleteStaff(rid(req), id(req)); res.status(204).end(); });

  return router;
};
