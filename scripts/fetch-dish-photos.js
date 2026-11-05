// One-off helper: finds a real, openly licensed photo for every dish in the starter library (lib/catalog.js) on Wikimedia Commons
// (no key needed), never using the same photo twice, and saves it as public/img/dishes/<dish>.jpg (800x600, fits the 4:3 menu cards).
// The photographer, licence and page of every photo are written to public/img/dishes/CREDITS.txt (several licences ask for a credit).
// Run:   node scripts/fetch-dish-photos.js [--limit 20] [--redo "Dish name" ...]
// Safe to re-run: dishes that already have a photo are skipped. Afterwards open public/img/dishes/review.html to check each match.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
process.env.MONGODB_URI ||= 'mongodb://unused'; // the catalog module only needs this to load; nothing connects
const { CATALOG } = require('../lib/catalog');

const UA = { 'User-Agent': 'FoodLensMenuBot/1.0 (https://digital-menu.falfox.com; menu photo helper)' };
const LIMIT = process.argv.includes('--limit') ? Number(process.argv[process.argv.indexOf('--limit') + 1]) : Infinity;
const OUT = path.join(__dirname, '..', 'public', 'img', 'dishes'), INDEX = path.join(OUT, 'index.json');
fs.mkdirSync(OUT, { recursive: true });
const index = fs.existsSync(INDEX) ? JSON.parse(fs.readFileSync(INDEX, 'utf8')) : {}; // dish name -> { file, pexels_id, by, url }
const redo = process.argv.includes('--redo') ? process.argv.slice(process.argv.indexOf('--redo') + 1).filter(a => !/^--/.test(a)) : [];
for (const n of redo) delete index[n];
const used = new Set(Object.values(index).map(v => v.pexels_id));
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clean = s => s.replace(/\(.*?\)/g, '').replace(/\s+/g, ' ').trim(); // "Idli (2 pcs)" -> "Idli"
const sleep = ms => new Promise(r => setTimeout(r, ms));

const FREE = /^(cc0|public domain|pd|cc[ -]by([ -]sa)?[ -]\d)/i; // CC0, public domain, CC BY, CC BY-SA
const strip = h => String(h || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const BAD = /\b(stamp|map|logo|flag|poster|menu|restaurant|shop|stall|market|street|vendor|people|man|woman|girl|boy|kids?|chef|cooking|kitchen|packet|package|brand|ingredients?|plant|tree|flowers?|train|temple|building)\b/i;

async function search(q) {
  const url = 'https://commons.wikimedia.org/w/api.php?' + new URLSearchParams({ action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrsearch: `${q} filetype:bitmap`, gsrlimit: '30',
    prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1200' });
  for (let tries = 0; tries < 4; tries++) {
    const res = await fetch(url, { headers: UA });
    if (res.status === 429 || res.status >= 500) { await sleep(5000 * (tries + 1)); continue; }
    if (!res.ok) throw new Error(`Commons ${res.status}`);
    return Object.values((await res.json()).query?.pages || {}).map(p => {
      const i = p.imageinfo?.[0], m = i?.extmetadata || {};
      return i && { id: p.pageid, title: p.title.replace(/^File:/, ''), mime: i.mime, w: i.width, h: i.height, thumb: i.thumburl || i.url, link: i.descriptionurl,
        license: strip(m.LicenseShortName?.value), by: strip(m.Artist?.value) || 'Unknown', desc: strip(m.ImageDescription?.value).slice(0, 160), cats: strip(m.Categories?.value) };
    }).filter(Boolean);
  }
  throw new Error('Commons keeps refusing requests');
}
// the photo must say what the dish is: every word of 4+ letters in its name appears in the file name or description (strict), else the main word (loose)
function relevant(p, base, strict) {
  const words = base.toLowerCase().split(/[^a-z]+/).filter(w => w.length >= 3), hay = p.title.toLowerCase().replace(/[^a-z]+/g, " "); // the file name must name the dish
  if (!words.length) return hay.includes(base.toLowerCase());
  return strict ? words.every(w => hay.includes(w)) : hay.includes(words[words.length - 1]);
}
const usable = (p, base, strict) => /^image\/(jpeg|png)$/.test(p.mime) && p.w >= 700 && p.w >= p.h * 1.05 && p.w <= p.h * 2 && FREE.test(p.license) && !BAD.test(p.title) && relevant(p, base, strict);

(async () => {
  const names = [...new Set(Object.values(CATALOG).flat().map(d => d[0]))];
  let got = 0, missing = [];
  for (const name of names) {
    if (got >= LIMIT) break;
    if (index[name] && fs.existsSync(path.join(OUT, index[name].file))) continue;
    const base = clean(name);
    let pick = null;
    for (const strict of [true]) {
      for (const q of [`${base} food`, base, `${base} indian cuisine`]) {
        const hit = (await search(q)).find(p => !used.has(p.id) && usable(p, base, strict));
        await sleep(300);
        if (hit) { pick = hit; break; }
      }
      if (pick) break;
    }
    if (!pick) { missing.push(name); continue; }
    const dl = await fetch(pick.thumb, { headers: UA }); if (!dl.ok) { missing.push(name); await sleep(2000); continue; }
    const img = Buffer.from(await dl.arrayBuffer());
    const file = `${slug(name)}.jpg`;
    await sharp(img).resize(800, 600, { fit: 'cover', position: 'attention' }).jpeg({ quality: 78, mozjpeg: true }).toFile(path.join(OUT, file));
    used.add(pick.id); index[name] = { file, pexels_id: pick.id, by: pick.by, url: pick.link, license: pick.license, alt: pick.title };
    fs.writeFileSync(INDEX, JSON.stringify(index, null, 1)); got++;
    console.log(`✓ ${name}  <-  ${pick.title} (${pick.license})`);
    await sleep(500);
  }
  // a page to look through all the matches at once
  const cards = names.filter(n => index[n]).map(n => `<figure><img src="${index[n].file}" loading="lazy"><figcaption><b>${n}</b><br><small>${(index[n].alt || '').replace(/</g, '&lt;')}</small></figcaption></figure>`).join('');
  fs.writeFileSync(path.join(OUT, 'review.html'), `<!doctype html><meta charset="utf-8"><title>Dish photos</title><style>body{font:14px system-ui;margin:16px;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px}figure{margin:0}img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:10px}small{color:#666}</style>${cards}`);
  fs.writeFileSync(path.join(OUT, 'CREDITS.txt'), 'Dish photos from Wikimedia Commons (https://commons.wikimedia.org), each under the free licence shown (CC0 / public domain / CC BY / CC BY-SA). Credit: dish: author, licence, page.\n' + Object.entries(index).map(([n, v]) => `${n}: ${v.by}, ${v.license}, ${v.url}`).join('\n') + '\n');
  console.log(`\nSaved ${got} new photos. ${Object.keys(index).length}/${names.length} dishes have one.`);
  if (missing.length) console.log('No unused photo found for:', missing.join(', '));
})().catch(e => { console.error(e.message); process.exit(1); });
