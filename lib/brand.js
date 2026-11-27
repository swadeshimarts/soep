// The same app, two products. BRAND=grocery (set on the grocery site only) gives Grocery Lens: a green design, grocery wording and an online-shop home page.
// With BRAND unset nothing here does anything, so Food Lens is served exactly as before.
const GROCERY = process.env.BRAND === 'grocery';
const NAME = GROCERY ? 'Grocery Lens' : 'Swadeshi Marts';

// Colours: every red of the Food Lens design has a green partner. Applied to the styles, scripts and pages as they are sent.
const COLORS = [
  [/#ff1844/gi, '#16a34a'], [/#e00f37/gi, '#15803d'], [/#d10f38/gi, '#166534'], [/#fff0f3/gi, '#ecfdf3'], [/#fff0f2/gi, '#e8f8ee'],
  [/#ff6b81/gi, '#4ade80'], [/#8f0020/gi, '#14532d'], [/#c40d34/gi, '#15803d'],
  [/rgba\(\s*255\s*,\s*24\s*,\s*68\s*,/g, 'rgba(22,163,74,'], [/rgba\(\s*140\s*,\s*20\s*,\s*45\s*,/g, 'rgba(10,80,40,'],
  [/#fffaf6/gi, '#f6fbf7'], [/#f8efe9/gi, '#e9f4ec'], [/#fcf8f4/gi, '#f2f9f4'], [/#fff5e9/gi, '#eef8f1'],
];
// Pictures: the logo files have green twins (scripts/make-grocery-assets.js)
const IMAGES = [[/\/img\/food-lens-/g, '/img/grocery-lens-'], [/\/img\/apple-touch-icon\.png/g, '/img/grocery-apple-touch-icon.png']];

function skin(text, kind) {
  if (!GROCERY) return text;
  let out = text;
  for (const [re, to] of COLORS) out = out.replace(re, to);
  for (const [re, to] of IMAGES) out = out.replace(re, to);
  out = out.replace(/Food Lens/g, NAME);
  if (kind === 'html') out = out.replace('</head>', '<link rel="stylesheet" href="/grocery.css"><script src="/grocery.js" defer></script></head>'); // after the page's own styles, so it wins
  return out;
}
const THEME = GROCERY ? '#16a34a' : '#0b55b8'; // the colour a new store starts with
module.exports = { GROCERY, NAME, THEME, skin };
