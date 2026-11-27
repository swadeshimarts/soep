// The ordering flow.
//
//   customer places  ->  placed  --(manager confirms, KOT goes to the kitchen)-->  confirmed
//   confirmed  --(kitchen: "Food Ready")-->  ready  --(table supplier delivers)-->  served  --(bill paid)-->  paid
//   placed / confirmed can be cancelled; nothing else can go backwards.
//
// Safety rules that make it hold up with many people tapping at once:
//   * every status change is ONE atomic database update that only succeeds from the expected status
//     (two people pressing the same button: one wins, the other gets a clear 409 and the fresh order);
//   * edits carry the order `version` they were made on (optimistic locking: no silent overwrite);
//   * the customer's "Submit" carries an idempotency key (a double tap or a retry cannot create two orders);
//   * prices and totals are computed here from the menu, never trusted from the browser;
//   * item names/prices are copied into the order, so later menu changes do not alter a placed order;
//   * every viewer gets only the fields their role needs (the kitchen never sees phone numbers or money).
const crypto = require('crypto');
const { cols, nextId, isDuplicate } = require('./db');
const svc = require('./service');
const { HttpError } = svc;
const { SESSION_SECRET } = require('./config');
const { decrypt } = require('./vault');
const realtime = require('./realtime');
const payments = require('./payments');
const features = require('./features');
const brand = require('./brand');

const STATUS = brand.GROCERY
  ? { awaiting: 'Waiting for payment', placed: 'Waiting for the store', confirmed: 'Being packed', ready: 'Packed', served: 'Delivered', paid: 'Completed', cancelled: 'Cancelled' }
  : { awaiting: 'Waiting for payment', placed: 'Waiting for the restaurant', confirmed: 'Being prepared', ready: 'Food ready', served: 'Served', paid: 'Paid', cancelled: 'Cancelled' };
const MAX_QTY = 50, MAX_LINES = 40, MAX_TIP_RUPEES = 50000;
const TZ = process.env.ORDER_TZ || 'Asia/Kolkata';

const paise = n => Math.round(Number(n) * 100);
const rupees = p => Math.round(p) / 100;
// A line of an order is a product, or a product at one of its weight options (250 g, 500 g ...): they are told apart by lk(item id, weight).
const lk = (id, wt) => (wt ? `${id}|${wt}` : id);
// What can be ordered from a list of products: get(id, weight) gives the name and price (at that weight), or nothing when the product does not offer that weight.
function catalog(menu) {
  const by = new Map(menu.map(i => [i._id, i]));
  return { get(id, wt) {
    const i = by.get(id); if (!i) return undefined;
    const ws = i.weights || [], b = i.brand && i.brand !== 'X' ? i.brand : '';
    const rk = i.rack ? { rack: i.rack } : {};
    if (!ws.length) return wt ? undefined : { name: i.name, price_paise: paise(i.price), ...(b && { brand: b }), ...rk };
    const w = ws.find(x => x.label === (wt || ws[0].label)); // no weight chosen: the first option
    return w ? { name: i.name, price_paise: paise(w.price), wt: w.label, ...(b && { brand: b }), ...rk } : undefined;
  } };
}
// Service charge and GST are set per restaurant (percent, two decimals) and copied onto each order when it is placed, in basis points,
// so a later change of rates never alters an order already taken. Service charge is on the subtotal, GST on subtotal + service charge.
const bp = pct => Math.round((Number(pct) || 0) * 100);
const chargesOf = r => ({ service_bp: bp(r?.service_percent), gst_bp: bp(r?.gst_percent) });
const totalOf = (items, tip, ch = {}) => {
  const subtotal = items.reduce((s, i) => s + i.price_paise * i.qty, 0);
  const service = Math.round(subtotal * (ch.service_bp || 0) / 10000), gst = Math.round((subtotal + service) * (ch.gst_bp || 0) / 10000);
  return { subtotal, service, gst, total: subtotal + service + gst + (tip || 0) };
};
const feesOf = o => (o.service || 0) + (o.gst || 0); // what is added on top of the subtotal (orders from before this existed: 0)

// ---- who is allowed to see/act on an order ----
// The customer proves ownership with a token: an HMAC of the order id and the idempotency key made with the server secret.
// It can be recomputed (so a retried request gets the same token back) and cannot be guessed.
const tokenFor = (orderId, idemKey) => crypto.createHmac('sha256', SESSION_SECRET).update(`order:${orderId}:${idemKey}`).digest('hex').slice(0, 40);
const sameStr = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// What each kind of viewer gets.
const VISIBLE = { kitchen: ['confirmed', 'ready', 'served', 'cancelled', 'paid'], waiter: brand.GROCERY ? ['ready', 'served', 'paid', 'cancelled'] : ['placed', 'confirmed', 'ready', 'served', 'paid', 'cancelled'] }; // the table supplier takes new orders to the kitchen, then delivers what is ready
function view(role, o) {
  if ((o.status === 'awaiting' || o.store_hidden) && role !== 'customer') return null; // not paid for / chosen yet: the store does not see it
  if (role === 'waiter' && o.parcel) return null; // parcels go to the kitchen, not the table supplier
  if (role === 'waiter' && brand.GROCERY && o.fulfil !== 'delivery') return null; // the delivery partner only gets deliveries
  if (VISIBLE[role] && !VISIBLE[role].includes(o.status)) return null; // e.g. the kitchen never gets an order that is still waiting for the manager
  const items = o.items.map(i => ({ item_id: i.item_id, name: i.name, qty: i.qty, note: i.note || '', done: !!i.done, price: rupees(i.price_paise), ...(i.wt && { wt: i.wt }), ...(i.brand && { brand: i.brand }), ...(i.rack && { rack: i.rack }) }));
  const base = {
    id: o._id, number: o.number || '#' + o._id, table: o.table || '', parcel: !!o.parcel, fulfil: o.fulfil || null, order_type: o.order_type || 'table', status: o.status, status_label: STATUS[o.status], version: o.version,
    created_at: o.created_at, updated_at: o.updated_at, confirmed_at: o.confirmed_at || null, ready_at: o.ready_at || null, served_at: o.served_at || null,
    items, note: o.note || '', pending: o.pending ? o.pending.lines.map(i => ({ name: i.name, qty: i.qty })) : null,
  };
  if (role === 'waiter' && brand.GROCERY) { // the delivery partner: where to go, who to call, and what to collect
    const unpaid = o.payment.status !== 'paid';
    return { ...base, items: items.map(({ price, ...rest }) => rest), customer: { name: o.customer.name, mobile: o.customer.mobile }, address: o.address || null, payment: { status: o.payment.status, requested: o.payment.requested || null, method: o.payment.method || null },
      collect: unpaid ? { total: rupees(o.total) } : null, kot: null };
  }
  if (role === 'kitchen' || role === 'waiter') {
    if (role === 'kitchen') delete base.pending; // the kitchen only hears about extra dishes once the table supplier has sent them
    // the table supplier also sees which bills are waiting to be paid (pay at the counter / paid by UPI), with the amount
    const bill = role === 'waiter' && o.payment.status === 'unpaid' && o.payment.requested ? { method: o.payment.requested, claimed: !!o.payment.claimed, total: rupees(o.total) } : null;
    return { ...base, ...(role === 'waiter' ? { bill } : {}), items: items.map(({ price, ...rest }) => rest), kot: o.kot ? { no: o.kot.no, rev: o.kot.rev, sent_at: o.kot.sent_at, changes: o.kot.changes || [] } : null };
  }
  const money = { subtotal: rupees(o.subtotal), service: rupees(o.service || 0), gst: rupees(o.gst || 0), service_percent: (o.service_bp || 0) / 100, gst_percent: (o.gst_bp || 0) / 100, tip: rupees(o.tip), total: rupees(o.total) };
  const pay = { status: o.payment.status, method: o.payment.method, requested: o.payment.requested || null, claimed: !!o.payment.claimed, rejected: !!o.payment.rejected, paid_at: o.payment.paid_at || null };
  if (role === 'customer') return { ...base, ...money, pay_when: o.pay_when || 'later', payment: pay, customer: { name: o.customer.name }, address: o.address || null, cancel_reason: o.cancel_reason || null, edited: !!o.edited, add_declined: !!o.add_declined };
  return { ...base, ...money, pay_when: o.pay_when || 'later', payment: pay, customer: o.customer, address: o.address || null, cancel_reason: o.cancel_reason || null, kot: o.kot || null, history: o.history || [], edited: !!o.edited }; // manager / owner
}
const push = o => { realtime.publishOrder(o, view); return o; };

