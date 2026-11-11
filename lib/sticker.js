// The approved QR sticker: the designed template with this restaurant's menu QR in the white QR card, and its logo at the top left,
// beside the Food Lens logo. The template is lib/assets/sticker-template.jpg (1254 x 1254); boxes below are in its pixels.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const QRCode = require('qrcode');
const { UPLOAD_DIR } = require('./config');

const TEMPLATE = path.join(__dirname, 'assets', 'sticker-template.jpg');
const SIZE = 1254, SCALE = 2;                        // drawn at twice the template size so the QR and logo are sharp for printing
const QR = { cx: 875, cy: 533, size: 344 };          // inside the white rounded QR card
const LOGO = { x: 70, y: 40, w: 515, h: 130 };       // the white area left of the divider, beside the Food Lens logo

async function render({ url, logo, width = SIZE * SCALE }) {
  const s = SCALE, qrPx = QR.size * s;
  const qr = await sharp(await QRCode.toBuffer(url, { margin: 0, width: qrPx, errorCorrectionLevel: 'Q', color: { dark: '#151515', light: '#ffffff' } }))
    .resize(qrPx, qrPx, { kernel: 'nearest' }).png().toBuffer();
  const layers = [{ input: qr, left: Math.round(QR.cx * s - qrPx / 2), top: Math.round(QR.cy * s - qrPx / 2) }];
  const file = logo && path.join(UPLOAD_DIR, path.basename(logo));
  if (file && fs.existsSync(file)) {
    const img = await sharp(file).resize(LOGO.w * s, LOGO.h * s, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } }).png().toBuffer();
    layers.push({ input: img, left: LOGO.x * s, top: LOGO.y * s });
  }
  let out = sharp(TEMPLATE).resize(SIZE * s, SIZE * s, { kernel: 'lanczos3' }).composite(layers);
  if (width < SIZE * s) out = sharp(await out.png().toBuffer()).resize(width);
  return out.png({ compressionLevel: 9 }).toBuffer();
}

module.exports = { render };
