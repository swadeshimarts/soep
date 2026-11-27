// Shared helpers for the login, admin, dashboard and menu pages (talks to /api/v1 with the login cookie).
// ---- loading feedback: a progress bar while any request runs, a spinner on the button that was pressed ----
let inflight = 0, apiStarts = 0, barTimer;
const loadStart = () => { inflight++; apiStarts++; clearTimeout(barTimer); barTimer = setTimeout(() => document.documentElement.classList.add('is-loading'), 120); }; // short requests never flash the bar
const loadEnd = () => { inflight = Math.max(0, inflight - 1); if (!inflight) { clearTimeout(barTimer); document.documentElement.classList.remove('is-loading'); document.dispatchEvent(new Event('api-idle')); } };
document.body.insertAdjacentHTML('beforeend', '<div class="loadbar" aria-hidden="true"></div>');
// Any form submit: show a spinner on its button until the request(s) it started finish.
document.addEventListener('submit', (e) => {
  const btn = e.submitter || e.target.querySelector('button:not([type=button])');
  if (!btn || btn.classList.contains('btn-loading')) return;
  const before = apiStarts, timers = [];
  const done = () => { btn.classList.remove('btn-loading'); document.removeEventListener('api-idle', onIdle); timers.forEach(clearTimeout); };
  const onIdle = () => { if (apiStarts > before) done(); };
  btn.classList.add('btn-loading'); document.addEventListener('api-idle', onIdle);
  timers.push(setTimeout(() => { if (apiStarts === before) done(); }, 700), setTimeout(done, 30000)); // nothing was sent (e.g. a client-side check failed) / safety net
}, true);
// grey placeholder shapes shown while a screen's data is on its way
const skelRows = (n = 5) => Array.from({ length: n }, () => '<div class="skel skel-row"></div>').join('');
const skelCards = (n = 6) => Array.from({ length: n }, () => '<div class="skel skel-card"></div>').join('');
const skelStats = (n = 4) => Array.from({ length: n }, () => '<div class="skel skel-stat"></div>').join('');

function api(path, method = 'GET', body) { loadStart(); return rawApi(path, method, body).finally(loadEnd); }
async function rawApi(path, method = 'GET', body) {
  const res = await fetch(path, { method, credentials: 'same-origin', headers: body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}, body: body ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // session ended (logged out elsewhere, or the restaurant was deactivated): go back to the login page
    if (res.status === 401 && !path.includes('/auth/session') && !path.includes('/public/')) location.href = '/login';
    const e = new Error(data.error || 'Request failed'); e.status = res.status; e.data = data; throw e; // data.order = the order as it is now, on a 409 conflict
  }
  return data;
}
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// prices are rupees: 249.5 -> ₹249.50, 250 -> ₹250
const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
const money = (n) => '₹' + Number(n || 0).toLocaleString('en-IN');

function toast(msg) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 2600);
}
async function requireRole(role) {
  try { const { user } = await api('/api/v1/auth/me'); if (user.role !== role) throw new Error('role'); return user; }
  catch { location.href = '/login'; await new Promise(() => {}); }
}
async function logout() { try { await api('/api/v1/auth/session', 'DELETE'); } catch {} location.href = '/login'; }

// Profile menu: who is signed in (name + designation); tapping it opens a popup with the details, Change password and Log out.
function mountProfile(user, { before, into } = {}) {
  const ini = (user.name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
  const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'profile-btn'; btn.setAttribute('aria-label', `Profile: ${user.name}`);
  btn.innerHTML = `<i class="pf-av">${esc(ini)}</i><span class="pf-tx"><b>${esc(user.name || 'Profile')}</b><small>${esc(user.designation || '')}</small></span>`;
  if (before) before.parentNode.insertBefore(btn, before); else into.appendChild(btn);
  btn.addEventListener('click', () => {
    const login = user.email || user.mobile || '';
    const m = openModal({ title: 'My profile', html: `<div class="pf-card"><i class="pf-av big">${esc(ini)}</i><div><b>${esc(user.name || '')}</b><span>${esc(user.designation || '')}</span>${user.restaurant_name ? `<small>${esc(user.restaurant_name)}</small>` : ''}${login ? `<small>Login: ${esc(login)}</small>` : ''}</div></div>
      <form id="pfPw" autocomplete="off"><h4 style="margin:18px 0 6px">Change password</h4>
        <label>Current password</label><input type="password" name="current_password" required autocomplete="current-password">
        <label>New password</label><input type="password" name="new_password" minlength="8" required autocomplete="new-password">
        <label>Confirm new password</label><input type="password" name="confirm_password" minlength="8" required autocomplete="new-password">
        <div class="err" id="pfErr" role="alert"></div>
        <div class="pf-act"><button type="button" class="ghost" id="pfOut">Log out</button><button>Update password</button></div></form>` });
    $('#pfOut', m).addEventListener('click', logout);
    $('#pfPw', m).addEventListener('submit', async (e) => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)), err = $('#pfErr', m); err.textContent = '';
      if (f.new_password !== f.confirm_password) { err.textContent = 'New passwords do not match'; return; }
      try { await api('/api/v1/auth/password', 'POST', f); closeModal(); toast('Password updated'); } catch (er) { err.textContent = er.message; }
    });
  });
}

