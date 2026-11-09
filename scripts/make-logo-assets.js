// Builds the Food Lens logo files in public/img from the original logo image (transparent background, wordmark on the right of the mark).
//   node scripts/make-logo-assets.js path/to/logo.webp
// Makes: food-lens-logo.png (colour), food-lens-logo-dark.png (white text, for dark backgrounds), food-lens-logo-white.png (all white, for red / photo backgrounds),
//        food-lens-icon.png (colour mark), food-lens-icon-white.png (white mark), food-lens-icon-64.png (favicon), apple-touch-icon.png.
const sharp = require('sharp'), path = require('path');
const src = process.argv[2]; if (!src) { console.error('Usage: node scripts/make-logo-assets.js logo.webp'); process.exit(1); }
const OUT = path.join(__dirname, '..', 'public', 'img');
(async () => {
  const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, ink = (x, y) => { const i = (y * W + x) * 4; return data[i + 3] > 20 && (data[i] < 235 || data[i + 1] < 235 || data[i + 2] < 235); };
  let x0 = W, x1 = 0, y0 = H, y1 = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (ink(x, y)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  let gap = -1; for (let x = x0 + 100; x < x1 - 100; x++) { let any = false; for (let y = y0; y <= y1 && !any; y++) any = ink(x, y); if (!any) { gap = x; break; } } // first empty column after the mark
  const recolor = (buf, fn) => { const o = Buffer.from(buf); for (let i = 0; i < o.length; i += 4) { const [r, g, b] = fn(o[i], o[i + 1], o[i + 2]); o[i] = r; o[i + 1] = g; o[i + 2] = b; } return o; };
  const dark = (r, g, b) => (r < 110 && g < 110 && b < 110 ? [255, 255, 255] : [r, g, b]), white = () => [255, 255, 255];
  const crop = (buf, l, t, w, h) => sharp(buf, { raw: { width: W, height: H, channels: 4 } }).extract({ left: l, top: t, width: w, height: h });
  const pad = 14, L = x0 - pad, T = y0 - pad, WW = x1 - x0 + 2 * pad, HH = y1 - y0 + 2 * pad;
  const word = (name, fn) => crop(fn ? recolor(data, fn) : data, L, T, WW, HH).resize({ width: 720 }).png({ compressionLevel: 9 }).toFile(path.join(OUT, name));
  await word('food-lens-logo.png'); await word('food-lens-logo-dark.png', dark); await word('food-lens-logo-white.png', white);
  const iw = gap - x0 + 2 * pad, side = Math.max(iw, HH), icon = (fn) => crop(fn ? recolor(data, fn) : data, L, T, iw, HH).resize({ width: 400, height: 400, fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } });
  await icon().png({ compressionLevel: 9 }).toFile(path.join(OUT, 'food-lens-icon.png'));
  await icon(white).png({ compressionLevel: 9 }).toFile(path.join(OUT, 'food-lens-icon-white.png'));
  await icon().resize(64, 64).png().toFile(path.join(OUT, 'food-lens-icon-64.png'));
  await icon().resize(140, 140).extend({ top: 20, bottom: 20, left: 20, right: 20, background: '#ffffff' }).flatten({ background: '#ffffff' }).png().toFile(path.join(OUT, 'apple-touch-icon.png'));
  console.log('mark', x0, '-', gap, 'text', gap, '-', x1, 'box', WW, 'x', HH, 'side', side);
})();
