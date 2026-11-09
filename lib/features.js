// Setup control: which features each restaurant has. The admin sets platform-wide defaults and can override any feature for one restaurant.
// effective(feature) = the restaurant's own setting, else the platform default, else on. Everything is on until the admin switches something off.
// Core pieces (menu items, categories, the guest menu itself, the login) are not listed: they cannot be switched off.
const { cols } = require('./db');
const { HttpError } = require('./service');

// area: where the feature shows up. group: how the admin page sorts it.
const REGISTRY = [
  { key: 'library', area: 'dashboard', group: 'Menu', name: 'Add menu library', desc: 'Copy ready-made dishes and categories from the shared library.' },
  { key: 'bulk_actions', area: 'dashboard', group: 'Menu', name: 'Select all, hide and delete', desc: 'Tick many dishes to hide, show or delete them in one go.' },
  { key: 'ar_models', area: 'dashboard', group: 'Menu', name: '3D models for AR', desc: 'Make or upload a 3D model for a dish (the View in AR button on the menu).' },
  { key: 'branding', area: 'dashboard', group: 'Restaurant details', name: 'Branding', desc: 'Logo, theme colour and tagline.' },
  { key: 'hours', area: 'dashboard', group: 'Restaurant details', name: 'Opening hours', desc: 'Set the weekly opening hours.' },
  { key: 'contact_info', area: 'dashboard', group: 'Restaurant details', name: 'Contact, links & Wi-Fi', desc: 'Email, WhatsApp, maps, social links and the Wi-Fi details.' },
  { key: 'bills_tax', area: 'dashboard', group: 'Restaurant details', name: 'Bills & tax', desc: 'GST and FSSAI numbers, GST % and service charge added to bills and orders.' },
  { key: 'qr_poster', area: 'dashboard', group: 'QR code', name: 'Table poster designer', desc: 'Customise and download the table poster.' },
  { key: 'standee_requests', area: 'dashboard', group: 'QR code', name: 'Standee and sticker requests', desc: 'Order printed QR standees and stickers.' },
  { key: 'table_qr', area: 'dashboard', group: 'QR code', name: 'QR code for each table', desc: 'One QR code per table (needs table based ordering).' },
  { key: 'ordering', area: 'both', group: 'Orders', name: 'Online ordering and order desk', desc: 'Guests order from the menu; the team runs the orders from the order desk.' },
  { key: 'staff_team', area: 'dashboard', group: 'Orders', name: 'Team logins', desc: 'Manager, kitchen and waiter logins.' },
  { key: 'online_payments', area: 'both', group: 'Payments', name: 'Online payments (Razorpay)', desc: 'Guests pay online on the menu with the restaurant\'s Razorpay keys.' },
  { key: 'pos_machine', area: 'dashboard', group: 'Payments', name: 'POS machine (Pine Labs)', desc: 'Send payments to a Pine Labs POS machine and record them automatically.' },
  { key: 'billing', area: 'dashboard', group: 'Billing', name: 'Counter billing', desc: 'Make bills at the counter, with history and printing.' },
  { key: 'bill_holds', area: 'dashboard', group: 'Billing', name: 'Hold bills', desc: 'Put a bill on hold and resume it later.' },
  { key: 'menu_search', area: 'menu', group: 'Customer menu', name: 'Search box', desc: 'Guests can search dishes.' },
  { key: 'menu_layout', area: 'menu', group: 'Customer menu', name: 'Grid / list switch', desc: 'Guests can switch between grid and list.' },
  { key: 'menu_ar', area: 'menu', group: 'Customer menu', name: 'View in AR button', desc: 'Guests on a phone can see a dish in 3D on their table.' },
  { key: 'menu_track', area: 'menu', group: 'Customer menu', name: 'Track my order', desc: 'Guests can look up and follow their order.' },
  { key: 'menu_hours', area: 'menu', group: 'Customer menu', name: 'Opening hours and open-now tag', desc: 'Show the opening hours and the Open now / Closed tag.' },
  { key: 'menu_contact', area: 'menu', group: 'Customer menu', name: 'Contact buttons', desc: 'Call, WhatsApp, directions, Instagram, website and email buttons.' },
  { key: 'menu_wifi', area: 'menu', group: 'Customer menu', name: 'Wi-Fi details', desc: 'Show the Wi-Fi name and password with a copy button.' },
  { key: 'menu_legal', area: 'menu', group: 'Customer menu', name: 'GSTIN and FSSAI line', desc: 'Show the GST and FSSAI numbers at the bottom of the menu.' },
];
const KEYS = REGISTRY.map(f => f.key);
const LIMITS = [{ key: 'model3d_daily', name: '3D models per restaurant per day', desc: 'Stops a runaway loop from running up the 3D service bill.', min: 0, max: 1000, fallback: () => Number(process.env.MODEL3D_DAILY_LIMIT) || 30 }];

