// Printed QR table standees, ordered by a restaurant from its dashboard and paid online to Food Lens (platform Razorpay keys).
// Flow: awaiting_payment -> paid (after Razorpay confirms) -> printing -> delivered. Food Lens admin moves it along.
const { cols, nextId } = require('./db');
const { HttpError } = require('./service');
const payments = require('./payments');

// The products a restaurant can order: standees and stickers. The prices below are only the starting values;
// the admin changes them under "Standee requests" and the saved prices (collection `settings`) win.
const BASE = [
  { id: 'classic', kind: 'standee', name: 'Classic Stand', desc: 'Brand-colour card with a large QR code. Folds into a tent for the table.', price: 249 },
  { id: 'clean', kind: 'standee', name: 'Clean White', desc: 'White card, your logo and a bold scan prompt. Goes with any decor.', price: 199 },
  { id: 'dark', kind: 'standee', name: 'Premium Dark', desc: 'Dark card with a gold accent. For cafes and fine dining.', price: 349 },
  { id: 'acrylic', kind: 'standee', name: 'Acrylic Stand', desc: 'Clear acrylic holder with a printed insert. Lasts for years.', price: 599 },
  { id: 'sticker-round', kind: 'sticker', name: 'Round Stickers (pack of 10)', desc: 'Glossy round QR stickers for tables, counters, bags and boxes.', price: 149 },
  { id: 'sticker-square', kind: 'sticker', name: 'Square Stickers (pack of 10)', desc: 'Glossy square QR stickers with your name and a scan prompt.', price: 149 },
];
async function catalog() {
  const saved = (await cols.settings.findOne({ _id: 'standee_prices' }))?.prices || {};
  return BASE.map(d => ({ ...d, price: Number.isFinite(saved[d.id]) ? saved[d.id] : d.price }));
}
async function setPrices(prices = {}) {
  const clean = {};
  for (const d of BASE) if (prices[d.id] !== undefined) {
    const v = Number(prices[d.id]);
    if (!Number.isFinite(v) || v < 1 || v > 100000) throw new HttpError(400, `The price of ${d.name} must be between 1 and 100000`);
    clean[d.id] = Math.round(v * 100) / 100;
  }
  const cur = (await cols.settings.findOne({ _id: 'standee_prices' }))?.prices || {};
  await cols.settings.updateOne({ _id: 'standee_prices' }, { $set: { prices: { ...cur, ...clean } } }, { upsert: true });
  return catalog();
}
const STATUSES = ['awaiting_payment', 'paid', 'printing', 'delivered'];
const keys = () => ({ keyId: process.env.RAZORPAY_KEY_ID, secret: process.env.RAZORPAY_KEY_SECRET });
const enabled = () => !!(keys().keyId && keys().secret);
const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function parseAddress(a = {}) {
  const addr = { name: clean(a.name, 60), phone: clean(a.phone, 16), line: clean(a.line, 200), city: clean(a.city, 60), pincode: clean(a.pincode, 10) };
  if (!addr.name || !addr.line || !addr.city) throw new HttpError(400, 'Please enter the name, address and city to deliver to');
  if (!/^[+\d][\d\s-]{6,15}$/.test(addr.phone)) throw new HttpError(400, 'Please enter a valid phone number');
  if (!/^\d{5,8}$/.test(addr.pincode)) throw new HttpError(400, 'Please enter a valid pincode');
  return addr;
}

const out = o => ({ id: o._id, design: o.design, style: o.style || null, style_name: o.style ? BASE.find(d => d.id === o.style)?.name || null : null, design_name: BASE.find(d => d.id === o.design)?.name || o.design, qty: o.qty, unit_price: o.unit_price, amount: o.amount, status: o.status, address: o.address, created_at: o.created_at, paid_at: o.paid_at || null });
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

async function create(rid, body = {}) {
  if (!enabled()) throw new HttpError(501, 'Online payment for standees is not set up yet. Please contact Food Lens.');
  const design = (await catalog()).find(d => d.id === body.design);
  if (!design) throw new HttpError(400, 'Please choose a design');
  const qty = Number(body.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > 200) throw new HttpError(400, 'Quantity must be between 1 and 200');
  const style = design.kind === 'sticker' ? (BASE.find(d => d.kind === 'standee' && d.id === body.style)?.id || 'classic') : null; // stickers come in the standee colour schemes
  const address = parseAddress(body.address), amount = design.price * qty, id = await nextId('standees');
  const rz = await payments.createOrder({ ...keys(), amount: amount * 100, receipt: `standee-${id}` });
  await cols.standees.insertOne({ _id: id, restaurant_id: rid, design: design.id, style, qty, unit_price: design.price, amount, address, status: 'awaiting_payment', razorpay_order_id: rz.id, razorpay_payment_id: null, created_at: stamp(), paid_at: null });
  return { request: out(await cols.standees.findOne({ _id: id })), checkout: { key_id: keys().keyId, order_id: rz.id, amount: amount * 100, currency: 'INR' } };
}

async function confirm(rid, id, { payment_id, signature } = {}) {
  const o = await cols.standees.findOne({ _id: Number(id), restaurant_id: rid });
  if (!o) throw new HttpError(404, 'Request not found');
  if (o.status !== 'awaiting_payment') return out(o); // already confirmed
  if (!payments.verifyPayment(keys().secret, o.razorpay_order_id, payment_id, signature)) throw new HttpError(400, 'The payment could not be verified');
  await cols.standees.updateOne({ _id: o._id, status: 'awaiting_payment' }, { $set: { status: 'paid', razorpay_payment_id: String(payment_id), paid_at: stamp() } });
  return out(await cols.standees.findOne({ _id: o._id }));
}

const listFor = async rid => (await cols.standees.find({ restaurant_id: rid }).sort({ _id: -1 }).toArray()).map(out);
async function listAll() {
  const rows = await cols.standees.find({}).sort({ _id: -1 }).limit(500).toArray();
  const names = new Map((await cols.restaurants.find({ _id: { $in: [...new Set(rows.map(r => r.restaurant_id))] } }).toArray()).map(r => [r._id, r]));
  return rows.map(o => ({ ...out(o), restaurant: names.get(o.restaurant_id)?.name || '', slug: names.get(o.restaurant_id)?.slug || '', restaurant_id: o.restaurant_id }));
}
async function setStatus(id, status) {
  if (!['printing', 'delivered'].includes(status)) throw new HttpError(400, 'Status must be printing or delivered');
  const o = await cols.standees.findOne({ _id: Number(id) });
  if (!o) throw new HttpError(404, 'Request not found');
  if (o.status === 'awaiting_payment') throw new HttpError(409, 'This request has not been paid yet');
  await cols.standees.updateOne({ _id: o._id }, { $set: { status } });
  return out(await cols.standees.findOne({ _id: o._id }));
}
module.exports = { catalog, setPrices, STATUSES, enabled, create, confirm, listFor, listAll, setStatus };
