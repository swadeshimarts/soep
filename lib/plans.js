// Pricing plans. They are stored in the database (edited by the admin under Setup control → Plans and pricing) and drive two things:
//  - the Pricing section of the website (prices, and the feature list worked out from what each plan includes), and
//  - what each restaurant can use: a restaurant on a plan gets exactly that plan's features (see lib/features.js).
// Prices are rupees per outlet per month excluding GST; `yearly` is the per-month price when billed yearly.
const { cols } = require('./db');
const { HttpError } = require('./service');

const BASIC = ['menu_search', 'menu_layout', 'menu_hours', 'hours', 'menu_contact', 'menu_wifi', 'contact_info'];
const STANDARD = [...BASIC, 'library', 'bulk_actions', 'qr_poster', 'branding', 'billing', 'bill_holds', 'bills_tax', 'menu_legal'];
const PROFESSIONAL = [...STANDARD, 'ordering', 'staff_team', 'table_qr', 'menu_track', 'online_payments', 'upi_pay', 'standee_requests'];
const PREMIUM = [...PROFESSIONAL, 'pos_machine', 'ar_models', 'menu_ar'];
const DEFAULTS = [
  { id: 'basic', name: 'Basic', tag: 'A digital menu for a single owner', monthly: 99, yearly: 79, includes: BASIC, extras: [] },
  { id: 'standard', name: 'Standard', tag: 'Billing and a polished menu', monthly: 599, yearly: 499, includes: STANDARD, extras: [] },
  { id: 'professional', name: 'Professional', popular: true, tag: 'Orders from the table, paid online', monthly: 1199, yearly: 999, includes: PROFESSIONAL, extras: [] },
  { id: 'premium', name: 'Premium', tag: 'POS machines, AR and priority support', monthly: 1899, yearly: 1599, includes: PREMIUM, extras: ['Priority support and set-up help'] },
];
// what every plan has, whatever it includes (not switchable)
const CORE = ['Digital menu with photos and prices', 'QR code for your menu', 'Unlimited dishes and categories', 'Hide or show a dish any time'];

let cache = null, cachedAt = 0;
async function load() {
  if (cache && Date.now() - cachedAt < 3000) return cache;
  let d = await cols.settings.findOne({ _id: 'plans' });
  if (!d) { await cols.settings.updateOne({ _id: 'plans' }, { $setOnInsert: { plans: DEFAULTS } }, { upsert: true }); d = await cols.settings.findOne({ _id: 'plans' }); }
  cache = d.plans; cachedAt = Date.now(); return cache;
}
const bust = () => { cache = null; };

async function save(input) {
  const KEYS = require('./features').KEYS;
  if (!Array.isArray(input) || !input.length || input.length > 8) throw new HttpError(400, 'Give between 1 and 8 plans');
  const ids = new Set(), out = [];
  for (const p of input) {
    const id = String(p.id || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20), name = String(p.name || '').trim().slice(0, 30);
    if (!id || !name) throw new HttpError(400, 'Every plan needs a name');
    if (ids.has(id)) throw new HttpError(400, `Two plans are called ${name}`); ids.add(id);
    const monthly = Number(p.monthly), yearly = Number(p.yearly);
    if (!Number.isFinite(monthly) || monthly < 0 || monthly > 1000000 || !Number.isFinite(yearly) || yearly < 0 || yearly > monthly) throw new HttpError(400, `${name}: the prices must be numbers, and the yearly price cannot be more than the monthly one`);
    const includes = [...new Set((p.includes || []).filter(k => KEYS.includes(k)))];
    out.push({ id, name, tag: String(p.tag || '').trim().slice(0, 80), popular: !!p.popular, monthly: Math.round(monthly), yearly: Math.round(yearly), includes, extras: (Array.isArray(p.extras) ? p.extras : []).map(x => String(x).trim().slice(0, 100)).filter(Boolean).slice(0, 6) });
  }
  if (out.filter(p => p.popular).length > 1) throw new HttpError(400, 'Only one plan can be marked as most popular');
  const used = await cols.restaurants.distinct('plan', { plan: { $nin: [null, ''] } }); // a plan a restaurant is on cannot be removed
  for (const u of used) if (!ids.has(u)) throw new HttpError(409, `Some restaurants are on the ${u} plan. Move them to another plan before removing it.`);
  await cols.settings.updateOne({ _id: 'plans' }, { $set: { plans: out } }, { upsert: true }); bust(); return out;
}

// The website cards: each plan lists what it adds over the one before it (or everything, when it is not a superset), worked out from the real features.
async function cards() {
  const plans = await load(), { REGISTRY } = require('./features'), pitch = k => REGISTRY.find(f => f.key === k)?.pitch;
  return plans.map((p, i) => {
    const prev = plans[i - 1], superset = prev && prev.includes.every(k => p.includes.includes(k));
    const keys = superset ? p.includes.filter(k => !prev.includes.includes(k)) : p.includes;
    const list = [...(i === 0 ? CORE : []), ...keys.map(pitch).filter(Boolean), ...(p.extras || [])];
    return { ...p, intro: i === 0 ? 'Everything you need for a digital menu' : superset ? `Everything in ${prev.name} +` : 'What is included', features: list };
  });
}
module.exports = { load, save, cards, bust, DEFAULTS, CORE };
