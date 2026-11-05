// One-off helper: finds a real photo for every dish in the starter library (lib/catalog.js) on Pexels (free licence, no attribution
// needed), never using the same photo twice, and saves it as public/img/dishes/<dish>.jpg (800x600, which fits the 4:3 menu cards).
// Needs a free Pexels API key in .env (PEXELS_API_KEY). Run:   node --env-file=.env scripts/fetch-dish-photos.js
// Safe to re-run: dishes that already have a photo are skipped; add --redo "Dish name" to fetch one again (it takes the next best match).
// Afterwards open public/img/dishes/review.html to check that each photo matches its dish, then commit the folder.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const { CATALOG } = require('../lib/catalog');

const KEY = process.env.PEXELS_API_KEY;
if (!KEY) { console.error('Set PEXELS_API_KEY in .env (free key: https://www.pexels.com/api/)'); process.exit(1); }
const OUT = path.join(__dirname, '..', 'public', 'img', 'dishes'), INDEX = path.join(OUT, 'index.json');
fs.mkdirSync(OUT, { recursive: true });
const index = fs.existsSync(INDEX) ? JSON.parse(fs.readFileSync(INDEX, 'utf8')) : {}; // dish name -> { file, pexels_id, by, url }
const redo = process.argv.includes('--redo') ? process.argv.slice(process.argv.indexOf('--redo') + 1) : [];
for (const n of redo) delete index[n];
const used = new Set(Object.values(index).map(v => v.pexels_id));
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clean = s => s.replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim(); // "Idli (2 pcs)" -> "Idli"
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function search(q) {
  const res = await fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&per_page=15&orientation=landscape`, { headers: { Authorization: KEY } });
  if (res.status === 429) { await sleep(60000); return search(q); }
  if (!res.ok) throw new Error(`Pexels ${res.status}`);
  return (await res.json()).photos || [];
}

(async () => {
  const names = [...new Set(Object.values(CATALOG).flat().map(d => d[0]))];
  let got = 0, missing = [];
  for (const name of names) {
    if (index[name] && fs.existsSync(path.join(OUT, index[name].file))) continue;
    const base = clean(name);
    let pick = null;
    for (const q of [`${base} indian food`, `${base} dish`, base]) { // most specific first
      const hit = (await search(q)).find(p => !used.has(p.id) && p.width >= 800 && p.width >= p.height);
      if (hit) { pick = hit; break; }
    }
    if (!pick) { missing.push(name); continue; }
    const img = Buffer.from(await (await fetch(pick.src.large2x || pick.src.large)).arrayBuffer());
    const file = `${slug(name)}.jpg`;
    await sharp(img).resize(800, 600, { fit: 'cover', position: 'attention' }).jpeg({ quality: 78, mozjpeg: true }).toFile(path.join(OUT, file));
    used.add(pick.id); index[name] = { file, pexels_id: pick.id, by: pick.photographer, url: pick.url, alt: pick.alt || '' };
    fs.writeFileSync(INDEX, JSON.stringify(index, null, 1)); got++;
    console.log(`✓ ${name}  <-  ${pick.alt || pick.url}`);
    await sleep(400);
  }
  // a page to look through all the matches at once
  const cards = names.filter(n => index[n]).map(n => `<figure><img src="${index[n].file}" loading="lazy"><figcaption><b>${n}</b><br><small>${(index[n].alt || '').replace(/</g, '&lt;')}</small></figcaption></figure>`).join('');
  fs.writeFileSync(path.join(OUT, 'review.html'), `<!doctype html><meta charset="utf-8"><title>Dish photos</title><style>body{font:14px system-ui;margin:16px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px}figure{margin:0}img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:10px}small{color:#666}</style>${cards}`);
  fs.writeFileSync(path.join(OUT, 'CREDITS.txt'), 'Dish photos from Pexels (https://www.pexels.com), used under the Pexels License (free to use, no attribution required).\n' + Object.entries(index).map(([n, v]) => `${n}: ${v.by} - ${v.url}`).join('\n') + '\n');
  console.log(`\nSaved ${got} new photos. ${Object.keys(index).length}/${names.length} dishes have one.`);
  if (missing.length) console.log('No unused photo found for:', missing.join(', '));
})().catch(e => { console.error(e.message); process.exit(1); });