let cache = null, cachedAt = 0;
async function platform() { // the platform defaults; read at most every few seconds
  if (cache && Date.now() - cachedAt < 3000) return cache;
  const d = await cols.settings.findOne({ _id: 'features' });
  cache = { flags: d?.flags || {}, limits: d?.limits || {} }; cachedAt = Date.now(); return cache;
}
const bust = () => { cache = null; };

// restaurant -> { key: true | false } for every feature
async function effective(r) {
  const p = await platform(), own = r?.features || {}, out = {};
  for (const k of KEYS) out[k] = typeof own[k] === 'boolean' ? own[k] : typeof p.flags[k] === 'boolean' ? p.flags[k] : true;
  return out;
}
async function effectiveFor(rid) { return effective(await cols.restaurants.findOne({ _id: rid }, { projection: { features: 1 } })); }
const on = async (rid, key) => (await effectiveFor(rid))[key] !== false;
async function limit(key) { const l = LIMITS.find(x => x.key === key), v = (await platform()).limits[key]; return Number.isFinite(v) ? v : l.fallback(); }

// Express guard: refuse with a clear message when the feature is off for the signed-in restaurant
const gate = (...keys) => async (req, res, next) => {
  try { if (req.user?.role === 'admin') return next(); // the admin managing a restaurant is never blocked
    const f = await effectiveFor(req.user.restaurant_id); for (const k of keys) if (f[k] === false) throw new HttpError(403, `${REGISTRY.find(x => x.key === k).name} is switched off for your restaurant. Please contact Food Lens.`); next(); } catch (e) { next(e); }
};

// ---- admin ----
const cleanFlags = (o = {}, nullable) => { const out = {}; for (const k of KEYS) if (o[k] !== undefined) { if (o[k] === null && nullable) out[k] = null; else if (typeof o[k] === 'boolean') out[k] = o[k]; else throw new HttpError(400, `${k} must be on or off`); } return out; };
async function adminView() {
  const p = await platform();
  const rs = await cols.restaurants.find({ system: { $ne: true } }, { projection: { name: 1, features: 1 } }).sort({ name: 1 }).toArray();
  return {
    registry: REGISTRY, limits: LIMITS.map(l => ({ key: l.key, name: l.name, desc: l.desc, min: l.min, max: l.max, value: Number.isFinite(p.limits[l.key]) ? p.limits[l.key] : l.fallback(), custom: Number.isFinite(p.limits[l.key]) })),
    defaults: Object.fromEntries(KEYS.map(k => [k, typeof p.flags[k] === 'boolean' ? p.flags[k] : true])),
    restaurants: rs.map(r => ({ id: r._id, name: r.name, overrides: r.features || {} })),
  };
}
async function setDefaults({ flags, limits } = {}) {
  const f = cleanFlags(flags, false), set = Object.fromEntries(Object.entries(f).map(([k, v]) => [`flags.${k}`, v]));
  for (const l of LIMITS) if (limits?.[l.key] !== undefined) { const v = Number(limits[l.key]); if (!Number.isInteger(v) || v < l.min || v > l.max) throw new HttpError(400, `${l.name} must be a whole number from ${l.min} to ${l.max}`); set[`limits.${l.key}`] = v; }
  if (Object.keys(set).length) await cols.settings.updateOne({ _id: 'features' }, { $set: set }, { upsert: true });
  bust(); return adminView();
}
async function setOverrides(rid, flags = {}) { // null clears the restaurant's own setting (back to the default)
  const f = cleanFlags(flags, true), set = {}, unset = {};
  for (const [k, v] of Object.entries(f)) v === null ? (unset[`features.${k}`] = '') : (set[`features.${k}`] = v);
  const r = await cols.restaurants.findOne({ _id: Number(rid) }); if (!r) throw new HttpError(404, 'Restaurant not found');
  const ops = {}; if (Object.keys(set).length) ops.$set = set; if (Object.keys(unset).length) ops.$unset = unset;
  if (Object.keys(ops).length) await cols.restaurants.updateOne({ _id: r._id }, ops);
  return effectiveFor(r._id);
}
module.exports = { REGISTRY, KEYS, effective, effectiveFor, on, limit, gate, adminView, setDefaults, setOverrides };
