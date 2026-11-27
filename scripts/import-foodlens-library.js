// One-off: copy the menus (categories, dishes, photos) of the Food Lens app into THIS app's "Menu Library" (the hidden
// food-lens-library restaurant), so the admin holds them and any restaurant can add dishes from "Add menu".
// Reads the Food Lens env file for its database and photo folder; never changes Food Lens. Dry run unless --apply.
//
//   node scripts/import-foodlens-library.js            (dry run: only counts)
//   node scripts/import-foodlens-library.js --apply    (copies; safe to run again, matches by category + dish name)
//
// Run on the server, from /opt/swadeshimarts, with this app's env loaded:  node --env-file=/etc/swadeshimarts/env scripts/...
const fs = require('fs');
const path = require('path');
const { MongoClient } = require('mongodb');

const SRC_ENV = process.env.SRC_ENV || '/etc/digital-menu/env';
const APPLY = process.argv.includes('--apply');
const env = Object.fromEntries(fs.readFileSync(SRC_ENV, 'utf8').split('\n').map(l => l.match(/^([A-Z0-9_]+)="?(.*?)"?\s*$/)).filter(Boolean).map(m => [m[1], m[2]]));
const SRC_URI = env.MONGODB_URI, SRC_DB = env.MONGODB_DB || 'digitalmenu', SRC_UPLOADS = path.join(env.DATA_DIR || '/var/lib/digital-menu', 'uploads');
const DST_URI = process.env.MONGODB_URI, DST_DB = process.env.MONGODB_DB;
const DST_UPLOADS = path.join(process.env.DATA_DIR || './data', 'uploads');
const SLUG = 'food-lens-library';
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

(async () => {
  if (!SRC_URI || !DST_URI) throw new Error('Missing MONGODB_URI (source env file or this app\'s env)');
  const src = new MongoClient(SRC_URI), dst = new MongoClient(DST_URI);
  await src.connect(); await dst.connect();
  const s = src.db(SRC_DB), d = dst.db(DST_DB);
  const lib = await d.collection('restaurants').findOne({ slug: SLUG });
  if (!lib) throw new Error('Library restaurant not found here: start this app once first');

  const rests = (await s.collection('restaurants').find({}).toArray()).filter(r => !/^demo-/.test(r.slug || '') && !/\(Demo\)/i.test(r.name || ''));
  const nextId = async (name) => (await d.collection('counters').findOneAndUpdate({ _id: name }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' })).seq;
  const cats = new Map((await d.collection('categories').find({ restaurant_id: lib._id }).toArray()).map(c => [c.name, c._id]));
  const have = new Set((await d.collection('items').find({ restaurant_id: lib._id }).toArray()).map(i => `${i.category_id}|${i.name.toLowerCase()}`));
  let sort = (await d.collection('categories').find({ restaurant_id: lib._id }).sort({ sort: -1 }).limit(1).next())?.sort ?? 0;
  let seen = 0, added = 0, dup = 0, photos = 0, noPhoto = 0;

  for (const r of rests) {
    const rcats = new Map((await s.collection('categories').find({ restaurant_id: r._id }).toArray()).map(c => [c._id, c.name]));
    const items = await s.collection('items').find({ restaurant_id: r._id }).toArray();
    console.log(`${r.name} (${r.slug}): ${items.length} dishes`);
    for (const it of items) {
      seen++;
      const catName = rcats.get(it.category_id) || 'Other';
      let cid = cats.get(catName);
      if (!cid) { if (APPLY) { cid = await nextId('categories'); await d.collection('categories').insertOne({ _id: cid, restaurant_id: lib._id, name: catName, sort: ++sort }); } else cid = `new:${catName}`; cats.set(catName, cid); }
      const key = `${cid}|${String(it.name).toLowerCase()}`;
      if (have.has(key)) { dup++; continue; }
      have.add(key);
      let image = null;
      if (it.image) {
        const from = path.join(SRC_UPLOADS, path.basename(it.image));
        if (fs.existsSync(from)) { image = `fl-${path.basename(it.image)}`; photos++; if (APPLY) { fs.mkdirSync(DST_UPLOADS, { recursive: true }); fs.copyFileSync(from, path.join(DST_UPLOADS, image)); } } else noPhoto++;
      }
      added++;
      if (APPLY) await d.collection('items').insertOne({ _id: await nextId('items'), restaurant_id: lib._id, category_id: cid, name: it.name, description: it.description || '', price: it.price, image, available: true, created_at: now() });
    }
  }
  console.log(`\n${APPLY ? 'COPIED' : 'DRY RUN'}: ${seen} dishes seen, ${added} ${APPLY ? 'added' : 'would be added'}, ${dup} already in the library, ${photos} photos, ${noPhoto} photo files missing`);
  await src.close(); await dst.close();
})().catch(e => { console.error(e.message); process.exit(1); });
