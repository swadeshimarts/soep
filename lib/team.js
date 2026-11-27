// Owner-side setup for ordering: the on/off switch, tables, Razorpay keys and the staff logins (manager, kitchen, table supplier).
const bcrypt = require('bcryptjs');
const { cols, nextId } = require('./db');
const svc = require('./service');
const { HttpError } = svc;
const { encrypt } = require('./vault');
const { BASE_URL } = require('./config');

const ROLES = ['manager', 'kitchen', 'waiter'];
const ROLE_LABEL = { manager: 'Restaurant manager', kitchen: 'Kitchen in-charge', waiter: 'Table supplier' };
const flag = v => v === true || v === 'true' || v === 1 || v === '1' || v === 'on';

async function getSettings(rid) {
  const r = await cols.restaurants.findOne({ _id: rid });
  return {
    ordering_enabled: !!r.ordering_enabled, table_count: r.table_count || 0, pay_mode: r.pay_mode || (r.ordering_enabled ? 'later' : ''), order_type: r.order_type || (r.ordering_enabled ? 'table' : ''), parcel_enabled: !!r.parcel_enabled, counter_pay: !!r.counter_pay, // nothing chosen yet until the owner picks
    razorpay_key_id: r.rzp_key_id || '', has_razorpay_secret: !!r.rzp_secret_enc, has_webhook_secret: !!r.rzp_webhook_enc,
    can_pay_online: !!(r.rzp_key_id && r.rzp_secret_enc),
    webhook_url: `${BASE_URL}/api/v1/webhooks/razorpay/${rid}`, menu_url: `${BASE_URL}/m/${r.slug}`,
  };
}

// Secrets are write-only: they are stored encrypted and never sent back.
async function updateSettings(rid, body = {}) {
  const set = {};
  if (body.ordering_enabled !== undefined) set.ordering_enabled = flag(body.ordering_enabled);
  if (body.counter_pay !== undefined) set.counter_pay = flag(body.counter_pay); // the guest sees "Pay at the counter" only when the restaurant allows it
  if (body.parcel_enabled !== undefined) set.parcel_enabled = flag(body.parcel_enabled); // guests may order a parcel (paid with the order)
  if (body.order_type !== undefined) {
    if (!['table', 'counter'].includes(body.order_type)) throw new HttpError(400, 'order_type must be "table" or "counter"');
    set.order_type = body.order_type;
  }
  if (body.pay_mode !== undefined) {
    if (!['now', 'later'].includes(body.pay_mode)) throw new HttpError(400, 'pay_mode must be "now" or "later"');
    set.pay_mode = body.pay_mode;
  }
  if (body.table_count !== undefined) {
    const n = Math.floor(Number(body.table_count));
    if (!Number.isFinite(n) || n < 0 || n > 300) throw new HttpError(400, 'Number of tables must be between 0 and 300');
    set.table_count = n;
  }
  if (body.razorpay_key_id !== undefined) {
    const id = svc.text(body.razorpay_key_id, 60);
    if (id && !/^rzp_(test|live)_[A-Za-z0-9]+$/.test(id)) throw new HttpError(400, 'Razorpay key id looks like rzp_test_xxxxx or rzp_live_xxxxx');
    set.rzp_key_id = id || null;
    if (!id) { set.rzp_secret_enc = null; set.rzp_webhook_enc = null; }
  }
  if (body.razorpay_key_secret) set.rzp_secret_enc = encrypt(svc.text(body.razorpay_key_secret, 120));
  if (body.razorpay_webhook_secret) set.rzp_webhook_enc = encrypt(svc.text(body.razorpay_webhook_secret, 120));
  if (Object.keys(set).length) await cols.restaurants.updateOne({ _id: rid }, { $set: set });
  return getSettings(rid);
}

const staffOut = u => ({ id: u._id, name: u.name || '', role: u.role, role_label: ROLE_LABEL[u.role], mobile: u.mobile, email: u.email || null, disabled: !!u.disabled });

async function listStaff(rid) {
  return (await cols.users.find({ restaurant_id: rid, role: { $in: ROLES } }).sort({ _id: 1 }).toArray()).map(staffOut);
}
async function createStaff(rid, body = {}) {
  if (!ROLES.includes(body.role)) throw new HttpError(400, 'Role must be manager, kitchen or waiter');
  const name = svc.text(body.name, 60);
  if (!name) throw new HttpError(400, 'Name is required');
  const login = await svc.cleanOwner({ mobile: body.mobile, email: body.email });
  let password = String(body.password || '');
  const generated = !password;
  if (generated) password = svc.generatePassword(10);
  if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
  const doc = { _id: await nextId('users'), name, email: login.email, mobile: login.mobile, password_hash: bcrypt.hashSync(password, 10), password_enc: null, role: body.role, restaurant_id: rid, disabled: false };
  try { await cols.users.insertOne(doc); } catch (e) { throw svc.dupError(e); }
  return { ...staffOut(doc), ...(generated && { generated_password: password }) };
}
async function updateStaff(rid, id, body = {}) {
  const u = await cols.users.findOne({ _id: Number(id), restaurant_id: rid, role: { $in: ROLES } });
  if (!u) throw new HttpError(404, 'Staff member not found');
  const set = {};
  if (body.name !== undefined) { set.name = svc.text(body.name, 60); if (!set.name) throw new HttpError(400, 'Name is required'); }
  if (body.role !== undefined) { if (!ROLES.includes(body.role)) throw new HttpError(400, 'Role must be manager, kitchen or waiter'); set.role = body.role; }
  if (body.disabled !== undefined) set.disabled = flag(body.disabled);
  if (body.mobile !== undefined || body.email !== undefined) {
    const l = await svc.cleanOwner({ mobile: body.mobile ?? u.mobile, email: body.email ?? u.email }, u._id);
    set.mobile = l.mobile; set.email = l.email;
  }
  let password;
  if (body.reset_password || body.password) {
    password = String(body.password || svc.generatePassword(10));
    if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
    set.password_hash = bcrypt.hashSync(password, 10);
  }
  try { await cols.users.updateOne({ _id: u._id }, { $set: set }); } catch (e) { throw svc.dupError(e); }
  return { ...staffOut({ ...u, ...set }), ...(body.reset_password && { generated_password: password }) };
}
async function deleteStaff(rid, id) {
  const r = await cols.users.deleteOne({ _id: Number(id), restaurant_id: rid, role: { $in: ROLES } });
  if (!r.deletedCount) throw new HttpError(404, 'Staff member not found');
}

module.exports = { ROLES, getSettings, updateSettings, listStaff, createStaff, updateStaff, deleteStaff };
