// Serving the app under a sub-path (BASE_URL=https://falfox.com/digital-menu). The pages, scripts and styles are written with
// root-relative links (/login, /api/v1/..., /style.css); when a base path is set they are given the prefix as they are sent.
const fs = require('fs');
const path = require('path');
const { BASE_PATH } = require('./config');
const brand = require('./brand');

const PUBLIC = path.join(__dirname, '..', 'public');
const TOP = 'api|login|admin|dashboard|staff|uploads|m|fonts|img|style\\.css|landing\\.css|landing\\.js|landing-grocery\\.css|landing-grocery\\.js|grocery\\.css|grocery\\.js|staff\\.js|order\\.js|lenis\\.min\\.js|app\\.js|menu-library\\.js|menu-manager\\.js';
const bare = BASE_PATH.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ATTR = new RegExp(`\\b(href|src|action)=(["'])/(?!/|${bare}/)`, 'g');   // href="/x"
const STRING = new RegExp(`(["'\`])/(?=(?:${TOP})\\b)`, 'g');                    // '/api/v1/...', `/login`
const CSS_URL = new RegExp(`url\\((["']?)/(?!/|${bare}/)`, 'g');                  // url(/fonts/x.woff2)

const prefix = text => (BASE_PATH ? text.replace(STRING, `$1${BASE_PATH}/`).replace(ATTR, `$1=$2${BASE_PATH}/`).replace(CSS_URL, `url($1${BASE_PATH}/`) : text);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

// Static pages, scripts and styles with the prefix applied. Anything else (fonts, swagger files) falls through to the normal handlers.
function assets(req, res, next) {
  const type = TYPES[path.extname(req.path)];
  if ((!BASE_PATH && !brand.GROCERY) || !type || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
  let file;
  try { file = path.join(PUBLIC, decodeURIComponent(req.path)); } catch { return next(); }
  if (!file.startsWith(PUBLIC + path.sep)) return next();
  fs.readFile(file, 'utf8', (err, text) => {
    if (err) return next();
    res.set({ 'Content-Type': type, 'Cache-Control': cacheControl(req, file) }).send(prefix(brand.skin(text, req.path.endsWith('.html') ? 'html' : '')));
  });
}

// Cache-busting: every script and stylesheet link in a page gets ?v=<when that file last changed>. A CDN or phone that keeps
// files for hours (Cloudflare's "Browser Cache TTL") then fetches the new file as soon as it changes, and only then.
function stamp(html) {
  return html.replace(/\b(src|href)="(\/[^"?#]+\.(?:js|css))"/g, (m, a, u) => {
    try { return `${a}="${u}?v=${Math.floor(fs.statSync(path.join(PUBLIC, u)).mtimeMs / 1000).toString(36)}${brand.GROCERY ? 'g' : ''}"`; } catch { return m; }
  });
}

// How long a browser or CDN may keep a file. Script and style links carry ?v=<change time> (see stamp), so those can be kept for
// a year: a changed file has a new link. Fonts never change. Pictures and the 3D viewer library are kept for a day (a week while revalidating).
function cacheControl(req, file) {
  if (/[\\/]fonts[\\/]/.test(file)) return 'public, max-age=31536000, immutable';
  if (/\.(js|css)$/.test(file) && req && req.query && req.query.v) return 'public, max-age=31536000, immutable';
  if (/[\\/]vendor[\\/]/.test(file)) return 'public, max-age=604800';
  if (/[\\/]img[\\/]/.test(file)) return 'public, max-age=86400, stale-while-revalidate=604800';
  return 'no-cache';
}

function sendPage(res, name) {
  return fs.readFile(path.join(PUBLIC, name), 'utf8', (err, text) => (err ? res.status(404).end() : res.type('html').set('Cache-Control', 'no-cache').send(prefix(stamp(brand.skin(text, 'html'))))));
}
module.exports = { BASE_PATH, prefix, stamp, cacheControl, assets, sendPage };
