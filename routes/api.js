// JSON API used by the dashboards (login cookie) and by external clients (bearer token).
// Handlers are async (MongoDB); Express 5 sends any thrown error to the error handler in app.js.
const express = require('express');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');
const { BASE_URL, BASE_PATH, SESSION_SECRET } = require('../lib/config');
const { upload, uploadModel, isGlb } = require('../lib/uploads');
const { optimizeGlb } = require('../lib/glbopt');
const model3d = require('../lib/model3d');
const features = require('../lib/features');
const gate = features.gate;
const { sign, verify } = require('../lib/token');
const svc = require('../lib/service');
const { HttpError } = svc;

const router = express.Router();
// photos arrive as base64 data URLs (resized in the browser first); webhooks keep the raw bytes for their signature check
router.use(express.json({ limit: '3mb', verify: (req, res, buf) => { if (req.originalUrl.includes('/webhooks/')) req.rawBody = buf; } }));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: Number(process.env.LOGIN_RATE_LIMIT) || 20, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Try again in 15 minutes.' },
});

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const sameOrigin = req => {
  const o = req.get('origin');
  if (!o) return true;
  try { return new URL(o).host === req.get('host'); } catch { return false; }
};

// Accepts either "Authorization: Bearer <token>" (API clients) or the login cookie (the dashboards).
// role: 'admin' | 'owner'
const auth = role => async (req, res, next) => {
  let u = null, viaCookie = false;
  const m = /^Bearer (.+)$/.exec(req.get('authorization') || '');
  if (m) {
    const p = verify(m[1], SESSION_SECRET);
    u = p && await svc.userIsActive(p.uid);
  } else if (req.session?.user) {
    u = await svc.userIsActive(req.session.user.id);
    viaCookie = !!u;
  }
  if (!u) throw new HttpError(401, 'Missing, invalid or expired login');
  // cookie-authenticated writes must come from this site (defence in depth on top of SameSite=Lax)
  if (viaCookie && !SAFE.has(req.method) && !sameOrigin(req)) throw new HttpError(403, 'Cross-site request blocked');
  if (role && !(Array.isArray(role) ? role.includes(u.role) : u.role === role)) throw new HttpError(403, 'Forbidden');
  req.user = u;
  next();
};
const rid = req => req.user.restaurant_id;
const id = req => Number(req.params.id);
// A photo is either a multipart upload (field "image") or a base64 data URL in the JSON body.
const photo = req => req.file?.filename || (typeof req.body.image === 'string' && req.body.image.startsWith('data:') ? svc.saveImageData(req.body.image) : null);

// ---- docs ----
router.get('/openapi.json', (req, res) => res.json({ ...require('../lib/openapi'), servers: [{ url: `${BASE_PATH}/api/v1` }] }));

// ---- public ----
router.get('/public/menu/:slug', async (req, res) => {
  const m = await svc.getMenu(req.params.slug);
  if (!m) throw new HttpError(404, 'Menu not available');
  const r = m.restaurant;
  res.set('Cache-Control', 'public, max-age=30');
  const f = await features.effective(r), call = (v) => (f.menu_contact ? v : ''); // what the admin switched off is simply not sent to the guest
  res.json({
    restaurant: {
      name: r.name, slug: r.slug, tagline: r.tagline, theme_color: r.theme_color, city: r.city, address: r.address,
      phone: call(r.contact_phone), logo: r.logo ? `${BASE_PATH}/uploads/${r.logo}` : null,
      email: call(r.public_email || ''), whatsapp: call(r.whatsapp || ''), maps_url: call(r.maps_url || ''), instagram: call(r.instagram || ''), website: call(r.website || ''),
      wifi_name: f.menu_wifi ? r.wifi_name || '' : '', wifi_password: f.menu_wifi ? r.wifi_password || '' : '',
      gst_number: f.menu_legal ? r.gst_number || '' : '', fssai_number: f.menu_legal ? r.fssai_number || '' : '', hours: f.menu_hours ? r.hours || null : null,
      gst_percent: f.bills_tax && !r.tax_inclusive ? r.gst_percent || 0 : 0, service_percent: f.bills_tax && !r.tax_inclusive ? r.service_percent || 0 : 0,
      grocery: require('../lib/brand').GROCERY, delivery_pins: r.delivery_pins || [],
      ordering: !!r.ordering_enabled && f.ordering, table_count: r.table_count || 0, pay_online: !!(r.rzp_key_id && r.rzp_secret_enc) && f.online_payments && f.ordering, upi: f.ordering && f.upi_pay ? require('../lib/upi').forGuest(r) : null, pay_mode: r.pay_mode === 'now' ? 'now' : 'later', order_type: r.order_type === 'counter' ? 'counter' : 'table',
      features: { search: f.menu_search, layout: f.menu_layout, ar: f.menu_ar, track: f.menu_track && f.ordering },
    },
    categories: m.sections.map(s => ({ id: s.id, name: s.name, items: s.items.map(i => { const o = svc.itemOut(i); return f.menu_ar ? o : { ...o, model: null }; }) })),
  });
});

