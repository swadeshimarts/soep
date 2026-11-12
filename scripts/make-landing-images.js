// Makes the small WebP pictures the home page uses, from the original JPEGs in public/img:
//   hero-<dish>.webp  640px plate photo for the hero        (was a 900px JPEG, 100-250 KB)
//   <dish>-s.webp     320px card photo for the demo cards    (was a 640px JPEG)
//   <dish>-t.webp     112px square for the round thumbnails and the scrolling strip (shown at 50px)
// Run again after changing a source photo:  node scripts/make-landing-images.js
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const DIR = path.join(__dirname, '..', 'public', 'img');
const heroes = fs.readdirSync(DIR).filter(f => /^hero-.+\.jpg$/.test(f)).map(f => f.slice(5, -4));
const dishes = fs.readdirSync(DIR).filter(f => /^[a-z]+\.jpg$/.test(f) && f !== 'table-scene.jpg').map(f => f.slice(0, -4));
(async () => {
  let before = 0, after = 0;
  const done = async (src, out, make, quality = 72) => { before += fs.statSync(src).size; await make(sharp(src)).webp({ quality, effort: 5 }).toFile(out); after += fs.statSync(out).size; };
  for (const h of heroes) await done(path.join(DIR, `hero-${h}.jpg`), path.join(DIR, `hero-${h}.webp`), s => s.resize(640, 640, { fit: 'cover' }), 68);
  for (const d of dishes) {
    await done(path.join(DIR, `${d}.jpg`), path.join(DIR, `${d}-s.webp`), s => s.resize(320, 214, { fit: 'cover', position: 'attention' }));
    await done(path.join(DIR, `${d}.jpg`), path.join(DIR, `${d}-t.webp`), s => s.resize(112, 112, { fit: 'cover', position: 'attention' }));
  }
  for (const l of ['food-lens-logo', 'food-lens-logo-white', 'food-lens-logo-dark']) { // the wordmarks: transparent WebP instead of PNG
    before += fs.statSync(path.join(DIR, `${l}.png`)).size;
    await sharp(path.join(DIR, `${l}.png`)).webp({ quality: 92, alphaQuality: 100, effort: 6 }).toFile(path.join(DIR, `${l}.webp`)); after += fs.statSync(path.join(DIR, `${l}.webp`)).size;
  }
  console.log(`${heroes.length} hero photos, ${dishes.length} dishes: ${(before / 1024).toFixed(0)} KB of JPEG -> ${(after / 1024).toFixed(0)} KB of WebP (some JPEGs are read twice)`);
})();
