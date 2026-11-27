// Guest ordering on the menu page: cart -> checkout -> live tracking -> tip and payment.
// Everything the guest sees about money is a preview; the server recomputes the bill from the menu.
const Ordering = (() => {
  let data, slug, cart = new Map(), active = null, sheet = null, view = null, es = null, pollTimer = 0, audio, lastStatus = null;
  // nothing is saved on the phone: the cart, the details typed and the choices live only while the page is open (a refresh starts clean)
  const mem = new Map();
  const LS = (k, v) => { if (v === undefined) return mem.has(k) ? mem.get(k) : null; if (v === null) mem.delete(k); else mem.set(k, v); return null; };
  const K = { cart: () => `dm_cart:${slug}`, order: () => `dm_order:${slug}`, cust: 'dm_customer', names: 'dm_names', idem: () => `dm_idem:${slug}` };
  const items = () => data.categories.flatMap((c) => c.items);
  const byId = (id) => items().find((i) => i.id === id);
  // A cart line is a product, or a product at a chosen weight (grocery): its key is the id, or "id|weight".
  const keyOf = (id, wt) => (wt ? `${id}|${wt}` : String(id));
  const splitKey = (k) => { const [id, ...r] = String(k).split('|'); return { id: Number(id), wt: r.join('|') }; };
  const sel = new Map(); // product id -> the weight shown on its card
  const optsOf = (i) => i.weights || [];
  const selWt = (i) => { const o = optsOf(i); if (!o.length) return ''; const w = sel.get(i.id); return o.some((x) => x.label === w) ? w : o[0].label; };
  const unitPrice = (i, wt) => { const o = optsOf(i); if (!o.length) return i.price; return (o.find((x) => x.label === (wt || o[0].label)) || o[0]).price; };
  const brandOf = (i) => (i.brand && i.brand !== 'X' ? i.brand : '');
  const lineList = () => [...cart].map(([key, l]) => { const { id, wt } = splitKey(key), item = byId(id); return { key, id, wt, ...l, item, unit: item ? unitPrice(item, wt) : 0 }; }).filter((l) => l.item && (!l.wt || optsOf(l.item).some((o) => o.label === l.wt)));
  const count = () => lineList().reduce((n, l) => n + l.qty, 0);
  const subtotal = () => lineList().reduce((s, l) => s + l.qty * l.unit, 0);
  // service charge and GST, worked out in paise exactly as the server does, so the amount shown is the amount charged
  const charges = () => {
    const sub = Math.round(subtotal() * 100), sp = Number(data.restaurant.service_percent) || 0, gp = Number(data.restaurant.gst_percent) || 0;
    const service = Math.round(sub * Math.round(sp * 100) / 10000), gst = Math.round((sub + service) * Math.round(gp * 100) / 10000);
    return { service: service / 100, gst: gst / 100, sp, gp, total: (sub + service + gst) / 100 };
  };
  const chargeRows = () => { const c = charges(); return `${c.service ? `<div class="o-fee"><span>Service charge (${c.sp}%)</span><b>${rupees(c.service)}</b></div>` : ''}${c.gst ? `<div class="o-fee"><span>GST (${c.gp}%)</span><b>${rupees(c.gst)}</b></div>` : ''}`; };
  const TERMINAL = ['paid', 'cancelled'];

  /* ---------- cart ---------- */
  function save() { LS(K.cart(), [...cart]); LS(K.idem(), null); }
  function setQty(key, qty) {
    qty = Math.max(0, Math.min(50, qty));
    if (qty) cart.set(key, { qty, note: cart.get(key)?.note || '' }); else cart.delete(key);
    save(); refreshControls(splitKey(key).id); dock();
    if (view === 'cart') showCart();
  }
  const ctl = (i) => {
    const wt = selWt(i), key = keyOf(i.id, wt), q = cart.get(key)?.qty || 0;
    const chips = optsOf(i).length ? `<div class="m-wt" role="group" aria-label="Weight">${optsOf(i).map((o) => `<button type="button" class="${o.label === wt ? 'on' : ''}" data-owt="${i.id}" data-w="${esc(o.label)}">${esc(o.label)}</button>`).join('')}</div>` : '';
    return chips + (q
      ? `<div class="m-step"><button type="button" data-ominus="${esc(key)}" aria-label="One less ${esc(i.name)}">−</button><b>${q}</b><button type="button" data-oplus="${esc(key)}" aria-label="One more ${esc(i.name)}">+</button></div>`
      : `<button type="button" class="m-add" data-oadd="${esc(key)}" aria-label="Add ${esc(i.name)} to your order">+ Add</button>`); };
  const cardControl = (i) => `<div class="m-ctl" data-octl="${i.id}">${ctl(i)}</div>`;
  const refreshControls = (id) => { const i = byId(id); document.querySelectorAll(`[data-octl="${id}"]`).forEach((el) => { if (i) el.innerHTML = ctl(i); }); if (i) document.querySelectorAll(`[data-pr="${id}"]`).forEach((el) => { el.textContent = rupees(unitPrice(i, selWt(i))); }); };

  // taps on the + / − controls (called by the menu page before it opens an item)
  function handle(e) {
    const w = e.target.closest('[data-owt]'); if (w) { sel.set(Number(w.dataset.owt), w.dataset.w); refreshControls(Number(w.dataset.owt)); e.stopPropagation(); return true; } // a weight chosen on the card
    const a = e.target.closest('[data-oadd],[data-oplus],[data-ominus]'); if (!a) return false;
    const key = a.dataset.oadd || a.dataset.oplus || a.dataset.ominus, q = cart.get(key)?.qty || 0;
    setQty(key, a.dataset.ominus ? q - 1 : q + 1); e.stopPropagation(); return true;
  }
  const sheetControl = (i) => `<div class="o-sheetctl" data-octl="${i.id}">${ctl(i)}</div>`;

  /* ---------- dock (bottom bars) ---------- */
  // the Track button shows where the order is right now
  function trackLabel() { const fb = document.getElementById('oFindBtn'); if (!fb) return; fb.textContent = 'Track'; fb.title = active ? `Order ${active.order.number}: ${active.order.status_label}` : 'Track my order'; }
  function dock() {
    let el = document.getElementById('oDock');
    if (!el) { el = document.createElement('div'); el.id = 'oDock'; el.className = 'o-dock'; document.body.appendChild(el); el.addEventListener('click', (e) => { const b = e.target.closest('[data-dock]'); if (b) b.dataset.dock === 'cart' ? openCart() : openTrack(); }); }
    const n = count(), bits = [];
    if (n) bits.push(`<button type="button" class="o-bar" data-dock="cart"><span>${n} item${n > 1 ? 's' : ''}</span><b>${rupees(charges().total)}</b><i>View order →</i></button>`);
    el.innerHTML = bits.join(''); document.body.classList.toggle('has-dock', bits.length > 0); trackLabel();
  }

  /* ---------- sheet shell ---------- */
  function openSheet() {
    if (sheet) return sheet;
    sheet = document.createElement('div'); sheet.className = 'o-sheet'; sheet.setAttribute('role', 'dialog'); sheet.setAttribute('aria-modal', 'true');
    sheet.innerHTML = '<div class="o-box"><button class="o-x" type="button" aria-label="Close">✕</button><div class="o-head hidden"></div><div class="o-body"></div><div class="o-foot hidden"></div></div>';
    sheet.addEventListener('click', (e) => { if (e.target === sheet || e.target.closest('.o-x')) closeSheet(); });
    document.addEventListener('keydown', onEsc); document.body.appendChild(sheet); document.body.style.overflow = 'hidden';
    return sheet;
  }
  const onEsc = (e) => { if (e.key === 'Escape') closeSheet(); };
  function closeSheet() {
    if (!sheet) return;
    sheet.remove(); sheet = null; view = null; step = 'order'; document.body.style.overflow = ''; document.removeEventListener('keydown', onEsc);
    if (active && TERMINAL.includes(active.order.status)) { LS(K.order(), null); active = null; closeStream(); } // the guest has seen how it ended
    dock();
  }
  const body = () => sheet.querySelector('.o-body');
  // the buttons that stay at the bottom of the sheet while the form scrolls
  const head = (html) => { const h = sheet?.querySelector('.o-head'); if (!h) return; h.innerHTML = html || ''; h.classList.toggle('hidden', !html); }; // the title and tabs stay put while the dishes scroll
  const foot = (html) => { const f = sheet?.querySelector('.o-foot'); if (!f) return; sheet.querySelector('.o-box').classList.toggle('nox', view === 'find' || view === 'track'); f.innerHTML = html || ''; f.classList.toggle('hidden', !html); };

  /* ---------- cart view ---------- */
  function openCart() { step = 'order'; openSheet(); showCart(); }
  const GR = () => !!data.restaurant.grocery; // the grocery store: delivery or pickup, no tables
  const where = (o) => (o.parcel ? 'Parcel' : o.fulfil === 'delivery' ? 'Delivery' : o.fulfil === 'pickup' ? 'Pickup' : o.table ? `Table ${esc(o.table)}` : 'Pickup');
  const parcelOn = () => !GR() && !!data.restaurant.parcel, mode = () => (LS('dm_mode:' + slug) === 'parcel' ? 'parcel' : 'dine'); // the restaurant allows parcels: the guest picks Table or Parcel (table based) or ticks Parcel (non table based)
  const counter = () => GR() || data.restaurant.order_type === 'counter' || (parcelOn() && mode() === 'parcel');
  const readyText = () => (GR() ? 'Your package is ready!' : 'Your food is ready!');
  // table based menu: a Table / Parcel dropdown. Non table based menu: a Parcel check box. A parcel needs no table and is paid with the order.
  const parcelPick = () => (data.restaurant.order_type === 'counter'
    ? `<div class="o-modes"><label class="o-mode ${mode() === 'parcel' ? 'on' : ''}"><input type="checkbox" name="mode" value="parcel" ${mode() === 'parcel' ? 'checked' : ''}><span>Parcel</span></label></div>`
    : `<label style="white-space:nowrap">How do you want your order?</label><div class="o-modes"><label class="o-mode ${mode() === 'dine' ? 'on' : ''}"><input type="checkbox" name="mode" value="dine" ${mode() === 'dine' ? 'checked' : ''}><span>Hotel</span></label><label class="o-mode ${mode() === 'parcel' ? 'on' : ''}"><input type="checkbox" name="mode" value="parcel" ${mode() === 'parcel' ? 'checked' : ''}><span>Parcel</span></label></div>`);
  // how a parcel (or any order paid with the order) will be paid: only what the restaurant has switched on
  const payChoices = () => { const R = data.restaurant; return [R.pay_online && ['online', 'Pay online'], R.upi && ['upi', 'Pay by UPI'], R.counter_pay && ['counter', 'Pay at the counter']].filter(Boolean); };
  const payPick = (d) => { if (GR() || !prepay()) return ''; const o = payChoices(); if (!o.length) return data.restaurant.demo ? '' : '<p class="note">Please ask a team member to take your payment.</p>'; const c = o.some((x) => x[0] === d.pay) ? d.pay : o[0][0]; return `<label>Payment</label><div class="o-opts">${o.map(([v, l]) => `<label class="o-opt"><input type="radio" name="pay" value="${v}" ${v === c ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`; };
  const prepay = () => data.restaurant.pay_mode === 'now' || (parcelOn() && mode() === 'parcel'); // a parcel is always paid with the order
  const submitLabel = () => (prepay() ? `Pay ${rupees(charges().total)}` : `Proceed · ${rupees(charges().total)}`);
  const digits = (m) => String(m || '').replace(/\D/g, '').slice(-10);
  const nameFor = (m) => (digits(m).length === 10 ? (LS(K.names) || {})[digits(m)] || '' : '');
  const rememberName = (m, n) => { if (digits(m).length === 10) LS(K.names, { ...(LS(K.names) || {}), [digits(m)]: n }); };
  // The table from the QR code: remembered for 6 hours so it survives a reload or a trip back from the tracking screen
  function lockedTable() {
    try {
      const q = new URLSearchParams(location.search).get('table');
      if (q) { const t = q.trim().slice(0, 20); if (t) LS(`dm_table:${slug}`, { t, at: Date.now() }); }
      const k = LS(`dm_table:${slug}`); return k && Date.now() - k.at < 6 * 3600 * 1000 ? k.t : '';
    } catch { return ''; }
  }
  let step = 'order'; // the order sheet has two tabs: 1 Order (the dishes), 2 Your details (the form)
  let draft = null; // what the guest has typed, kept when a quantity change redraws the sheet
  // Grocery: who and where (name, mobile, email; for delivery the address, PIN code and a landmark) and how it will be paid, before the order is sent
  function groceryForm(d) {
    const pins = data.restaurant.delivery_pins || [], del = d.fulfil !== 'pickup', R = data.restaurant;
    const pay = [R.pay_online && ['online', 'Pay online now'], R.upi && ['upi', 'Pay by UPI now'], ['cod', del ? 'Pay on delivery' : 'Pay at pickup']].filter(Boolean);
    const chosen = pay.some((o) => o[0] === d.pay) ? d.pay : pay[0][0];
    return `<form id="oForm" novalidate><label>Mobile number</label><input name="mobile" required type="tel" inputmode="tel" autocomplete="tel" enterkeyhint="next" maxlength="16" placeholder="10-digit mobile number" value="${esc(d.mobile)}">
      <label>Your name</label><input name="name" required maxlength="60" autocomplete="name" autocapitalize="words" enterkeyhint="next" value="${esc(d.name)}">
      <label>Email</label><input name="email" required type="email" inputmode="email" autocomplete="email" enterkeyhint="next" maxlength="120" placeholder="you@example.com" value="${esc(d.email)}">
      <div class="o-seg" role="radiogroup" aria-label="Delivery or pickup"><label><input type="radio" name="fulfil" value="delivery" ${del ? 'checked' : ''}><span>🚚 Home delivery</span></label><label><input type="radio" name="fulfil" value="pickup" ${del ? '' : 'checked'}><span>🛍️ Pickup</span></label></div>
      ${del ? `<label>Delivery address</label><textarea name="address" rows="2" maxlength="200" autocomplete="street-address" placeholder="House / flat number, street, area">${esc(d.address)}</textarea>
        <label>PIN code</label>${pins.length ? `<select name="pin" required><option value="">Choose your PIN code</option>${pins.map((p) => `<option ${p === d.pin ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>` : '<p class="note">Home delivery is not available at this store yet. Please choose pickup.</p><input type="hidden" name="pin" value="">'}
        <label>Landmark</label><input name="landmark" maxlength="80" enterkeyhint="next" placeholder="Near the temple, opposite the bank…" value="${esc(d.landmark)}">` : ''}
      <label>Payment</label><div class="o-opts">${pay.map(([v, l]) => `<label class="o-opt"><input type="radio" name="pay" value="${v}" ${v === chosen ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
      <label for="oNote">Note for the store <span class="muted">(optional)</span></label><textarea id="oNote" maxlength="200" rows="2" enterkeyhint="done" autocapitalize="sentences">${esc(LS('dm_ordernote:' + slug) || '')}</textarea>
      <div class="err" id="oErr" role="alert"></div></form>`;
  }
  // the Proceed / Pay button works only when everything the form asks for has been filled in
  const formOk = (form) => {
    const f = form.elements, v = (n) => String(f[n]?.value || '').trim();
    if (digits(v('mobile')).length < 10 || !v('name')) return false;
    if (GR()) {
      if (!/^\S+@\S+\.\S+$/.test(v('email')) || !f.pay?.value) return false;
      if (f.fulfil.value === 'delivery' && (v('address').length < 5 || !/^\d{6}$/.test(v('pin')) || !v('landmark'))) return false;
      return true;
    }
    if (prepay() && payChoices().length && !f.pay?.value) return false;
    return counter() || !!v('table');
  };
  function showCart() {
    view = 'cart'; const ls = lineList(); foot(null); head(null);
    if (!ls.length) { body().innerHTML = '<h2>Your order</h2><p class="muted">Your order is empty. Tap “+ Add” on a dish to start.</p><button class="o-btn ghost" type="button" data-close>Browse the menu</button>'; body().querySelector('[data-close]').onclick = closeSheet; return; }
    if (canAdd(active?.order)) return showAddMore(ls);
    const saved = LS(K.cust) || {}, urlTable = counter() ? '' : lockedTable(), n = data.restaurant.table_count;
    const d = draft || (draft = { mobile: saved.mobile || '', name: saved.name || nameFor(saved.mobile) || '', table: urlTable || saved.table || '', email: saved.email || '', address: saved.address || '', pin: saved.pin || '', landmark: saved.landmark || '', fulfil: saved.fulfil || 'delivery', pay: saved.pay || '' });
    const tableField = n > 0 && !urlTable
      ? `<select name="table" required><option value="">Choose your table</option>${Array.from({ length: n }, (_, k) => `<option value="${k + 1}" ${String(k + 1) === String(d.table) ? 'selected' : ''}>Table ${k + 1}</option>`).join('')}</select>`
      : `<input name="table" required maxlength="20" placeholder="e.g. 7" enterkeyhint="next" autocapitalize="characters" autocomplete="off" value="${esc(d.table)}" ${urlTable ? 'readonly' : ''}>`;
    const tableBlock = `<label>Table number${urlTable ? ' <span class="muted">(from your QR code)</span>' : ''}</label>${tableField}`; // with parcels allowed it comes right after the Table / Parcel choice
    const tabs = `<h2 class="o-brand">${data.restaurant.logo ? `<img src="${esc(data.restaurant.logo)}" alt="">` : ''}<span>${esc(data.restaurant.name)}</span></h2><div class="o-tabs" aria-hidden="true"><div class="${step === 'order' ? 'on' : 'done'}"><i>${step === 'order' ? '1' : '✓'}</i> Order</div><div class="${step === 'form' ? 'on' : ''}"><i>2</i> Your details</div></div>`;
    const orderPart = `<div class="o-lines">${ls.map((l) => `<div class="o-line"><div class="nm"><span class="o-th">${l.item.image ? `<img src="${esc(l.item.image)}" alt="" loading="lazy">` : esc(l.item.name.charAt(0).toUpperCase())}</span><div class="nt"><b>${esc(l.item.name)}</b>${brandOf(l.item) || l.wt || l.item.weight ? `<small>${[brandOf(l.item), l.wt || l.item.weight].filter(Boolean).map(esc).join(' · ')}</small>` : ''}</div></div>
        <div class="m-step"><button type="button" data-q="-1" data-id="${esc(l.key)}" aria-label="One less">−</button><b>${l.qty}</b><button type="button" data-q="1" data-id="${esc(l.key)}" aria-label="One more">+</button></div>
        <div class="amt">${rupees(l.qty * l.unit)}</div></div>`).join('')}</div>
      ${charges().service || charges().gst ? `<div class="o-fee"><span>Subtotal</span><b>${rupees(subtotal())}</b></div>${chargeRows()}` : ''}
      <div class="o-sum"><span>Total</span><b>${rupees(charges().total)}</b></div>`;
    const formPart = `
      ${GR() ? groceryForm(d) : `<form id="oForm" novalidate>${parcelOn() ? parcelPick() + (counter() ? '' : tableBlock) : ''}<label>Mobile number</label><input name="mobile" required type="tel" inputmode="tel" autocomplete="tel" enterkeyhint="next" maxlength="16" placeholder="10-digit mobile number" value="${esc(d.mobile)}">
      <label>Your name</label><input name="name" required maxlength="60" autocomplete="name" autocapitalize="words" enterkeyhint="next" value="${esc(d.name)}">
      ${parcelOn() || counter() ? '' : tableBlock}
      ${payPick(d)}
      <label for="oNote">Anything for the kitchen? <span class="muted">(optional)</span></label><textarea id="oNote" maxlength="200" rows="2" enterkeyhint="done" autocapitalize="sentences">${esc(LS('dm_ordernote:' + slug) || '')}</textarea>
      <div class="err" id="oErr" role="alert"></div></form>`}`;
    head(tabs); body().innerHTML = step === 'order' ? orderPart : formPart;
    const b = body();
    b.querySelectorAll('[data-q]').forEach((x) => x.onclick = () => setQty(x.dataset.id, (cart.get(x.dataset.id)?.qty || 0) + Number(x.dataset.q)));
    if (step === 'order') { // tab 1: check the dishes, then Confirm order moves on to the details
      foot(`<button class="o-btn ghost" type="button" id="oCancelSheet">Cancel</button><button class="o-btn" type="button" id="oConfirm">Confirm order</button>`);
      sheet.querySelector('#oCancelSheet').onclick = closeSheet;
      sheet.querySelector('#oConfirm').onclick = () => { step = 'form'; showCart(); body().scrollTop = 0; };
      return;
    }
    foot(`<button class="o-btn ghost" type="button" id="oBack">Back</button><button class="o-btn" id="oSubmit" type="submit" form="oForm" disabled>${GR() ? `Place order · ${rupees(charges().total)}` : submitLabel()}</button>`);
    sheet.querySelector('#oBack').onclick = () => { step = 'order'; showCart(); };
    const form = b.querySelector('#oForm'), mob = form.elements.mobile, nm = form.elements.name; let auto = nm.value;
    const fillName = (n2) => { if (n2 && (!nm.value.trim() || nm.value === auto)) { nm.value = n2; auto = n2; d.name = n2; nm.dispatchEvent(new Event('input', { bubbles: true })); } };
    let asked = '';
    mob.addEventListener('input', () => { const dg = digits(mob.value); fillName(nameFor(mob.value)); if (dg.length === 10 && dg !== asked) { asked = dg; api(`/api/v1/public/menu/${encodeURIComponent(slug)}/guest-name?mobile=${dg}`).then((r) => { if (digits(mob.value) === dg) fillName(r.name); }).catch(() => {}); } });
    if (digits(mob.value).length === 10) mob.dispatchEvent(new Event('input')); // a number we know shows its name
    form.addEventListener('input', () => { d.mobile = mob.value; d.name = nm.value; if (form.elements.table) d.table = form.elements.table.value; if (!GR() && form.elements.pay) d.pay = form.elements.pay.value; });
    if (GR()) { // keep every field when the form is redrawn (delivery <-> pickup changes what is asked)
      const sync = () => { const f = form.elements; d.email = f.email.value; d.fulfil = f.fulfil.value; d.pay = f.pay.value; if (f.address) { d.address = f.address.value; d.pin = f.pin.value; d.landmark = f.landmark.value; } };
      form.addEventListener('input', sync); form.addEventListener('change', (e) => { sync(); if (e.target.name === 'fulfil') showCart(); });
    }
    form.addEventListener('change', (e) => { if (e.target.name === 'mode') { const tbl = data.restaurant.order_type !== 'counter'; LS('dm_mode:' + slug, tbl ? (e.target.value === 'parcel' ? (e.target.checked ? 'parcel' : 'dine') : (e.target.checked ? 'dine' : 'parcel')) : (e.target.checked ? 'parcel' : 'dine')); showCart(); } });
    b.querySelector('#oNote').oninput = (e) => LS('dm_ordernote:' + slug, e.target.value);
    form.onsubmit = submitOrder;
    const go = sheet.querySelector('#oSubmit'), check = () => { go.disabled = !formOk(form); };
    form.addEventListener('input', check); form.addEventListener('change', check); check();
  }
  // More dishes after the order was sent: they join the same bill (no name, mobile or table to type again)
  const canAdd = (o) => !!o && ['placed', 'confirmed', 'ready', 'served'].includes(o.status) && o.payment.status === 'unpaid';
  function showAddMore(ls) {
    view = 'cart'; const o = active.order; foot(null); head(null);
    body().innerHTML = `<h2>Add to order ${esc(o.number)}</h2><p class="muted small">These dishes are added to the same bill. ${o.status === 'placed' ? '' : 'The table supplier confirms them and tells the kitchen.'}</p>
      <div class="o-lines">${ls.map((l) => `<div class="o-line"><div class="nm"><span class="o-th">${l.item.image ? `<img src="${esc(l.item.image)}" alt="" loading="lazy">` : esc(l.item.name.charAt(0).toUpperCase())}</span><div class="nt"><b>${esc(l.item.name)}</b>${brandOf(l.item) || l.wt || l.item.weight ? `<small>${[brandOf(l.item), l.wt || l.item.weight].filter(Boolean).map(esc).join(' · ')}</small>` : ''}</div></div>
        <div class="m-step"><button type="button" data-q="-1" data-id="${esc(l.key)}" aria-label="One less">−</button><b>${l.qty}</b><button type="button" data-q="1" data-id="${esc(l.key)}" aria-label="One more">+</button></div>
        <div class="amt">${rupees(l.qty * l.unit)}</div></div>`).join('')}</div>
      <div class="o-sum"><span>Added to the bill</span><b>${rupees(subtotal())}</b></div><p class="muted small">Service charge and tax are added to the bill.</p>
      <div class="err" id="oErr" role="alert"></div><button class="o-btn" type="button" id="oAddGo">Add to my order</button><button class="o-btn ghost" type="button" id="oAddBack">Back to my order</button>`;
    const b = body();
    b.querySelectorAll('[data-q]').forEach((x) => x.onclick = () => setQty(x.dataset.id, (cart.get(x.dataset.id)?.qty || 0) + Number(x.dataset.q)));
    b.querySelector('#oAddBack').onclick = showTrack;
    b.querySelector('#oAddGo').onclick = async (e) => {
      e.target.disabled = true; e.target.textContent = 'Adding…';
      try { const r = await call('items', 'POST', { items: lineList().map((l) => ({ item_id: l.id, wt: l.wt || undefined, qty: l.qty })) }); cart.clear(); save(); document.querySelectorAll('[data-octl]').forEach((el) => { const i = byId(Number(el.dataset.octl)); if (i) el.innerHTML = ctl(i); }); apply(r.order); showTrack(); toast(o.status === 'placed' ? 'Added to your order' : 'Sent to the table supplier'); }
      catch (er) { b.querySelector('#oErr').textContent = er.message; e.target.disabled = false; e.target.textContent = 'Add to my order'; if (er.status === 409) { cart.forEach((l, key) => { if (!byId(splitKey(key).id)) cart.delete(key); }); save(); } }
    };
  }
  // Demo restaurant: nothing real is paid. UPI is shown as paid and waiting for approval; counter payment is asked for; any problem is ignored.
  async function demoPay(how) {
    try {
      if (how === 'upi') { await call('pay/upi', 'POST'); apply((await call('pay/upi/claim', 'POST')).order); }
      else apply((await call('pay/counter', 'POST')).order); // any other choice (or none): the demo takes it as paid
    } catch {}
  }
  async function submitOrder(e) {
    e.preventDefault();
    const f = e.target.elements, err = body().querySelector('#oErr'), btn = sheet.querySelector('#oSubmit');
    err.textContent = '';
    if (!f.name.value.trim() || !f.mobile.value.trim() || (!counter() && !f.table.value.trim())) { err.textContent = counter() ? 'Please fill in your mobile number and name.' : 'Please fill in your name, mobile number and table.'; return; }
    const chosenPay = !GR() && f.pay ? f.pay.value : '';
    unlockAudio(); btn.disabled = true; btn.textContent = 'Sending…';
    // one key per cart: a double tap or a retry after a bad network cannot create a second order
    let key = LS(K.idem()); if (!key) { key = (crypto.randomUUID?.() || String(Date.now()) + Math.random()); LS(K.idem(), key); }
    try {
      const r = await api(`/api/v1/public/menu/${encodeURIComponent(slug)}/orders`, 'POST', {
        name: f.name.value, mobile: f.mobile.value, table: f.table?.value || '', ...(parcelOn() && { parcel: mode() === 'parcel' }), ...(GR() && { email: f.email.value, fulfil: f.fulfil.value, address: f.address?.value, pin: f.pin?.value, landmark: f.landmark?.value, pay: f.pay.value }), note: LS('dm_ordernote:' + slug) || '', idem_key: key,
        items: lineList().map((l) => ({ item_id: l.id, wt: l.wt || undefined, qty: l.qty })),
      });
      LS(K.cust, { name: f.name.value.trim(), mobile: f.mobile.value.trim(), table: f.table?.value.trim() || '', ...(GR() && { email: f.email.value.trim(), fulfil: f.fulfil.value, address: f.address?.value || '', pin: f.pin?.value || '', landmark: f.landmark?.value || '', pay: f.pay.value }) }); rememberName(f.mobile.value, f.name.value.trim()); draft = null; step = 'order';
      active = { order: r.order, token: r.token }; LS(K.order(), { id: r.order.id, token: r.token });
      cart.clear(); save(); LS('dm_ordernote:' + slug, null); document.querySelectorAll('[data-octl]').forEach((el) => { const i = byId(Number(el.dataset.octl)); if (i) el.innerHTML = ctl(i); });
      lastStatus = r.order.status; openStream(); dock();
      let demoDone = false; if (!GR() && needsPrepay(r.order) && data.restaurant.demo) { btn.textContent = 'Paying…'; await demoPay(chosenPay); demoDone = true; } // the demo pays first, so the list below already says Confirmed
      showFind(undefined, f.mobile.value); sheet?.querySelector('#oFGo')?.click(); // after the order: the Track list for this mobile number, ready
      if (GR() && needsPrepay(r.order)) { if (f.pay.value === 'online') payOnline({ target: document.createElement('button') }); else if (f.pay.value === 'upi') openUpiApps(r.order); }
      else if (demoDone) { /* paid above */ } // the demo restaurant: payment is pretended, with no payment app and no errors
      else if (needsPrepay(r.order)) { if (chosenPay === 'online') payOnline({ target: document.createElement('button') }); else if (chosenPay === 'upi') openUpiApps(r.order); else if (chosenPay === 'counter') call('pay/counter', 'POST').then((x) => apply(x.order)).catch(() => {}); } // "pay with the order": start the payment now
    } catch (er) { err.textContent = er.message; btn.disabled = false; btn.innerHTML = GR() ? `Place order · ${rupees(charges().total)}` : submitLabel(); if (er.status === 409) { cart.forEach((l, key) => { if (!byId(splitKey(key).id)) cart.delete(key); }); save(); } }
  }

  /* ---------- find my order by mobile number ---------- */
  // the payment of an order in a few words
  const payState = (o) => { const p = o.payment || {}; return o.status === 'cancelled' ? '' : p.status === 'paid' ? `<span class="o-ps ok">✓ Paid${p.method ? ` · ${esc(String(p.method).toUpperCase())}` : ''}</span>` : p.requested === 'upi' && p.claimed ? '<span class="o-ps wait">Payment sent · waiting for the restaurant to approve</span>' : p.requested === 'upi' ? '<span class="o-ps wait">Unpaid · paying by UPI</span>' : p.requested === 'counter' ? '<span class="o-ps wait">Unpaid · will pay at the counter</span>' : '<span class="o-ps due">Unpaid</span>'; };
  const typeOf = (o) => (o.parcel ? 'Parcel' : o.fulfil === 'delivery' ? 'Delivery' : o.fulfil === 'pickup' ? 'Pickup' : o.table ? `Dining · Table ${esc(o.table)}` : 'Pickup');
  function openFind() { openSheet(); showFind(); }
  let findMob = '', findTab = 'live';
  const relookup = async () => { try { const r = await api(`/api/v1/public/menu/${encodeURIComponent(slug)}/orders/lookup?mobile=${encodeURIComponent(findMob)}`); if (sheet && view === 'find') showFind(r.orders, findMob); } catch {} };
  function showFind(found, mobile) {
    view = 'find'; foot(null); head(null); const m = mobile ?? ''; findMob = String(m).replace(/\D/g, '').slice(-10);
    const when = (t) => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }); };
    const EMPTY = { live: ['No live orders', 'Orders that are being prepared will show up here.'], done: ['No completed orders yet', 'Your paid and finished orders will appear here.'], none: ['No orders found', 'We could not find any order for this number in the last 24 hours.'] };
    const emptyBox = (k) => `<div class="of-empty"><svg viewBox="0 0 120 120" width="110" height="110" aria-hidden="true"><circle cx="60" cy="60" r="52" fill="#e8f0fb"/><ellipse cx="60" cy="72" rx="34" ry="9" fill="#c9daf3"/><path d="M26 66a34 34 0 0 1 68 0z" fill="#fff" stroke="#0b55b8" stroke-width="3"/><circle cx="60" cy="30" r="5" fill="#fff" stroke="#0b55b8" stroke-width="3"/><path d="M20 66h80" stroke="#0b55b8" stroke-width="3" stroke-linecap="round"/><path d="M46 20c-4-5 4-8 0-13M74 20c-4-5 4-8 0-13" stroke="#8fb2e6" stroke-width="3" fill="none" stroke-linecap="round"/></svg><h3>${EMPTY[k][0]}</h3><p>${EMPTY[k][1]}</p></div>`;
    const isDone = (o) => ['paid', 'cancelled'].includes(o.status), liveN = found ? found.filter((o) => !isDone(o)).length : 0, doneN = found ? found.length - liveN : 0;
    const shown = found ? found.filter((o) => (findTab === 'done') === isDone(o)) : [];
    const card = (o) => { const STP = stepsFor(o), idx = stepIdx(o, STP), mine = active && active.order.id === o.id;
      const paidOk = o.payment?.status === 'paid', lab = ['awaiting', 'placed'].includes(o.status) ? (paidOk ? 'Confirmed' : 'Order placed') : o.status_label, nItems = o.items.reduce((t, i) => t + i.qty, 0);
      return `<details class="o-card o-fold s-${o.status}"><summary><div class="of-r1"><span class="o-tag">${o.parcel ? 'Parcel' : 'Dining'}</span><b>Order ${esc(o.number)}</b><span class="o-pill s-${o.status}">${o.status === 'confirmed' ? '<span class="o-cook" aria-hidden="true">🍳</span>' : ''}${esc(lab)}</span></div><div class="of-r2"><small>${nItems} item${nItems === 1 ? '' : 's'} - ${rupees(o.total)}</small>${paidOk && o.status !== 'cancelled' ? '<span class="o-paidchip">✓ Paid</span>' : ''}<span class="of-when">${esc(when(o.created_at))}</span><i class="chev" aria-hidden="true"></i></div></summary><div class="o-det">
        <div class="o-items">${o.items.map((i) => `<div class="o-it"><span class="o-th">${i.image ? `<img src="${esc(i.image)}" alt="" loading="lazy">` : esc(String(i.name).charAt(0).toUpperCase())}</span><b>${esc(i.name)}</b><em>× ${i.qty}</em></div>`).join('')}</div>
        <div class="o-kv"><span>Status</span><b>${esc(lab)}</b></div>
        <div class="o-kv"><span>Order type</span><b>${typeOf(o)}</b></div>
        ${o.subtotal != null ? `<details class="o-kv o-kvd"><summary><span>Total</span><b>${rupees(o.total)}</b><i class="chev" aria-hidden="true"></i></summary><div class="o-kvs"><div><span>Subtotal</span><b>${rupees(o.subtotal)}</b></div>${o.service ? `<div><span>Service charge (${o.service_percent}%)</span><b>${rupees(o.service)}</b></div>` : ''}${o.gst ? `<div><span>GST (${o.gst_percent}%)</span><b>${rupees(o.gst)}</b></div>` : ''}${o.tip ? `<div><span>Tip</span><b>${rupees(o.tip)}</b></div>` : ''}${o.service || o.gst || o.tip ? '' : '<div><span>Taxes &amp; extra charges</span><b>None</b></div>'}</div></details>` : `<div class="o-kv"><span>Total</span><b>${rupees(o.total)}</b></div>`}
        <div class="o-kv"><span>Payment</span><b>${payState(o) || '—'}</b></div>
        ${o.status === 'ready' ? `<p class="note">${counter() ? 'Your order is ready! Please collect it at the counter.' : 'Your food is ready!'}</p>` : ''}
        ${mine ? `<button class="o-btn ghost" type="button" data-open="${o.id}">Open full view</button>` : ''}</div></details>`; };
    body().innerHTML = `<h2>Track your order</h2><p class="muted small">Enter the mobile number you ordered with.</p>
      <form id="oFind" novalidate><input name="mobile" type="tel" inputmode="tel" autocomplete="tel" enterkeyhint="done" maxlength="10" placeholder="10-digit mobile number" value="${esc(String(m).replace(/\D/g, '').slice(-10))}">
      <div class="err" id="oFErr" role="alert"></div></form>
      ${found ? `<div class="of-tabs"><button type="button" data-ft="live" class="${findTab === 'live' ? 'on' : ''}">Live <i>${liveN}</i></button><button type="button" data-ft="done" class="${findTab === 'done' ? 'on' : ''}">Completed <i>${doneN}</i></button></div>${shown.length ? `<div class="o-results">${shown.map(card).join('')}</div>` : emptyBox(found.length ? findTab : 'none')}` : ''}`;
    const same = (v) => !!found && String(v).replace(/\D/g, '').slice(-10) === m.replace(/\D/g, '').slice(-10), labelFor = (v) => (same(v) ? 'Refresh' : 'Check status'), goLabel = labelFor(m);
    foot(`<button class="o-btn ghost" type="button" id="oFClose">Close</button><button class="o-btn" type="button" id="oFGo">${goLabel}</button>`);
    const b = body(), form = b.querySelector('#oFind'), ft = sheet.querySelector('.o-foot');
    b.addEventListener('toggle', (e) => { const d = e.target; if (d.open && d.classList.contains('o-card')) b.querySelectorAll('details.o-card[open]').forEach((x) => { if (x !== d) x.open = false; }); }, true); // one card open at a time
    b.querySelectorAll('[data-ft]').forEach((x) => x.onclick = () => { findTab = x.dataset.ft; showFind(found, m); });
    const mi = form.elements.mobile, go = ft.querySelector('#oFGo');
    const chk = () => { mi.value = mi.value.replace(/\D/g, '').slice(0, 10); go.disabled = mi.value.length !== 10; go.textContent = labelFor(mi.value); if (mi.value.length === 10) mi.blur(); };
    mi.addEventListener('input', chk); go.disabled = mi.value.length !== 10;
    ft.querySelector('#oFClose').onclick = closeSheet; ft.querySelector('#oFGo').onclick = () => run();
    const run = async () => {
      const mob = form.elements.mobile.value, err = b.querySelector('#oFErr'), btn = sheet.querySelector('#oFGo'); err.textContent = '';
      if (digits(mob).length < 10) { err.textContent = 'Please enter your 10-digit mobile number.'; return; }
      btn.disabled = true; btn.textContent = 'Checking…';
      b.querySelector('.o-results, .o-empty, #oLoad')?.remove(); form.insertAdjacentHTML('afterend', '<div class="o-load" id="oLoad" role="status" aria-label="Loading"><span>🍛</span><span>🍕</span><span>🍔</span><span>🍜</span></div>');
      try { const [r] = await Promise.all([api(`/api/v1/public/menu/${encodeURIComponent(slug)}/orders/lookup?mobile=${encodeURIComponent(mob)}`), new Promise((ok) => setTimeout(ok, 3000))]); if (view === 'find') showFind(r.orders, mob); }
      catch (e) { b.querySelector('#oLoad')?.remove(); err.textContent = e.message; btn.disabled = false; btn.textContent = labelFor(mi.value); }
    };
    form.onsubmit = (e) => { e.preventDefault(); if (!go.disabled) run(); };
    b.querySelectorAll('[data-open]').forEach((x) => x.onclick = () => showTrack());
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
  // the grocery store's steps: placed, packing, packed (ready to pick up / on its way), completed
  const stepIdx = (o, STP) => { const i = STP.findIndex((x) => x[0] === o.status); return i < 0 && o.parcel && ['served', 'paid'].includes(o.status) ? STP.length : i; };
  const stepsFor = (o) => (o.parcel && !GR() ? [['confirmed', 'Confirmed'], ['ready', 'Ready']] : GR() ? [['placed', 'Order placed'], ['confirmed', 'Packing'], ['ready', o.fulfil === 'pickup' ? 'Ready to pick up' : 'Packed · on its way'], ['paid', 'Completed']] : STEPS);
  const noteFor = (o) => {
    if (GR()) return ({ awaiting: 'Complete your payment so the store can start on your order.', placed: o.payment.status === 'paid' ? 'Paid. The store is checking your order.' : 'Your order has been sent to the store. It will be approved shortly.', confirmed: 'Approved. The store is packing your order.', ready: o.fulfil === 'pickup' ? 'Your package is ready! Please come and pick it up.' : 'Your package is ready! The delivery partner is on the way.', paid: 'Completed. Thank you for shopping with us!' })[o.status] || '';
    return (counter() && o.status === 'ready' ? 'Your order is ready! Please collect it at the counter.' : NOTE[o.status]) || '';
  };
  function openTrack() { if (!active) return; openSheet(); showTrack(); }
  function showTrack() {
    if (!active || !sheet) return; view = 'track'; foot(null); head(null);
    const o = active.order, STP = stepsFor(o), idx = stepIdx(o, STP);
    const headBox = o.status === 'cancelled'
      ? `<div class="o-state bad"><h2>Order cancelled</h2><p>${esc(o.cancel_reason || 'The restaurant could not take this order.')}</p></div>`
      : `<div class="o-state s-${o.status}"><div class="big">${o.status === 'confirmed' ? '<div class="o-cooking" aria-hidden="true"><span class="steam"><i></i><i></i><i></i></span><span class="pan">🍳</span><span class="o-prog"><i></i></span></div>' : o.status === 'ready' ? '🍽️' : o.status === 'paid' ? '✓' : o.status === 'served' ? '😋' : o.status === 'confirmed' ? '👨‍🍳' : '⏳'}</div><h2>${o.status === 'ready' ? readyText() : esc(o.status_label)}</h2><p>${noteFor(o)}</p></div>`;
    const nItems = o.items.reduce((n, i) => n + i.qty, 0);
    const lines = `<div class="o-ilist">${o.items.map((i) => `<div><span>${esc(i.name)}${i.wt ? ` (${esc(i.wt)})` : ''}${i.note ? `<small>${esc(i.note)}</small>` : ''}</span><b>${i.qty}</b></div>`).join('')}</div>
      <details class="o-totbox"><summary><span>Total</span><b>${rupees(o.total)}</b><i class="chev" aria-hidden="true"></i></summary><div class="o-bill"><div><span>Subtotal</span><b>${rupees(o.subtotal)}</b></div>${o.service ? `<div><span>Service charge (${o.service_percent}%)</span><b>${rupees(o.service)}</b></div>` : ''}${o.gst ? `<div><span>GST (${o.gst_percent}%)</span><b>${rupees(o.gst)}</b></div>` : ''}${o.tip ? `<div><span>Tip</span><b>${rupees(o.tip)}</b></div>` : ''}</div></details>`;
    const waiting = o.pending ? `<p class="note"><b>Waiting for the table supplier</b><br>${o.pending.map((i) => `${i.qty} × ${esc(i.name)}`).join(', ')}. They are added to your bill once the team confirms them.</p>` : o.add_declined ? '<p class="note">Sorry, the extra dishes you asked for are not available right now.</p>' : '';
    const edited = o.edited && ['placed', 'confirmed', 'ready'].includes(o.status) ? '<p class="note">The restaurant updated your order. Please check the items below.</p>' : '';
    let extra = '';
    const cancelBtn = '<button class="o-btn ghost danger" type="button" id="oCancel">Cancel this order</button>';
    if (o.status === 'placed') extra = cancelBtn;
    if ((o.status === 'placed' || o.status === 'confirmed') && 'Notification' in window && Notification.permission === 'default') extra += '<button class="o-btn ghost" type="button" id="oNotify">🔔 Tell me when it’s ready</button>';
    if (o.status === 'served' || needsPrepay(o)) extra = payBlock(o) + (o.status === 'awaiting' ? cancelBtn : '');
    else if (o.pay_when === 'now' && o.payment.status === 'paid' && o.status !== 'paid') extra += '<p class="note">Paid. Thank you! Your food is on its way.</p>';
    if (o.status === 'paid' || o.status === 'cancelled') extra = '<button class="o-btn" type="button" id="oAgain">Order something else</button>';
    if (GR() && o.payment.requested === 'cod' && o.payment.status !== 'paid' && !['cancelled', 'paid'].includes(o.status)) extra = `<p class="note">💵 ${o.fulfil === 'pickup' ? 'Pay at pickup' : 'Pay on delivery'}: <b>${rupees(o.total)}</b></p>` + extra;
    if (canAdd(o) && !o.parcel) extra = `<button class="o-btn ghost" type="button" id="oMore">+ Add more dishes to this bill</button>` + extra;
    body().innerHTML = `<div class="o-tkv"><div class="o-kv"><span>Order ID</span><b class="o-id">${esc(o.number)}</b></div><div class="o-kv"><span>Order type</span><b>${typeOf(o)}</b></div></div>${GR() && o.address ? `<p class="small muted" style="margin:0 0 8px">Deliver to: ${esc(o.address.line)}, PIN ${esc(o.address.pin)} · near ${esc(o.address.landmark)}</p>` : ''}${headBox}${waiting}${edited}${lines}${extra}`;
    const b = body(); b.querySelector('#oCancel')?.addEventListener('click', cancelOrder);
    b.querySelector('#oMore')?.addEventListener('click', () => { closeSheet(); toast('Choose more dishes, then tap “View order”'); });
    foot('<button class="o-btn ghost" type="button" id="oTBack">Back</button><button class="o-btn" type="button" id="oRefresh">↻ Refresh</button>');
    const ft = sheet.querySelector('.o-foot');
    ft.querySelector('#oTBack').onclick = () => { showFind(undefined, findMob); if (findMob.length === 10) sheet?.querySelector('#oFGo')?.click(); };
    ft.querySelector('#oRefresh').onclick = async (e) => { e.target.textContent = 'Checking…'; await refresh(); if (sheet && view === 'track') showTrack(); };
    b.querySelector('#oNotify')?.addEventListener('click', async () => { try { await Notification.requestPermission(); } catch {} showTrack(); });
    b.querySelector('#oAgain')?.addEventListener('click', () => { closeSheet(); scrollTo({ top: 0, behavior: 'smooth' }); });
    if (GR()) b.querySelector('#oPayCounter')?.remove(); // the grocery store chose pay on delivery at checkout
    if (o.status === 'served' || needsPrepay(o)) bindPay();
  }
  async function cancelOrder() {
    if (!(await confirmDialog({ title: 'Cancel this order?', message: 'The restaurant has not started on it yet.', confirmText: 'Yes, cancel', danger: true }))) return;
    try { const r = await call(`cancel`, 'POST'); apply(r.order); } catch (e) { toast(e.message); }
  }

  /* ---------- tip and payment ---------- */
  const needsPrepay = (o) => o.pay_when === 'now' && o.payment.status === 'unpaid' && ['awaiting', 'placed', 'confirmed', 'ready'].includes(o.status);
  // ---- UPI: the guest's own payment app opens with the restaurant's UPI ID and the bill amount ----
  const phoneUa = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  // The '@' of the UPI ID must stay as it is: payment apps refuse a link with it written as %40. The payee name and note are kept plain.
  const upiLink = (o) => { const u = data.restaurant.upi, plain = (v, n) => encodeURIComponent(String(v).replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)), no = String(o.number).replace(/[^A-Za-z0-9]/g, ''); return `upi://pay?pa=${u.id.trim()}&pn=${plain(data.restaurant.name, 40) || 'Restaurant'}&am=${Number(o.total).toFixed(2)}&cu=INR&tn=${plain(`Order ${no}`, 40)}`; };
  // ---- "Pay": a popup of payment apps; the one chosen opens on its own pay page with the amount filled in ----
  // A web page cannot see which apps are installed, so the common UPI apps are listed and the phone says if one is missing (then the next try is "Other UPI app").
  const APPS = [
    { n: 'Google Pay', c: '#1a73e8', t: 'G', pkg: 'com.google.android.apps.nbu.paisa.user', ios: 'gpay://upi/pay' },
    { n: 'PhonePe', c: '#5f259f', t: 'Pe', pkg: 'com.phonepe.app', ios: 'phonepe://pay' },
    { n: 'Paytm', c: '#00baf2', t: 'P', pkg: 'net.one97.paytm', ios: 'paytmmp://pay' },
    { n: 'BHIM', c: '#e8590c', t: 'B', pkg: 'in.org.npci.upiapp', ios: 'upi://pay' },
    { n: 'Amazon Pay', c: '#232f3e', t: 'a', pkg: 'in.amazon.mShop.android.shopping', ios: null },
    { n: 'CRED', c: '#111', t: 'C', pkg: 'com.dreamplug.androidapp', ios: 'credpay://upi/pay' },
    { n: 'Other UPI app', c: '#16a34a', t: '₹', pkg: null, ios: 'upi://pay' },
  ];
  const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent), isAndroid = /Android/i.test(navigator.userAgent);
  const appLink = (app, o) => {
    const q = upiLink(o).slice('upi://pay?'.length);
    if (isAndroid && app.pkg) return `intent://pay?${q}#Intent;scheme=upi;package=${app.pkg};S.browser_fallback_url=${encodeURIComponent('upi://pay?' + q)};end`; // not installed: any UPI app can take it
    if (isIos && app.ios) return `${app.ios}?${q}`;
    return `upi://pay?${q}`;
  };
  function openUpiApps(o) {
    const u = data.restaurant.upi; if (!u) return;
    document.getElementById('oApps')?.remove();
    const el = document.createElement('div'); el.id = 'oApps'; el.className = 'o-apps'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Choose a payment app');
    const phone = isAndroid || isIos;
    el.innerHTML = `<div class="o-apps-box"><div class="o-apps-h"><div><b>Pay ${rupees(o.total)}</b><small>to ${esc(data.restaurant.name)}</small></div><button type="button" class="o-apps-x" aria-label="Close">✕</button></div>
      ${phone ? `<p class="muted small" style="margin:0 0 10px">Choose your payment app. It opens with the amount filled in.</p><div class="o-apps-grid">${APPS.map((a, i) => `<button type="button" class="o-app" data-app="${i}"><i style="background:${a.c}">${esc(a.t)}</i><span>${esc(a.n)}</span></button>`).join('')}</div>` : '<p class="muted small">Payment apps open on a phone. On this screen, scan the QR code or use the UPI ID below with any UPI app.</p>'}
      <div class="o-apps-alt">${u.qr ? `<img src="${esc(u.qr)}" alt="UPI QR code" width="200" height="200">` : ''}${u.id ? `<p class="o-upi-id">UPI ID <b>${esc(u.id)}</b><button type="button" class="o-copy" data-copy>Copy</button></p>` : ''}</div>
      <p class="muted small" style="margin:8px 0 0">After you pay, come back here and tap “I have paid”. If your app says the bank limit is exceeded, pay to the UPI ID above from inside the app instead.</p></div>`;
    const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    el.addEventListener('click', async (e) => {
      if (e.target === el || e.target.closest('.o-apps-x')) return close();
      if (e.target.closest('[data-copy]')) { navigator.clipboard?.writeText(u.id).then(() => { e.target.textContent = 'Copied ✓'; }).catch(() => toast('Long-press the UPI ID to copy it')); return; }
      const b = e.target.closest('[data-app]'); if (!b) return;
      const app = APPS[Number(b.dataset.app)]; b.disabled = true;
      try { let o2 = o; if (o.payment.requested !== 'upi') { o2 = (await call('pay/upi', 'POST')).order; apply(o2); } o = o2; if (data.restaurant.demo) { apply((await call('pay/upi/claim', 'POST')).order); close(); toast('Demo: payment sent to the restaurant'); return; } location.href = appLink(app, o2); } // tells the team, then opens the app
      catch (er) { toast(er.message); b.disabled = false; return; }
      setTimeout(() => { b.disabled = false; if (!document.hidden) toast(`Could not open ${app.n}. Try another app, or scan the QR code.`); else close(); }, 2500);
    });
    document.addEventListener('keydown', onKey); document.body.appendChild(el);
  }
  function upiBlock(o) {
    const u = data.restaurant.upi; if (!u) return '';
    const app = !!u.id && phoneUa;                                   // phones: a button that opens the payment app; computers: the QR code and UPI ID
    return `<div class="o-upi">
      <button class="o-btn" type="button" id="oPayUpi">Pay ${rupees(o.total)}</button>
      ${u.qr && app ? '<button class="o-btn ghost" type="button" id="oUpiQr">Show QR code</button>' : ''}
      <div class="o-upi-box ${app ? 'hidden' : ''}" id="oUpiBox">
        ${u.qr ? `<img src="${esc(u.qr)}" alt="UPI QR code" width="240" height="240">` : ''}
        <p class="small">${u.qr ? 'Scan with any UPI app' : 'Pay by UPI'} and pay <b>${rupees(o.total)}</b>.</p>
        ${u.id ? `<p class="o-upi-id">UPI ID <b>${esc(u.id)}</b><button type="button" class="o-copy" id="oUpiCopy">Copy</button></p>` : ''}
      </div>
      ${o.payment.requested === 'upi' ? (o.payment.claimed ? '<p class="note"><b>Payment submitted.</b> Waiting for the restaurant to approve it. This screen updates by itself.</p>' : '<p class="note">We’ve told the restaurant you are paying by UPI. After you pay, tap the button below.</p><button class="o-btn" type="button" id="oUpiDone">I have paid</button>') : o.payment.rejected ? '<p class="note">The restaurant has not received your payment. Please try again, or pay at the counter.</p>' : ''}
    </div>`;
  }
  const counterBtn = () => (data.restaurant.counter_pay ? `<button class="o-btn ${data.restaurant.pay_online || data.restaurant.upi ? 'ghost' : ''}" type="button" id="oPayCounter">Pay at the counter</button>` : (data.restaurant.pay_online || data.restaurant.upi || data.restaurant.demo ? '' : '<p class="note">Please ask a team member to take your payment.</p>')); // shown only when the restaurant allows it
  function payBlock(o) {
    if (o.status !== 'served') return `<div class="o-pay"><h3>Pay for your order</h3><div class="o-sum"><span>Total to pay</span><b>${rupees(o.total)}</b></div>
      ${data.restaurant.pay_online ? `<button class="o-btn" type="button" id="oPayOnline">Pay ${rupees(o.total)} online</button>` : ''}
      ${upiBlock(o)}
      ${o.payment.requested === 'counter' ? '<p class="note">We’ve told the restaurant you’ll pay at the counter. Please pay there; they will mark your order paid.</p>' : counterBtn()}</div>`;
    const sub = o.subtotal, pct = (p) => Math.round(sub * p / 100), chips = [0, 5, 10, 15].map((p) => ({ label: p ? `${p}%` : 'No tip', amt: pct(p) }));
    const sel = chips.find((c) => c.amt === o.tip) ? '' : (o.tip ? 'custom' : '');
    return `<div class="o-pay"><h3>Pay your bill</h3><p class="muted small">Add a tip if you’d like. It goes to the team.</p>
      <div class="o-chips" id="oTips">${chips.map((c) => `<button type="button" class="${o.tip === c.amt ? 'on' : ''}" data-tip="${c.amt}">${c.label}${c.amt ? `<small>${rupees(c.amt)}</small>` : ''}</button>`).join('')}<button type="button" class="${sel}" id="oCustomTip">Other</button></div>
      <div class="o-custom ${sel ? '' : 'hidden'}" id="oCustomBox"><input id="oTipIn" type="number" min="0" step="1" inputmode="numeric" enterkeyhint="done" placeholder="Tip amount (₹)" value="${o.tip || ''}"><button type="button" class="o-btn ghost" id="oTipSet">Set tip</button></div>
      <div class="o-sum"><span>Total to pay</span><b>${rupees(o.total)}</b></div>
      ${data.restaurant.pay_online ? `<button class="o-btn" type="button" id="oPayOnline">Pay ${rupees(o.total)} online</button>` : ''}
      ${upiBlock(o)}
      ${o.payment.requested === 'counter' ? '<p class="note">We’ve told the restaurant you’ll pay at the counter. A team member will come to you.</p>' : counterBtn()}</div>`;
  }
  function bindPay() {
    const b = body();
    b.querySelectorAll('[data-tip]').forEach((x) => x.onclick = () => setTip(Number(x.dataset.tip)));
    b.querySelector('#oCustomTip')?.addEventListener('click', () => { b.querySelector('#oCustomBox').classList.remove('hidden'); b.querySelector('#oTipIn').focus(); });
    b.querySelector('#oTipSet')?.addEventListener('click', () => setTip(Number(b.querySelector('#oTipIn').value) || 0));
    b.querySelector('#oPayCounter')?.addEventListener('click', async (e) => { e.target.disabled = true; try { apply((await call('pay/counter', 'POST')).order); } catch (er) { toast(er.message); e.target.disabled = false; } });
    b.querySelector('#oPayOnline')?.addEventListener('click', payOnline);
    b.querySelector('#oUpiQr')?.addEventListener('click', () => b.querySelector('#oUpiBox').classList.toggle('hidden'));
    b.querySelector('#oUpiCopy')?.addEventListener('click', (e) => { navigator.clipboard?.writeText(data.restaurant.upi.id).then(() => { e.target.textContent = 'Copied ✓'; }).catch(() => toast('Long-press the UPI ID to copy it')); });
    b.querySelector('#oUpiDone')?.addEventListener('click', async (e) => { e.currentTarget.disabled = true; try { apply((await call('pay/upi/claim', 'POST')).order); toast('Sent to the restaurant for approval'); } catch (er) { toast(er.message); e.currentTarget.disabled = false; } });
    b.querySelector('#oPayUpi')?.addEventListener('click', () => openUpiApps(active.order)); // the payment app popup
  }
  async function setTip(v) { try { apply((await call('tip', 'PATCH', { tip: v })).order); } catch (e) { toast(e.message); } }
  const loadRzp = () => window.Razorpay ? Promise.resolve() : new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://checkout.razorpay.com/v1/checkout.js'; s.onload = ok; s.onerror = () => no(new Error('Could not load the payment window. Please pay at the counter.')); document.head.appendChild(s); });
  async function payOnline(e) {
    const btn = e.target; btn.disabled = true;
    try {
      const p = await call('pay/online', 'POST'); await loadRzp();
      const rz = new window.Razorpay({
        key: p.key_id, amount: p.amount, currency: p.currency, name: p.name, description: p.description, order_id: p.razorpay_order_id, prefill: p.prefill, theme: { color: '#0b55b8' },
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
    if (sheet && view === 'track') showTrack(); else if (sheet && view === 'find' && findMob && !document.getElementById('oLoad')) relookup(); dock();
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
    try { if ('Notification' in window && Notification.permission === 'granted') new Notification(readyText(), { body: `Order ${o.number} · ${where(o)}`, tag: 'food-ready' }); } catch {}
    let b = document.getElementById('oBanner');
    if (!b) { b = document.createElement('button'); b.id = 'oBanner'; b.type = 'button'; b.className = 'o-banner'; document.body.appendChild(b); }
    b.innerHTML = `<span>${GR() ? '📦' : '🍽️'}</span><div><b>${readyText()}</b><small>Order ${esc(o.number)} · ${where(o)}. Tap to see your order.</small></div>`;
    b.onclick = () => { b.remove(); openTrack(); };
    setTimeout(() => b.remove(), 30000);
  }

  /* ---------- start ---------- */
  function init(menu) {
    data = menu; slug = location.pathname.split('/').pop();
    const saved = LS(K.cart()) || [];
    saved.forEach(([key, l]) => { if (byId(splitKey(key).id) && l?.qty > 0) cart.set(String(key), { qty: Math.min(50, l.qty), note: l.note || '' }); });
    const hero = document.querySelector('.m-hero'), tbl = counter() ? '' : lockedTable();
    if (hero && tbl && !document.getElementById('oTableBadge')) { const tb = document.createElement('div'); tb.id = 'oTableBadge'; tb.className = 'o-tablebadge'; tb.textContent = `Table ${tbl}`; (hero.querySelector('.m-acts') || hero).prepend(tb); }
    if (hero && data.restaurant.features?.track !== false && !document.getElementById('oFindBtn')) { const fb = document.createElement('button'); fb.id = 'oFindBtn'; fb.type = 'button'; fb.className = 'o-findbtn'; fb.onclick = openFind; trackLabel(); (hero.querySelector('.m-acts') || hero).appendChild(fb); }
    LS(K.order(), null); // a refresh shows the plain menu; an order is looked up with the mobile number (Track)
    dock();
  }
  const unit = (i) => unitPrice(i, selWt(i)); // the price shown for a product at the weight chosen on its card
  return { init, handle, cardControl, sheetControl, openCart, unit };
})();
