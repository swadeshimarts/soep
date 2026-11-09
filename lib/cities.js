// The cities a restaurant can be onboarded in. The admin controls the list (Setup control → Cities); onboarding offers it as a dropdown.
const { cols } = require('./db');
const { HttpError } = require('./service');

const STARTER = ['Ahmedabad', 'Bengaluru', 'Chennai', 'Coimbatore', 'Delhi', 'Hyderabad', 'Jaipur', 'Kochi', 'Kolkata', 'Lucknow', 'Madurai', 'Mumbai', 'Pune', 'Salem', 'Tiruchirappalli', 'Tirunelveli', 'Vellore'];
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

async function list() {
  const d = await cols.settings.findOne({ _id: 'cities' });
  if (d) return d.list;
  await cols.settings.updateOne({ _id: 'cities' }, { $setOnInsert: { list: STARTER } }, { upsert: true }); // first read: the starter list
  return (await cols.settings.findOne({ _id: 'cities' })).list;
}
async function save(input) {
  const seen = new Set(), out = [];
  for (const c of Array.isArray(input) ? input : []) { const v = clean(c); if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); } }
  if (out.length > 300) throw new HttpError(400, 'At most 300 cities');
  out.sort((a, b) => a.localeCompare(b));
  await cols.settings.updateOne({ _id: 'cities' }, { $set: { list: out } }, { upsert: true });
  return out;
}
// A city typed or chosen for a restaurant must be on the list (a restaurant keeps a city that was later removed from it, until it is changed).
async function check(city, current = '') {
  city = clean(city);
  if (!city || city.toLowerCase() === clean(current).toLowerCase()) return city;
  const l = await list();
  const hit = l.find(c => c.toLowerCase() === city.toLowerCase());
  if (!hit) throw new HttpError(400, 'Please choose the city from the list. The admin can add cities under Setup control.');
  return hit;
}
module.exports = { list, save, check };
