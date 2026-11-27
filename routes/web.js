// Page routes. The dashboards are static pages that talk to /api/v1; only the landing page is server-rendered.
const router = require('express').Router();
const svc = require('../lib/service');
const { prefix, stamp, sendPage } = require('../lib/basepath');

router.get('/', async (req, res, next) => res.render(require('../lib/brand').GROCERY ? 'landing-grocery' : 'landing-soep', { plans: await require('../lib/plans').cards().catch(() => []), contact: process.env.CONTACT_EMAIL || '', whatsapp: (process.env.WHATSAPP_NUMBER || '919840195428').replace(/\D/g, '') }, (err, html) => (err ? next(err) : res.send(prefix(stamp(html))))));
router.get('/login', (req, res) => sendPage(res, 'login.html'));
router.get('/admin', (req, res) => sendPage(res, 'admin.html'));
router.get('/api/docs', (req, res) => sendPage(res, 'api-docs.html'));
router.get('/dashboard', (req, res) => sendPage(res, 'dashboard.html'));
router.get('/staff', (req, res) => sendPage(res, 'staff.html'));
// The menu page loads its data from the API; a missing/inactive/expired menu gets a real 404 status.
router.get('/m/:slug', async (req, res) => { res.status(await svc.getMenu(req.params.slug) ? 200 : 404); sendPage(res, 'menu.html'); });

module.exports = router;