// ---- auth ----
// Token login for API clients. `identifier` = email or mobile number (`email` accepted as an alias).
router.post('/auth/login', loginLimiter, async (req, res) => {
  const u = await svc.authenticate(req.body.identifier ?? req.body.email, req.body.password);
  res.json({ token: sign({ uid: u.id }, SESSION_SECRET), expires_in: 12 * 3600, user: svc.publicUser(u) });
});
// Cookie login for the dashboards.
router.post('/auth/session', loginLimiter, async (req, res, next) => {
  const u = await svc.authenticate(req.body.identifier ?? req.body.email, req.body.password);
  req.session.regenerate(err => {
    if (err) return next(err);
    req.session.user = { id: u.id };
    res.json({ role: u.role, user: svc.publicUser(u) });
  });
});
router.delete('/auth/session', (req, res) => {
  const done = () => { res.clearCookie('sid', { path: BASE_PATH || '/' }); res.status(204).end(); };
  req.session ? req.session.destroy(done) : done();
});
router.get('/auth/me', auth(), async (req, res) => res.json({ user: await svc.profileOut(req.user) }));
router.post('/auth/password', auth(), async (req, res) => {
  await svc.changePassword(req.user.id, req.body.current_password, req.body.new_password);
  res.status(204).end();
});

// Categories and items: the same operations for an owner (their own restaurant) and for the admin (any restaurant,
// under /admin/restaurants/:id). `restaurantOf(req)` says which restaurant the request is about.
function menuRoutes(r, restaurantOf) {
  const ref = req => Number(req.params.ref);
  r.get('/categories', async (req, res) => res.json({ categories: await svc.listCategories(restaurantOf(req)) }));
  r.post('/categories', async (req, res) => res.status(201).json(await svc.createCategory(restaurantOf(req), req.body.name)));
  r.put('/categories/:ref', async (req, res) => res.json(await svc.renameCategory(restaurantOf(req), ref(req), req.body.name)));
  r.delete('/categories/:ref', async (req, res) => { await svc.deleteCategory(restaurantOf(req), ref(req)); res.status(204).end(); });

  // Items accept JSON (photo as a data URL) or multipart/form-data (field "image").
  r.get('/items', async (req, res) => res.json({ items: (await svc.listItems(restaurantOf(req), Number(req.query.category_id) || null)).map(svc.itemOut), model3d: model3d.enabled() && (req.user.role === 'admin' || await features.on(restaurantOf(req), 'ar_models')) }));
  // With "make_3d" ticked, a new or changed photo is turned into a 3D model in the background (see lib/model3d.js).
  const with3d = async (req, rid, saved, newPhoto) => {
    const wants = req.body.make_3d === true || req.body.make_3d === 'true' || req.body.make_3d === 'on';
    if (!wants || !model3d.enabled() || !saved.image || !(await features.on(rid, 'ar_models'))) return saved;
    if (!newPhoto && (saved.model || saved.model_status === 'processing')) return saved;
    try { await model3d.start(rid, saved.id); } catch (e) { console.error('3D model not started:', e.message); }
    return svc.getItem(rid, saved.id);
  };
  r.post('/items', upload.single('image'), async (req, res) => {
    const rid = restaurantOf(req), p = photo(req);
    res.status(201).json(svc.itemOut(await with3d(req, rid, await svc.saveItem(rid, req.body, p), !!p)));
  });
  r.get('/items/:ref', async (req, res) => res.json(svc.itemOut(await svc.getItem(restaurantOf(req), ref(req)))));
  r.put('/items/:ref', upload.single('image'), async (req, res) => {
    const rid = restaurantOf(req), p = photo(req);
    res.json(svc.itemOut(await with3d(req, rid, await svc.saveItem(rid, { ...req.body, id: ref(req) }, p), !!p)));
  });
  // The dashboard polls this while a 3D model is being made; each call also finishes the job when the model is ready.
  r.get('/items/:ref/model/job', gate('ar_models'), async (req, res) => { res.set('Cache-Control', 'no-store'); await model3d.settleItem(restaurantOf(req), ref(req)); res.json(svc.itemOut(await svc.getItem(restaurantOf(req), ref(req)))); });
  r.patch('/items/:ref/availability', async (req, res) => {
    const a = req.body.available;
    res.json(svc.itemOut(await svc.setItemAvailable(restaurantOf(req), ref(req), a === undefined ? undefined : (a === true || a === 'true' || a === 1 || a === '1'))));
  });
  // "Select all" + delete in the dish list: removes many dishes (with their photos and 3D models) in one call.
  r.post('/items/bulk-delete', gate('bulk_actions'), async (req, res) => {
    const ids = [...new Set(Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : [])];
    if (!ids.length || ids.length > 1000) throw new HttpError(400, 'Choose between 1 and 1000 items to delete');
    let deleted = 0;
    for (const id of ids) { try { await svc.deleteItem(restaurantOf(req), id); deleted++; } catch (e) { if (e.status !== 404) throw e; } }
    res.json({ deleted });
  });
  // "Hide selected" / "Show selected" in the dish list: one call for many dishes.
  r.post('/items/bulk-availability', gate('bulk_actions'), async (req, res) => {
    const ids = [...new Set(Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : [])];
    if (!ids.length || ids.length > 1000) throw new HttpError(400, 'Choose between 1 and 1000 items');
    if (typeof req.body.available !== 'boolean') throw new HttpError(400, 'Say whether to show or hide them');
    const r2 = await require('../lib/db').cols.items.updateMany({ restaurant_id: restaurantOf(req), _id: { $in: ids } }, { $set: { available: req.body.available } });
    res.json({ updated: r2.matchedCount });
  });
  // The "Generate 3D model" button: starts the job for a saved dish that has a photo.
  r.post('/items/:ref/model/generate', gate('ar_models'), async (req, res) => { await model3d.start(restaurantOf(req), ref(req)); res.json(svc.itemOut(await svc.getItem(restaurantOf(req), ref(req)))); });
  // The 3D model (.glb) shown in the guest menu's "View in AR". Sent as multipart/form-data, field "model".
  r.post('/items/:ref/model', gate('ar_models'), uploadModel.single('model'), async (req, res) => {
    if (!req.file) throw new HttpError(400, 'Please choose a .glb 3D model file');
    if (isGlb(req.file.filename)) await optimizeGlb(req.file.filename); // lighter for phones; the real check follows in setItemModel
    res.json(svc.itemOut(await svc.setItemModel(restaurantOf(req), ref(req), req.file.filename)));
  });
  r.delete('/items/:ref/model', gate('ar_models'), async (req, res) => res.json(svc.itemOut(await svc.setItemModel(restaurantOf(req), ref(req), null))));
  r.delete('/items/:ref', async (req, res) => { await svc.deleteItem(restaurantOf(req), ref(req)); res.status(204).end(); });

  // "Add menu": browse what other restaurants publish and copy dishes / categories into this one
  r.get('/library/categories', gate('library'), async (req, res) => res.json({ categories: await svc.libraryCategories(restaurantOf(req)) }));
  r.get('/library/items', gate('library'), async (req, res) => res.json(await svc.libraryItems(restaurantOf(req), req.query)));
  r.post('/library/import', gate('library'), async (req, res) => res.json(await svc.importFromLibrary(restaurantOf(req), req.body)));
}

