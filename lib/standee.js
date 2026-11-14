// Printed QR table standees, ordered by a restaurant from its dashboard and paid online to Food Lens (platform Razorpay keys).
// Flow: awaiting_payment -> paid (after Razorpay confirms) -> printing -> delivered. Food Lens admin moves it along.
const { cols, nextId } = require('./db');
const { HttpError } = require('./service');
const { saveImageData, removeImage } = require('./uploads');
const { BASE_PATH } = require('./config');
const uploadPath = f => (f ? `${BASE_PATH}/uploads/${f}` : null);
const payments = require('./payments');

// The products a restaurant can order: standees and stickers, managed by the admin (name, type, description, price and a picture).
// The six below are only the starting set, created the first time the list is read; "design" is the generated look used until the admin uploads a picture.
const BASE = [
  { key: 'classic', kind: 'standee', name: 'Classic Stand', desc: 'Brand-colour card with a large QR code. Folds into a tent for the table.', price: 249 },
  { key: 'clean', kind: 'standee', name: 'Clean White', desc: 'White card, your logo and a bold scan prompt. Goes with any decor.', price: 199 },
  { key: 'dark', kind: 'standee', name: 'Premium Dark', desc: 'Dark card with a gold accent. For cafes and fine dining.', price: 349 },
  { key: 'acrylic', kind: 'standee', name: 'Acrylic Stand', desc: 'Clear acrylic holder with a printed insert. Lasts for years.', price: 599 },
  { key: 'sticker-round', kind: 'sticker', name: 'Round Stickers (pack of 10)', desc: 'Glossy round QR stickers for tables, counters, bags and boxes.', price: 149 },
  { key: 'sticker-square', kind: 'sticker', name: 'Square Stickers (pack of 10)', desc: 'Glossy square QR stickers with your name and a scan prompt.', price: 149 },
];
const STYLES = { classic: 'Classic Stand', clean: 'Clean White', dark: 'Premium Dark', acrylic: 'Acrylic Stand' }; // colour schemes stickers can wear
async function ensureProducts() {
  if (await cols.standee_products.estimatedDocumentCount()) return;
  const saved = (await cols.settings.findOne({ _id: 'standee_prices' }))?.prices || {}; // prices the admin may have set before products existed
  for (const [i, d] of BASE.entries()) await cols.standee_products.insertOne({ _id: await nextId('standee_products'), ...d, price: Number.isFinite(saved[d.key]) ? saved[d.key] : d.price, image: null, sort: i + 1 });
}
const pid = p => p.key || `p${p._id}`; // the id the restaurant screens use
const productOut = p => ({ id: pid(p), pid: p._id, kind: p.kind, name: p.name, desc: p.desc || '', price: p.price, image: uploadPath(p.image), design: p.key || null });
async function catalog() { await ensureProducts(); return (await cols.standee_products.find({}).sort({ sort: 1, _id: 1 }).toArray()).map(productOut); }

// ---- admin: create, change and remove products ----
function parseProduct(b, cur = {}) {
  const kind = b.kind !== undefined ? b.kind : cur.kind || 'standee';
  if (!['standee', 'sticker'].includes(kind)) throw new HttpError(400, 'The type must be standee or sticker');
  const name = clean(b.name !== undefined ? b.name : cur.name, 60); if (!name) throw new HttpError(400, 'Please give the product a name');
  const price = Number(b.price !== undefined ? b.price : cur.price);
  if (!Number.isFinite(price) || price < 1 || price > 100000) throw new HttpError(400, 'The price must be between 1 and 100000');
  return { kind, name, desc: clean(b.desc !== undefined ? b.desc : cur.desc, 200), price: Math.round(price * 100) / 100 };
}
async function createProduct(b = {}) {
  const f = parseProduct(b); if (!b.image) throw new HttpError(400, 'Please add a picture of the product');
  await ensureProducts();
  const top = await cols.standee_products.find({}).sort({ sort: -1 }).limit(1).next();
  const doc = { _id: await nextId('standee_products'), key: null, ...f, image: saveImageData(b.image), sort: (top?.sort || 0) + 1 };
  await cols.standee_products.insertOne(doc); return productOut(doc);
}
async function updateProduct(id, b = {}) {
  const cur = await cols.standee_products.findOne({ _id: Number(id) }); if (!cur) throw new HttpError(404, 'Product not found');
  const set = parseProduct(b, cur);
  if (b.image) { removeImage(cur.image); set.image = saveImageData(b.image); }
  else if (b.remove_image === true) { if (!cur.key) throw new HttpError(400, 'This product needs a picture'); removeImage(cur.image); set.image = null; } // a built-in product goes back to its generated design
  await cols.standee_products.updateOne({ _id: cur._id }, { $set: set });
  return productOut(await cols.standee_products.findOne({ _id: cur._id }));
}
async function deleteProduct(id) {
  const cur = await cols.standee_products.findOne({ _id: Number(id) }); if (!cur) throw new HttpError(404, 'Product not found');
  removeImage(cur.image); await cols.standee_products.deleteOne({ _id: cur._id });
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

const out = o => ({ id: o._id, design: o.design, style: o.style || null, style_name: o.style ? STYLES[o.style] || null : null, design_name: o.design_name || BASE.find(d => d.key === o.design)?.name || o.design, qty: o.qty, unit_price: o.unit_price, amount: o.amount, status: o.status, address: o.address, created_at: o.created_at, paid_at: o.paid_at || null });
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

async function create(rid, body = {}) {
  await require('./demo').assertNotDemo(rid, 'Ordering printed standees');   // it would reach the admin's real request list
  if (!enabled()) throw new HttpError(501, 'Online payment for standees is not set up yet. Please contact Food Lens.');
  const design = (await catalog()).find(d => d.id === body.design);
  if (!design) throw new HttpError(400, 'Please choose a design');
  const qty = Number(body.qty);
  if (!Number.isInteger(qty) || qty < 1 || qty > 200) throw new HttpError(400, 'Quantity must be between 1 and 200');
  const style = design.kind === 'sticker' && design.design ? (STYLES[body.style] ? body.style : 'classic') : null; // built-in stickers come in the standee colour schemes; a product with its own picture has none
  const address = parseAddress(body.address), amount = design.price * qty, id = await nextId('standees');
  const rz = await payments.createOrder({ ...keys(), amount: amount * 100, receipt: `standee-${id}` });
  await cols.standees.insertOne({ _id: id, restaurant_id: rid, design: design.id, design_name: design.name, style, qty, unit_price: design.price, amount, address, status: 'awaiting_payment', razorpay_order_id: rz.id, razorpay_payment_id: null, created_at: stamp(), paid_at: null });
  return { request: out(await cols.standees.findOne({ _id: id })), checkout: { key_id: keys().keyId, order_id: rz.id, amount: amount * 100, currency: 'INR' } };
}

async function confirm(rid, id, { payment_id, signature } = {}) {
  await require('./demo').assertNotDemo(rid, 'Ordering printed standees');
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
module.exports = { catalog, createProduct, updateProduct, deleteProduct, STATUSES, enabled, create, confirm, listFor, listAll, setStatus };
