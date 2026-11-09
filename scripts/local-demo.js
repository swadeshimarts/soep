// Runs Food Lens on your own computer with a throw-away database and sample data, to try the screens without touching real data.
//   node scripts/local-demo.js          then open http://localhost:3055
// Demo logins (local only, the data disappears when you stop it):  owner 9100000000 / secret12   admin admin@test.com / AdminPass123
// Needs the dev dependencies (npm install). Online payments and the AI features are off unless you export their keys first.
const os = require('os'), fs = require('fs'), path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'foodlens-demo-'));
process.env.ADMIN_EMAIL = 'admin@test.com'; process.env.ADMIN_PASSWORD = 'AdminPass123';
const PORT = 3055; process.env.BASE_URL = `http://localhost:${PORT}`; process.env.LOGIN_RATE_LIMIT = '10000';
(async () => {
  const { startMongo } = require('../tests/helpers'); await startMongo();
  const db = require('../lib/db'), app = require('../app'); await db.init();
  await require('../lib/catalog').seedCatalog();
  await new Promise(r => app.listen(PORT, r));
  const base = process.env.BASE_URL, j = async (m, u, b, t) => (await fetch(base + u, { method: m, headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }, body: b && JSON.stringify(b) })).json();
  const admin = (await j('POST', '/api/v1/auth/login', { identifier: 'admin@test.com', password: 'AdminPass123' })).token;
  await j('POST', '/api/v1/admin/restaurants', { name: 'Demo Cafe', mobile: '9100000000', password: 'secret12' }, admin);
  const owner = (await j('POST', '/api/v1/auth/login', { identifier: '9100000000', password: 'secret12' })).token;
  for (const [cat, dishes] of Object.entries({ Starters: ['Paneer Tikka', 'Gobi 65', 'Veg Cutlet'], Mains: ['Butter Chicken', 'Dal Tadka', 'Veg Biryani', 'Mutton Chukka'], Drinks: ['Masala Chai', 'Fresh Lime Soda'] })) {
    const c = await j('POST', '/api/v1/categories', { name: cat }, owner);
    for (const [k, n] of dishes.entries()) await j('POST', '/api/v1/items', { name: n, price: 60 + 40 * k, category_id: c.id, available: k !== 2 }, owner);
  }
  // A pretend Pine Labs machine, so the "Send to POS machine" screens can be tried without a real terminal: it approves the second time it is checked.
  const checks = new Map();
  require('../lib/pinelabs').setFetch(async (url, opts) => {
    const b = JSON.parse(opts.body), json = j => ({ ok: true, status: 200, json: async () => j });
    if (url.endsWith('/UploadBilledTransaction')) return json({ ResponseCode: 0, ResponseMessage: 'APPROVED', PlutusTransactionReferenceID: 7000 + checks.size + 1 });
    if (url.endsWith('/GetCloudBasedTxnStatus')) { const n = (checks.get(b.PlutusTransactionReferenceID) || 0) + 1; checks.set(b.PlutusTransactionReferenceID, n);
      return json(n < 2 ? { ResponseCode: 1001, ResponseMessage: 'TXN UPLOADED' } : { ResponseCode: 0, ResponseMessage: 'TXN APPROVED', TransactionData: [{ Tag: 'RRN', Value: '408012345678' }, { Tag: 'ApprovalCode', Value: 'A7K2Q9' }, { Tag: 'PaymentMode', Value: 'Card' }, { Tag: 'Card Type', Value: 'VISA' }, { Tag: 'Card Number', Value: '411111XXXXXX4321' }, { Tag: 'TID', Value: '55001' }] }); }
    return json({ ResponseCode: 0, ResponseMessage: 'CANCELLED' });
  });
  await j('PUT', '/api/v1/pinelabs/settings', { merchant_id: '1234', store_id: '77', security_token: 'demo-token', env: 'uat' }, owner);
  console.log(`\nFood Lens demo is running: ${base}\n  restaurant dashboard: ${base}/login  (mobile 9100000000)\n  admin console:        ${base}/login  (admin@test.com)\n  passwords are in scripts/local-demo.js\nThe Pine Labs POS machine is pretended here (it approves on the second check).\nPress Ctrl+C to stop.`);
})();