function tabs(root, onChange) {
  const buttons = [...root.querySelectorAll('[data-tab]')];
  const show = (name) => {
    buttons.forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    const on = buttons.find((b) => b.dataset.tab === name);
    $('#pageTitle').textContent = on.dataset.title || on.textContent.trim(); $('#pageSub').textContent = on.dataset.sub || '';
    document.querySelector('.page-head')?.classList.toggle('compact', name === 'billing'); // Live billing: a slim header, so the counter has the room
    document.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== name));
    onChange?.(name);
  };
  buttons.forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
  show((buttons.find((b) => b.classList.contains('on')) || buttons[0]).dataset.tab); // open on the tab marked class="on" in the page, not just the first button
  return show;
}
// sub tabs inside a section: <div class="subtabs"> with [data-subtab], panels [data-subpanel]
function subTabs() {
  document.querySelectorAll('.subtabs').forEach((bar) => bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-subtab]'); if (!b) return;
    const section = bar.closest('section');
    section.querySelectorAll('[data-subtab]').forEach((x) => x.classList.toggle('on', x === b));
    section.querySelectorAll('[data-subpanel]').forEach((p) => p.classList.toggle('hidden', p.dataset.subpanel !== b.dataset.subtab));
  }));
}

// Generic popup. openModal({title, sub, html}) -> element; closeModal() removes it.
let modalEl = null;
function openModal({ title, sub = '', html, wide = false }) {
  closeModal();
  modalEl = document.createElement('div'); modalEl.className = 'modal'; modalEl.setAttribute('role', 'dialog'); modalEl.setAttribute('aria-modal', 'true');
  modalEl.innerHTML = `<div class="modal-box" style="${wide ? 'max-width:680px' : ''}"><div class="modal-head"><div><h3 style="margin:0">${esc(title)}</h3>${sub ? `<p class="small muted" style="margin:2px 0 0">${esc(sub)}</p>` : ''}</div><button class="ghost sm" data-close aria-label="Close">✕</button></div><div data-body>${html}</div></div>`;
  modalEl.addEventListener('click', (e) => { if (e.target === modalEl || e.target.closest('[data-close]')) closeModal(); });
  document.body.appendChild(modalEl); document.body.style.overflow = 'hidden';
  return modalEl;
}
function closeModal() { if (modalEl) { modalEl.remove(); modalEl = null; document.body.style.overflow = ''; } }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

function confirmDialog({ title, message, confirmText = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    const el = document.createElement('div'); el.className = 'modal'; el.setAttribute('role', 'alertdialog');
    el.innerHTML = `<div class="modal-box confirm-box"><div class="confirm-ico ${danger ? 'danger' : ''}">${ico(danger ? 'trash' : 'check')}</div><h3>${esc(title)}</h3><p class="muted">${esc(message)}</p>
      <div class="confirm-actions"><button class="ghost" data-r="0">Cancel</button><button class="${danger ? 'danger-solid' : ''}" data-r="1">${esc(confirmText)}</button></div></div>`;
    const done = (v) => { document.removeEventListener('keydown', onKey); el.remove(); document.body.style.overflow = ''; resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') done(false); };
    el.addEventListener('click', (e) => { if (e.target === el) done(false); const b = e.target.closest('[data-r]'); if (b) done(b.dataset.r === '1'); });
    document.addEventListener('keydown', onKey); document.body.appendChild(el); document.body.style.overflow = 'hidden'; el.querySelector('[data-r="0"]').focus();
  });
}

