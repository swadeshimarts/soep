// Guest ordering on the menu page: cart -> checkout -> live tracking -> tip and payment.
// Everything the guest sees about money is a preview; the server recomputes the bill from the menu.
const Ordering = (() => {
  let data, slug, cart = new Map(), active = null, sheet = null, view = null, es = null, pollTimer = 0, audio, lastStatus = null;
  const LS = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k)); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch {} return null; };
  const K = { cart: () => `dm_cart:${slug}`, order: () => `dm_order:${slug}`, cust: 'dm_customer', names: 'dm_names', idem: () => `dm_idem:${slug}` };
  const items = () => data.categories.flatMap((c) => c.items);
  const byId = (id) => items().find((i) => i.id === id);
  const lineList = () => [...cart].map(([id, l]) => ({ id, ...l, item: byId(id) })).filter((l) => l.item);
  const count = () => lineList().reduce((n, l) => n + l.qty, 0);
  const subtotal = () => lineList().reduce((s, l) => s + l.qty * l.item.price, 0);
  const TERMINAL = ['paid', 'cancelled'];

  /* ---------- cart ---------- */
  function save() { LS(K.cart(), [...cart]); LS(K.idem(), null); }
  function setQty(id, qty) {
    qty = Math.max(0, Math.min(50, qty));
    if (qty) cart.set(id, { qty, note: cart.get(id)?.note || '' }); else cart.delete(id);
    save(); refreshControls(id); dock();
    if (view === 'cart') showCart();
  }
  const ctl = (i) => { const q = cart.get(i.id)?.qty || 0; return q
    ? `<div class="m-step"><button type="button" data-ominus="${i.id}" aria-label="One less ${esc(i.name)}">−</button><b>${q}</b><button type="button" data-oplus="${i.id}" aria-label="One more ${esc(i.name)}">+</button></div>`
    : `<button type="button" class="m-add" data-oadd="${i.id}" aria-label="Add ${esc(i.name)} to your order">+ Add</button>`; };
  const cardControl = (i) => `<div class="m-ctl" data-octl="${i.id}">${ctl(i)}</div>`;
  const refreshControls = (id) => document.querySelectorAll(`[data-octl="${id}"]`).forEach((el) => { const i = byId(id); if (i) el.innerHTML = ctl(i); });

  // taps on the + / − controls (called by the menu page before it opens an item)
  function handle(e) {
    const a = e.target.closest('[data-oadd],[data-oplus],[data-ominus]'); if (!a) return false;
    const id = Number(a.dataset.oadd || a.dataset.oplus || a.dataset.ominus), q = cart.get(id)?.qty || 0;
    setQty(id, a.dataset.ominus ? q - 1 : q + 1); e.stopPropagation(); return true;
  }
  const sheetControl = (i) => `<div class="o-sheetctl" data-octl="${i.id}">${ctl(i)}</div>`;

  /* ---------- dock (bottom bars) ---------- */
  function dock() {
    let el = document.getElementById('oDock');
    if (!el) { el = document.createElement('div'); el.id = 'oDock'; el.className = 'o-dock'; document.body.appendChild(el); el.addEventListener('click', (e) => { const b = e.target.closest('[data-dock]'); if (b) b.dataset.dock === 'cart' ? openCart() : openTrack(); }); }
    const n = count(), bits = [];
    if (active && !TERMINAL.includes(active.order.status)) bits.push(`<button type="button" class="o-bar track s-${active.order.status}" data-dock="track"><span class="dot"></span><span>Order ${esc(active.order.number)} · <b>${esc(active.order.status_label)}</b></span><i>Track →</i></button>`);
    if (n) bits.push(`<button type="button" class="o-bar" data-dock="cart"><span>${n} item${n > 1 ? 's' : ''} in your order</span><b>${rupees(subtotal())}</b><i>View order →</i></button>`);
    el.innerHTML = bits.join(''); document.body.classList.toggle('has-dock', bits.length > 0);
  }

  /* ---------- sheet shell ---------- */
  function openSheet() {
    if (sheet) return sheet;
    sheet = document.createElement('div'); sheet.className = 'o-sheet'; sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true');
    sheet.innerHTML = '<div class="o-box"><button class="o-x" type="button" aria-label="Close">✕</button><div class="o-body"></div></div>';
    sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('.o-x')) closeSheet(); });
    document.addEventListener('keydown', onEsc); document.body.appendChild(sheet); document.body.style.overflow = 'hidden';
    return sheet;
  }
  const onEsc = (e) => { if (e.key === 'Escape') closeSheet(); };
  function closeSheet() {
    if (!sheet) return;
    sheet.remove(); sheet = null; view = null; document.body.style.overflow = ''; document.removeEventListener('keydown', onEsc);
    if (active && TERMINAL.includes(active.order.status)) { LS(K.order(), null); active = null; closeStream(); } // the guest has seen how it ended
    dock();
  }
  const body = () => sheet.querySelector('.o-body');

  /* ---------- cart view ---------- */
  function openCart() { openSheet(); showCart(); }
  function showCart() {
    view = 'cart'; const ls = lineList();
    if (!ls.length) { body().innerHTML = '<h2>Your order</h2><p class="muted">Your order is empty. Tap “+ Add” on a dish to start.</p><button class="o-btn ghost" type="button" data-close>Browse the menu</button>'; body().querySelector('[data-close]').onclick = closeSheet; return; }
    body().innerHTML = `<h2>Your order</h2><p class="muted small">${esc(data.restaurant.name)}</p>
      <div class="o-lines">${ls.map((l) => `<div class="o-line"><div class="nm"><b>${esc(l.item.name)}</b><small>${rupees(l.item.price)} each</small></div>
        <div class="m-step"><button type="button" data-q="-1" data-id="${l.id}" aria-label="One less">−</button><b>${l.qty}</b><button type="button" data-q="1" data-id="${l.id}" aria-label="One more">+</button></div>
        <div class="amt">${rupees(l.qty * l.item.price)}</div><input class="line-note" data-note="${l.id}" maxlength="140" placeholder="Add a note (less spicy, no onion…)" value="${esc(l.note)}"></div>`).join('')}</div>
      <label for="oNote">Anything for the kitchen? <span class="muted">(optional)</span></label><textarea id="oNote" maxlength="200" rows="2">${esc(LS('dm_ordernote:' + slug) || '')}</textarea>
      <div class="o-sum"><span>Subtotal</span><b>${rupees(subtotal())}</b></div>
      <button class="o-btn" type="button" id="oGo">Proceed to check out</button><button class="o-btn ghost" type="button" data-close>Add more items</button>`;
    const b = body();
    b.querySelectorAll('[data-q]').forEach((x) => x.onclick = () => setQty(Number(x.dataset.id), (cart.get(Number(x.dataset.id))?.qty || 0) + Number(x.dataset.q)));
    b.querySelectorAll('[data-note]').forEach((x) => x.oninput = () => { const l = cart.get(Number(x.dataset.note)); if (l) { l.note = x.value; LS(K.cart(), [...cart]); } });
    b.querySelector('#oNote').oninput = (e) => LS('dm_ordernote:' + slug, e.target.value);
    b.querySelector('[data-close]').onclick = closeSheet; b.querySelector('#oGo').onclick = showCheckout;
  }

  /* ---------- checkout view ---------- */
  const where = (o) => (o.table ? `Table ${esc(o.table)}` : 'Pickup');
  const counter = () => data.restaurant.order_type === 'counter';
  const prepay = () => data.restaurant.pay_mode === 'now';
  const submitLabel = () => (prepay() ? (data.restaurant.pay_online ? `Pay ${rupees(subtotal())} &amp; place order` : `Place order · ${rupees(subtotal())}`) : `Submit order · ${rupees(subtotal())}`);
  const digits = (m) => String(m || '').replace(/\D/g, '').slice(-10);
  const nameFor = (m) => (digits(m).length === 10 ? (LS(K.names) || {})[digits(m)] || '' : '');
  const rememberName = (m, n) => { if (digits(m).length === 10) LS(K.names, { ...(LS(K.names) || {}), [digits(m)]: n }); };
  function showCheckout() {
    view = 'checkout'; const ls = lineList(), saved = LS(K.cust) || {}, urlTable = new URLSearchParams(location.search).get('table') || '';
    const n = data.restaurant.table_count, table = urlTable || saved.table || '';
    const tableField = n > 0 && !urlTable
      ? `<select name="table" required><option value="">Choose your table</option>${Array.from({ length: n }, (_, k) => `<option value="${k + 1}" ${String(k + 1) === String(table) ? 'selected' : ''}>Table ${k + 1}</option>`).join('')}</select>`
      : `<input name="table" required maxlength="20" placeholder="e.g. 7" value="${esc(table)}" ${urlTable ? 'readonly' : ''}>`;
    body().innerHTML = `<h2>Review your bill</h2>
      <div class="o-bill">${ls.map((l) => `<div><span>${l.qty} × ${esc(l.item.name)}${l.note ? `<small>${esc(l.note)}</small>` : ''}</span><b>${rupees(l.qty * l.item.price)}</b></div>`).join('')}<div class="sum"><span>Bill amount</span><b>${rupees(subtotal())}</b></div></div>
      <p class="muted small">${prepay() ? (data.restaurant.pay_online ? 'You pay online when you place the order.' : 'Please pay at the counter when you place the order. The restaurant marks it paid.') : 'You pay after your meal, and can add a tip then.'}</p>
      <form id="oForm" novalidate><label>Mobile number</label><input name="mobile" required type="tel" inputmode="tel" autocomplete="tel" maxlength="16" placeholder="10-digit mobile number" value="${esc(saved.mobile || '')}">
      <label>Your name</label><input name="name" required maxlength="60" autocomplete="name" value="${esc(saved.name || nameFor(saved.mobile) || '')}">
      ${counter() ? '' : `<label>Table number</label>${tableField}`}
      <div class="err" id="oErr" role="alert"></div>
      <button class="o-btn" id="oSubmit">${submitLabel()}</button><button class="o-btn ghost" type="button" id="oBack">Back to your order</button></form>`;
    body().querySelector('#oBack').onclick = showCart;
    const form = body().querySelector('#oForm'), mob = form.elements.mobile, nm = form.elements.name; let auto = nm.value;
    mob.addEventListener('input', () => { const n = nameFor(mob.value); if (n && (!nm.value.trim() || nm.value === auto)) { nm.value = n; auto = n; } }); // a number we know shows its name
    form.onsubmit = submitOrder;
  }
  async function submitOrder(e) {
    e.preventDefault();
    const f = e.target.elements, err = body().querySelector('#oErr'), btn = body().querySelector('#oSubmit');
    err.textContent = '';
    if (!f.name.value.trim() || !f.mobile.value.trim() || (!counter() && !f.table.value.trim())) { err.textContent = counter() ? 'Please fill in your mobile number and name.' : 'Please fill in your name, mobile number and table.'; return; }
    unlockAudio(); btn.disabled = true; btn.textContent = 'Sending…';
    // one key per cart: a double tap or a retry after a bad network cannot create a second order
    let key = LS(K.idem()); if (!key) { key = (crypto.randomUUID?.() || String(Date.now()) + Math.random()); LS(K.idem(), key); }
    try {
      const r = await api(`/api/v1/public/menu/${encodeURIComponent(slug)}/orders`, 'POST', {
        name: f.name.value, mobile: f.mobile.value, table: f.table?.value || '', note: LS('dm_ordernote:' + slug) || '', idem_key: key,
        items: lineList().map((l) => ({ item_id: l.id, qty: l.qty, note: l.note })),
      });
      LS(K.cust, { name: f.name.value.trim(), mobile: f.mobile.value.trim(), table: f.table?.value.trim() || '' }); rememberName(f.mobile.value, f.name.value.trim());
      active = { order: r.order, token: r.token }; LS(K.order(), { id: r.order.id, token: r.token });
      cart.clear(); save(); LS('dm_ordernote:' + slug, null); document.querySelectorAll('[data-octl]').forEach((el) => { const i = byId(Number(el.dataset.octl)); if (i) el.innerHTML = ctl(i); });
      lastStatus = r.order.status; openStream(); dock(); showTrack();
      if (needsPrepay(r.order)) { if (data.restaurant.pay_online) payOnline({ target: document.createElement('button') }); else call('pay/counter', 'POST').then((x) => apply(x.order)).catch(() => {}); } // "pay with the order": start the payment now
    } catch (er) { err.textContent = er.message; btn.disabled = false; btn.innerHTML = submitLabel(); if (er.status === 409) { cart.forEach((l, id) => { if (!byId(id)) cart.delete(id); }); save(); } }
  }

  /* ---------- tracking ---------- */
  const STEPS = [['placed', 'Sent'], ['confirmed', 'Confirmed'], ['ready', 'Ready'], ['served', 'Served'], ['paid', 'Paid']];
  const NOTE = {
    placed: 'Your order has been sent to the restaurant. We’ll confirm it in a moment.',
    confirmed: 'Confirmed. The kitchen is preparing your food.',
    ready: 'Your food is ready! A team member is bringing it to your table.',
    served: 'Enjoy your meal! When you’re done, pay your bill below.',
    paid: 'Paid. Thank you, see you again!',
  };
  function openTrack() { if (!active) return; openSheet(); showTrack(); }
  function showTrack() {
    if (!active || !sheet) return; view = 'track';
    const o = active.order, idx = STEPS.findIndex((s) => s[0] === o.status);
    const steps = o.status === 'cancelled' ? '' : `<ol class="o-steps">${STEPS.map((s, i) => `<li class="${i < idx ? 'done' : i === idx ? 'now' : ''}"><i>${i < idx ? '✓' : i + 1}</i><span>${s[1]}</span></li>`).join('')}</ol>`;
    const head = o.status === 'cancelled'
      ? `<div class="o-state bad"><h2>Order cancelled</h2><p>${esc(o.cancel_reason || 'The restaurant could not take this order.')}</p></div>`
      : `<div class="o-state s-${o.status}"><div class="big">${o.status === 'ready' ? '🍽️' : o.status === 'paid' ? '✓' : o.status === 'served' ? '😋' : o.status === 'confirmed' ? '👨‍🍳' : '⏳'}</div><h2>${o.status === 'ready' ? 'Your food is ready!' : esc(o.status_label)}</h2><p>${(counter() && o.status === 'ready' ? 'Your order is ready! Please collect it at the counter.' : NOTE[o.status]) || ''}</p></div>`;
    const lines = `<div class="o-bill">${o.items.map((i) => `<div><span>${i.qty} × ${esc(i.name)}${i.note ? `<small>${esc(i.note)}</small>` : ''}</span><b>${rupees(i.price * i.qty)}</b></div>`).join('')}
      <div class="sum"><span>Bill amount</span><b>${rupees(o.subtotal)}</b></div>${o.tip ? `<div><span>Tip</span><b>${rupees(o.tip)}</b></div><div class="sum"><span>Total</span><b>${rupees(o.total)}</b></div>` : ''}</div>`;
    const edited = o.edited && ['placed', 'confirmed', 'ready'].includes(o.status) ? '<p class="note">The restaurant updated your order. Please check the items below.</p>' : '';
    let extra = '';
    if (o.status === 'placed') extra = '<button class="o-btn ghost danger" type="button" id="oCancel">Cancel this order</button>';
    if ((o.status === 'placed' || o.status === 'confirmed') && 'Notification' in window && Notification.permission === 'default') extra += '<button class="o-btn ghost" type="button" id="oNotify">🔔 Tell me when it’s ready</button>';
    if (o.status === 'served' || needsPrepay(o)) extra = payBlock(o);
    else if (o.pay_when === 'now' && o.payment.status === 'paid' && o.status !== 'paid') extra += '<p class="note">Paid. Thank you! Your food is on its way.</p>';
    if (o.status === 'paid' || o.status === 'cancelled') extra = '<button class="o-btn" type="button" id="oAgain">Order something else</button>';
    body().innerHTML = `<p class="o-meta">Order <b>${esc(o.number)}</b> · ${where(o)}</p>${head}${steps}${edited}${lines}${extra}`;
    const b = body(); b.querySelector('#oCancel')?.addEventListener('click', cancelOrder);
    b.querySelector('#oNotify')?.addEventListener('click', async () => { try { await Notification.requestPermission(); } catch {} showTrack(); });
    b.querySelector('#oAgain')?.addEventListener('click', () => { closeSheet(); scrollTo({ top: 0, behavior: 'smooth' }); });
    if (o.status === 'served' || needsPrepay(o)) bindPay();
  }
  async function cancelOrder() {
    if (!(await confirmDialog({ title: 'Cancel this order?', message: 'The restaurant has not started on it yet.', confirmText: 'Yes, cancel', danger: true }))) return;
    try { const r = await call(`cancel`, 'POST'); apply(r.order); } catch (e) { toast(e.message); }
  }

  /* ---------- tip and payment ---------- */
  const needsPrepay = (o) => o.pay_when === 'now' && o.payment.status === 'unpaid' && ['placed', 'confirmed', 'ready'].includes(o.status);
  function payBlock(o) {
    if (o.status !== 'served') return `<div class="o-pay"><h3>Pay for your order</h3><div class="o-sum"><span>Total to pay</span><b>${rupees(o.total)}</b></div>
      ${data.restaurant.pay_online ? `<button class="o-btn" type="button" id="oPayOnline">Pay ${rupees(o.total)} online</button>` : ''}
      ${o.payment.requested === 'counter' ? '<p class="note">We’ve told the restaurant you’ll pay at the counter. Please pay there; they will mark your order paid.</p>' : `<button class="o-btn ${data.restaurant.pay_online ? 'ghost' : ''}" type="button" id="oPayCounter">Pay at the counter</button>`}</div>`;
    const sub = o.subtotal, pct = (p) => Math.round(sub * p / 100), chips = [0, 5, 10, 15].map((p) => ({ label: p ? `${p}%` : 'No tip', amt: pct(p) }));
    const sel = chips.find((c) => c.amt === o.tip) ? '' : (o.tip ? 'custom' : '');
    return `<div class="o-pay"><h3>Pay your bill</h3><p class="muted small">Add a tip if you’d like. It goes to the team.</p>
      <div class="o-chips" id="oTips">${chips.map((c) => `<button type="button" class="${o.tip === c.amt ? 'on' : ''}" data-tip="${c.amt}">${c.label}${c.amt ? `<small>${rupees(c.amt)}</small>` : ''}</button>`).join('')}<button type="button" class="${sel}" id="oCustomTip">Other</button></div>
      <div class="o-custom ${sel ? '' : 'hidden'}" id="oCustomBox"><input id="oTipIn" type="number" min="0" step="1" inputmode="numeric" placeholder="Tip amount (₹)" value="${o.tip || ''}"><button type="button" class="o-btn ghost" id="oTipSet">Set tip</button></div>
      <div class="o-sum"><span>Total to pay</span><b>${rupees(o.total)}</b></div>
      ${data.restaurant.pay_online ? `<button class="o-btn" type="button" id="oPayOnline">Pay ${rupees(o.total)} online</button>` : ''}
      ${o.payment.requested === 'counter' ? '<p class="note">We’ve told the restaurant you’ll pay at the counter. A team member will come to you.</p>' : `<button class="o-btn ${data.restaurant.pay_online ? 'ghost' : ''}" type="button" id="oPayCounter">Pay at the counter</button>`}</div>`;
  }
  function bindPay() {
    const b = body();
    b.querySelectorAll('[data-tip]').forEach((x) => x.onclick = () => setTip(Number(x.dataset.tip)));
    b.querySelector('#oCustomTip')?.addEventListener('click', () => { b.querySelector('#oCustomBox').classList.remove('hidden'); b.querySelector('#oTipIn').focus(); });
    b.querySelector('#oTipSet')?.addEventListener('click', () => setTip(Number(b.querySelector('#oTipIn').value) || 0));
    b.querySelector('#oPayCounter')?.addEventListener('click', async (e) => { e.target.disabled = true; try { apply((await call('pay/counter', 'POST')).order); } catch (er) { toast(er.message); e.target.disabled = false; } });
    b.querySelector('#oPayOnline')?.addEventListener('click', payOnline);
  }
  async function setTip(v) { try { apply((await call('tip', 'PATCH', { tip: v })).order); } catch (e) { toast(e.message); } }
  const loadRzp = () => window.Razorpay ? Promise.resolve() : new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://checkout.razorpay.com/v1/checkout.js'; s.onload = ok; s.onerror = () => no(new Error('Could not load the payment window. Please pay at the counter.')); document.head.appendChild(s); });
  async function payOnline(e) {
    const btn = e.target; btn.disabled = true;
    try {
      const p = await call('pay/online', 'POST'); await loadRzp();
      const rz = new window.Razorpay({
        key: p.key_id, amount: p.amount, currency: p.currency, name: p.name, description: p.description, order_id: p.razorpay_order_id, prefill: p.prefill, theme: { color: '#ff1844' },
        handler: async (resp) => { try { apply((await call('pay/online/confirm', 'POST', resp)).order); } catch (er) { toast(er.message); } },
        modal: { ondismiss: () => { btn.disabled = false; } },
      });
      rz.open();
    } catch (er) { toast(er.message); btn.disabled = false; }
  }

  /* ---------- talking to the server ---------- */
  const call = (path, method = 'GET', payload) => api(`/api/v1/public/orders/${active.order.id}${path ? '/' + path : ''}`, method, method === 'GET' ? undefined : { ...(payload || {}), token: active.token })
    .catch((e) => { if (e.data?.order) apply(e.data.order); throw e; });
  function apply(o) {
    if (!active || o.version < active.order.version) return; // never go back to an older picture
    const prev = lastStatus; active.order = o; lastStatus = o.status;
    if (o.status === 'ready' && prev !== 'ready') foodReady(o);
    if (TERMINAL.includes(o.status)) closeStream();
    if (sheet && view === 'track') showTrack(); dock();
  }
  async function refresh() { if (!active) return; try { apply((await api(`/api/v1/public/orders/${active.order.id}?t=${encodeURIComponent(active.token)}`)).order); } catch (e) { if (e.status === 404) { LS(K.order(), null); active = null; closeStream(); dock(); } } }
  function openStream() {
    closeStream(); if (!active || TERMINAL.includes(active.order.status) || !('EventSource' in window)) { startPoll(); return; }
    es = new EventSource(`/api/v1/public/orders/${active.order.id}/stream?t=${encodeURIComponent(active.token)}`);
    es.addEventListener('hello', refresh);                       // after any reconnect, load the current truth
    es.addEventListener('order', (e) => apply(JSON.parse(e.data).order));
    startPoll();
  }
  const startPoll = () => { clearInterval(pollTimer); pollTimer = setInterval(() => { if (!document.hidden && active && !TERMINAL.includes(active.order.status)) refresh(); }, 20000); }; // safety net
  function closeStream() { es?.close(); es = null; }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

  /* ---------- "Your food is ready" ---------- */
  function unlockAudio() { try { audio ??= new (window.AudioContext || window.webkitAudioContext)(); audio.resume?.(); } catch {} }
  function chime() {
    try { unlockAudio(); [[784, 0], [988, .16], [1319, .32]].forEach(([f, t]) => { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = f; o.connect(g); g.connect(audio.destination); const at = audio.currentTime + t; g.gain.setValueAtTime(.0001, at); g.gain.exponentialRampToValueAtTime(.3, at + .02); g.gain.exponentialRampToValueAtTime(.0001, at + .4); o.start(at); o.stop(at + .45); }); } catch {}
  }
  function foodReady(o) {
    chime(); try { navigator.vibrate?.([300, 120, 300, 120, 500]); } catch {}
    try { if ('Notification' in window && Notification.permission === 'granted') new Notification('Your food is ready!', { body: `Order ${o.number} · ${where(o)}`, tag: 'food-ready' }); } catch {}
    let b = document.getElementById('oBanner');
    if (!b) { b = document.createElement('button'); b.id = 'oBanner'; b.type = 'button'; b.className = 'o-banner'; document.body.appendChild(b); }
    b.innerHTML = `<span>🍽️</span><div><b>Your food is ready!</b><small>Order ${esc(o.number)} · ${where(o)}. Tap to see your order.</small></div>`;
    b.onclick = () => { b.remove(); openTrack(); };
    setTimeout(() => b.remove(), 30000);
  }

  /* ---------- start ---------- */
  function init(menu) {
    data = menu; slug = location.pathname.split('/').pop();
    const saved = LS(K.cart()) || [];
    saved.forEach(([id, l]) => { if (byId(id) && l?.qty > 0) cart.set(id, { qty: Math.min(50, l.qty), note: l.note || '' }); });
    const o = LS(K.order());
    dock();
    if (o?.id) {
      active = { order: { id: o.id, version: 0, status: 'placed', status_label: '', number: '', table: '', items: [] }, token: o.token };
      api(`/api/v1/public/orders/${o.id}?t=${encodeURIComponent(o.token)}`).then((r) => { active.order = r.order; lastStatus = r.order.status; if (TERMINAL.includes(r.order.status)) { /* shown once, then forgotten */ } openStream(); dock(); })
        .catch(() => { LS(K.order(), null); active = null; dock(); });
    }
  }
  return { init, handle, cardControl, sheetControl, openCart };
})();
