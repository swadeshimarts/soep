// Demo team: marketing members who show the restaurant dashboard to customers.
//
// The admin adds a member; the member gets their own practice restaurant ("Spice Garden (Demo)", flagged demo: true) filled with sample
// information: a menu with photos, orders in every stage, counter bills for the last week, tables, hours, Wi-Fi, GST, UPI and a team.
// They sign in at the normal login page and use the real dashboard. Everything they add, edit or delete happens inside that practice
// restaurant only, so no real restaurant's data is touched, and the practice restaurants are kept out of the admin's restaurant list,
// the revenue numbers, the Add menu library and Setup control. "Reset demo data" puts the sample information back as it was.
const bcrypt = require('bcryptjs');
const { cols, nextId } = require('./db');
const brand = require('./brand');
const svc = require('./service');
const { HttpError } = svc;
const { encrypt, decrypt } = require('./vault');
const { removeImage } = require('./uploads');
const { BASE_URL } = require('./config');

const STAFF_PASSWORD = 'demo1234';                         // every demo staff login (manager, kitchen, table supplier) uses this
const STAFF = [['manager', 'Manager', 'Rahul'], ['kitchen', 'Kitchen in-charge', 'Meena'], ['waiter', 'Table supplier', 'Arjun']];
const flag = v => v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const rng = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; // repeatable "random"

// The sample menu: dishes from the built-in starter library (they come with photos), by category.
const MENU = {
  'Starters (Veg)': ['Paneer Tikka', 'Gobi Manchurian', 'Chilli Paneer', 'Mushroom Manchurian'],
  'Starters (Non-Veg)': ['Chicken 65', 'Chicken Lollipop', 'Chilli Chicken'],
  'Main Course (Veg)': ['Paneer Butter Masala', 'Kadai Paneer', 'Palak Paneer', 'Shahi Paneer'],
  'Main Course (Non-Veg)': ['Butter Chicken', 'Chicken Tikka Masala', 'Kadai Chicken'],
  'Rice & Biryani': ['Veg Biryani', 'Paneer Biryani', 'Chicken Biryani', 'Egg Biryani'],
  'Breads': ['Tandoori Roti', 'Butter Roti', 'Chapati'],
  'Desserts': ['Gulab Jamun (2 pcs)', 'Rasmalai (2 pcs)', 'Gajar Halwa'],
  'Tea & Coffee': ['Masala Chai', 'Ginger Tea', 'Lemon Tea'],
  'Juices & Shakes': ['Fresh Lime Soda', 'Orange Juice', 'Watermelon Juice'],
};
// The grocery site's sample store: products by category, with prices (no photos: the starter library holds restaurant dishes)
const GROCERY_MENU = {
  'Fruits': [['Banana Robusta 1 dozen', 60], ['Apple Shimla 1 kg', 180], ['Pomegranate 500 g', 110], ['Watermelon 1 pc', 70]],
  'Vegetables': [['Tomato 500 g', 29], ['Onion 1 kg', 34], ['Potato 1 kg', 38], ['Carrot Ooty 500 g', 38], ['Spinach 1 bunch', 20]],
  'Dairy & Eggs': [['Toned Milk 1 litre', 56], ['Curd 500 g', 35], ['Paneer 200 g', 90], ['Farm Eggs 12 pcs', 84], ['Butter 100 g', 58]],
  'Bakery': [['Brown Bread 400 g', 45], ['Milk Bread 400 g', 40], ['Tea Rusk 200 g', 35]],
  'Staples': [['Basmati Rice 5 kg', 560], ['Toor Dal 1 kg', 160], ['Wheat Atta 5 kg', 245], ['Sunflower Oil 1 litre', 135], ['Sugar 1 kg', 48]],
  'Snacks & Biscuits': [['Marie Biscuits 250 g', 30], ['Potato Chips 90 g', 40], ['Cashew Nuts 250 g', 260]],
  'Beverages': [['Tea Powder 250 g', 120], ['Instant Coffee 100 g', 235], ['Orange Juice 1 litre', 110]],
  'Household': [['Dish Wash Liquid 500 ml', 99], ['Floor Cleaner 1 litre', 150], ['Tissue Roll 2 pcs', 60]],
};
const SOLD_OUT = brand.GROCERY ? ['Cashew Nuts 250 g', 'Brown Bread 400 g'] : ['Chicken Lollipop', 'Rasmalai (2 pcs)'];
const GUESTS = [['Asha', '9000000011'], ['Vikram', '9000000012'], ['Priya', '9000000013'], ['Karthik', '9000000014'], ['Divya', '9000000015'], ['Suresh', '9000000016'], ['Nisha', '9000000017'], ['Imran', '9000000018']];

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const profile = (member, rid, userId) => ({
  _id: rid, name: brand.GROCERY ? 'Fresh Basket (Demo)' : 'Spice Garden (Demo)', slug: `demo-${rid}`, owner: member, city: 'Chennai', plan: '', address: '12, Residency Road, Chennai', tagline: brand.GROCERY ? 'Fresh groceries, packed and delivered' : 'Authentic North and South Indian flavours',
  theme_color: require('./brand').THEME, logo: null, contact_phone: '9000000000', whatsapp: '9000000000', public_email: 'hello@spicegarden.example', maps_url: '', instagram: '', website: '',
  hours: Object.fromEntries(DAYS.map(d => [d, { open: '09:00', close: '23:00', closed: false }])),
  wifi_name: 'SpiceGarden_Guest', wifi_password: 'welcome123', gst_number: '33AAAAA0000A1Z5', fssai_number: '12345678901234', gst_percent: 5, service_percent: 5,
  ordering_enabled: true, order_type: 'table', table_count: 8, pay_mode: 'later', upi_id: 'spicegarden@demo',
  price_paid: 0, paid: true, plan_expires: null, active: true, created_at: stamp(),
  demo: true, demo_owner: userId, demo_reset_at: stamp(),
  features: Object.fromEntries(require('./features').REGISTRY.map(f => [f.key, true])),                // the demo shows every feature, whatever the plans say
});