// Resize an image file in the browser before upload so phone photos stay small. Returns a data URL.
function resizeImage(file, { max = 900, type = 'image/jpeg', quality = 0.82 } = {}) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return reject(new Error('Choose a PNG, JPEG or WebP image'));
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      const g = c.getContext('2d'); if (type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
      g.drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url); resolve(c.toDataURL(type, quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image')); };
    img.src = url;
  });
}
const copyText = async (t) => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Copy failed'); } };
// Passwords for new owners: easy to read out (no 0/O/1/l/I)
const genPassword = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789', a = new Uint32Array(12); crypto.getRandomValues(a);
  return Array.from(a, (n) => chars[n % chars.length]).join('');
};

// Grid / list switch (two icon buttons). Remembers the choice on this device under `key`.
// apply('grid' | 'list') is called straight away and on every change.
function viewToggle(root, key, apply) {
  let mode = 'grid';
  const keep = key !== 'dm_view_menu'; // the guest menu saves nothing on the phone
  if (keep) try { mode = localStorage.getItem(key) === 'list' ? 'list' : 'grid'; } catch {}
  root.classList.add('vtoggle'); root.setAttribute('role', 'group'); root.setAttribute('aria-label', 'Layout');
  root.innerHTML = `<button type="button" data-layout="grid" aria-label="Grid view" title="Grid view">${ico('grid')}</button><button type="button" data-layout="list" aria-label="List view" title="List view">${ico('list')}</button>`;
  const set = (m) => {
    mode = m; if (keep) try { localStorage.setItem(key, m); } catch {}
    root.querySelectorAll('button').forEach((b) => { const on = b.dataset.layout === m; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    apply(m);
  };
  root.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => set(b.dataset.layout)));
  set(mode);
}

const ICONS = {
  sliders: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  receipt: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>', menu: '<path d="M4 6h16M4 12h16M4 18h10"/>', tag: '<path d="M3 12V3h9l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.5"/>', list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h3M20 17v4"/>',
  store: '<path d="M3 9l1.5-5h15L21 9"/><path d="M4 9v11h16V9"/><path d="M9 20v-6h6v6"/>', plus: '<path d="M12 5v14M5 12h14"/>', key: '<circle cx="8" cy="15" r="4"/><path d="M10.8 12.2L21 2M16 7l3 3M14 9l2 2"/>',
  logout: '<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9"/>', check: '<path d="M20 6L9 17l-5-5"/>', trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
  wallet: '<path d="M3 7a2 2 0 0 1 2-2h13v4"/><path d="M3 7v11a2 2 0 0 0 2 2h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1H5a2 2 0 0 1-2-2z"/><circle cx="16.5" cy="14.5" r="1.2"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>', home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24M1 1l22 22"/>',
};
const ico = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;
document.querySelectorAll('[data-ico]').forEach((el) => el.insertAdjacentHTML('afterbegin', ico(el.dataset.ico)));