// Pay later: the bill opens when the food is served. Pay with the order: it can be paid from the moment it is placed.
const OPEN = ['placed', 'confirmed', 'ready', 'served'];
const payFrom = o => (o.pay_when === 'now' ? ['awaiting', ...OPEN] : ['served']);

const actorOf = u => ({ role: u.role, id: u.id, name: u.name || u.mobile || u.email || u.role });

// ---- one atomic status change ----
async function move(rid, id, from, set, actor, action, { version, filter = {} } = {}) {
  const q = { _id: Number(id), restaurant_id: rid, status: { $in: from }, ...filter };
  if (version !== undefined && version !== null) q.version = Number(version);
  const now = new Date();
  const doc = await cols.orders.findOneAndUpdate(
    q,
    { $set: { ...set, updated_at: now }, $inc: { version: 1 }, $push: { history: { at: now, by: actor, action } } },
    { returnDocument: 'after' },
  );
  if (doc) return push(doc);
  const cur = await cols.orders.findOne({ _id: Number(id), restaurant_id: rid });
  if (!cur) throw new HttpError(404, 'Order not found');
  const stale = version !== undefined && version !== null && from.includes(cur.status) && cur.version !== Number(version);
  const e = new HttpError(409, stale ? 'This order was just changed by someone else. Review it and try again.' : `This order is already "${STATUS[cur.status]}".`);
  e.order = cur;
  throw e;
}