// ---- the sample information ----
async function wipe(rid) {
  const imgs = await cols.items.find({ restaurant_id: rid, image: { $ne: null } }, { projection: { image: 1, model: 1 } }).toArray();
  await Promise.all([
    cols.items.deleteMany({ restaurant_id: rid }), cols.categories.deleteMany({ restaurant_id: rid }), cols.orders.deleteMany({ restaurant_id: rid }),
    cols.bill_holds.deleteMany({ restaurant_id: rid }), cols.standees.deleteMany({ restaurant_id: rid }), cols.pos_payments.deleteMany({ restaurant_id: rid }),
    cols.users.deleteMany({ restaurant_id: rid, role: { $in: STAFF.map(s => s[0]) } }), cols.counters.deleteMany({ _id: { $regex: `^ord:${rid}:` } }),
  ]);
  imgs.forEach(i => { removeImage(i.image); removeImage(i.model); });
}

async function seed(rid, owner) {
  const rnd = rng(rid * 7919 + 13), pick = a => a[Math.floor(rnd() * a.length)];
  const r = await cols.restaurants.findOne({ _id: rid });
  // the team: three staff logins by email (so they can never clash with a real mobile number)
  for (const [role, label, name] of STAFF) {
    await cols.users.insertOne({ _id: await nextId('users'), name, email: `${role}.demo${rid}@foodlens.demo`, mobile: null, password_hash: bcrypt.hashSync(STAFF_PASSWORD, 10), password_enc: null, role, restaurant_id: rid, disabled: false });
  }
  // the menu: copy the chosen dishes (with photos) from the starter library
  const sys = await cols.restaurants.findOne({ system: true });
  if (brand.GROCERY) {
    let sort = 1;
    for (const [cat, list] of Object.entries(GROCERY_MENU)) {
      const cid = await nextId('categories'); await cols.categories.insertOne({ _id: cid, restaurant_id: rid, name: cat, sort: sort++ });
      for (const [name, price] of list) await cols.items.insertOne({ _id: await nextId('items'), restaurant_id: rid, category_id: cid, name, description: '', price, image: null, model: null, available: true, created_at: new Date() });
    }
  } else if (sys) {
    const cats = await cols.categories.find({ restaurant_id: sys._id }).toArray(), want = [];
    for (const [cat, names] of Object.entries(MENU)) {
      const c = cats.find(x => x.name === cat); if (!c) continue;
      const items = await cols.items.find({ category_id: c._id }).toArray();
      for (const n of names) { const it = items.find(i => i.name === n); if (it) want.push(it._id); }
    }
    if (want.length) await svc.importFromLibrary(rid, { items: want });
  }
  const items = await cols.items.find({ restaurant_id: rid }).toArray();
  if (!items.length) return;
  // a few dishes shown as "sold out", so the switch is visible in the demo
  for (const n of SOLD_OUT) await cols.items.updateOne({ restaurant_id: rid, name: n }, { $set: { available: false } });
  const live = items.filter(i => !SOLD_OUT.includes(i.name));
  const lines = () => { const n = 2 + Math.floor(rnd() * 3), chosen = new Set(); while (chosen.size < n) chosen.add(pick(live)); return [...chosen].map(i => ({ item_id: i._id, qty: 1 + Math.floor(rnd() * 3) })); };

  // orders at the order desk, in every stage, and paid ones from the last hours
  const mgr = { role: 'owner', id: owner._id, name: owner.name || 'Demo', restaurant_id: rid };
  const stages = ['placed', 'placed', 'confirmed', 'confirmed', 'ready', 'served', 'served', 'paid', 'paid', 'paid', 'paid', 'paid'];
  let k = 0;
  for (const stage of stages) {
    const [name, mobile] = GUESTS[k % GUESTS.length];
    const placed = await require('./orders').placeOrder(r.slug, { name, mobile, table: String(1 + (k % 8)), items: lines(), idem_key: `demo-${rid}-${k}-${Date.now()}`, note: k % 4 === 0 ? 'Less spicy, please' : '' });
    const id = placed.order._id, O = require('./orders');
    if (stage !== 'placed') await O.confirm(mgr, id, undefined);
    if (['ready', 'served', 'paid'].includes(stage)) await O.foodReady(mgr, id);
    if (['served', 'paid'].includes(stage)) await O.delivered(mgr, id);
    if (stage === 'paid') await O.markPaidAtCounter(mgr, id, { method: ['cash', 'upi', 'pos'][k % 3] });
    const ago = new Date(Date.now() - (stage === 'paid' ? 1 + k * 0.6 : 0.1 + k * 0.08) * 3600 * 1000);
    await cols.orders.updateOne({ _id: id }, { $set: { created_at: ago } });
    k++;
  }
  // counter bills for the last week, so Billing and its history have something to show
  for (let i = 0; i < 18; i++) {
    const daysAgo = i % 7, when = new Date(Date.now() - daysAgo * 86400000 - Math.floor(rnd() * 8) * 3600 * 1000 - (daysAgo === 0 ? 1800 * 1000 : 0));
    const bill = await require('./orders').createBill(mgr, { items: lines(), method: i % 3 === 0 ? 'pos' : 'cash', name: i % 2 ? 'Walk-in' : pick(GUESTS)[0], idem_key: `demo-bill-${rid}-${i}-${Date.now()}` });
    await cols.orders.updateOne({ _id: bill._id }, { $set: { created_at: when, paid_at: when, updated_at: when, 'payment.paid_at': when } });
  }
}