// While a dish's 3D model is being made, check on it every few seconds (that also finishes the job) and redraw the list.
let w3dTimer;
function watch3d(base, items, reload) {
  clearTimeout(w3dTimer);
  const busy = items.filter((i) => i.model_status === 'processing'); if (!busy.length) return;
  w3dTimer = setTimeout(async () => { await Promise.all(busy.map((i) => rawApi(`${base}/items/${i.id}/model/job`).catch(() => {}))); reload(); }, 5000);
}
// "View" on the categories list: a popup with the dishes of one category. `back` (optional) reopens the screen it was opened from.
function categoryDishesModal(cat, items, back) {
  const rows = items.filter((i) => String(i.category_id) === String(cat.id));
  const m = openModal({ title: cat.name, sub: `${rows.length} item${rows.length === 1 ? '' : 's'} in this category`, wide: true, html: `
    <div class="cv-bar"><div data-cview></div></div>
    <div class="cv-list">${rows.length ? rows.map((i) => `<div class="cv-row${i.available ? '' : ' off'}"><div class="cv-img">${i.image ? `<img src="${esc(i.image)}" alt="" loading="lazy">` : esc((i.name || '?').trim().charAt(0).toUpperCase())}</div>
      <div class="cv-main"><b>${esc(i.name)}</b>${i.description ? `<div class="small muted">${esc(i.description)}</div>` : ''}</div>
      <div class="cv-side"><b>${rupees(i.price)}</b>${i.available ? '' : '<div><span class="pill warn">Hidden</span></div>'}</div></div>`).join('') : '<p class="empty">No dishes in this category yet.</p>'}</div>
    <div class="card-foot">${back ? '<button type="button" class="ghost" data-back>← Back to categories</button>' : ''}<button type="button" data-close>Close</button></div>`, });
  m.querySelector('[data-back]')?.addEventListener('click', back);
  viewToggle(m.querySelector('[data-cview]'), 'dm_view_catpop', (mode) => m.querySelector('.cv-list').classList.toggle('as-grid', mode === 'grid')); // grid or list, remembered
}
// One category as a card (grid view): a strip of its dishes' photos, the name with the item count, and View / Rename / Delete.
// `attrs` are the data-attributes the page's click handler listens for.
function catCard(c, items, attrs = { view: 'data-cat-view', edit: 'data-cat-edit', del: 'data-cat-del' }) {
  const mine = items.filter((i) => String(i.category_id) === String(c.id)), pics = mine.filter((i) => i.image).slice(0, 4);
  const thumbs = pics.length ? pics.map((i) => `<img src="${esc(i.image)}" alt="" loading="lazy">`).join('') : `<span class="cat-letter">${esc((c.name || '?').trim().charAt(0).toUpperCase())}</span>`;
  return `<div class="cat-card"><div class="cat-thumbs n${pics.length || 0}">${thumbs}</div>
    <div class="cat-info"><b title="${esc(c.name)}">${esc(c.name)}</b><span class="pill">${c.items} item${c.items === 1 ? '' : 's'}</span></div>
    <div class="actions"><button class="sm ghost" ${attrs.view}="${c.id}">View</button><button class="sm ghost" ${attrs.edit}="${c.id}">Rename</button><button class="sm danger" ${attrs.del}="${c.id}">Delete</button></div></div>`;
}
// Arrow buttons (and mouse wheel / drag) for a row that scrolls sideways. Arrows grey out at the ends and hide when everything fits.
function sideScroll(row, prev, next) {
  const upd = () => { const max = row.scrollWidth - row.clientWidth; prev.disabled = row.scrollLeft <= 2; next.disabled = row.scrollLeft >= max - 2; [prev, next].forEach((b) => b.classList.toggle('hidden', max <= 2)); };
  [prev, next].forEach((b, k) => b.addEventListener('click', () => row.scrollBy({ left: (k ? 1 : -1) * Math.max(row.clientWidth * 0.7, 120), behavior: 'smooth' })));
  row.addEventListener('scroll', upd, { passive: true }); addEventListener('resize', upd);
  row.addEventListener('wheel', (e) => { if (row.scrollWidth > row.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); row.scrollLeft += e.deltaY; } }, { passive: false });
  let down = null, moved = false;
  row.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') { down = { x: e.clientX, left: row.scrollLeft }; moved = false; } });
  addEventListener('pointermove', (e) => { if (!down) return; const dx = e.clientX - down.x; if (Math.abs(dx) > 5) moved = true; if (moved) row.scrollLeft = down.left - dx; });
  addEventListener('pointerup', () => { down = null; });
  row.addEventListener('click', (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
  return upd;
}
// Pay on a Pine Labs POS machine: sends the amount to the machine, then shows a waiting popup that checks every few seconds
// (the Refresh button checks right away). Resolves with the final result ({ status: 'approved', ... }) or null when it did not go through.
// startUrl / body start it; pollBase + id is checked; pollBase + id + '/cancel' stops it. The machine shows its own card / QR prompt.
async function posPayment({ startUrl, body, pollUrl, cancelUrl }) {
  const p = await api(startUrl, 'POST', body); // throws with the reason if the machine did not accept it
  return new Promise((resolve) => {
    const m = openModal({ title: 'Pay on the POS machine', sub: 'The amount is on the machine now.', html: `
      <div class="pos-wait"><div class="pos-pulse" aria-hidden="true">💳</div><div class="pos-amt">${rupees(p.amount)}</div>
        <p>Ask the customer to pay on the machine: tap or insert the card, or scan the QR it shows.</p>
        <div class="pos-st" data-st aria-live="polite">Waiting for the machine…</div></div>
      <div class="card-foot"><button type="button" class="ghost danger" data-cancel>Cancel payment</button><button type="button" data-refresh>Refresh</button></div>` });
    let done = false, timer;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); closeModal(); resolve(r); };
    const check = async () => {
      if (done) return;
      if (!document.body.contains(m)) { done = true; api(cancelUrl(p.id), 'POST').catch(() => {}); resolve(null); return; } // window closed: stop it on the machine
      try {
        const r = await api(pollUrl(p.id));
        if (r.status === 'approved') { toast('Payment received'); return finish(r); }
        if (r.status === 'paid_unrecorded') { m.querySelector('[data-st]').textContent = 'Paid on the machine, but it could not be saved. ' + r.message; return; }
        if (r.status !== 'sent' && r.status !== 'queued') { toast(r.message || 'The payment did not go through'); return finish(null); }
        m.querySelector('[data-st]').textContent = r.status === 'queued' ? 'Waiting for the counter PC to pick it up…' : 'Waiting for the machine…';
      } catch (e) { m.querySelector('[data-st]').textContent = e.message; }
      timer = setTimeout(check, 3000);
    };
    m.querySelector('[data-refresh]').onclick = () => { clearTimeout(timer); m.querySelector('[data-st]').textContent = 'Checking…'; check(); };
    m.querySelector('[data-cancel]').onclick = async () => { clearTimeout(timer); try { const r = await api(cancelUrl(p.id), 'POST'); if (r.status === 'approved') { toast('It was already paid on the machine'); return finish(r); } toast('Payment cancelled'); finish(null); } catch (e) { m.querySelector('[data-st]').textContent = e.message; timer = setTimeout(check, 3000); } };
    timer = setTimeout(check, 3000);
  });
}
// "Select all" + "Delete selected" for a dish list. `visible()` returns the ids of the dishes now shown (after search / category filter);
// call the returned sync() after every redraw of the list. Each dish card carries <input type="checkbox" data-pick="ID">.
function bulkSelect(listEl, { base, visible, reload, isHidden = () => false }) {
  const picked = new Set(), bar = document.createElement('div'); bar.className = 'bulk hidden';
  bar.innerHTML = '<label class="check"><input type="checkbox" data-all> <span data-alllbl>Select all</span></label><span class="muted" data-n></span><button type="button" class="sm ghost hidden" data-bhide>Hide selected</button><button type="button" class="sm danger hidden" data-bdel>Delete selected</button>';
  listEl.insertAdjacentElement('beforebegin', bar);
  const all = bar.querySelector('[data-all]'), n = bar.querySelector('[data-n]'), del = bar.querySelector('[data-bdel]'), hide = bar.querySelector('[data-bhide]');
  const showing = () => picked.size && [...picked].every((id) => isHidden(Number(id))); // everything picked is hidden: the button shows them again
  const sync = () => {
    const ids = visible().map(String); [...picked].forEach((id) => { if (!ids.includes(id)) picked.delete(id); });
    listEl.querySelectorAll('[data-pick]').forEach((c) => { c.checked = picked.has(c.dataset.pick); c.closest('.item')?.classList.toggle('picked', c.checked); });
    bar.classList.toggle('hidden', !ids.length);
    all.checked = !!ids.length && picked.size === ids.length; all.indeterminate = picked.size > 0 && picked.size < ids.length;
    bar.querySelector('[data-alllbl]').textContent = `Select all (${ids.length})`;
    n.textContent = picked.size ? `${picked.size} selected` : ''; del.classList.toggle('hidden', !picked.size); del.textContent = `Delete selected (${picked.size})`;
    hide.classList.toggle('hidden', !picked.size); hide.textContent = `${showing() ? 'Show' : 'Hide'} selected (${picked.size})`;
  };
  listEl.addEventListener('change', (e) => { const c = e.target.closest('[data-pick]'); if (!c) return; c.checked ? picked.add(c.dataset.pick) : picked.delete(c.dataset.pick); sync(); });
  all.addEventListener('change', () => { picked.clear(); if (all.checked) visible().forEach((id) => picked.add(String(id))); sync(); });
  hide.addEventListener('click', async () => {
    const ids = [...picked].map(Number); if (!ids.length) return;
    const show = showing(); hide.disabled = true;
    try { const r = await api(`${base}/items/bulk-availability`, 'POST', { ids, available: show }); picked.clear(); await reload(); toast(`${r.updated} item${r.updated === 1 ? '' : 's'} ${show ? 'shown on' : 'hidden from'} the menu`); }
    catch (er) { toast(er.message); } finally { hide.disabled = false; }
  });
  del.addEventListener('click', async () => {
    const ids = [...picked].map(Number); if (!ids.length) return;
    if (!(await confirmDialog({ title: `Delete ${ids.length} item${ids.length > 1 ? 's' : ''}?`, message: 'They will be removed from the menu, with their photos and 3D models. This can\'t be undone.', confirmText: `Delete ${ids.length}`, danger: true }))) return;
    del.disabled = true;
    // delete in small batches so a percentage can be shown while it works
    const ov = document.createElement('div'); ov.className = 'modal bulk-prog'; ov.setAttribute('role', 'alert');
    ov.innerHTML = '<div class="modal-box confirm-box"><h3>Deleting items…</h3><div class="g3d-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div><p class="muted" data-t>0%</p></div>';
    document.body.appendChild(ov); document.body.style.overflow = 'hidden';
    const fill = ov.querySelector('i'), txt = ov.querySelector('[data-t]'), bar2 = ov.querySelector('.g3d-bar');
    const show = (done) => { const pct = Math.round((done / ids.length) * 100); fill.style.width = pct + '%'; bar2.setAttribute('aria-valuenow', pct); txt.textContent = `${pct}%  (${done} of ${ids.length})`; };
    let deleted = 0, done = 0, failure = null;
    try {
      for (let k = 0; k < ids.length; k += 20) {
        const part = ids.slice(k, k + 20);
        deleted += (await api(`${base}/items/bulk-delete`, 'POST', { ids: part })).deleted; done += part.length; part.forEach((id) => picked.delete(String(id))); show(done);
      }
    } catch (er) { failure = er; }
    ov.remove(); document.body.style.overflow = '';
    await reload();
    toast(failure ? `${deleted} deleted, then it stopped: ${failure.message}` : `${deleted} item${deleted === 1 ? '' : 's'} deleted`);
    del.disabled = false;
  });
  return sync;
}
// "Generate 3D model" button + live percentage inside the dish editor. `box` is the 3D section of the form; works for a saved dish with a photo.
// The 3D service gives no exact percentage, so the bar is an estimate that reaches 100% when the .glb is downloaded and saved.
function gen3d(box, base, item, onDone) {
  if (!box || !item?.id || !item.image || !/\.(png|jpe?g|webp)$/i.test(item.image)) return;
  box.insertAdjacentHTML('afterbegin', '<div class="g3d"><button type="button" class="sm" data-g3d>✨ Generate 3D model from the photo</button><div class="g3d-bar hidden" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div><div class="small g3d-msg" aria-live="polite"></div></div>');
  const btn = box.querySelector('[data-g3d]'), bar = box.querySelector('.g3d-bar'), fill = bar.querySelector('i'), msg = box.querySelector('.g3d-msg');
  let timer; const alive = () => document.body.contains(box);
  const show = (it) => {
    const pct = it.model_progress ?? 0;
    if (it.model_status === 'processing') { bar.classList.remove('hidden'); fill.style.width = pct + '%'; bar.setAttribute('aria-valuenow', pct); msg.textContent = `Making the 3D model… about ${pct}% (usually 1 to 3 minutes; you can close this window)`; btn.disabled = true; return false; }
    btn.disabled = false;
    if (it.model_status === 'failed') { bar.classList.add('hidden'); msg.textContent = it.model_error || 'The 3D model could not be made.'; return true; }
    if (it.model_progress === 100) { bar.classList.remove('hidden'); fill.style.width = '100%'; msg.textContent = '3D model saved ✓ Guests can now tap “View in AR”.'; onDone?.(); return true; }
    return true;
  };
  const poll = async () => { if (!alive()) return; try { if (!show(await rawApi(`${base}/items/${item.id}/model/job`))) timer = setTimeout(poll, 3000); } catch (e) { msg.textContent = e.message; btn.disabled = false; } };
  btn.onclick = async () => { btn.disabled = true; msg.textContent = 'Starting…'; try { show(await rawApi(`${base}/items/${item.id}/model/generate`, 'POST')); poll(); } catch (e) { msg.textContent = e.message; btn.disabled = false; } };
  if (item.model_status === 'processing') { btn.disabled = true; poll(); }
}
// Upload (or remove) the 3D model of a dish after the dish itself is saved. `base` is '/api/v1' or the admin's '/api/v1/admin/restaurants/:id'.
async function saveModel(base, itemId, fileInput, remove) {
  const f = fileInput?.files?.[0];
  if (f) { const fd = new FormData(); fd.append('model', f); await api(`${base}/items/${itemId}/model`, 'POST', fd); }
  else if (remove) await api(`${base}/items/${itemId}/model`, 'DELETE');
}

