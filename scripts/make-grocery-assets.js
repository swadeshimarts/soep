// Builds the Grocery Lens logo files in public/img (green twins of the food-lens-* files).   node scripts/make-grocery-assets.js
const sharp = require('sharp'), path = require('path');
const OUT = path.join(__dirname, '..', 'public', 'img');
const GREEN = '#16a34a', DEEP = '#14532d';
// the mark: a lens ring with a leaf in it
const mark = (bg, fg, leaf) => `<rect width="100" height="100" rx="26" fill="${bg}"/><circle cx="50" cy="50" r="27" fill="none" stroke="${fg}" stroke-width="7"/><path d="M37 62C36 44 50 33 68 33C68 51 59 64 41 63Z" fill="${fg}"/><path d="M39 61L58 42" stroke="${leaf}" stroke-width="3.2" stroke-linecap="round"/>`;
const grad = `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22c55e"/><stop offset="1" stop-color="#15803d"/></linearGradient></defs>`;
const icon = (bg, fg, leaf) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${grad}${mark(bg, fg, leaf)}</svg>`);
const word = (ink, accent, bg, fg, leaf) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#22c55e"/><stop offset="1" stop-color="#15803d"/></linearGradient></defs>${mark(bg, fg, leaf)}<text x="120" y="68" font-family="Montserrat, Poppins, Helvetica Neue, Arial, sans-serif" font-size="56" font-weight="800" letter-spacing="-1.5" fill="${ink}">Grocery <tspan fill="${accent}">Lens</tspan></text></svg>`);
(async () => {
  const png = (buf, file, w, h) => sharp(buf, { density: 300 }).resize(w, h, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png({ compressionLevel: 9 }).toFile(path.join(OUT, file));
  await png(word('#0f2a1a', GREEN, 'url(#g)', '#ffffff', '#15803d'), 'grocery-lens-logo.png', 720, 129);
  await png(word('#ffffff', '#4ade80', 'url(#g)', '#ffffff', '#15803d'), 'grocery-lens-logo-dark.png', 720, 129);
  await png(word('#ffffff', '#ffffff', 'rgba(255,255,255,0.22)', '#ffffff', '#16a34a'), 'grocery-lens-logo-white.png', 720, 129);
  await png(icon('url(#g)', '#ffffff', '#15803d'), 'grocery-lens-icon.png', 400, 400);
  await png(icon('rgba(255,255,255,0.0)', '#ffffff', '#16a34a'), 'grocery-lens-icon-white.png', 400, 400);
  await png(icon('url(#g)', '#ffffff', '#15803d'), 'grocery-lens-icon-64.png', 64, 64);
  await png(icon('url(#g)', '#ffffff', '#15803d'), 'grocery-apple-touch-icon.png', 180, 180);
  console.log('grocery logo files written to', OUT);
})();