// ---- members ----
const memberOut = (u, r, counts) => ({
  id: u._id, name: u.name || '', mobile: u.mobile || '', email: u.email || '', active: !u.disabled, has_password: !!u.password_enc,
  restaurant_id: r?._id || null, slug: r?.slug || '', menu_url: r ? `${BASE_URL}/m/${r.slug}` : '', created_at: u.created_at || r?.created_at || '', reset_at: r?.demo_reset_at || '',
  counts: counts || null,
  staff: STAFF.map(([role, label, name]) => ({ role, label, name, email: r ? `${role}.demo${r._id}@foodlens.demo` : '' })), staff_password: STAFF_PASSWORD,
});
async function countsFor(rid) {
  const [items, orders, bills] = await Promise.all([cols.items.countDocuments({ restaurant_id: rid }), cols.orders.countDocuments({ restaurant_id: rid, source: { $ne: 'counter' } }), cols.orders.countDocuments({ restaurant_id: rid, source: 'counter' })]);
  return { items, orders, bills };
}
async function list() {
  const us = await cols.users.find({ marketing: true }).sort({ _id: -1 }).toArray();
  const rs = new Map((await cols.restaurants.find({ demo: true }).toArray()).map(r => [r.demo_owner, r]));
  return Promise.all(us.map(async u => memberOut(u, rs.get(u._id), rs.get(u._id) ? await countsFor(rs.get(u._id)._id) : null)));
}
async function one(id) {
  const u = await cols.users.findOne({ _id: Number(id), marketing: true });
  if (!u) throw new HttpError(404, 'Demo member not found');
  return { u, r: await cols.restaurants.findOne({ demo: true, demo_owner: u._id }) };
}