// ---- customer ----
async function nextSeq(rid) {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: TZ }).replace(/-/g, '');
  const r = await cols.counters.findOneAndUpdate({ _id: `ord:${rid}:${day}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' });
  return { seq: r.seq, day };
}

function cleanLines(input, lookup, { allowEmpty = false } = {}) {
  if (!Array.isArray(input)) throw new HttpError(400, 'items must be a list');
  const merged = new Map();
  for (const raw of input) {
    const id = Number(raw?.item_id ?? raw?.id), qty = Math.floor(Number(raw?.qty)), wt = svc.text(raw?.wt, 20);
    if (!Number.isInteger(id)) throw new HttpError(400, 'Each item needs an id');
    if (!Number.isFinite(qty) || qty < 0 || qty > MAX_QTY) throw new HttpError(400, `Quantity must be between 1 and ${MAX_QTY}`);
    const key = `${id}|${wt}`, prev = merged.get(key);
    merged.set(key, { id, wt, qty: Math.min(MAX_QTY, (prev?.qty || 0) + qty), note: svc.text(raw?.note ?? prev?.note, 140) });
  }
  const lines = [];
  for (const { id, wt, qty, note } of merged.values()) {
    if (qty === 0) continue;
    const it = lookup(id, wt);
    if (!it) throw new HttpError(409, 'One of the items is no longer available. Please review your order.');
    lines.push({ item_id: id, name: it.name, price_paise: it.price_paise, qty, note, ...(it.wt && { wt: it.wt }), ...(it.brand && { brand: it.brand }), ...(it.rack && { rack: it.rack }) });
  }
  if (!lines.length && !allowEmpty) throw new HttpError(400, 'Add at least one item');
  if (lines.length > MAX_LINES) throw new HttpError(400, `An order can have at most ${MAX_LINES} different items`);
  return lines;
}

// a dish with a daily limit cannot be ordered beyond what is left today
async function checkStock(rid, lines) {
  const ids = [...new Set(lines.map(l => l.item_id))];
  const docs = (await cols.items.find({ _id: { $in: ids }, restaurant_id: rid }).toArray()).filter(d => svc.limitOf(d) != null);
  if (!docs.length) return;
  const sold = await svc.soldToday(rid, docs.map(d => d._id));
  for (const d of docs) {
    const want = lines.filter(l => l.item_id === d._id).reduce((n, l) => n + l.qty, 0), left = svc.limitOf(d) - (sold.get(d._id) || 0);
    if (want > left) throw new HttpError(409, left <= 0 ? `${d.name} is sold out for today. Please remove it.` : `Only ${left} ${d.name} left today. Please reduce the quantity.`);
  }
}
// A parcel is paid with the order. Once the money is in, it goes straight to the kitchen (the table supplier is not involved).
async function toKitchenIfParcel(o) {
  if (!o || !o.parcel || o.status !== 'placed' || o.payment?.status !== 'paid') return o;
  const now = new Date();
  try {
    const k = await move(o.restaurant_id, o._id, ['placed'], { status: 'confirmed', confirmed_at: now, kot: { no: o.number, sent_at: now, sent_by: 'Parcel paid', rev: 0, changes: [] } }, { role: 'system', name: 'Parcel paid' }, 'confirmed');
    realtime.publishStaff(k.restaurant_id, 'attention', { kind: 'new-order', id: k._id, number: k.number, table: '', parcel: true }, ['manager']); // the Parcel menu: a paid parcel has arrived
    return k;
  } catch { return o; }
}
const staffFor = o => (brand.GROCERY || o.parcel ? ['manager'] : ['manager', 'waiter']); // parcels never go to the table supplier

async function placeOrder(slug, body) {
  const m = await svc.getMenu(slug);
  if (!m) throw new HttpError(404, 'Menu not available');
  const r = m.restaurant;
  if (!r.ordering_enabled || !(await features.on(r._id, 'ordering'))) throw new HttpError(403, 'Ordering is not switched on for this restaurant');
  const grocery = brand.GROCERY; // a grocery order: no tables; the customer gives name, mobile, email and (for delivery) the address, and pays now or on delivery
  const parcel = !grocery && !!r.parcel_enabled && body.parcel === true; // parcel: no table, and it must be paid with the order
  const counter = grocery || r.order_type === 'counter' || parcel; // shops and tea stalls: no table, the guest collects at the counter
  const name = svc.text(body.name, 60), mobile = svc.normMobile(body.mobile), table = counter ? '' : svc.text(body.table, 20);
  if (!name) throw new HttpError(400, 'Please enter your name');
  if (!mobile) throw new HttpError(400, 'Please enter a valid mobile number');
  if (!table && !counter) throw new HttpError(400, 'Please enter your table number');
  let email = '', fulfil = null, address = null, choice = null;
  if (grocery) {
    email = svc.text(body.email, 120).toLowerCase();
    if (!email || !svc.isEmail(email)) throw new HttpError(400, 'Please enter a valid email address');
    fulfil = body.fulfil === 'delivery' ? 'delivery' : body.fulfil === 'pickup' ? 'pickup' : null;
    if (!fulfil) throw new HttpError(400, 'Please choose delivery or pickup');
    if (fulfil === 'delivery') {
      const line = svc.text(body.address, 200), pin = String(body.pin || '').trim(), landmark = svc.text(body.landmark, 80);
      if (line.length < 5) throw new HttpError(400, 'Please enter your full delivery address');
      if (!/^\d{6}$/.test(pin)) throw new HttpError(400, 'Please enter your 6-digit PIN code');
      if (!(r.delivery_pins || []).includes(pin)) throw new HttpError(400, (r.delivery_pins || []).length ? 'Sorry, we do not deliver to this PIN code yet. You can choose pickup instead.' : 'Home delivery is not available at this store yet. Please choose pickup.');
      if (!landmark) throw new HttpError(400, 'Please enter a landmark near your address');
      address = { line, pin, landmark };
    }
    choice = ['online', 'upi', 'cod'].includes(body.pay) ? body.pay : null;
    if (!choice) throw new HttpError(400, 'Please choose how you will pay');
    if (choice === 'online' && !(r.rzp_key_id && r.rzp_secret_enc && await features.on(r._id, 'online_payments'))) throw new HttpError(400, 'Online payment is not available at this store');
    if (choice === 'upi' && !((r.upi_id || r.upi_qr) && await features.on(r._id, 'upi_pay'))) throw new HttpError(400, 'UPI payment is not available at this store');
  }
  const idem = svc.text(body.idem_key, 64) || crypto.randomUUID();

  // a repeat of the same submit may arrive while the first is still being numbered: wait for the number so both answers agree
  const settled = async () => { let o; for (let i = 0; i < 40; i++) { o = await cols.orders.findOne({ restaurant_id: r._id, idem_key: idem }); if (!o || o.number) break; await new Promise(ok => setTimeout(ok, 25)); } return o; };
  const again = await settled();
  if (again) return { order: again, token: tokenFor(again._id, idem), duplicate: true };

  const index = catalog(m.sections.flatMap(s => s.items));
  const items = cleanLines(body.items, (id, wt) => index.get(id, wt));
  await checkStock(r._id, items);
  const ch = (await features.on(r._id, 'bills_tax')) && !r.tax_inclusive ? chargesOf(r) : chargesOf(null), t = totalOf(items, 0, ch);
  const now = new Date(), id = await nextId('orders');
  const doc = {
    _id: id, restaurant_id: r._id, day: '', seq: 0, number: '', table,
    order_type: counter ? 'counter' : 'table', pay_when: grocery ? (choice === 'cod' ? 'later' : 'now') : parcel || r.pay_mode === 'now' ? 'now' : 'later', ...(parcel && { parcel: true }), customer: { name, mobile, ...(email && { email }) }, ...(grocery && { fulfil, address, pay_choice: choice }), note: svc.text(body.note, 200), items, subtotal: t.subtotal, service: t.service, gst: t.gst, service_bp: ch.service_bp, gst_bp: ch.gst_bp, tip: 0, total: t.total,
    status: grocery && choice !== 'cod' ? 'awaiting' : 'placed', version: 1, kot: null, edited: false, // paying now: the store sees the order once it is paid
    payment: { status: 'unpaid', method: null, requested: choice === 'cod' ? 'cod' : null, razorpay_order_id: null, razorpay_payment_id: null, paid_at: null },
    idem_key: idem, created_at: now, updated_at: now, history: [{ at: now, by: { role: 'customer', name }, action: 'placed' }],
  };
  try { await cols.orders.insertOne(doc); }
  catch (e) {
    if (!isDuplicate(e)) throw e;
    const won = await settled(); // the same tap arrived twice at once
    return { order: won, token: tokenFor(won._id, idem), duplicate: true };
  }
  // The visible order number is taken only now that this order is safely saved, so a double submit that lost the race can never burn a number (no gaps like #001, #003).
  const { seq, day } = await nextSeq(r._id);
  const numbered = await cols.orders.findOneAndUpdate({ _id: id }, { $set: { seq, day, number: '#' + String(seq).padStart(3, '0') } }, { returnDocument: 'after' });
  push(numbered);
  if (numbered.status === 'placed' && !numbered.parcel) realtime.publishStaff(r._id, 'attention', { kind: 'new-order', id, number: numbered.number, table, parcel: !!numbered.parcel }, staffFor(numbered));
  return { order: numbered, token: tokenFor(id, idem) };
}

async function ofCustomer(id, token) {
  const o = await cols.orders.findOne({ _id: Number(id) });
  if (!o || !sameStr(token, tokenFor(o._id, o.idem_key))) throw new HttpError(404, 'Order not found'); // same answer for "wrong id" and "wrong token"
  return o;
}
const customerView = o => view('customer', o);

const cancelByCustomer = async (id, token) => {
  const o = await ofCustomer(id, token);
  if (o.payment.status === 'paid') throw new HttpError(409, 'This order is already paid. Please ask the restaurant to cancel it.');
  return move(o.restaurant_id, o._id, ['awaiting', 'placed'], { status: 'cancelled', cancel_reason: 'Cancelled by the customer', ...(o.status === 'awaiting' && { store_hidden: true }) }, { role: 'customer', name: o.customer.name }, 'cancelled');
};

// Tip and "I will pay at the counter" can only change while the bill is open (served, not paid).
async function setTip(id, token, tipRupees) {
  const o = await ofCustomer(id, token);
  const tip = Number(tipRupees);
  if (!Number.isFinite(tip) || tip < 0 || tip > MAX_TIP_RUPEES) throw new HttpError(400, `Tip must be between 0 and ${MAX_TIP_RUPEES}`);
  const p = paise(tip);
  return move(o.restaurant_id, o._id, ['served'], { tip: p, total: o.subtotal + feesOf(o) + p, 'payment.razorpay_order_id': null }, { role: 'customer', name: o.customer.name }, 'tip', { filter: { 'payment.status': 'unpaid' } });
}
// The guest tapped "Pay with a UPI app" (or showed the QR code): tell the team, who confirm the money and mark the order paid.
async function requestUpiPayment(id, token) {
  const o = await ofCustomer(id, token);
  if (!(await features.on(o.restaurant_id, 'upi_pay'))) throw new HttpError(403, 'UPI payment is not available for this restaurant');
  const r0 = await cols.restaurants.findOne({ _id: o.restaurant_id }, { projection: { upi_id: 1, upi_qr: 1 } });
  if (!r0?.upi_id && !r0?.upi_qr) throw new HttpError(409, 'UPI payment is not set up at this restaurant. Please pay at the counter.');
  const r = await move(o.restaurant_id, o._id, payFrom(o), { 'payment.requested': 'upi', 'payment.claimed': false, 'payment.rejected': false }, { role: 'customer', name: o.customer.name }, 'pay-upi', { filter: { 'payment.status': 'unpaid' } });
  if (o.status !== 'awaiting') realtime.publishStaff(r.restaurant_id, 'attention', { kind: 'pay-upi', id: r._id, number: r.number, table: r.table, parcel: !!r.parcel }, staffFor(r));
  return r;
}
const isDemo = async rid => !!(await cols.restaurants.findOne({ _id: rid }, { projection: { demo: 1 } }))?.demo;
// The guest says "I have paid" after the UPI app: the payment waits in the restaurant's order desk until the team approves it (the money is checked in the bank / UPI app).
async function claimUpiPayment(id, token) {
  const o = await ofCustomer(id, token);
  if (o.payment.status !== 'unpaid' || o.payment.requested !== 'upi') throw new HttpError(409, 'Open the UPI payment first');
  const r = await move(o.restaurant_id, o._id, payFrom(o), { 'payment.claimed': true, 'payment.rejected': false, ...(o.status === 'awaiting' && { status: 'placed' }) }, { role: 'customer', name: o.customer.name }, 'pay-upi-claim', { filter: { 'payment.status': 'unpaid' } });
  if (await isDemo(r.restaurant_id)) return markPaidAtCounter({ restaurant_id: r.restaurant_id, role: 'system', name: 'Demo' }, r._id, { method: 'upi' }); // the demo restaurant: payment is taken as done, no approval
  realtime.publishStaff(r.restaurant_id, 'attention', { kind: r.status === 'placed' && o.status === 'awaiting' ? 'new-order' : 'pay-upi-claim', id: r._id, number: r.number, table: r.table, total: rupees(r.total), parcel: !!r.parcel }, staffFor(r));
  return r;
}
// The team did not receive the money: the guest is told and can pay again or pay at the counter.
const rejectUpiPayment = (u, id) => move(u.restaurant_id, id, OPEN, { 'payment.requested': null, 'payment.claimed': false, 'payment.rejected': true }, actorOf(u), 'pay-upi-rejected', { filter: { 'payment.status': 'unpaid' } });
async function requestCounterPayment(id, token) {
  const o = await ofCustomer(id, token);
  if (!(await cols.restaurants.findOne({ _id: o.restaurant_id }, { projection: { counter_pay: 1, demo: 1 } }).then(x => x && (x.counter_pay || x.demo)))) throw new HttpError(403, 'This restaurant does not take payment at the counter. Please pay another way.');
  const r = await move(o.restaurant_id, o._id, payFrom(o), { 'payment.requested': 'counter' }, { role: 'customer', name: o.customer.name }, 'pay-at-counter', { filter: { 'payment.status': 'unpaid' } });
  if (await isDemo(r.restaurant_id)) return markPaidAtCounter({ restaurant_id: r.restaurant_id, role: 'system', name: 'Demo' }, r._id, { method: 'cash' }); // the demo restaurant: payment is taken as done, no approval
  realtime.publishStaff(r.restaurant_id, 'attention', { kind: 'pay-counter', id: r._id, number: r.number, table: r.table, parcel: !!r.parcel }, r.parcel ? ['manager'] : ['manager', 'waiter']);
  return r;
}

// ---- online payment (Razorpay, the restaurant's own keys) ----
async function keysOf(rid) {
  const r = await cols.restaurants.findOne({ _id: rid });
  const secret = decrypt(r?.rzp_secret_enc);
  if (!r?.rzp_key_id || !secret) throw new HttpError(409, 'Online payment is not set up at this restaurant. Please pay at the counter.');
  return { keyId: r.rzp_key_id, secret, webhookSecret: decrypt(r.rzp_webhook_enc), name: r.name };
}
async function startOnlinePayment(id, token) {
  const o = await ofCustomer(id, token);
  if (o.payment.status !== 'unpaid' || o.status === 'paid') throw new HttpError(409, 'This bill is already paid.');
  if (!payFrom(o).includes(o.status)) throw new HttpError(409, o.status === 'cancelled' ? 'This order was cancelled.' : 'The bill can be paid once the food is served.');
  if (o.total <= 0) throw new HttpError(400, 'Nothing to pay');
  if (!(await features.on(o.restaurant_id, 'online_payments'))) throw new HttpError(403, 'Online payment is not available for this restaurant');
  const k = await keysOf(o.restaurant_id);
  const rz = await payments.createOrder({ keyId: k.keyId, secret: k.secret, amount: o.total, receipt: `ord-${o._id}-v${o.version}` });
  const saved = await cols.orders.findOneAndUpdate(
    { _id: o._id, status: o.status, 'payment.status': 'unpaid', total: o.total },
    { $set: { 'payment.razorpay_order_id': rz.id, updated_at: new Date() } }, { returnDocument: 'after' });
  if (!saved) throw new HttpError(409, 'The bill changed while starting the payment. Please try again.');
  return { key_id: k.keyId, razorpay_order_id: rz.id, amount: o.total, currency: 'INR', name: k.name, description: `Order ${o.number}`, prefill: { name: o.customer.name, contact: o.customer.mobile } };
}
async function markPaidOnline(o, paymentId, actor) {
  for (let tries = 0; ; tries++) { // the order may move on (e.g. get served) while the payment goes through: look again once
    const set = { paid_at: new Date(), 'payment.status': 'paid', 'payment.method': 'online', 'payment.razorpay_payment_id': paymentId, 'payment.paid_at': new Date() };
    if (o.status === 'served') set.status = 'paid'; // paid before serving: the kitchen flow carries on and it becomes "paid" when served
    if (o.status === 'awaiting') set.status = 'placed'; // grocery: paid, so the store sees the order now
    try { return await toKitchenIfParcel(await move(o.restaurant_id, o._id, [o.status], set, actor, 'paid-online', { filter: { 'payment.razorpay_order_id': o.payment.razorpay_order_id } })); }
    catch (e) { if (e.status !== 409 || tries) throw e; o = await cols.orders.findOne({ _id: o._id }); if (!o || o.payment.status === 'paid') return o; }
  }
}
async function confirmOnlinePayment(id, token, { razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
  const o = await ofCustomer(id, token);
  if (o.payment.status === 'paid' && o.payment.razorpay_payment_id === razorpay_payment_id) return o; // already recorded (e.g. by the webhook)
  const k = await keysOf(o.restaurant_id);
  if (!razorpay_order_id || razorpay_order_id !== o.payment.razorpay_order_id || !payments.verifyPayment(k.secret, razorpay_order_id, razorpay_payment_id, razorpay_signature))
    throw new HttpError(400, 'The payment could not be verified. If money was taken, show this screen to the staff.');
  return markPaidOnline(o, razorpay_payment_id, { role: 'customer', name: o.customer.name });
}
// Razorpay tells us about the payment even if the customer closed the page right after paying.
async function razorpayWebhook(rid, rawBody, signature) {
  const k = await keysOf(rid);
  if (!k.webhookSecret || !payments.verifyWebhook(k.webhookSecret, rawBody, signature)) throw new HttpError(400, 'Bad signature');
  const ev = JSON.parse(rawBody.toString('utf8'));
  const pay = ev?.payload?.payment?.entity;
  if (!['payment.captured', 'order.paid'].includes(ev?.event) || !pay?.order_id) return { ignored: true };
  const o = await cols.orders.findOne({ restaurant_id: rid, 'payment.razorpay_order_id': pay.order_id });
  if (!o) return { ignored: true };
  if (o.payment.status === 'paid') return { ok: true };
  if (pay.amount !== o.total) return { ignored: 'amount differs' }; // never accept a payment for a different amount
  try { await markPaidOnline(o, pay.id, { role: 'razorpay', name: 'Razorpay' }); } catch (e) { if (e.status !== 409) throw e; }
  return { ok: true };
}

// ---- staff ----
const MANAGE = ['owner', 'manager'];
const canSee = { kitchen: ['confirmed', 'ready'], waiter: brand.GROCERY ? ['ready'] : ['placed', 'ready'] };
async function listFor(rid, role) {
  const filter = { restaurant_id: rid, store_hidden: { $ne: true } }; // an order the customer dropped before paying never shows
  if (role === 'waiter' && brand.GROCERY) { filter.status = 'ready'; filter.fulfil = 'delivery'; } // deliveries that are packed
  else if (role === 'waiter') { filter.parcel = { $ne: true }; filter.$or = [{ status: { $in: canSee.waiter } }, { pending: { $ne: null }, status: { $in: ['confirmed', 'served'] } }, { 'payment.requested': { $in: ['counter', 'upi'] }, 'payment.status': 'unpaid', status: { $in: OPEN } }]; }
  else if (canSee[role]) filter.status = { $in: canSee[role] };
  else filter.$or = [{ status: { $in: ['placed', 'confirmed', 'ready', 'served'] } }, { status: { $in: ['paid', 'cancelled'] }, updated_at: { $gte: new Date(Date.now() - 12 * 3600 * 1000) } }];
  const docs = await cols.orders.find(filter).sort({ created_at: 1 }).limit(300).toArray();
  return docs.map(d => view(role, d)).filter(Boolean);
}

// The store manager approves the order and sends it to packing. In the grocery store the manager also says how it is paid: "paid"
// (money received: online, or UPI checked) or "pay on delivery" (collected when the order is handed over).
async function confirm(u, id, version, { paid } = {}) {
  const now = new Date(), o = await cols.orders.findOne({ _id: Number(id), restaurant_id: u.restaurant_id });
  if (!o) throw new HttpError(404, 'Order not found');
  const set = { status: 'confirmed', confirmed_at: now, kot: { no: o.number, sent_at: now, sent_by: actorOf(u).name, rev: 0, changes: [] } };
  if (brand.GROCERY && o.payment.status === 'unpaid' && paid !== undefined) {
    if (paid === true || paid === 'true') Object.assign(set, { paid_at: now, 'payment.status': 'paid', 'payment.method': o.payment.requested === 'upi' ? 'upi' : 'cash', 'payment.paid_at': now });
    else Object.assign(set, { 'payment.requested': 'cod', 'payment.claimed': false }); // not received: it will be collected on delivery
  }
  return move(u.restaurant_id, id, ['placed'], set, actorOf(u), 'confirmed', { version });
}
// Complete: the order has been handed over (picked up by the customer, or delivered). If it is still unpaid the money collected is recorded with it.
async function complete(u, id, { method } = {}) {
  const now = new Date(), o = await cols.orders.findOne({ _id: Number(id), restaurant_id: u.restaurant_id });
  if (!o) throw new HttpError(404, 'Order not found');
  if (u.role === 'waiter' && o.fulfil !== 'delivery') throw new HttpError(403, 'The delivery partner completes deliveries only');
  if (!['ready', 'served'].includes(o.status)) throw new HttpError(409, `This order is "${STATUS[o.status]}". It can be completed once it is packed.`);
  const set = { status: 'paid', served_at: o.served_at || now };
  if (o.payment.status !== 'paid') {
    if (!['cash', 'upi', 'pos'].includes(method)) throw new HttpError(400, 'Choose how the payment was collected: cash, UPI or card');
    Object.assign(set, { paid_at: now, 'payment.status': 'paid', 'payment.method': method, 'payment.paid_at': now });
  }
  return move(u.restaurant_id, id, ['ready', 'served'], set, actorOf(u), 'completed');
}
const reject = (u, id, reason) => move(u.restaurant_id, id, ['placed', 'confirmed'], { status: 'cancelled', cancel_reason: svc.text(reason, 140) || 'Cancelled by the restaurant' }, actorOf(u), 'cancelled');
// The kitchen ticks a dish when it is cooked. When the last one is ticked the whole order is ready and the team is told.
async function itemDone(u, id, index, done) {
  const i = Number(index);
  const o = await cols.orders.findOne({ _id: Number(id), restaurant_id: u.restaurant_id });
  if (!o) throw new HttpError(404, 'Order not found');
  if (!Number.isInteger(i) || i < 0 || i >= o.items.length) throw new HttpError(400, 'That dish is not in this order');
  let cur = await move(u.restaurant_id, id, ['confirmed'], { [`items.${i}.done`]: done !== false }, actorOf(u), 'item-' + (done !== false ? 'done' : 'undone'));
  if (cur.items.every(x => x.done)) cur = await foodReady(u, id);
  return cur;
}
const foodReady = (u, id) => move(u.restaurant_id, id, ['confirmed'], { status: 'ready', ready_at: new Date() }, actorOf(u), 'ready');
async function delivered(u, id) {
  const o = await cols.orders.findOne({ _id: Number(id), restaurant_id: u.restaurant_id });
  const prepaid = o?.payment?.status === 'paid'; // paid when ordering: serving closes it
  return move(u.restaurant_id, id, ['ready'], { status: prepaid ? 'paid' : 'served', served_at: new Date() }, actorOf(u), 'served', { filter: { 'payment.status': prepaid ? 'paid' : 'unpaid' } });
}

// The manager can add, remove or change quantities until the food is ready. `items` is the full list wanted.
async function editItems(u, id, version, input) {
  const rid = u.restaurant_id;
  const cur = await cols.orders.findOne({ _id: Number(id), restaurant_id: rid });
  if (!cur) throw new HttpError(404, 'Order not found');
  if (!['placed', 'confirmed'].includes(cur.status)) throw new HttpError(409, `This order is already "${STATUS[cur.status]}" and can no longer be changed.`);
  const menu = await cols.items.find({ restaurant_id: rid, available: true }).toArray();
  const live = catalog(menu);
  const had = new Map(cur.items.map(i => [lk(i.item_id, i.wt), i]));
  // items already on the order keep the name and price they were ordered at; new ones use today's menu
  const items = cleanLines(input, (itemId, wt) => had.get(lk(itemId, wt)) || live.get(itemId, wt));
  const diff = [];
  const nowMap = new Map(items.map(i => [lk(i.item_id, i.wt), i]));
  for (const i of items) { const b = had.get(lk(i.item_id, i.wt)); if (!b) diff.push({ type: 'added', name: i.name, to: i.qty }); else if (b.qty !== i.qty) diff.push({ type: 'qty', name: i.name, from: b.qty, to: i.qty }); }
  for (const b of cur.items) if (!nowMap.has(lk(b.item_id, b.wt))) diff.push({ type: 'removed', name: b.name, from: b.qty });
  if (!diff.length && JSON.stringify(items.map(i => i.note)) === JSON.stringify(cur.items.map(i => i.note))) return cur;
  const t = totalOf(items, cur.tip, { service_bp: cur.service_bp, gst_bp: cur.gst_bp });
  const set = { items, subtotal: t.subtotal, service: t.service, gst: t.gst, total: t.total, edited: true };
  if (cur.status === 'confirmed') set.kot = { ...cur.kot, rev: (cur.kot.rev || 0) + 1, changes: diff, updated_at: new Date() };
  return move(rid, id, ['placed', 'confirmed'], set, actorOf(u), 'edited', { version });
}

// The guest orders more after submitting: the extra dishes join the same bill. If the kitchen already has the order it is sent again
// with the new dishes marked as changes, and food that was already ready or served goes back to the kitchen for the extra dishes.
async function addItemsByCustomer(id, token, input) {
  const cur = await ofCustomer(id, token);
  if (cur.payment.status !== 'unpaid' || !['placed', 'confirmed', 'ready', 'served'].includes(cur.status)) throw new HttpError(409, 'This bill can no longer take more dishes. Please place a new order.');
  const menu = await cols.items.find({ restaurant_id: cur.restaurant_id, available: true }).toArray();
  const live = catalog(menu);
  const had = new Map(cur.items.map(i => [lk(i.item_id, i.wt), i]));
  const more = cleanLines(input, (itemId, wt) => live.get(itemId, wt));
  if (!more.length) throw new HttpError(400, 'Choose at least one dish to add');
  await checkStock(cur.restaurant_id, more);
  const items = cleanLines([...cur.items.map(i => ({ item_id: i.item_id, wt: i.wt, qty: i.qty, note: i.note })), ...more.map(i => ({ item_id: i.item_id, wt: i.wt, qty: i.qty }))], (itemId, wt) => had.get(lk(itemId, wt)) || live.get(itemId, wt));
  const diff = more.map(m => (had.has(lk(m.item_id, m.wt)) ? { type: 'qty', name: m.name, from: had.get(lk(m.item_id, m.wt)).qty, to: items.find(i => lk(i.item_id, i.wt) === lk(m.item_id, m.wt)).qty } : { type: 'added', name: m.name, to: m.qty }));
  const t = totalOf(items, cur.tip, { service_bp: cur.service_bp, gst_bp: cur.gst_bp });
  if (cur.status === 'placed') { // nobody has started: the dishes simply join the order the table supplier is about to confirm
    const set = { items, subtotal: t.subtotal, service: t.service, gst: t.gst, total: t.total, edited: true };
    return move(cur.restaurant_id, cur._id, ['placed'], set, { role: 'customer', name: cur.customer.name }, 'added-more');
  }
  // the kitchen already has it: the extra dishes wait for the table supplier, who sends them to the kitchen (never straight from the guest)
  const waiting = cleanLines([...(cur.pending?.lines || []).map(i => ({ item_id: i.item_id, wt: i.wt, qty: i.qty })), ...more.map(i => ({ item_id: i.item_id, wt: i.wt, qty: i.qty }))], (itemId, wt) => live.get(itemId, wt));
  const doc = await move(cur.restaurant_id, cur._id, ['confirmed', 'ready', 'served'], { pending: { lines: waiting, diff: waiting.map(m => (had.has(lk(m.item_id, m.wt)) ? { type: 'qty', name: m.name, from: had.get(lk(m.item_id, m.wt)).qty, to: had.get(lk(m.item_id, m.wt)).qty + m.qty } : { type: 'added', name: m.name, to: m.qty })), at: new Date() }, add_declined: false }, { role: 'customer', name: cur.customer.name }, 'add-requested', { filter: { 'payment.status': 'unpaid' } });
  realtime.publishStaff(cur.restaurant_id, 'attention', { kind: 'add-request', id: cur._id, number: cur.number, table: cur.table }, brand.GROCERY ? ['manager'] : ['manager', 'waiter']);
  return doc;
}

// The table supplier (or manager) sends the guest's extra dishes to the kitchen, or turns them down.
async function approveAdd(u, id) {
  const rid = u.restaurant_id, cur = await cols.orders.findOne({ _id: Number(id), restaurant_id: rid });
  if (!cur) throw new HttpError(404, 'Order not found');
  if (!cur.pending) throw new HttpError(409, 'There is nothing waiting to be added to this order');
  if (cur.payment.status !== 'unpaid') throw new HttpError(409, 'This bill is already paid. The guest can place a new order.');
  const menu = await cols.items.find({ restaurant_id: rid, available: true }).toArray();
  const live = catalog(menu), had = new Map(cur.items.map(i => [lk(i.item_id, i.wt), i]));
  const items = cleanLines([...cur.items.map(i => ({ item_id: i.item_id, wt: i.wt, qty: i.qty, note: i.note })), ...cur.pending.lines.map(i => ({ item_id: i.item_id, wt: i.wt, qty: i.qty }))], (itemId, wt) => had.get(lk(itemId, wt)) || live.get(itemId, wt));
  const t = totalOf(items, cur.tip, { service_bp: cur.service_bp, gst_bp: cur.gst_bp });
  const set = { items, subtotal: t.subtotal, service: t.service, gst: t.gst, total: t.total, edited: true, 'payment.requested': cur.payment.requested === 'cod' ? 'cod' : null, pending: null, status: 'confirmed', kot: { ...cur.kot, rev: (cur.kot?.rev || 0) + 1, changes: cur.pending.diff, updated_at: new Date() } };
  return move(rid, cur._id, ['confirmed', 'ready', 'served'], set, actorOf(u), 'add-approved', { filter: { 'payment.status': 'unpaid', pending: { $ne: null } } });
}
const declineAdd = (u, id) => move(u.restaurant_id, id, ['confirmed', 'ready', 'served'], { pending: null, add_declined: true }, actorOf(u), 'add-declined', { filter: { pending: { $ne: null } } });

// Amount to charge on the machine for an open order, with the tip the staff typed (paise).
async function posQuote(u, id, tip) {
  const o = await cols.orders.findOne({ _id: Number(id), restaurant_id: u.restaurant_id });
  if (!o) throw new HttpError(404, 'Order not found');
  if (o.payment?.status !== 'unpaid' || !payFrom(o).includes(o.status)) throw new HttpError(409, 'This order cannot be paid right now');
  let p = 0;
  if (tip !== undefined && tip !== null && tip !== '') { p = paise(Number(tip)); if (!Number.isFinite(p) || p < 0 || p > paise(MAX_TIP_RUPEES)) throw new HttpError(400, `Tip must be between 0 and ${MAX_TIP_RUPEES}`); }
  else p = o.tip || 0;
  return { order: o, tip: p, total: o.subtotal + feesOf(o) + p };
}

async function markPaidAtCounter(u, id, { method, tip } = {}, extra = {}) {
  if (!['cash', 'pos', 'upi'].includes(method)) throw new HttpError(400, 'Choose cash, POS or UPI');
  const o = await cols.orders.findOne({ _id: Number(id), restaurant_id: u.restaurant_id });
  if (!o) throw new HttpError(404, 'Order not found');
  const set = { paid_at: new Date(), 'payment.status': 'paid', 'payment.method': method, 'payment.paid_at': new Date() };
  if (extra.pos) set['payment.pos'] = extra.pos;
  if (o.status === 'served') set.status = 'paid';
  if (tip !== undefined && tip !== null && tip !== '') {
    const p = paise(Number(tip));
    if (!Number.isFinite(p) || p < 0 || p > paise(MAX_TIP_RUPEES)) throw new HttpError(400, `Tip must be between 0 and ${MAX_TIP_RUPEES}`);
    set.tip = p; set.total = o.subtotal + feesOf(o) + p;
  }
  return toKitchenIfParcel(await move(u.restaurant_id, id, payFrom(o), set, actorOf(u), 'paid-' + method, { filter: { 'payment.status': 'unpaid' } }));
}

// "Where is my order?": a guest who closed the page looks their orders up by mobile number.
// It returns status only (no name or number, no token), so it cannot be used to cancel or pay for someone else's order.
// A returning guest: the name last used with this number at this restaurant, so the order form can fill it in (they can still change it).
async function nameByMobile(slug, mobile) {
  const m = await svc.getMenu(slug);
  if (!m) throw new HttpError(404, 'Menu not available');
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length < 10) return { name: '' };
  const o = await cols.orders.find({ restaurant_id: m.restaurant._id, 'customer.mobile': { $regex: `${digits.slice(-10)}$` } }, { projection: { 'customer.name': 1 } }).sort({ created_at: -1 }).limit(1).toArray();
  return { name: o[0]?.customer?.name || '' };
}
async function lookupByMobile(slug, mobile) {
  const m = await svc.getMenu(slug);
  if (!m) throw new HttpError(404, 'Menu not available');
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length < 10) throw new HttpError(400, 'Please enter your 10-digit mobile number');
  const last10 = digits.slice(-10);
  const docs = await cols.orders.find({ restaurant_id: m.restaurant._id, 'customer.mobile': { $regex: `${last10}$` }, created_at: { $gte: new Date(Date.now() - 24 * 3600 * 1000) } }).sort({ created_at: -1 }).limit(20).toArray();
  const pics = new Map((await cols.items.find({ _id: { $in: [...new Set(docs.flatMap(o => o.items.map(i => i.item_id)))] } }, { projection: { image: 1 } }).toArray()).map(d => [d._id, svc.itemOut({ id: d._id, image: d.image }).image]));
  return docs.map(o => ({
    id: o._id, number: o.number, status: o.status, status_label: STATUS[o.status], table: o.table || '', created_at: o.created_at, updated_at: o.updated_at,
    total: rupees(o.total), subtotal: rupees(o.subtotal), service: rupees(o.service || 0), gst: rupees(o.gst || 0), tip: rupees(o.tip || 0), service_percent: (o.service_bp || 0) / 100, gst_percent: (o.gst_bp || 0) / 100, paid: o.payment.status === 'paid', pay_when: o.pay_when || 'later', parcel: !!o.parcel, fulfil: o.fulfil || null,
    payment: { status: o.payment.status, method: o.payment.method || null, requested: o.payment.requested || null, claimed: !!o.payment.claimed }, items: o.items.map(i => ({ name: i.name, qty: i.qty, image: pics.get(i.item_id) || null })),
  }));
}

// ---- billing: bills made at the counter for walk-in customers, and the bill history ----
// What a counter bill would come to: the dishes priced from the live menu, with service charge and GST. Used before taking payment.
async function quoteBill(u, body = {}) {
  const rid = u.restaurant_id;
  const menu = await cols.items.find({ restaurant_id: rid, available: true }).toArray();
  const live = catalog(menu);
  const items = cleanLines(body.items, (id, wt) => live.get(id, wt));
  const rest = await cols.restaurants.findOne({ _id: rid }), ch = (await features.on(rid, 'bills_tax')) && !rest.tax_inclusive ? chargesOf(rest) : chargesOf(null);
  return { items, ch, t: totalOf(items, 0, ch) };
}
// `extra.pos` (Pine Labs machine details) is set by the server after the terminal approved the payment, never taken from the browser.
async function createBill(u, body = {}, extra = {}) {
  const rid = u.restaurant_id, method = body.method;
  if (!['cash', 'pos'].includes(method)) throw new HttpError(400, 'Choose cash or POS');
  const { items, ch, t } = await quoteBill(u, body);
  const idem = svc.text(body.idem_key, 64) || crypto.randomUUID();
  const again = await cols.orders.findOne({ restaurant_id: rid, idem_key: idem });
  if (again) return again; // the same tap twice
  const name = svc.text(body.name, 60) || 'Walk-in', mobile = svc.normMobile(body.mobile) || '';
  const now = new Date(), id = await nextId('orders'), actor = actorOf(u);
  const doc = {
    _id: id, restaurant_id: rid, day: '', seq: 0, number: '', table: '', order_type: 'counter', pay_when: 'now', source: 'counter',
    customer: { name, mobile }, note: svc.text(body.note, 200), items, subtotal: t.subtotal, service: t.service, gst: t.gst, service_bp: ch.service_bp, gst_bp: ch.gst_bp, tip: 0, total: t.total,
    status: 'paid', paid_at: now, version: 1, kot: null, edited: false,
    payment: { status: 'paid', method, requested: null, razorpay_order_id: null, razorpay_payment_id: null, paid_at: now, ...(extra.pos && { pos: extra.pos }) },
    idem_key: idem, created_at: now, updated_at: now, history: [{ at: now, by: actor, action: 'counter-bill-' + method + (extra.pos ? '-machine' : '') }],
  };
  try { await cols.orders.insertOne(doc); } catch (e) { if (!isDuplicate(e)) throw e; return cols.orders.findOne({ restaurant_id: rid, idem_key: idem }); }
  const { seq, day } = await nextSeq(rid);
  return cols.orders.findOneAndUpdate({ _id: id }, { $set: { seq, day, number: '#' + String(seq).padStart(3, '0') } }, { returnDocument: 'after' });
}
const billOut = o => ({
  id: o._id, number: o.number, paid_at: o.paid_at || o.payment?.paid_at || o.updated_at, source: o.source === 'counter' ? 'counter' : 'order', parcel: !!o.parcel, table: o.table || '',
  customer: o.customer, method: o.payment?.method || null, pos: o.payment?.pos || null, subtotal: rupees(o.subtotal), service: rupees(o.service || 0), gst: rupees(o.gst || 0), service_percent: (o.service_bp || 0) / 100, gst_percent: (o.gst_bp || 0) / 100, tip: rupees(o.tip), total: rupees(o.total),
  items: o.items.map(i => ({ name: i.name, qty: i.qty, price: rupees(i.price_paise) })),
});
// `from` / `to` are dates (YYYY-MM-DD) in the restaurant's time zone, both included.
async function listBills(rid, from, to) {
  const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
  const f = ok(from) ? from : today, t = ok(to) ? to : f;
  const start = new Date(`${f}T00:00:00+05:30`), end = new Date(new Date(`${t}T00:00:00+05:30`).getTime() + 86400000);
  if (!(start < end) || end - start > 3700 * 86400000) throw new HttpError(400, 'Choose a valid date range of up to ten years');
  const docs = await cols.orders.find({ restaurant_id: rid, status: 'paid', paid_at: { $gte: start, $lt: end } }).sort({ paid_at: -1 }).limit(5000).toArray();
  const bills = docs.map(billOut), by_method = {};
  let total = 0, tips = 0;
  for (const b of bills) { total += b.total; tips += b.tip; by_method[b.method || 'online'] = (by_method[b.method || 'online'] || 0) + b.total; }
  const r2 = n => Math.round(n * 100) / 100;
  return { from: f, to: t, bills, summary: { count: bills.length, total: r2(total), tips: r2(tips), by_method: Object.fromEntries(Object.entries(by_method).map(([k, v]) => [k, r2(v)])) } };
}

// ---- held (draft) counter bills: a bill set aside while the next customer is served, picked up again later ----
const HOLD_MAX = 20;
const holdOut = h => ({ id: h._id, items: h.items, name: h.name, mobile: h.mobile, method: h.method, created_at: h.created_at });
async function listHolds(rid) { return (await cols.bill_holds.find({ restaurant_id: rid }).sort({ _id: -1 }).toArray()).map(holdOut); }
async function createHold(rid, body = {}) {
  const raw = Array.isArray(body.items) ? body.items : [];
  const lines = [...new Map(raw.map(l => [Number(l?.item_id), Math.floor(Number(l?.qty))])).entries()].filter(([id, q]) => Number.isInteger(id) && q >= 1 && q <= 50);
  if (!lines.length) throw new HttpError(400, 'Add at least one dish before putting a bill on hold');
  const mine = await cols.items.countDocuments({ restaurant_id: rid, _id: { $in: lines.map(([id]) => id) } });
  if (mine !== lines.length) throw new HttpError(400, 'One of the dishes is not on your menu');
  if (await cols.bill_holds.countDocuments({ restaurant_id: rid }) >= HOLD_MAX) throw new HttpError(409, `You already have ${HOLD_MAX} bills on hold. Finish or delete one first.`);
  const doc = { _id: await nextId('bill_holds'), restaurant_id: rid, items: lines.map(([item_id, qty]) => ({ item_id, qty })), name: svc.text(body.name, 60), mobile: svc.text(body.mobile, 16),
    method: ['cash', 'pos'].includes(body.method) ? body.method : 'cash', created_at: new Date().toISOString() };
  await cols.bill_holds.insertOne(doc);
  return holdOut(doc);
}
const deleteHold = (rid, id) => cols.bill_holds.deleteOne({ _id: Number(id), restaurant_id: rid });

module.exports = {
  quoteBill, posQuote,
  listHolds, createHold, deleteHold,
  createBill, billOut, listBills, lookupByMobile, nameByMobile,
  STATUS, MANAGE, view, tokenFor, placeOrder, ofCustomer, customerView, cancelByCustomer, setTip, requestCounterPayment, requestUpiPayment, claimUpiPayment, rejectUpiPayment,
  startOnlinePayment, confirmOnlinePayment, razorpayWebhook,
  listFor, confirm, reject, foodReady, itemDone, delivered, editItems, complete, addItemsByCustomer, approveAdd, declineAdd, markPaidAtCounter,
};