// ---- grocery: brand, weight and weight options of a product (shown only on the grocery site; see grocery.js) ----
function groceryFields(item) {
  const e = (v) => esc(v ?? '');
  return `<div data-grocery data-gitem hidden>
    <div class="row"><div><label>Rack number <span class="muted small">· numbers only, where it stands in the store</span></label><input name="rack" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" disabled placeholder="e.g. 3" oninput="this.value=this.value.replace(/\\D/g,'')" value="${e(item?.rack)}"></div><div></div></div>
    <div class="row"><div><label>Brand <span class="muted small">· leave X when there is no brand (onion, tomato)</span></label><input name="brand" maxlength="40" disabled placeholder="X" value="${e(item?.brand === 'X' ? '' : item?.brand)}"></div>
    <div><label>Weight / pack size</label><input name="weight" maxlength="20" disabled placeholder="1 kg, 500 g, 12 pcs" value="${e(item?.weight)}"></div></div>
    <label>Weight options <span class="muted small">· optional: the customer picks one (250 g, 500 g, 1 kg ...), each with its own price</span></label>
    <div class="wt-rows" data-wtrows></div>
    <div class="actions" style="margin:6px 0 4px"><button type="button" class="ghost sm" data-wtadd>+ Add weight option</button><button type="button" class="ghost sm" data-wtauto>Fill from the price per kg</button></div></div>`;
}
function wireGrocery(m, item) {
  const box = m.querySelector('[data-gitem]'); if (!box) return;
  const rows = box.querySelector('[data-wtrows]');
  const add = (label = '', price = '') => { const r = document.createElement('div'); r.className = 'wt-row'; r.innerHTML = `<input data-wl maxlength="20" placeholder="500 g" value="${esc(label)}"><input data-wp type="number" min="0" step="0.01" inputmode="decimal" placeholder="Price ₹" value="${esc(price)}"><button type="button" class="ghost sm" data-wrm aria-label="Remove">✕</button>`; rows.appendChild(r); };
  (item?.weights || []).forEach((w) => add(w.label, w.price));
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-wtadd]')) add();
    else if (e.target.closest('[data-wrm]')) e.target.closest('.wt-row').remove();
    else if (e.target.closest('[data-wtauto]')) { // the price typed above is for one kg
      const p = Number(m.querySelector('[name=price]')?.value); if (!(p > 0)) { toast('Type the price per kg above first'); return; }
      rows.innerHTML = ''; [['250 g', p / 4], ['500 g', p / 2], ['1 kg', p], ['2 kg', p * 2]].forEach(([l, v]) => add(l, Math.round(v * 100) / 100));
    }
  });
}
function readGrocery(m) {
  const box = m.querySelector('[data-gitem]'); if (!box || box.hidden) return {}; // Food Lens: nothing to add
  const q = (n) => box.querySelector(`[name=${n}]`).value;
  return { brand: q('brand'), weight: q('weight'), rack: q('rack'), weights: [...box.querySelectorAll('.wt-row')].map((r) => ({ label: r.querySelector('[data-wl]').value, price: r.querySelector('[data-wp]').value })).filter((w) => w.label.trim() || w.price !== '') };
}