async function create(body = {}) {
  const name = svc.text(body.name, 60);
  if (!name) throw new HttpError(400, 'Name is required');
  const login = await svc.cleanOwner({ mobile: body.mobile, email: body.email });
  let password = String(body.password || ''); const generated = !password;
  if (generated) password = svc.generatePassword(10);
  if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters');
  const userId = await nextId('users'), rid = await nextId('restaurants');
  await cols.restaurants.insertOne(profile(name, rid, userId));
  try {
    await cols.users.insertOne({ _id: userId, name, email: login.email, mobile: login.mobile, password_hash: bcrypt.hashSync(password, 10), password_enc: encrypt(password), role: 'owner', restaurant_id: rid, marketing: true, disabled: false, created_at: stamp() });
  } catch (e) { await cols.restaurants.deleteOne({ _id: rid }); throw svc.dupError(e); }
  await seed(rid, await cols.users.findOne({ _id: userId }));
  const { u, r } = await one(userId);
  return { ...memberOut(u, r, await countsFor(rid)), ...(generated && { generated_password: password }), password };
}

async function update(id, body = {}) {
  const { u, r } = await one(id), set = {};
  if (body.name !== undefined) { set.name = svc.text(body.name, 60); if (!set.name) throw new HttpError(400, 'Name is required'); }
  if (body.mobile !== undefined || body.email !== undefined) { const l = await svc.cleanOwner({ mobile: body.mobile ?? u.mobile, email: body.email ?? u.email }, u._id); set.mobile = l.mobile; set.email = l.email; }
  if (body.active !== undefined) set.disabled = !flag(body.active);
  let password;
  if (body.password) { password = String(body.password); if (password.length < 6) throw new HttpError(400, 'Password must be at least 6 characters'); set.password_hash = bcrypt.hashSync(password, 10); set.password_enc = encrypt(password); }
  try { await cols.users.updateOne({ _id: u._id }, { $set: set }); } catch (e) { throw svc.dupError(e); }
  if (set.name && r) await cols.restaurants.updateOne({ _id: r._id }, { $set: { owner: set.name } });
  const fresh = await one(id);
  return { ...memberOut(fresh.u, fresh.r, fresh.r ? await countsFor(fresh.r._id) : null), ...(password && { password }) };
}

async function reset(id) {
  const { u, r } = await one(id);
  if (!r) throw new HttpError(409, 'This member has no demo restaurant');
  await wipe(r._id);
  const fresh = profile(u.name, r._id, u._id);
  delete fresh._id; delete fresh.slug; delete fresh.created_at;
  const logo = r.logo; await cols.restaurants.updateOne({ _id: r._id }, { $set: fresh }); if (logo) removeImage(logo);   // the profile goes back to the sample one (a logo they uploaded is removed)
  await seed(r._id, u);
  const again = await one(id);
  return memberOut(again.u, again.r, await countsFor(r._id));
}

async function remove(id) {
  const { u, r } = await one(id);
  if (r) { await wipe(r._id); removeImage(r.logo); await cols.users.deleteMany({ restaurant_id: r._id }); await cols.restaurants.deleteOne({ _id: r._id }); }
  await cols.users.deleteOne({ _id: u._id });
}

async function revealPassword(id) { return decrypt((await one(id)).u.password_enc); }

// Things that cost money or reach other people must not run from a practice restaurant (3D models, printed standees).
async function assertNotDemo(rid, what) {
  const r = await cols.restaurants.findOne({ _id: rid }, { projection: { demo: 1 } });
  if (r?.demo) throw new HttpError(403, `${what} is not available in the demo. In a real restaurant it works as shown.`);
}
const isDemo = async rid => !!(await cols.restaurants.findOne({ _id: rid }, { projection: { demo: 1 } }))?.demo;

module.exports = { list, create, update, reset, remove, revealPassword, assertNotDemo, isDemo, STAFF_PASSWORD };