// ---- QR standees: printed table stands ordered by a restaurant, paid online, fulfilled by Food Lens ----
const standee = require('../lib/standee');

const admin = express.Router();
admin.use(auth('admin'));
admin.get('/summary', async (req, res) => res.json(await svc.summary()));
admin.get('/restaurants', async (req, res) => res.json({ restaurants: (await svc.listRestaurants()).map(svc.restaurantOut) }));
admin.post('/restaurants', async (req, res) => res.status(201).json(svc.restaurantOut(await svc.createRestaurant(req.body))));
admin.get('/restaurants/:id', async (req, res) => res.json(svc.restaurantOut(await svc.getRestaurant(id(req)))));
admin.patch('/restaurants/:id', async (req, res) => res.json(svc.restaurantOut(await svc.updateRestaurant(id(req), req.body))));
admin.post('/restaurants/:id/password', async (req, res) => { await svc.resetOwnerPassword(id(req), req.body.password); res.status(204).end(); });
// Generate a fresh password for the owner and return it (the only time it is returned unprompted).
admin.post('/restaurants/:id/reset-password', async (req, res) => {
  const r = await svc.getRestaurant(id(req));
  const password = svc.generatePassword();
  await svc.resetOwnerPassword(r.id, password);
  res.json({ mobile: r.mobile, email: r.email, password });
});
// The password the admin set for this owner (stored encrypted); null if the owner changed it themselves.
admin.post('/restaurants/:id/reveal-password', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ password: await svc.revealOwnerPassword(id(req)) });
});
// ---- pricing plans: prices and what each plan includes (also shown on the website) ----
admin.get('/plans', async (req, res) => res.json({ plans: await require('../lib/plans').load(), registry: features.REGISTRY.map(({ key, name, area, group }) => ({ key, name, area, group })) }));
admin.put('/plans', async (req, res) => res.json({ plans: await require('../lib/plans').save(req.body.plans) }));
// ---- the cities offered when onboarding a restaurant ----
admin.get('/cities', async (req, res) => res.json({ cities: await require('../lib/cities').list() }));
admin.put('/cities', async (req, res) => res.json({ cities: await require('../lib/cities').save(req.body.cities) }));
// ---- setup control: which features each restaurant has ----
admin.get('/setup', async (req, res) => res.json(await features.adminView()));
admin.put('/setup', async (req, res) => res.json(await features.setDefaults(req.body)));
admin.put('/restaurants/:id/features', async (req, res) => res.json({ features: await features.setOverrides(id(req), req.body.features), view: await features.adminView() }));
admin.get('/standee-products', async (req, res) => res.json({ products: await standee.catalog() }));
admin.post('/standee-products', async (req, res) => res.status(201).json(await standee.createProduct(req.body)));
admin.put('/standee-products/:id', async (req, res) => res.json(await standee.updateProduct(id(req), req.body)));
admin.delete('/standee-products/:id', async (req, res) => { await standee.deleteProduct(id(req)); res.status(204).end(); });
admin.get('/standee-orders', async (req, res) => res.json({ orders: await standee.listAll() }));
admin.patch('/standee-orders/:id', async (req, res) => res.json(await standee.setStatus(id(req), req.body.status)));
// the restaurant's menu QR at print quality, for making the standee
admin.get('/standee-orders/:id/qr.png', async (req, res) => {
  const o = await require('../lib/db').cols.standees.findOne({ _id: id(req) }); if (!o) throw new HttpError(404, 'Request not found');
  const r = await svc.getRestaurant(o.restaurant_id);
  res.type('png').set('Content-Disposition', `attachment; filename="${r.slug}-menu-qr.png"`);
  res.send(await QRCode.toBuffer(`${BASE_URL}/m/${r.slug}`, { width: 1600, margin: 2, errorCorrectionLevel: 'H' }));
});
// the approved QR sticker for this restaurant (needs its logo): ?size= for a smaller preview, ?download=1 to save it
admin.get('/restaurants/:id/sticker.png', async (req, res) => {
  const r = await svc.getRestaurant(id(req));
  if (!r.logo) throw new HttpError(400, 'Upload the restaurant\'s logo first');
  const width = Math.min(Math.max(Number(req.query.size) || 2508, 300), 2508);
  res.type('png').set('Cache-Control', 'no-store');
  if (req.query.download) res.set('Content-Disposition', `attachment; filename="${r.slug}-qr-sticker.png"`);
  res.send(await require('../lib/sticker').render({ url: `${BASE_URL}/m/${r.slug}`, logo: r.logo, width }));
});
// ---- demo team: marketing members who show the restaurant dashboard (see lib/demo.js) ----
const demo = require('../lib/demo');
admin.get('/demo-members', async (req, res) => res.json({ members: await demo.list(), staff_password: demo.STAFF_PASSWORD }));
admin.post('/demo-members', async (req, res) => res.status(201).json(await demo.create(req.body)));
admin.patch('/demo-members/:id', async (req, res) => res.json(await demo.update(id(req), req.body)));
admin.post('/demo-members/:id/reset', async (req, res) => res.json(await demo.reset(id(req))));
admin.post('/demo-members/:id/reveal-password', async (req, res) => res.json({ password: await demo.revealPassword(id(req)) }));
admin.delete('/demo-members/:id', async (req, res) => { await demo.remove(id(req)); res.status(204).end(); });
admin.delete('/restaurants/:id', async (req, res) => { await svc.deleteRestaurant(id(req)); res.status(204).end(); });
// Manage a restaurant's menu on its behalf (what the "Manage menu" button in the admin console uses).
const adminMenu = express.Router({ mergeParams: true });
adminMenu.use(async (req, res, next) => { await svc.getRestaurant(Number(req.params.id)); next(); }); // 404 for an unknown restaurant
menuRoutes(adminMenu, req => Number(req.params.id));
admin.use('/restaurants/:id', adminMenu);
router.use('/admin', admin);

