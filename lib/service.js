// Business logic shared by the API routes. Everything here talks to MongoDB, so every function is async.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { cols, nextId, isDuplicate } = require('./db');
const { removeImage, saveImageData, copyImage, isGlb } = require('./uploads');
const { encrypt, decrypt } = require('./vault');
const { BASE_URL, BASE_PATH } = require('./config');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const slugify = s => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const today = () => new Date().toISOString().slice(0, 10);
// ---- daily limit: how many of a dish can be ordered per day; at the limit it leaves the guest menu until tomorrow ----
const STOCK_TZ = process.env.ORDER_TZ || 'Asia/Kolkata';
const dayKey = () => new Date().toLocaleDateString('en-CA', { timeZone: STOCK_TZ });
const limitOf = (i) => (i.today_for === dayKey() && i.today_limit != null ? i.today_limit : (i.daily_limit ?? null)); // "today only" beats the default
const cleanLimit = (v) => { if (v === undefined || v === null || String(v).trim() === '') return null; const n = Number(v); if (!Number.isInteger(n) || n < 0 || n > 9999) throw new HttpError(400, 'A daily limit must be a whole number, for example 5'); return n; };
async function soldToday(rid, ids) {
  const rows = await cols.orders.aggregate([
    { $match: { restaurant_id: rid, created_at: { $gte: new Date(`${dayKey()}T00:00:00+05:30`) }, status: { $ne: 'cancelled' }, store_hidden: { $ne: true } } },
    { $unwind: '$items' }, { $match: { 'items.item_id': { $in: ids } } }, { $group: { _id: '$items.item_id', q: { $sum: '$items.qty' } } },
  ]).toArray();
  return new Map(rows.map(r => [r._id, r.q]));
}
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19); // "2026-10-15 09:30:00" (UTC)
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v));
const isEmail = v => /^\S+@\S+\.\S+$/.test(v);
const flag = v => v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
const text = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const withId = d => (d ? { ...d, id: d._id } : null); // API objects expose `id`; MongoDB stores it as `_id`
// Mobile numbers are stored without spaces/dashes/brackets, e.g. "+919876543210". Returns null if invalid.
const normMobile = v => {
  const m = String(v || '').replace(/[\s\-().]/g, '');
  return /^\+?\d{7,15}$/.test(m) ? m : null;
};
const PW_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const generatePassword = (n = 12) => Array.from(crypto.randomBytes(n), b => PW_CHARS[b % PW_CHARS.length]).join('');
// Plan: 'one_time' never expires (stored as no date); 'limited' needs a valid-until date.
function parsePlan({ plan_type, plan_expires }) {
  const type = plan_type || (plan_expires ? 'limited' : 'one_time');
  if (type === 'one_time') return null;
  if (type !== 'limited') throw new HttpError(400, 'plan_type must be one_time or limited');
  if (!plan_expires || !isDate(plan_expires)) throw new HttpError(400, 'Valid until date is required for a limited plan (YYYY-MM-DD)');
  return plan_expires;
}
const cleanPrice = v => {
  const n = Number(v);
  if (v === '' || v === null || v === undefined || !Number.isFinite(n) || n < 0 || n > 1e7) throw new HttpError(400, 'price must be a number between 0 and 10000000');
  return n;
};
// ---- extra restaurant details: legal / bill, opening hours, contact links, Wi-Fi, tax and service charge ----
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const link = (v, what) => { v = text(v, 200); if (!v) return ''; if (!/^https?:\/\//i.test(v)) throw new HttpError(400, `${what} must be a full link starting with https://`); return v; };
function parseExtra(b, cur) {
  const pick = (k, max) => (b[k] !== undefined ? text(b[k], max) : cur[k] || '');
  const out = {};
  out.gst_number = pick('gst_number', 15).toUpperCase(); if (out.gst_number && !/^[0-9A-Z]{15}$/.test(out.gst_number)) throw new HttpError(400, 'GST number must be 15 letters and digits');
  out.fssai_number = pick('fssai_number', 14); if (out.fssai_number && !/^\d{14}$/.test(out.fssai_number)) throw new HttpError(400, 'FSSAI licence number must be 14 digits');
  out.bill_footer = pick('bill_footer', 160);
  out.public_email = pick('public_email', 100); if (out.public_email && !isEmail(out.public_email)) throw new HttpError(400, 'Contact email is not valid');
  out.whatsapp = pick('whatsapp', 20).replace(/[^\d+]/g, ''); if (out.whatsapp && !/^\+?\d{10,15}$/.test(out.whatsapp)) throw new HttpError(400, 'WhatsApp number must be 10 to 15 digits');
  out.maps_url = b.maps_url !== undefined ? link(b.maps_url, 'The Google Maps link') : cur.maps_url || '';
  out.website = b.website !== undefined ? link(b.website, 'The website') : cur.website || '';
  let ig = b.instagram !== undefined ? text(b.instagram, 200) : cur.instagram || ''; if (ig && !/^https?:\/\//i.test(ig)) ig = /^@?[\w.]{1,30}$/.test(ig) ? `https://instagram.com/${ig.replace(/^@/, '')}` : (() => { throw new HttpError(400, 'Instagram must be a link or a @username'); })();
  out.instagram = ig;
  out.wifi_name = pick('wifi_name', 60); out.wifi_password = pick('wifi_password', 60);
  for (const k of ['gst_percent', 'service_percent']) {
    const raw = b[k] !== undefined ? b[k] : cur[k] ?? 0, v = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(v) || v < 0 || v > 40) throw new HttpError(400, `${k === 'gst_percent' ? 'GST' : 'Service charge'} must be between 0 and 40 percent`);
    out[k] = Math.round(v * 100) / 100;
  }
  out.tax_inclusive = b.tax_inclusive !== undefined ? flag(b.tax_inclusive) : !!cur.tax_inclusive; // menu prices already include tax: guests see and pay only the menu price
  if (b.hours === null) out.hours = null; // switched off
  else if (b.hours !== undefined) {
    const hours = {};
    for (const d of DAYS) {
      const h = b.hours?.[d] || {}, closed = flag(h.closed), t = x => /^([01]\d|2[0-3]):[0-5]\d$/.test(x || '');
      if (!closed && (!t(h.open) || !t(h.close))) throw new HttpError(400, `Opening hours for ${d.toUpperCase()} must be times like 09:00`);
      hours[d] = closed ? { closed: true, open: t(h.open) ? h.open : '09:00', close: t(h.close) ? h.close : '22:00' } : { closed: false, open: h.open, close: h.close };
    }
    out.hours = hours;
  } else out.hours = cur.hours || null;
  return out;
}
const isColor = c => /^#[0-9a-fA-F]{6}$/.test(c);

// ---- serializers ----
const uploadPath = f => (f ? `${BASE_PATH}/uploads/${f}` : null);
const publicUser = u => ({ id: u.id, email: u.email ?? null, mobile: u.mobile ?? null, role: u.role, restaurant_id: u.restaurant_id ?? null });
const itemOut = i => ({
  id: i.id, category_id: i.category_id, ...(i.category !== undefined && { category: i.category }),
  name: i.name, description: i.description || '', price: i.price, available: !!i.available, daily_limit: i.daily_limit ?? null, today_limit: i.today_for === dayKey() ? (i.today_limit ?? null) : null,
  brand: i.brand || '', rack: i.rack ?? null, weight: i.weight || '', weights: (i.weights || []).map(w => ({ label: w.label, price: w.price })),
  image: uploadPath(i.image), image_url: i.image ? `${BASE_URL}/uploads/${i.image}` : null,
  model: uploadPath(i.model), // 3D model (.glb) for the AR view, or null
  model_progress: modelProgress(i.model_job), model_status: i.model_job?.status === 'saving' ? 'processing' : i.model_job?.status || null, model_error: i.model_job?.status === 'failed' ? i.model_job.error || null : null,
});
const restaurantOut = r => ({
  id: r.id, name: r.name, slug: r.slug, active: !!r.active, owner: r.owner, city: r.city, address: r.address,
  tagline: r.tagline, theme_color: r.theme_color, logo: uploadPath(r.logo), contact_phone: r.contact_phone,
  price_paid: r.price_paid, paid: !!r.paid, plan: r.plan || '', demo: !!r.demo,
  plan_type: r.plan_expires ? 'limited' : 'one_time', plan_expires: r.plan_expires ?? null, created_at: r.created_at,
  owner_email: r.email ?? null, owner_mobile: r.mobile ?? null, ...(r.has_password !== undefined && { has_password: !!r.has_password }),
  ...(r.generated_password && { generated_password: r.generated_password }),
  menu_url: `${BASE_URL}/m/${r.slug}`, ordering_enabled: !!r.ordering_enabled,
  gst_number: r.gst_number || '', fssai_number: r.fssai_number || '', bill_footer: r.bill_footer || '', public_email: r.public_email || '', whatsapp: r.whatsapp || '', maps_url: r.maps_url || '', instagram: r.instagram || '', website: r.website || '',
  wifi_name: r.wifi_name || '', wifi_password: r.wifi_password || '', gst_percent: r.gst_percent || 0, service_percent: r.service_percent || 0, tax_inclusive: !!r.tax_inclusive, delivery_pins: r.delivery_pins || [], grocery: require('./brand').GROCERY, hours: r.hours || null,
  ...(r.item_count !== undefined && { item_count: r.item_count }),
});

// ---- auth ----
// identifier = email (contains @) or mobile number
async function authenticate(identifier, password) {
  const id = String(identifier || '').trim();
  const m = id.includes('@') ? null : normMobile(id);
  const u = id.includes('@') ? withId(await cols.users.findOne({ email: id.toLowerCase() })) : m ? withId(await cols.users.findOne({ mobile: m })) : null;
  if (!u || !bcrypt.compareSync(String(password || ''), u.password_hash)) throw new HttpError(401, 'Invalid email/mobile or password');
  if (u.disabled || (u.role !== 'admin' && !(await cols.restaurants.findOne({ _id: u.restaurant_id }))?.active))
    throw new HttpError(403, 'Account inactive. Contact support.');
  return u;
}
// Who is signed in, for the profile menu: a display name and a designation (Owner, Restaurant manager, Kitchen in-charge, ...).
const DESIGNATION = { admin: 'Administrator', owner: 'Owner', manager: 'Restaurant manager', kitchen: 'Kitchen in-charge', waiter: 'Table supplier' };
async function profileOut(u) {
  const r = u.restaurant_id ? await cols.restaurants.findOne({ _id: u.restaurant_id }) : null;
  return {
    ...publicUser(u),
    name: u.name || (u.role === 'owner' && (r?.owner || r?.name)) || (u.role === 'admin' ? 'Admin' : ''),
    designation: u.marketing ? 'Marketing · Demo presenter' : DESIGNATION[u.role] || u.role,
    restaurant_name: r?.name || null, demo: !!r?.demo,
  };
}
async function changePassword(userId, current, next) {
  const u = await cols.users.findOne({ _id: userId });
  if (!bcrypt.compareSync(String(current || ''), u.password_hash)) throw new HttpError(400, 'Current password is incorrect');
  if (String(next || '').length < 6) throw new HttpError(400, 'New password must be at least 6 characters');
  // owner took over: the admin's encrypted copy is stale
  await cols.users.updateOne({ _id: userId }, { $set: { password_hash: bcrypt.hashSync(next, 10), password_enc: null } });
}
// The logged-in user if their account still works (restaurant not deactivated/deleted), else null.
async function userIsActive(userId) {
  const u = withId(await cols.users.findOne({ _id: Number(userId) }));
  if (!u || u.disabled) return null;
  if (u.role === 'admin') return u;
  const r = await cols.restaurants.findOne({ _id: u.restaurant_id });
  return r?.active ? u : null;
}

// ---- restaurants (super admin) ----
// A "row" is the restaurant plus its owner login and item count, the shape restaurantOut() expects.
function toRow(r, owner, itemCount) {
  return { ...withId(r), email: owner?.email ?? null, mobile: owner?.mobile ?? null, has_password: !!owner?.password_enc, item_count: itemCount };
}
async function listRestaurants() {
  const [rs, owners, counts] = await Promise.all([
    cols.restaurants.find({ system: { $ne: true }, demo: { $ne: true } }).sort({ _id: -1 }).toArray(), // neither the built-in menu library nor the marketing demo restaurants are customers
    cols.users.find({ role: 'owner' }).toArray(),
    cols.items.aggregate([{ $group: { _id: '$restaurant_id', n: { $sum: 1 } } }]).toArray(),
  ]);
  const byRest = new Map(owners.map(u => [u.restaurant_id, u]));
  const n = new Map(counts.map(c => [c._id, c.n]));
  return rs.map(r => toRow(r, byRest.get(r._id), n.get(r._id) || 0));
}
async function getRestaurant(id) {
  const r = await cols.restaurants.findOne({ _id: Number(id) });
  if (!r) throw new HttpError(404, 'Restaurant not found');
  const [owner, count] = await Promise.all([cols.users.findOne({ restaurant_id: r._id, role: 'owner' }), cols.items.countDocuments({ restaurant_id: r._id })]);
  return toRow(r, owner, count);
}

// Validates owner login fields. `exceptUserId` lets an owner keep their own mobile/email when editing.
async function cleanOwner({ mobile, email }, exceptUserId = 0, requireMobile = true) {
  const m = normMobile(mobile);
  if (!m && (requireMobile || mobile)) throw new HttpError(400, 'A valid mobile number is required (7-15 digits, optional leading +)');
  const e = String(email || '').trim().toLowerCase();
  if (e && !isEmail(e)) throw new HttpError(400, 'Email is not valid');
  if (m && await cols.users.findOne({ mobile: m, _id: { $ne: exceptUserId } })) throw new HttpError(409, 'Mobile number already in use');
  if (e && await cols.users.findOne({ email: e, _id: { $ne: exceptUserId } })) throw new HttpError(409, 'Email already in use');
  return { mobile: m, email: e || null };
}
const dupError = e => (isDuplicate(e) ? new HttpError(409, 'Mobile number or email already in use') : e);

// A blank password means "generate one"; the generated password is returned once (and kept encrypted, see vault.js).
// the pricing plan a restaurant is on ('' = none: every feature, as before plans existed)
async function cleanPlan(v) {
  v = String(v ?? '').trim().toLowerCase(); if (!v) return '';
  if (!(await require('./plans').load()).some(p => p.id === v)) throw new HttpError(400, 'Choose one of the pricing plans');
  return v;
}
async function createRestaurant(body) {
  const name = text(body.name);
  if (!name) throw new HttpError(400, 'Restaurant name is required');
  const owner = await cleanOwner(body);
  const city = await require('./cities').check(body.city); // must come from the admin's list
  const plan = await cleanPlan(body.plan);
  let password = String(body.password || '');
  const generated = !password;
  if (generated) password = generatePassword();
  if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
  const plan_expires = parsePlan(body);
  const fee = Number(body.price_paid ?? 0);
  if (!Number.isFinite(fee) || fee < 0 || fee > 1e7) throw new HttpError(400, 'Onboarding price must be a number');

  let slug = slugify(name) || 'restaurant';
  while (await cols.restaurants.findOne({ slug }, { projection: { _id: 1 } })) slug += '-' + crypto.randomInt(100, 999);
  const id = await nextId('restaurants');
  await cols.restaurants.insertOne({
    _id: id, name, slug, owner: text(body.owner), city, plan, address: '', tagline: '', theme_color: require('./brand').THEME, logo: null,
    contact_phone: '', price_paid: fee, paid: flag(body.paid), plan_expires, active: true, created_at: stamp(),
    delivery_pins: parsePins(body.delivery_pins),
  });
  try {
    await cols.users.insertOne({
      _id: await nextId('users'), email: owner.email, mobile: owner.mobile, password_hash: bcrypt.hashSync(password, 10),
      password_enc: encrypt(password), role: 'owner', restaurant_id: id,
    });
  } catch (e) {
    await cols.restaurants.deleteOne({ _id: id }); // no transaction needed: undo the restaurant if the login could not be created
    throw dupError(e);
  }
  return { ...(await getRestaurant(id)), ...(generated && { generated_password: password }) };
}

// Partial update: only keys present in `body` change. Covers the restaurant and its owner login.
async function updateRestaurant(id, body) {
  const cur = await getRestaurant(id);
  const owner = await cols.users.findOne({ restaurant_id: cur.id, role: 'owner' });
  const set = {};
  if (body.name !== undefined) {
    if (!String(body.name).trim()) throw new HttpError(400, 'name cannot be empty');
    set.name = String(body.name).trim();
  }
  if (body.active !== undefined) set.active = flag(body.active);
  if (body.delivery_pins !== undefined) set.delivery_pins = parsePins(body.delivery_pins);
  // the admin can upload (or remove) the restaurant's logo, which the QR sticker needs
  if (body.logo) { set.logo = saveImageData(body.logo); removeImage(cur.logo); }
  else if (flag(body.remove_logo)) { set.logo = null; removeImage(cur.logo); }
  if (body.owner !== undefined) set.owner = text(body.owner);
  if (body.city !== undefined) set.city = await require('./cities').check(body.city, cur.city);
  if (body.plan !== undefined) set.plan = await cleanPlan(body.plan);
  if (body.paid !== undefined) set.paid = flag(body.paid);
  if (body.price_paid !== undefined) {
    if (!Number.isFinite(Number(body.price_paid))) throw new HttpError(400, 'price_paid must be a number');
    set.price_paid = Number(body.price_paid);
  }
  if (body.plan_type !== undefined || body.plan_expires !== undefined) set.plan_expires = parsePlan(body);

  // owner login: validate everything before writing anything
  let ownerSet = null;
  if (owner && (body.mobile !== undefined || body.email !== undefined || body.password)) {
    // legacy owners created before mobile existed may have none; only insist on one once it is supplied
    const next = await cleanOwner({ mobile: body.mobile ?? cur.mobile, email: body.email ?? cur.email }, owner._id, body.mobile !== undefined || !!cur.mobile);
    if (body.password && String(body.password).length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
    ownerSet = { email: next.email, mobile: next.mobile };
    if (body.password) { ownerSet.password_hash = bcrypt.hashSync(String(body.password), 10); ownerSet.password_enc = encrypt(String(body.password)); }
  }
  if (Object.keys(set).length) await cols.restaurants.updateOne({ _id: cur.id }, { $set: set });
  if (ownerSet) { try { await cols.users.updateOne({ _id: owner._id }, { $set: ownerSet }); } catch (e) { throw dupError(e); } }
  return getRestaurant(id);
}
// Super admin only: the password they set for this restaurant's owner, or null if unavailable.
async function revealOwnerPassword(restaurantId) {
  await getRestaurant(restaurantId);
  return decrypt((await cols.users.findOne({ restaurant_id: Number(restaurantId), role: 'owner' }))?.password_enc);
}
async function resetOwnerPassword(restaurantId, password) {
  await getRestaurant(restaurantId);
  if (String(password || '').length < 6) throw new HttpError(400, 'password must be at least 6 characters');
  await cols.users.updateOne({ restaurant_id: Number(restaurantId), role: 'owner' }, { $set: { password_hash: bcrypt.hashSync(password, 10), password_enc: encrypt(password) } });
}

async function deleteRestaurant(id) {
  const r = await getRestaurant(id);
  const imgs = await cols.items.find({ restaurant_id: r.id, image: { $ne: null } }, { projection: { image: 1 } }).toArray();
  await Promise.all([cols.items.deleteMany({ restaurant_id: r.id }), cols.categories.deleteMany({ restaurant_id: r.id }), cols.users.deleteMany({ restaurant_id: r.id }), cols.orders.deleteMany({ restaurant_id: r.id })]);
  await cols.restaurants.deleteOne({ _id: r.id });
  imgs.forEach(i => removeImage(i.image));
  removeImage(r.logo);
}

// Admin dashboard numbers. "Inactive" = switched off by the admin; revenue counts only payments received.
async function summary() {
  const rs = await cols.restaurants.find({ system: { $ne: true }, demo: { $ne: true } }, { projection: { active: 1, paid: 1, price_paid: 1 } }).toArray();
  const active = rs.filter(r => r.active).length;
  const sum = list => list.reduce((s, r) => s + (r.price_paid || 0), 0);
  return { restaurants: rs.length, active, inactive: rs.length - active, revenue: sum(rs.filter(r => r.paid)), outstanding: sum(rs.filter(r => !r.paid)) };
}

// The restaurant's own profile (branding + business info). Login mobile/email are changed by the admin only.
async function updateProfile(rid, body) {
  const cur = await cols.restaurants.findOne({ _id: rid });
  const name = text(body.name, 80);
  if (!name) throw new HttpError(400, 'Restaurant name is required');
  const color = text(body.theme_color ?? cur.theme_color, 7);
  if (!isColor(color)) throw new HttpError(400, 'Theme color must look like #aabbcc');
  let logo = cur.logo;
  const newLogo = body.logo ? saveImageData(body.logo) : null;
  if (newLogo) { removeImage(logo); logo = newLogo; }
  else if (flag(body.remove_logo)) { removeImage(logo); logo = null; }
  await cols.restaurants.updateOne({ _id: rid }, { $set: {
    name, owner: text(body.owner ?? cur.owner, 80), contact_phone: text(body.contact_phone ?? cur.contact_phone, 20), city: text(body.city ?? cur.city, 60),
    address: text(body.address ?? cur.address, 400), tagline: text(body.tagline ?? cur.tagline, 120), theme_color: color, logo, ...parseExtra(body, cur),
  } });
  return getRestaurant(rid);
}

// ---- categories (owner) ----
async function listCategories(rid) {
  const [cats, counts] = await Promise.all([
    cols.categories.find({ restaurant_id: rid }).sort({ sort: 1, _id: 1 }).toArray(),
    cols.items.aggregate([{ $match: { restaurant_id: rid } }, { $group: { _id: '$category_id', n: { $sum: 1 } } }]).toArray(),
  ]);
  const n = new Map(counts.map(c => [c._id, c.n]));
  return cats.map(c => ({ id: c._id, name: c.name, sort: c.sort, items: n.get(c._id) || 0 }));
}
async function createCategory(rid, name) {
  name = String(name || '').trim();
  if (!name) throw new HttpError(400, 'name is required');
  const last = await cols.categories.find({ restaurant_id: rid }).sort({ sort: -1 }).limit(1).next();
  const sort = (last?.sort ?? 0) + 1, id = await nextId('categories');
  await cols.categories.insertOne({ _id: id, restaurant_id: rid, name, sort });
  return { id, name, sort };
}
async function renameCategory(rid, id, name) {
  name = String(name || '').trim();
  if (!name) throw new HttpError(400, 'name is required');
  const r = await cols.categories.updateOne({ _id: Number(id), restaurant_id: rid }, { $set: { name } });
  if (!r.matchedCount) throw new HttpError(404, 'Category not found');
  return { id: Number(id), name };
}
async function deleteCategory(rid, id) {
  id = Number(id);
  if (!await cols.categories.findOne({ _id: id, restaurant_id: rid })) throw new HttpError(404, 'Category not found');
  if (await cols.items.findOne({ category_id: id })) throw new HttpError(409, 'This category still has items. Move or delete them first.');
  await cols.categories.deleteOne({ _id: id });
}

// ---- items (owner) ----
async function listItems(rid, categoryId) {
  const [cats, items] = await Promise.all([
    cols.categories.find({ restaurant_id: rid }).toArray(),
    cols.items.find({ restaurant_id: rid, ...(categoryId && { category_id: categoryId }) }).toArray(),
  ]);
  const cat = new Map(cats.map(c => [c._id, c]));
  return items
    .filter(i => cat.has(i.category_id))
    .map(i => ({ ...withId(i), category: cat.get(i.category_id).name }))
    .sort((a, b) => cat.get(a.category_id).sort - cat.get(b.category_id).sort || a.category_id - b.category_id || a.id - b.id);
}
async function getItem(rid, id) {
  const i = await cols.items.findOne({ _id: Number(id), restaurant_id: rid });
  if (!i) throw new HttpError(404, 'Item not found');
  return withId(i);
}

// Create (no id) or update (id). `image` is a freshly saved file name or null; body.remove_image clears the current photo.
// Grocery: delivery PIN codes (6 digits each), typed as a list or separated by spaces, commas or new lines
function parsePins(v) {
  const list = Array.isArray(v) ? v : String(v ?? '').split(/[\s,;]+/);
  const out = [...new Set(list.map(x => String(x).trim()).filter(Boolean))];
  if (out.some(x => !/^\d{6}$/.test(x))) throw new HttpError(400, 'PIN codes must be 6 digits each, for example 600001');
  if (out.length > 300) throw new HttpError(400, 'At most 300 PIN codes');
  return out.sort();
}
// Weight options of a product, for example 250 g / 500 g / 1 kg, each with its own price. Sent as a list or as JSON text.
function cleanWeights(v) {
  let list = v;
  if (typeof v === 'string') { if (!v.trim()) return []; try { list = JSON.parse(v); } catch { throw new HttpError(400, 'Weight options are not valid'); } }
  if (!Array.isArray(list)) return [];
  if (list.length > 8) throw new HttpError(400, 'At most 8 weight options');
  const seen = new Set();
  return list.map(w => {
    const label = text(w?.label, 20); if (!label) throw new HttpError(400, 'Each weight option needs a name, for example 500 g');
    if (seen.has(label.toLowerCase())) throw new HttpError(400, `The weight option ${label} is listed twice`);
    seen.add(label.toLowerCase()); return { label, price: cleanPrice(w.price) };
  });
}
// The rack a product stands on in the store: a number only (blank = no rack). The packing list is printed in rack order.
function cleanRack(v) {
  const t = String(v ?? '').trim();
  if (!t) return null;
  if (!/^\d{1,4}$/.test(t) || Number(t) < 1) throw new HttpError(400, 'Rack must be a number, for example 3');
  return Number(t);
}
async function saveItem(rid, { id, name, description, price, category_id, available, remove_image, brand, weight, weights, rack, daily_limit, today_limit }, image) {
  try {
    name = text(name, 80);
    if (!name) throw new HttpError(400, 'name is required');
    price = cleanPrice(price);
    category_id = Number(category_id);
    if (!await cols.categories.findOne({ _id: category_id, restaurant_id: rid })) throw new HttpError(400, 'category_id is invalid');
    description = String(description || '').slice(0, 300);
    const extra = {};
    if (brand !== undefined || !id) extra.brand = text(brand, 40) || (require('./brand').GROCERY ? 'X' : ''); // no brand (onion, tomato) stays X
    if (weight !== undefined) extra.weight = text(weight, 20);
    if (weights !== undefined) extra.weights = cleanWeights(weights);
    if (rack !== undefined) extra.rack = cleanRack(rack);
    if (daily_limit !== undefined) extra.daily_limit = cleanLimit(daily_limit);
    if (today_limit !== undefined) { extra.today_limit = cleanLimit(today_limit); extra.today_for = extra.today_limit == null ? null : dayKey(); }
    const off = available === false || available === 'false' || available === 0 || available === '0';
    if (id) {
      const old = await getItem(rid, id);
      const dropImage = !image && flag(remove_image);
      await cols.items.updateOne({ _id: old.id }, { $set: {
        name, description, price, category_id, available: available === undefined ? !!old.available : !off,
        image: image || (dropImage ? null : old.image), ...extra,
      } });
      if (image || dropImage) removeImage(old.image);
      return getItem(rid, id);
    }
    const newId = await nextId('items');
    await cols.items.insertOne({ _id: newId, restaurant_id: rid, category_id, name, description, price, image: image || null, available: !off, created_at: stamp(), ...extra });
    return getItem(rid, newId);
  } catch (e) {
    removeImage(image); // don't orphan the upload when validation fails
    throw e;
  }
}
async function setItemAvailable(rid, id, available) {
  const i = await getItem(rid, id);
  await cols.items.updateOne({ _id: i.id }, { $set: { available: available === undefined ? !i.available : !!available } });
  return getItem(rid, id);
}
async function deleteItem(rid, id) {
  const i = await getItem(rid, id);
  await cols.items.deleteOne({ _id: i.id });
  removeImage(i.image); removeImage(i.model);
}
// The AR model of a dish: a .glb file (null clears it).
// The 3D service reports no percentage, so this is an estimate from the time spent (about 2 minutes), held below 100 until the model is saved.
function modelProgress(job) {
  if (!job) return null;
  if (job.status === 'done') return 100;
  if (job.status !== 'processing' && job.status !== 'saving') return null;
  if (job.status === 'saving') return 97;
  if (job.rodin_status === 'Waiting') return 3;
  return Math.min(95, 5 + Math.round((Date.now() - new Date(job.started_at).getTime()) / 1500));
}
async function setItemModel(rid, id, file) {
  try {
    const old = await getItem(rid, id);
    if (file && !isGlb(file)) throw new HttpError(400, 'Please upload a .glb 3D model file');
    await cols.items.updateOne({ _id: old.id }, { $set: { model: file || null, model_job: null } });
    if (old.model && old.model !== file) removeImage(old.model);
    return getItem(rid, id);
  } catch (e) { removeImage(file); throw e; }
}

// ---- library: copy dishes/categories from other restaurants' menus ----
// Only what guests can already see is offered: dishes that are shown, from restaurants that are active and not expired.
const isLive = r => r.active && !(r.plan_expires && r.plan_expires < today());
async function libraryScope(excludeRid) {
  return (await cols.restaurants.find({ active: true, demo: { $ne: true } }).toArray()).filter(r => isLive(r) && r._id !== excludeRid); // a practice (demo) menu is never offered to real restaurants
}

// Categories that have at least one visible dish, with the restaurant they belong to.
// What this restaurant already has, as "category|dish" (lower case): the Add menu screen only offers what is not on the menu yet.
async function haveKeys(rid) {
  const [cats, items] = await Promise.all([cols.categories.find({ restaurant_id: rid }).toArray(), cols.items.find({ restaurant_id: rid }).toArray()]);
  const cname = new Map(cats.map(c => [c._id, c.name.toLowerCase()]));
  return new Set(items.map(i => `${cname.get(i.category_id)}|${i.name.toLowerCase()}`));
}
async function libraryCategories(excludeRid) {
  const rs = await libraryScope(excludeRid), ids = rs.map(r => r._id);
  const cats = await cols.categories.find({ restaurant_id: { $in: ids } }).sort({ sort: 1, _id: 1 }).toArray();
  const have = await haveKeys(excludeRid), left = await cols.items.find({ restaurant_id: { $in: ids }, available: true }, { projection: { category_id: 1, name: 1 } }).toArray();
  const cn = new Map(cats.map(c => [c._id, c.name.toLowerCase()])), n = new Map();
  for (const i of left) if (!have.has(`${cn.get(i.category_id)}|${i.name.toLowerCase()}`)) n.set(i.category_id, (n.get(i.category_id) || 0) + 1);
  const rname = new Map(rs.map(r => [r._id, r.name]));
  return cats.filter(c => n.get(c._id))
    .map(c => ({ category_id: c._id, name: c.name, restaurant_id: c.restaurant_id, restaurant: rname.get(c.restaurant_id), items: n.get(c._id) }));
}

// Searchable list of visible dishes. Filters: q (name/description), category (name), restaurant_id. Paged.
async function libraryItems(excludeRid, { q, category, restaurant_id, limit = 40, offset = 0 } = {}) {
  const rs = await libraryScope(excludeRid);
  const ids = rs.map(r => r._id).filter(id => !restaurant_id || id === Number(restaurant_id));
  const cats = await cols.categories.find({ restaurant_id: { $in: ids } }).toArray();
  const wanted = category ? cats.filter(c => c.name.toLowerCase() === String(category).trim().toLowerCase()) : cats;
  const filter = { restaurant_id: { $in: ids }, available: true, category_id: { $in: wanted.map(c => c._id) } };
  const term = String(q || '').trim().slice(0, 60);
  if (term) { const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); filter.$or = [{ name: re }, { description: re }]; }
  limit = Math.min(Math.max(Number(limit) || 40, 1), 100); offset = Math.max(Number(offset) || 0, 0);
  const have = await haveKeys(excludeRid), cname = new Map(cats.map(c => [c._id, c.name]));
  const fresh = (await cols.items.find(filter).sort({ name: 1, _id: 1 }).toArray()).filter(i => !have.has(`${cname.get(i.category_id).toLowerCase()}|${i.name.toLowerCase()}`));
  const total = fresh.length, rows = fresh.slice(offset, offset + limit);
  const rname = new Map(rs.map(r => [r._id, r.name]));
  return {
    total,
    items: rows.map(i => ({ id: i._id, name: i.name, description: i.description || '', price: i.price, image: uploadPath(i.image),
      category: cname.get(i.category_id), restaurant_id: i.restaurant_id, restaurant: rname.get(i.restaurant_id) })),
  };
}

// Copy chosen dishes (`items`: ids) and categories (`categories`: [{category_id, with_items}]) into restaurant `rid`.
// Categories are matched by name (created when missing), dishes already in the same category are skipped, photos are copied.
const IMPORT_MAX = 300;
async function importFromLibrary(rid, body = {}) {
  const wantItems = [...new Set((Array.isArray(body.items) ? body.items : []).map(Number).filter(Number.isInteger))];
  const wantCats = (Array.isArray(body.categories) ? body.categories : []).filter(c => Number.isInteger(Number(c?.category_id)));
  if (!wantItems.length && !wantCats.length) throw new HttpError(400, 'Choose at least one dish or category');
  if (wantItems.length > IMPORT_MAX || wantCats.length > 50) throw new HttpError(400, `Too many at once (max ${IMPORT_MAX} dishes, 50 categories). Choose fewer.`);
  const live = new Map((await libraryScope(rid)).map(r => [r._id, r]));

  const srcCats = await cols.categories.find({ _id: { $in: [...wantCats.map(c => Number(c.category_id))] } }).toArray();
  const srcCatsOk = srcCats.filter(c => live.has(c.restaurant_id));
  let srcItems = wantItems.length ? await cols.items.find({ _id: { $in: wantItems } }).toArray() : [];
  for (const spec of wantCats) {
    const c = srcCatsOk.find(x => x._id === Number(spec.category_id));
    if (c && flag(spec.with_items)) srcItems.push(...await cols.items.find({ category_id: c._id, available: true }).toArray());
  }
  const seen = new Set();
  const candidates = srcItems.filter(i => !seen.has(i._id) && seen.add(i._id));
  if (candidates.length > IMPORT_MAX) throw new HttpError(400, `Too many dishes at once (max ${IMPORT_MAX}). Choose fewer.`);
  const usable = candidates.filter(i => i.available && live.has(i.restaurant_id));

  // category names of the sources, and this restaurant's own categories (matched by name, case-insensitive)
  const srcCatName = new Map((await cols.categories.find({ _id: { $in: [...new Set(usable.map(i => i.category_id))] } }).toArray()).map(c => [c._id, c.name]));
  const mine = new Map((await cols.categories.find({ restaurant_id: rid }).toArray()).map(c => [c.name.toLowerCase(), c._id]));
  let nextSort = ((await cols.categories.find({ restaurant_id: rid }).sort({ sort: -1 }).limit(1).next())?.sort ?? 0) + 1;
  let addedCategories = 0;
  const ensureCategory = async name => {
    const key = name.toLowerCase();
    if (mine.has(key)) return mine.get(key);
    const id = await nextId('categories');
    await cols.categories.insertOne({ _id: id, restaurant_id: rid, name, sort: nextSort++ });
    mine.set(key, id); addedCategories++;
    return id;
  };
  for (const c of srcCatsOk) await ensureCategory(c.name); // selected categories are added even if no dish is copied

  const have = new Set((await cols.items.find({ restaurant_id: rid }).toArray()).map(i => `${i.category_id}|${i.name.toLowerCase()}`));
  let addedItems = 0;
  for (const i of usable) {
    const catId = await ensureCategory(srcCatName.get(i.category_id) || 'Menu');
    const key = `${catId}|${i.name.toLowerCase()}`;
    if (have.has(key)) continue;
    have.add(key);
    await cols.items.insertOne({
      _id: await nextId('items'), restaurant_id: rid, category_id: catId, name: i.name, description: i.description || '',
      price: i.price, image: copyImage(i.image), model: copyImage(i.model), available: true, created_at: stamp(),
      ...(i.brand && { brand: i.brand }), ...(i.weight && { weight: i.weight }), ...(i.weights?.length && { weights: i.weights }),
    });
    addedItems++;
  }
  const requested = new Set([...wantItems, ...usable.map(i => i._id)]).size;
  return { added_items: addedItems, skipped_items: Math.max(requested - addedItems, 0), added_categories: addedCategories };
}

// ---- public menu ----
async function getMenu(slug) {
  const r = await cols.restaurants.findOne({ slug: String(slug) });
  if (!r || r.system || !r.active || (r.plan_expires && r.plan_expires < today())) return null;
  const [cats, all] = await Promise.all([listCategories(r._id), cols.items.find({ restaurant_id: r._id, available: true }).sort({ _id: 1 }).toArray()]);
  const limited = all.filter(i => limitOf(i) != null), sold = limited.length ? await soldToday(r._id, limited.map(i => i._id)) : new Map();
  const items = all.filter(i => limitOf(i) == null || limitOf(i) - (sold.get(i._id) || 0) > 0); // a dish whose daily limit is used up is hidden
  const sections = cats
    .map(c => ({ ...c, items: items.filter(i => i.category_id === c.id).map(withId) }))
    .filter(c => c.items.length);
  return { restaurant: r, sections };
}

module.exports = {
  HttpError, parsePins, generatePassword, saveImageData, publicUser, itemOut, restaurantOut, normMobile, text, cleanOwner, dupError, withId, isEmail,
  authenticate, changePassword, profileOut, userIsActive,
  listRestaurants, getRestaurant, revealOwnerPassword, createRestaurant, updateRestaurant, resetOwnerPassword, deleteRestaurant,
  summary, updateProfile,
  listCategories, createCategory, renameCategory, deleteCategory,
  limitOf, soldToday, listItems, getItem, saveItem, setItemAvailable, deleteItem, setItemModel, getMenu,
  libraryCategories, libraryItems, importFromLibrary,
};