// ---- ordering: customers (order token), staff roles, owner setup ----
router.use(require('./orders')(auth));

// ---- restaurant owner ----
const owner = express.Router();
owner.use(auth('owner'));
owner.get('/restaurant', async (req, res) => { const r = await svc.getRestaurant(rid(req)); res.json({ ...svc.restaurantOut(r), plan_name: r.plan ? (await require('../lib/plans').load()).find(p => p.id === r.plan)?.name || '' : '', features: await features.effective(await require('../lib/db').cols.restaurants.findOne({ _id: rid(req) })) }); });
// the presenter puts their own demo restaurant back to the sample information before a demo
owner.post('/demo/reset', async (req, res) => {
  if (!(await demo.isDemo(rid(req)))) throw new HttpError(403, 'Only a demo restaurant can be reset');
  const u = await require('../lib/db').cols.users.findOne({ restaurant_id: rid(req), role: 'owner', marketing: true });
  if (!u) throw new HttpError(403, 'Only a demo restaurant can be reset');
  await demo.reset(u._id); res.json({ ok: true });
});
owner.patch('/restaurant', async (req, res) => res.json(svc.restaurantOut(await svc.updateProfile(rid(req), req.body))));

menuRoutes(owner, rid);

owner.get('/standee/designs', gate('standee_requests'), async (req, res) => res.json({ designs: await standee.catalog(), online: standee.enabled() }));
owner.get('/standee/orders', gate('standee_requests'), async (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ orders: await standee.listFor(rid(req)) }); });
owner.post('/standee/orders', gate('standee_requests'), async (req, res) => res.status(201).json(await standee.create(rid(req), req.body)));
owner.post('/standee/orders/:id/confirm', gate('standee_requests'), async (req, res) => res.json(await standee.confirm(rid(req), id(req), req.body)));
owner.get('/qr.png', async (req, res) => {
  const r = await svc.getRestaurant(rid(req));
  res.type('png').set('Content-Disposition', req.query.download ? `attachment; filename="${r.slug}-menu-qr.png"` : 'inline');
  // level H survives ~30% damage: use it when a logo will cover the middle of the code
  const level = ['L', 'M', 'Q', 'H'].includes(String(req.query.level).toUpperCase()) ? String(req.query.level).toUpperCase() : 'M';
  res.send(await QRCode.toBuffer(`${BASE_URL}/m/${r.slug}`, { width: Math.min(Math.max(Number(req.query.size) || 800, 128), 2048), margin: 2, errorCorrectionLevel: level }));
});
router.use('/', owner);

router.use((req, res) => res.status(404).json({ error: 'Not found' }));

module.exports = router;
