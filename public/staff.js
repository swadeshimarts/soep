if (new URLSearchParams(location.search).get('embed')) document.body.classList.add('embed'); // shown inside the dashboard: no header of its own
// Order desk: the same page for the manager, kitchen in-charge and table supplier (the server decides what each may see and do).
const COLUMNS = {
  manager: [
    { key: 'placed', title: 'New orders', empty: 'No new orders', statuses: ['placed'] },
    { key: 'confirmed', title: 'In the kitchen', empty: 'Nothing cooking', statuses: ['confirmed'] },
    { key: 'ready', title: 'Ready to serve', empty: 'Nothing waiting', statuses: ['ready'] },
    { key: 'served', title: 'Bill & payment', empty: 'No open bills', statuses: ['served'] },
    { key: 'done', title: 'Done (last 12 h)', empty: 'Nothing yet', statuses: ['paid', 'cancelled'], newestFirst: true },
  ],
  kitchen: [
    { key: 'confirmed', title: 'Kitchen orders (KOT)', empty: 'No orders to cook right now', statuses: ['confirmed'] },
    { key: 'ready', title: 'Completed · hand over', empty: 'No food waiting to be handed over', statuses: ['ready'] },
  ],
  waiter: [
    { key: 'placed', title: 'New orders', empty: 'No new orders', statuses: ['placed'] },
    { key: 'adds', title: 'Customer wants more', empty: 'No extra dishes asked for', statuses: [], match: (o) => !!o.pending },
    { key: 'ready', title: 'Ready to deliver', empty: 'Nothing to deliver right now', statuses: ['ready'] },
    { key: 'bills', title: 'Table bills to collect', empty: 'No bills waiting', statuses: [], match: (o) => !!o.bill },
  ],
};
const ROLE_NAME = { owner: 'Owner', manager: 'Restaurant manager', kitchen: 'Kitchen in-charge', waiter: 'Table supplier' };

const PARCEL_VIEW = new URLSearchParams(location.search).get('parcel') === '1'; // the dashboard's Parcel menu shows parcel orders only; the normal desk leaves them out for the manager
let grocery = false, dishes = null, me, role, orders = new Map(), menu = null, activeCol = null, soundOn = false, audio;
const main = $('#stMain');
const clock = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
const ago = (iso) => { const s = Math.max(0, Math.floor((Date.now() - new Date(iso)) / 1000)), m = Math.floor(s / 60); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : m ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`; };
const tone = (iso, warn = 8, late = 15) => { const m = (Date.now() - new Date(iso)) / 60000; return m >= late ? 'late' : m >= warn ? 'warn' : ''; };

/* ---------- sound + alerts ---------- */
function beep() {
  if (!soundOn) return;
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    [[880, 0], [1175, .18]].forEach(([f, t]) => {
      const o = audio.createOscillator(), g = audio.createGain(); o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(audio.destination);
      const at = audio.currentTime + t; g.gain.setValueAtTime(.0001, at); g.gain.exponentialRampToValueAtTime(.35, at + .02); g.gain.exponentialRampToValueAtTime(.0001, at + .32); o.start(at); o.stop(at + .35);
    });
  } catch {}
}
function alertUser(msg) { toast(msg); beep(); try { navigator.vibrate?.([200, 100, 200]); } catch {} }
// A big popup for a new order: stays on screen (and keeps beeping) until the team taps it away, so nobody misses an order.
const bigSeen = new Set(); let bigTimer = 0;
const pins = new Set(); // orders the kitchen pinned: they stay in a bar at the bottom of the page
function renderPins() {
  let bar = document.getElementById('stPins'); const list = [...pins].map((id) => orders.get(id)).filter((o) => o && !['paid', 'cancelled'].includes(o.status));
  [...pins].forEach((id) => { if (!list.some((o) => o.id === id)) pins.delete(id); });
  if (!list.length) { bar?.remove(); document.body.classList.remove('has-pins'); return; }
  if (!bar) { bar = document.createElement('div'); bar.id = 'stPins'; bar.setAttribute('aria-label', 'Pinned orders'); document.body.appendChild(bar); }
  document.body.classList.add('has-pins');
  bar.innerHTML = `<span class="pn-t">📌 Pinned</span>` + list.map((o) => { const n = o.items.reduce((t, i) => t + i.qty, 0); return `<div class="pn s-${o.status}"><button type="button" class="pn-m" data-pinopen="${o.id}"><b>${esc(o.number)}</b><small>${o.parcel ? 'Parcel' : where(o)} · ${n} item${n > 1 ? 's' : ''}</small><u>${esc(ROLE_STATUS[role]?.[o.status] || o.status_label)}</u></button><button type="button" class="pn-x" data-pinx="${o.id}" aria-label="Unpin">✕</button></div>`; }).join('');
}
document.addEventListener('click', (e) => {
  const p = e.target.closest('[data-pin]'); if (p) { const id = Number(p.dataset.pin); if (pins.has(id)) pins.delete(id); else pins.add(id); renderPins(); render(); return; }
  const x = e.target.closest('[data-pinx]'); if (x) { pins.delete(Number(x.dataset.pinx)); renderPins(); render(); return; }
  const o = e.target.closest('[data-pinopen]'); if (o) showOrder(o.dataset.pinopen);
});
function bigAlert(key, title, o) {
  if (bigSeen.has(key)) return; bigSeen.add(key);
  let box = document.getElementById('stBig');
  if (!box) { box = document.createElement('div'); box.id = 'stBig'; box.className = 'st-big'; box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-live', 'assertive'); document.body.appendChild(box); }
  const card = document.createElement('div'); card.className = 'st-bigcard';
  card.innerHTML = `<button type="button" class="st-pin" data-bigpin aria-label="Pin this order to the corner">📌 Pin</button><div class="st-bigt">${esc(title)}</div><div class="st-bign">${esc(o.number)}</div><div class="st-bigw">${where(o)}</div>
    <ul class="st-bigl">${o.items.slice(0, 8).map((i) => `<li><b>${i.qty}×</b> ${esc(i.name)}${i.wt ? ` (${esc(i.wt)})` : ''}</li>`).join('')}${o.items.length > 8 ? `<li class="more">+ ${o.items.length - 8} more</li>` : ''}</ul>
    <div class="st-bigb"><button type="button" class="ghost" data-bigno>Dismiss</button><button type="button" data-bigopen="${o.id}">Open order</button></div>`;
  box.appendChild(card); beep(); try { navigator.vibrate?.([300, 150, 300, 150, 500]); } catch {}
  clearInterval(bigTimer); bigTimer = setInterval(() => { if (document.querySelector('#stBig .st-bigcard')) beep(); else clearInterval(bigTimer); }, 4000);
  card.addEventListener('click', (e) => {
    if (e.target.closest('[data-bigpin]')) { pins.add(o.id); card.remove(); if (!box.children.length) box.remove(); renderPins(); render(); return; } // pinned: it moves to the bar at the bottom
    const open = e.target.closest('[data-bigopen]'), no = e.target.closest('[data-bigno]'); if (!open && !no) return;
    card.remove(); if (!box.children.length) box.remove(); 
    if (open) showOrder(open.dataset.bigopen);
  });
}
function setSound(on) {
  soundOn = on; try { localStorage.setItem('dm_staff_sound', on ? '1' : '0'); } catch {}
  $('#stSound').textContent = on ? 'Sound on' : 'Sound off'; $('#stSound').classList.toggle('on', on);
  if (on) { beep(); }
}
$('#stSound').addEventListener('click', () => setSound(!soundOn));

/* ---------- state ---------- */
const inCol = (c, o) => (c.match ? c.match(o) : c.statuses.includes(o.status));
const keep = (o) => role !== 'manager' || (PARCEL_VIEW ? !!o.parcel : !o.parcel);
const colOf = (o) => (keep(o) ? (COLUMNS[role].find((c) => inCol(c, o)) || {}).key : undefined);
function upsert(o, quiet) {
  if (!keep(o)) { orders.delete(o.id); return render(); }
  const had = orders.get(o.id);
  if (!colOf(o)) orders.delete(o.id); else orders.set(o.id, o);
  if (!quiet) {
    if (role === 'kitchen' && o.status === 'confirmed') { if (!had) bigAlert(`kot:${o.id}`, 'NEW ORDER · KOT', o); else if ((o.kot?.rev || 0) > (had.kot?.rev || 0)) alertUser(`Order ${o.number} was changed`); }
    if (role === 'kitchen' && o.status === 'ready' && had?.status === 'confirmed') alertUser(`All food completed · ${o.number} · ${where(o)}`);
    if (!grocery && role === 'waiter' && o.status === 'placed' && !had) bigAlert(`new:${o.id}`, 'NEW ORDER', o);
    if (role === 'manager' && o.status === (PARCEL_VIEW ? 'confirmed' : 'placed') && !had) bigAlert(`new:${o.id}`, 'NEW ORDER', o);
    if (role === 'waiter' && o.status === 'ready' && !had) bigAlert(`ready:${o.id}`, 'FOOD READY · HAND OVER', o);
    if (role === 'manager' && had && had.status !== 'ready' && o.status === 'ready') toast(`${o.number} is ready · ${where(o)}`);
  }
  render();
}
async function resync() {
  try { const r = await api('/api/v1/staff/orders'); orders = new Map(r.orders.filter(colOf).map((o) => [o.id, o])); render(); } catch {}
}

/* ---------- rendering ---------- */
const byRack = (a, b) => (a.rack ?? 1e9) - (b.rack ?? 1e9) || a.name.localeCompare(b.name);
const lines = (o, big) => `<ul class="st-lines ${big ? 'big' : ''}">${(grocery ? [...o.items].sort(byRack) : o.items).map((i) => `<li><b>${i.qty}×</b> <span>${i.brand ? `${esc(i.brand)} · ` : ''}${esc(i.name)}${i.wt ? ` (${esc(i.wt)})` : ''}${i.rack ? ` <i class="rk">Rack ${i.rack}</i>` : ''}</span>${i.note ? `<em>${esc(i.note)}</em>` : ''}</li>`).join('')}</ul>`;
// the kitchen taps a dish when it is cooked; the order is complete when every dish is ticked
const tickLines = (o) => `<ul class="st-lines big tick">${o.items.map((i, k) => `<li class="${i.done ? 'done' : ''}"><div class="tk-row"><span class="tk-n"><b>${i.qty}×</b> ${esc(i.name)}${i.wt ? ` (${esc(i.wt)})` : ''}</span><button type="button" data-tick="${k}" data-id="${o.id}" aria-pressed="${!!i.done}">${i.done ? '✓ Ready' : 'Ready'}</button></div>${i.note ? `<em>${esc(i.note)}</em>` : ''}</li>`).join('')}</ul>`;
const changes = (o) => (o.kot?.rev > 0 && o.kot.changes?.length ? `<div class="st-upd"><b>Updated</b> ${o.kot.changes.map((c) => c.type === 'added' ? `+ ${esc(c.name)} ×${c.to}` : c.type === 'removed' ? `− ${esc(c.name)}` : `${esc(c.name)} ${c.from}→${c.to}`).join(' · ')}</div>` : '');
const where = (o) => (o.parcel ? 'Parcel' : o.fulfil === 'delivery' ? 'Delivery' : o.fulfil === 'pickup' ? 'Pickup' : o.table ? `Table ${esc(o.table)}` : 'Pickup');
const payBadge = (o) => (o.payment?.status === 'paid' && o.status !== 'paid' ? `<span class="pill ok">Paid ${o.payment.method ? `· ${esc(o.payment.method)}` : ''}</span>` : o.payment?.requested === 'counter' ? '<span class="pill warn">Pays at counter</span>' : o.payment?.requested === 'upi' ? '<span class="pill warn">Paying by UPI</span>' : o.pay_when === 'now' && o.payment?.status === 'unpaid' ? '<span class="pill warn">Pay with order · unpaid</span>' : '');
const prepay = (o, id) => (o.pay_when === 'now' && o.payment?.status === 'unpaid' && ['placed', 'confirmed', 'ready'].includes(o.status) ? `<button class="ghost sm" data-act="paid" ${id}>Take payment</button>` : '');
// extra dishes the guest asked for after the order went to the kitchen: the table supplier decides, then they go to the kitchen
const askBlock = (o, id) => (o.pending ? `<div class="st-ask"><b>Customer wants to add</b><span>${o.pending.map((i) => `${i.qty}× ${esc(i.name)}`).join(', ')}</span><div class="st-row"><button class="st-go" data-act="addok" ${id}>Send to kitchen</button><button class="ghost sm" data-act="addno" ${id}>Not available</button></div></div>` : '');
// the guest says they paid by UPI: it waits here until the team has seen the money arrive, then approving completes the order
const upiBlock = (o, id) => (o.payment?.requested === 'upi' && o.payment.claimed && o.payment.status !== 'paid' ? `<div class="st-ask pay"><b>Payment to approve</b><span>${esc(o.customer?.name || 'The guest')} says they paid ${rupees(o.total)} by UPI. Check the money in your bank or UPI app.</span><div class="st-row"><button class="st-go" data-act="upiok" ${id}>Approve payment</button><button class="danger sm" data-act="upino" ${id}>Not received</button></div></div>` : '');
// the guest pressed "Pay at counter" or says they paid by UPI: the table supplier sees which table and how much
const billBlock = (o) => (o.bill ? `<div class="st-ask pay"><b>${o.bill.claimed ? 'Paid by UPI · waiting for approval' : o.bill.method === 'counter' ? 'Will pay at the counter' : 'Paying by UPI'}</b><span>${where(o)} · ${rupees(o.bill.total)}</span></div>` : '');
// ---- the grocery store: the manager approves and completes pickups, the delivery partner delivers and completes ----
function gCard(o, head, id) {
  const p = o.payment || {}, paid = p.status === 'paid', claimed = p.requested === 'upi' && p.claimed;
  const addr = o.address ? `<p class="st-addr">📍 ${esc(o.address.line)}<br>PIN ${esc(o.address.pin)} · Landmark: ${esc(o.address.landmark)}</p>` : o.fulfil === 'pickup' ? '<p class="st-addr">🛍️ The customer will pick it up at the store</p>' : '';
  const who = `<div class="st-who">${esc(o.customer?.name || '')} · <a href="tel:${esc(o.customer?.mobile || '')}">${esc(o.customer?.mobile || '')}</a>${o.customer?.email ? ` · ${esc(o.customer.email)}` : ''}</div>`;
  const tag = paid ? `<div class="st-paytag ok">Paid${p.method ? ` · ${esc(p.method.toUpperCase())}` : ''}</div>` : claimed ? '<div class="st-paytag warn">Paid by UPI · check the money in your bank or UPI app</div>' : p.requested === 'cod' ? `<div class="st-paytag warn">${o.fulfil === 'pickup' ? 'Pay at pickup' : 'Pay on delivery'}${o.collect ? ` · collect ${rupees(o.collect.total)}` : ''}</div>` : '';
  if (role === 'waiter') return `<article class="st-card" ${id}>${head}${lines(o, true)}${addr}${who}${o.note ? `<p class="st-note">${esc(o.note)}</p>` : ''}${tag}<button class="st-go lg" data-act="complete" ${id}>Complete delivery</button></article>`;
  let acts = '';
  const pr = ['placed', 'confirmed', 'ready'].includes(o.status) ? `<div class="st-row">${printBtn(id)}</div>` : '';
  if (o.status === 'placed') acts = `<div class="st-payset"><b>Payment</b><label><input type="radio" name="pset" value="paid" ${paid || claimed ? 'checked' : ''} ${paid ? 'disabled' : ''}><span>Paid</span></label><label><input type="radio" name="pset" value="cod" ${paid ? 'disabled' : claimed ? '' : 'checked'}><span>${o.fulfil === 'pickup' ? 'Pay at pickup' : 'Pay on delivery'}</span></label></div>
    <button class="st-go" data-act="confirm" ${id}>Approve &amp; send to packing</button><div class="st-row"><button class="ghost sm" data-act="edit" ${id}>Edit items</button><button class="danger sm" data-act="reject" ${id}>Reject</button></div>`;
  else if (o.status === 'confirmed') acts = `<div class="st-row"><button class="ghost sm" data-act="edit" ${id}>Edit items</button><button class="ghost sm" data-act="ready" ${id}>Mark packed</button><button class="danger sm" data-act="reject" ${id}>Cancel</button></div>`;
  else if (o.status === 'ready') acts = `<button class="st-go" data-act="complete" ${id}>${o.fulfil === 'pickup' ? 'Customer collected · Complete' : 'Complete'}</button>`;
  else if (o.status === 'paid') acts = `<div class="st-done">Completed${p.method ? ` · ${esc(p.method.toUpperCase())}` : ''}</div>`;
  else if (o.status === 'cancelled') acts = `<div class="st-done bad">Cancelled${o.cancel_reason ? ` · ${esc(o.cancel_reason)}` : ''}</div>`;
  return `<article class="st-card s-${o.status}" ${id}>${head}${changes(o)}${lines(o)}${o.note ? `<p class="st-note">${esc(o.note)}</p>` : ''}${askBlock(o, id)}${addr}${who}<div class="st-total"><span>${o.edited ? 'Edited · ' : ''}Total</span><b>${rupees(o.total)}</b></div>${tag}${acts}${pr}</article>`;
}
// Print the packing list of an order: the products in rack order (rack 1, 2, 3 ...), so the packer walks the store once
function printPick(o) {
  const rows = [...o.items].sort(byRack), when = new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  const addr = o.address ? `<br>${esc(o.address.line)}, PIN ${esc(o.address.pin)} · ${esc(o.address.landmark)}` : '';
  const who = o.customer?.name ? `<br>${esc(o.customer.name)}${o.customer.mobile ? ` · ${esc(o.customer.mobile)}` : ''}` : '';
  const html = `<!doctype html><meta charset="utf-8"><title>Pick list ${esc(o.number)}</title><style>body{font:14px/1.4 Arial,Helvetica,sans-serif;margin:16px;color:#000}h1{font-size:22px;margin:0}.m{margin:4px 0 10px;font-size:13px}table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #888;padding:7px 4px;text-align:left}th{font-size:11px;text-transform:uppercase}.r{width:64px;font-weight:700;font-size:17px}.q{width:46px;text-align:right;font-weight:700;font-size:16px}.c{width:24px}.box{display:inline-block;width:15px;height:15px;border:1.5px solid #000}.n{margin-top:12px;padding:7px;border:1px dashed #000}.f{margin-top:14px;font-size:11px;color:#444}</style>
    <h1>Pick list · ${esc(o.number)}</h1><div class="m"><b>${esc(where(o))}</b>${who}${addr}</div>
    <table><thead><tr><th class="c"></th><th>Rack</th><th>Product</th><th>Weight</th><th class="q">Qty</th></tr></thead><tbody>${rows.map((i) => `<tr><td class="c"><span class="box"></span></td><td class="r">${i.rack ? i.rack : '–'}</td><td>${i.brand ? `${esc(i.brand)} · ` : ''}${esc(i.name)}${i.note ? `<br><small>${esc(i.note)}</small>` : ''}</td><td>${esc(i.wt || '')}</td><td class="q">${i.qty}</td></tr>`).join('')}</tbody></table>
    ${o.note ? `<div class="n">Note: ${esc(o.note)}</div>` : ''}<div class="f">Rack order · printed ${esc(when)}</div>`;
  const f = document.createElement('iframe'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'; document.body.appendChild(f);
  const d = f.contentDocument; d.open(); d.write(html); d.close();
  setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch { toast('Could not open the print window'); } setTimeout(() => f.remove(), 3000); }, 250);
}
const printBtn = (id) => (grocery ? `<button class="ghost sm" data-act="print" ${id}>🖨 Print pick list</button>` : '');
// A parcel in the Parcel menu: paid -> Ready (kitchen) -> Packed. Nothing else to press.
function parcelCard(o, head, id) {
  const who = `<div class="st-who">${esc(o.customer?.name || '')} · <a href="tel:${esc(o.customer?.mobile || '')}">${esc(o.customer?.mobile || '')}</a></div>`;
  const total = `<div class="st-total"><span>Total</span><b>${rupees(o.total)}</b></div>`;
  const act = o.status === 'placed' ? `<button class="st-go lg" data-act="parcelpaid" ${id}>Payment received</button>` : o.status === 'confirmed' ? `<button class="st-go lg" data-act="ready" ${id}>Ready</button>` : o.status === 'ready' ? `<button class="st-go lg" data-act="served" ${id}>Packed</button>` : '';
  return `<article class="st-card s-${o.status}" ${id}>${head}${lines(o, true)}${o.note ? `<p class="st-note">${esc(o.note)}</p>` : ''}${who}${total}${payBadge(o)}${act}</article>`;
}
const dishChips = (o) => { const n = o.items.reduce((t, i) => t + i.qty, 0); return `<details class="st-dfold"><summary>${n} item${n > 1 ? 's' : ''}<i class="chev" aria-hidden="true"></i></summary><div class="st-dchips">${o.items.map((i) => `<span class="st-dchip"><b>${i.qty}×</b> ${esc(i.name)}${i.wt ? ` (${esc(i.wt)})` : ''}</span>`).join('')}</div></details>`; }; // only the count; tap it to see the dishes
function card(o) {
  let head = `<div class="st-head"><b class="st-no">${esc(o.number)}</b><span class="st-tbl">${where(o)}</span><time class="st-age ${role === 'kitchen' ? tone(o.confirmed_at || o.created_at) : role === 'waiter' ? tone(o.ready_at || o.created_at, 3, 6) : tone(o.created_at)}" data-since="${esc(role === 'kitchen' ? o.confirmed_at || o.created_at : role === 'waiter' ? o.ready_at || o.created_at : o.created_at)}">${ago(role === 'kitchen' ? o.confirmed_at || o.created_at : role === 'waiter' ? o.ready_at || o.created_at : o.created_at)}</time></div>`;
  if (role === 'kitchen') { const pb = `<button type="button" class="st-pinbtn ${pins.has(o.id) ? 'on' : ''}" data-pin="${o.id}" aria-label="Pin this order to the bottom bar">📌</button>`; head = o.parcel ? `<div class="st-head"><b class="st-no">${esc(o.number)}</b>${pb}</div>` : head.replace(/<\/div>$/, pb + '</div>'); } // a parcel card: number and pin only
  const id = `data-id="${o.id}"`;
  if (grocery && role !== 'kitchen') return gCard(o, head, id);
  if (o.parcel && role === 'manager') return parcelCard(o, head, id);
  if (role === 'kitchen' && o.status === 'ready') return `<article class="st-card s-ready" ${id}>${head}${o.parcel ? dishChips(o) : lines(o, true)}<div class="st-allok">✅ All food completed</div><button class="st-go lg" data-act="served" ${id}>${o.parcel ? 'Packed' : 'Food handed over'}</button></article>`;
  if (role === 'kitchen') { const dn = o.items.filter((i) => i.done).length; return `<article class="st-card" ${id}>${head}${changes(o)}${o.parcel ? dishChips(o) : o.items.length > 1 ? `<p class="st-prog">Mark each dish Ready, or use the button below for all · ${dn} of ${o.items.length} done</p>${tickLines(o)}` : lines(o, true)}${o.note ? `<p class="st-note">${esc(o.note)}</p>` : ''}<button class="st-go lg" data-act="ready" ${id}>${o.parcel ? 'Ready' : o.items.length > 1 ? 'All food ready' : 'Food ready'}</button>${printBtn(id) ? `<div class="st-row">${printBtn(id)}</div>` : ''}</article>`; }
  if (role === 'waiter' && !['placed', 'ready'].includes(o.status)) return `<article class="st-card" ${id}>${head}${lines(o, true)}${askBlock(o, id)}${billBlock(o)}</article>`;
  if (role === 'waiter' && o.status === 'placed') return `<article class="st-card s-placed" ${id}>${head}${lines(o, true)}${o.note ? `<p class="st-note">${esc(o.note)}</p>` : ''}<button class="st-go lg" data-act="confirm" ${id}>Confirm &amp; send to kitchen</button><div class="st-row"><button class="ghost sm" data-act="edit" ${id}>Add / remove items</button></div></article>`;
  if (role === 'waiter') return `<article class="st-card" ${id}>${head}${lines(o, true)}${askBlock(o, id)}${billBlock(o)}<button class="st-go lg" data-act="served" ${id}>Food handed over</button></article>`;
  const who = `<div class="st-who">${esc(o.customer?.name || '')} · <a href="tel:${esc(o.customer?.mobile || '')}">${esc(o.customer?.mobile || '')}</a></div>`;
  const total = `<div class="st-total"><span>${o.edited ? 'Edited · ' : ''}Total</span><b>${rupees(o.total)}</b></div>`;
  let acts = '';
  if (o.status === 'placed') acts = `<button class="st-go" data-act="confirm" ${id}>Confirm &amp; send to kitchen</button><div class="st-row"><button class="ghost sm" data-act="edit" ${id}>Edit items</button><button class="danger sm" data-act="reject" ${id}>Reject</button></div>`;
  else if (o.status === 'confirmed') acts = `<div class="st-row"><button class="ghost sm" data-act="edit" ${id}>Edit items</button><button class="ghost sm" data-act="ready" ${id}>Mark ready</button><button class="danger sm" data-act="reject" ${id}>Cancel</button></div>`;
  else if (o.status === 'ready') acts = `<button class="st-go" data-act="served" ${id}>Food handed over</button>`;
  else if (o.status === 'served') acts = `<button class="st-go" data-act="paid" ${id}>Take payment</button>`;
  else if (o.status === 'paid') acts = `<div class="st-done">Paid ${o.payment.method ? `· ${esc(o.payment.method)}` : ''}${o.tip ? ` · tip ${rupees(o.tip)}` : ''}</div>`;
  else if (o.status === 'cancelled') acts = `<div class="st-done bad">Cancelled${o.cancel_reason ? ` · ${esc(o.cancel_reason)}` : ''}</div>`;
  return `<article class="st-card s-${o.status}" ${id}>${head}${changes(o)}${lines(o)}${o.note ? `<p class="st-note">${esc(o.note)}</p>` : ''}${askBlock(o, id)}${upiBlock(o, id)}${who}${total}${payBadge(o)}${prepay(o, id)}${acts}</article>`;
}
// ---- the list: one simple scrolling list of orders (search, table filter, status chips); tapping an order opens it in a popup ----
let q = '', tableF = '', colF = '', subF = 'table';
const pass = (o) => (!tableF || String(o.table || '') === tableF) && (!q || [o.number, o.table ? `table ${o.table}` : 'pickup', o.customer?.name, ...o.items.map((i) => i.name)].join(' ').toLowerCase().includes(q));
function mountFilters() {
  const bar = document.createElement('div'); bar.className = 'st-filter';
  bar.innerHTML = `<input type="search" id="stQ" placeholder="Search table, order number or dish" aria-label="Search orders" enterkeyhint="search"><select id="stTable" aria-label="Filter by table"><option value="">All tables</option></select>`;
  const fix = document.createElement('div'); fix.className = 'st-fix'; $('#stTabs').before(fix); const sh = document.createElement('div'); sh.id = 'stSub'; if (role === 'kitchen') fix.append($('#stTabs'), sh, bar); else fix.append(bar, $('#stTabs')); // kitchen: stage tabs, then Table / Parcel, then the search
  const cw = document.createElement('div'); cw.className = 'st-catwrap'; cw.style.display = 'none'; const cb = document.createElement('div'); cb.id = 'stCats'; cb.className = 'st-cats'; const cn = document.createElement('button'); cn.type = 'button'; cn.className = 'st-catnext'; cn.setAttribute('aria-label', 'Scroll categories'); cn.innerHTML = '<i></i>'; cw.append(cb, cn); fix.append(cw);
  const atEnd = () => cn.classList.toggle('off', cb.scrollLeft + cb.clientWidth >= cb.scrollWidth - 4); cb.addEventListener('scroll', atEnd, { passive: true }); cb.atEnd = atEnd;
  cn.addEventListener('click', () => { cb.scrollBy({ left: Math.max(160, cb.clientWidth * .6), behavior: 'smooth' }); });
  const place = () => document.documentElement.style.setProperty('--sth', `${document.querySelector('.st-bar')?.offsetHeight || 0}px`); place(); addEventListener('resize', place);
  $('#stQ').addEventListener('input', (e) => { q = e.target.value.trim().toLowerCase(); render(); });
  $('#stTable').addEventListener('change', (e) => { tableF = e.target.value; render(); });
}
function tableOptions() {
  const sel = $('#stTable'); if (!sel) return;
  const tables = [...new Set([...orders.values()].map((o) => String(o.table || '')).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const sig = tables.join('|'); if (sel.dataset.sig === sig) return; sel.dataset.sig = sig;
  sel.innerHTML = '<option value="">All tables</option>' + tables.map((t) => `<option value="${esc(t)}">Table ${esc(t)}</option>`).join(''); sel.value = tables.includes(tableF) ? tableF : (tableF = '');
}
const PRIORITY = (o) => (o.status === 'placed' ? 0 : o.pending || o.bill || (o.payment?.claimed && o.payment.status !== 'paid') ? 1 : o.status === 'ready' ? 2 : o.status === 'confirmed' ? 3 : o.status === 'served' ? 4 : 5);
// what an order row says in a few words
function flags(o) {
  const f = [];
  if (o.status === 'placed') f.push(['New', 'new']); else if (o.status !== 'paid' && o.status !== 'cancelled') f.push([ROLE_STATUS[role]?.[o.status] || o.status_label, o.status]);
  if (o.pending) f.push(['Wants more', 'warn']);
  if (role === 'kitchen' && o.status === 'confirmed') { const dn = o.items.filter((i) => i.done).length; if (dn) f.push([`${dn}/${o.items.length} done`, 'ok']); }
  if (grocery && o.payment) { const q = o.payment; if (q.status === 'paid' && o.status !== 'paid') f.push(['Paid', 'ok']); else if (q.requested === 'upi' && q.claimed) f.push(['Check UPI', 'warn']); else if (q.requested === 'cod' && q.status !== 'paid') f.push([o.fulfil === 'pickup' ? 'Pay at pickup' : 'Pay on delivery', 'warn']); }
  if (o.bill) f.push([o.bill.claimed ? 'Paid by UPI' : o.bill.method === 'counter' ? 'Pay at counter' : 'Paying by UPI', 'warn']);
  else if (o.payment?.requested === 'upi' && o.payment.claimed && o.payment.status !== 'paid') f.push(['Approve UPI', 'warn']);
  else if (o.payment?.requested === 'counter' && o.payment.status !== 'paid') f.push(['Pay at counter', 'warn']);
  if (o.status === 'paid') f.push(['Paid', 'ok']); if (o.status === 'cancelled') f.push(['Cancelled', 'bad']);
  if (o.edited && ['placed', 'confirmed'].includes(o.status)) f.push(['Edited', '']);
  return f;
}
const ROLE_STATUS = { kitchen: { confirmed: 'Cook', ready: 'Hand over' }, waiter: { ready: 'Deliver' } };
function row(o) {
  const n = o.items.reduce((t, i) => t + i.qty, 0), names = o.items.slice(0, 2).map((i) => `${i.qty}× ${esc(i.name)}`).join(', ') + (o.items.length > 2 ? ` +${o.items.length - 2} more` : '');
  const since = role === 'kitchen' ? o.confirmed_at || o.created_at : role === 'waiter' && o.status === 'ready' ? o.ready_at || o.created_at : o.created_at;
  const money = role === 'manager' ? `<b class="rw-amt">${rupees(o.total)}</b>` : o.collect ? `<b class="rw-amt">${rupees(o.collect.total)}</b>` : o.bill ? `<b class="rw-amt">${rupees(o.bill.total)}</b>` : '';
  return `<button type="button" class="st-row-card s-${o.status}" data-open="${o.id}"><i class="rw-t">${o.fulfil ? `<small>${o.fulfil === 'delivery' ? 'Deliver' : 'Pickup'}</small>${o.fulfil === 'delivery' ? '🚚' : '🛍️'}` : `<small>${o.table ? 'Table' : 'Pickup'}</small>${o.table ? esc(o.table) : '·'}`}</i>
    <span class="rw-m"><b>${esc(o.number)} <em>${n} item${n > 1 ? 's' : ''}</em></b><small>${names}</small><span class="rw-f">${flags(o).map(([t, c]) => `<u class="${c}">${esc(t)}</u>`).join('')}</span></span>
    <span class="rw-r">${money}<time class="st-age ${tone(since, role === 'waiter' ? 3 : 8, role === 'waiter' ? 6 : 15)}" data-since="${esc(since)}">${ago(since)}</time></span></button>`;
}
function render() {
  if (pins.size) queueMicrotask(renderPins);
  const cols = COLUMNS[role], all = [...orders.values()], list = all.filter(pass);
  tableOptions();
  const chips = [...(PARCEL_VIEW || role === 'kitchen' ? [] : [{ key: '', title: 'All', all: true }]), ...cols.filter((c) => !c.dishes), ...cols.filter((c) => c.dishes)]; // the Parcel menu has no All tab
  if (!chips.some((c) => c.key === colF)) colF = chips[0].key;
  const mine = (c) => (c.all ? list.filter((o) => cols.some((k) => !k.dishes && inCol(k, o))) : c.dishes ? [] : list.filter((o) => inCol(c, o)));
  $('#stTabs').innerHTML = chips.length > 2 ? chips.map((c) => `<button type="button" data-col="${c.key}" class="${c.key === colF ? 'on' : ''}">${c.title}${c.dishes ? '' : `<b>${mine(c).length}</b>`}</button>`).join('') : '';
  const cur = chips.find((c) => c.key === colF) || chips[0];
  { const cb = $('#stCats'); if (cb) { const list2 = cur.dishes && dishes ? dishes.filter((c) => c.items.some((i) => !q || i.name.toLowerCase().includes(q))) : []; cb.parentElement.style.display = list2.length ? '' : 'none'; if (!list2.some((c) => catKey(c) === catOn)) catOn = list2[0] ? catKey(list2[0]) : ''; cb.innerHTML = list2.map((c) => `<button type="button" data-cat="${esc(catKey(c))}" class="${catKey(c) === catOn ? 'on' : ''}">${esc(c.name)}</button>`).join(''); cb.atEnd?.(); } }
  if (cur.dishes) { const sh0 = $('#stSub'); if (sh0) sh0.innerHTML = ''; main.innerHTML = `<div class="st-dishes">${dishesHtml()}</div>`; }
  else {
    const items = mine(cur).sort((a, b) => (cur.newestFirst ? -1 : 1) * (new Date(a.created_at) - new Date(b.created_at))).sort((a, b) => (cur.all ? PRIORITY(a) - PRIORITY(b) : 0));
    const sub = role === 'kitchen', tabN = (p) => items.filter((o) => !!o.parcel === p).length, shown = sub ? items.filter((o) => !!o.parcel === (subF === 'parcel')) : items;
    const subTabs = sub ? `<div class="of-tabs"><button type="button" data-sub="table" class="${subF === 'table' ? 'on' : ''}">Table <i>${tabN(false)}</i></button><button type="button" data-sub="parcel" class="${subF === 'parcel' ? 'on' : ''}">Parcel <i>${tabN(true)}</i></button></div>` : '';
    const sh = $('#stSub'); if (sh) sh.innerHTML = subTabs;
    main.innerHTML = (shown.length ? `<div class="st-list${sub && subF === 'parcel' ? ' st-pgrid' : ''}">${shown.map(sub && subF === 'parcel' ? card : row).join('')}</div>` : `<p class="st-empty">${q || tableF ? 'No orders match your search.' : sub ? (subF === 'parcel' ? 'No parcel orders' : 'No table orders') : cur.empty || 'Nothing right now'}</p>`);
  }
  main.className = 'st-main list';
  { const qi = $('#stQ'); if (qi) qi.placeholder = cur.dishes ? 'Search dishes by name' : 'Search table, order number or dish'; const ts = $('#stTable'); if (ts) ts.style.display = cur.dishes ? 'none' : ''; }
  const urgent = role === 'kitchen' ? all.filter((o) => o.status === 'confirmed').length : role === 'waiter' ? all.filter((o) => o.status === 'ready' || o.status === 'placed' || o.pending || o.bill).length : all.filter((o) => o.status === 'placed').length;
  document.title = (urgent ? `(${urgent}) ` : '') + 'Order desk · Swadeshi Marts';
}
document.addEventListener('click', (e) => { const b = e.target.closest('#stSub [data-sub]'); if (b) { subF = b.dataset.sub; render(); } });
$('#stTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-col]'); if (b) { colF = b.dataset.col; render(); if (colF === 'dishes') loadDishes(); } });
// the manager hides a dish that has run out (the kitchen tells them) and shows it again when it is back
let catOn = '';
const catKey = (c) => String(c.id ?? c.name), fixH = () => document.querySelector('.st-fix')?.offsetHeight || 0, fixTop = () => parseFloat(getComputedStyle(document.querySelector('.st-fix') || document.body).top) || 0;
function setCatOn(k) { if (k === catOn) return; catOn = k; document.querySelectorAll('#stCats [data-cat]').forEach((x) => { const on = x.dataset.cat === k; x.classList.toggle('on', on); if (on) x.scrollIntoView({ inline: 'center', block: 'nearest' }); }); }
document.addEventListener('click', (e) => { const b = e.target.closest('#stCats [data-cat]'); if (!b) return; const h = [...document.querySelectorAll('[data-sec]')].find((x) => x.dataset.sec === b.dataset.cat); if (h) { setCatOn(b.dataset.cat); scrollTo({ top: h.getBoundingClientRect().top + scrollY - fixTop() - fixH() - 6, behavior: 'smooth' }); } });
addEventListener('scroll', () => { const hs = [...document.querySelectorAll('[data-sec]')]; if (!hs.length) return; const line = fixTop() + fixH() + 12; let cur = hs[0]; for (const h of hs) { if (h.getBoundingClientRect().top <= line) cur = h; } setCatOn(cur.dataset.sec); }, { passive: true });
let dishView = 'grid'; try { dishView = localStorage.getItem('dm_staff_dishview') === 'list' ? 'list' : 'grid'; } catch {}
const dishesHtml = () => {
  if (!dishes) return '<p class="st-empty">Loading…</p>';
  const shown = dishes.map((c) => [c, c.items.filter((i) => !q || i.name.toLowerCase().includes(q))]).filter(([, it]) => it.length);
  const card = (i) => `<button type="button" class="dc ${i.available ? '' : 'off'}" data-dish="${i.id}" aria-pressed="${i.available}" aria-label="${esc(i.name)}: ${i.available ? 'shown, tap to hide' : 'hidden, tap to show'}"><span class="dc-img">${i.image ? `<img src="${esc(i.image)}" alt="" loading="lazy">` : `<i>${esc(i.name.charAt(0).toUpperCase())}</i>`}<u>${i.available ? 'Shown' : 'Hidden'}</u></span><span class="dc-b"><b>${esc(i.name)}</b><small>${rupees(i.price)}</small></span></button>`;
  return `<div class="dc-top"><p class="muted small">Tap a dish to hide or show it. Hidden dishes leave the customer menu straight away.</p><span class="vtoggle"><button type="button" data-dview="grid" class="${dishView === 'grid' ? 'on' : ''}" aria-label="Grid view">${ico('grid')}</button><button type="button" data-dview="list" class="${dishView === 'list' ? 'on' : ''}" aria-label="List view">${ico('list')}</button></span></div>`
    + (shown.length ? shown.map(([c, it]) => `<h3 class="st-cat" data-sec="${esc(String(c.id ?? c.name))}">${esc(c.name)}</h3><div class="st-dgrid ${dishView === 'list' ? 'as-list' : ''}">${it.map(card).join('')}</div>`).join('') : '<p class="st-empty">No dishes match your search.</p>');
};
main.addEventListener('click', (e) => { const v = e.target.closest('[data-dview]'); if (!v) return; dishView = v.dataset.dview; try { localStorage.setItem('dm_staff_dishview', dishView); } catch {} render(); });
async function loadDishes() { try { dishes = (await api('/api/v1/staff/dishes')).categories; } catch (e) { toast(e.message); } render(); }
main.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-dish]'); if (!b) return;
  const d = dishes?.flatMap((c) => c.items).find((i) => i.id === Number(b.dataset.dish)); if (!d) return;
  if (d.available && !(await confirmDialog({ title: `Hide ${d.name}?`, message: 'It will disappear from the customer menu straight away.', confirmText: 'Hide', danger: true }))) return;
  b.disabled = true;
  try { await api(`/api/v1/staff/dishes/${d.id}`, 'PATCH', { available: !d.available }); d.available = !d.available; menu = null; toast(`${d.name} is now ${d.available ? 'shown' : 'hidden'}`); } catch (er) { toast(er.message); }
  render();
});
setInterval(() => document.querySelectorAll('[data-since]').forEach((t) => { t.textContent = ago(t.dataset.since); }), 1000);
setInterval(() => render(), 30000); // refreshes the "late" colours

/* ---------- actions ---------- */
async function run(btn, path, body, method = 'POST') {
  if (btn) btn.disabled = true;
  try { const r = await api(path, method, body || {}); if (r.order) upsert(r.order, true); return r.order; }
  catch (e) { if (e.data?.order) upsert(e.data.order, true); else await resync(); toast(e.message); return null; }
  finally { if (btn && btn.isConnected) btn.disabled = false; }
}
// tapping an order row opens it in a popup with everything and the buttons; the buttons are the ones the order card has always had
function showOrder(id) {
  const o = orders.get(Number(id)); if (!o) return;
  const m = openModal({ title: `Order ${o.number}`, sub: `${where(o)} · ${o.status_label}`, wide: true, html: `<div class="st-pop">${card(o)}</div>` });
  m.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-tick]');
    if (t) {
      const cur = orders.get(Number(t.dataset.id)), k = Number(t.dataset.tick); if (!cur) return;
      t.disabled = true; const r = await run(t, `/api/v1/staff/orders/${cur.id}/item-done`, { index: k, done: !cur.items[k].done });
      const n = r || orders.get(cur.id); if (m.isConnected && n) { m.querySelector('.st-pop').innerHTML = card(n); if (n.status === 'ready') toast(`All food completed · ${n.number}`); }
      return;
    }
    const b = e.target.closest('[data-act]'); if (!b) return;
    const dialog = ['reject', 'edit', 'paid', 'print'].includes(b.dataset.act);
    await act(b); if (!dialog && m.isConnected) closeModal(); // sending it on closes the popup; edit / reject / payment open their own
  });
}
main.addEventListener('click', (e) => { const r = e.target.closest('[data-open]'); if (r) showOrder(r.dataset.open); });
// kitchen parcel cards are open in the page: the dish ticks and buttons work right there, with no popup
main.addEventListener('click', async (e) => {
  if (!e.target.closest('.st-pgrid')) return;
  const t = e.target.closest('[data-tick]');
  if (t) { const cur = orders.get(Number(t.dataset.id)), k = Number(t.dataset.tick); if (!cur) return; const n = await run(t, `/api/v1/staff/orders/${cur.id}/item-done`, { index: k, done: !cur.items[k].done }); if (n?.status === 'ready') toast(`All food completed · ${n.number}`); return; }
  const b = e.target.closest('[data-act]'); if (b) act(b);
});
async function act(b) {
  const o = orders.get(Number(b.dataset.id)); if (!o) return;
  const base = `/api/v1/staff/orders/${o.id}`;
  switch (b.dataset.act) {
    case 'confirm': { const pick = grocery ? document.querySelector(`article[data-id="${o.id}"] input[name="pset"]:checked`) : null; return void (await run(b, `${base}/confirm`, { version: o.version, ...(pick && { paid: pick.value === 'paid' }) }) && toast(grocery ? `${o.number} sent to packing` : `${o.number} sent to the kitchen`)); }
    case 'complete': return completeDialog(o, b);
    case 'print': return printPick(o);
    case 'parcelpaid': return void (await run(b, `${base}/paid`, { method: o.payment?.requested === 'upi' ? 'upi' : 'cash' }) && toast(`Payment recorded · ${o.number}`));
    case 'ready': return void (await run(b, `${base}/ready`));
    case 'served': return void (await run(b, `${base}/served`));
    case 'addok': return void (await run(b, `${base}/add/approve`) && toast(`Sent to the kitchen · ${o.number}`));
    case 'addno': return void (await run(b, `${base}/add/decline`) && toast('The guest is told those dishes are not available'));
    case 'upiok': return void (await run(b, `${base}/paid`, { method: 'upi' }) && toast(`Payment approved · ${o.number}`));
    case 'upino': return void (await run(b, `${base}/pay/reject`) && toast('The guest is told the payment was not received'));
    case 'reject': return rejectDialog(o);
    case 'edit': return editDialog(o);
    case 'paid': return payDialog(o);
  }
}

// Complete: the order has been handed over. An unpaid one needs to know how the money was collected.
function completeDialog(o, btn) {
  const due = o.collect?.total ?? o.total;
  if (o.payment?.status === 'paid') return void run(btn, `/api/v1/staff/orders/${o.id}/complete`, {}).then((r) => r && toast(`${o.number} completed`));
  let method = o.payment?.requested === 'upi' ? 'upi' : 'cash';
  const m = openModal({ title: `Complete ${o.number}`, sub: `${where(o)}`, html: `<p class="st-total big"><span>Collect</span><b>${rupees(due)}</b></p><label>Collected by</label>
    <div class="st-methods" id="cpM">${['cash', 'upi', 'pos'].map((x) => `<button type="button" class="${x === method ? '' : 'ghost'}" data-m="${x}">${x === 'pos' ? 'CARD' : x.toUpperCase()}</button>`).join('')}</div>
    <div class="err" id="cpErr" role="alert"></div><div class="card-foot"><button class="ghost" type="button" data-close>Close</button><button id="cpGo" type="button">Collected · Complete</button></div>` });
  $('#cpM', m).addEventListener('click', (e) => { const x = e.target.closest('[data-m]'); if (!x) return; method = x.dataset.m; m.querySelectorAll('[data-m]').forEach((y) => y.classList.toggle('ghost', y !== x)); });
  $('#cpGo', m).addEventListener('click', async () => { if (await run($('#cpGo', m), `/api/v1/staff/orders/${o.id}/complete`, { method })) { closeModal(); toast(`${o.number} completed`); } else $('#cpErr', m).textContent = 'Could not complete it. Check the order and try again.'; });
}
function rejectDialog(o) {
  const m = openModal({ title: `${o.status === 'placed' ? 'Reject' : 'Cancel'} order ${o.number}`, sub: `${where(o)}`, html: `
    <label>Reason (the customer will see this)</label><input id="rjWhy" maxlength="140" placeholder="e.g. Kitchen is closed, item sold out">
    <div class="err" id="rjErr" role="alert"></div>
    <div class="card-foot"><button class="ghost" type="button" data-close>Keep order</button><button class="danger-solid" id="rjGo" type="button">Cancel order</button></div>` });
  $('#rjGo', m).addEventListener('click', async () => { if (await run($('#rjGo', m), `/api/v1/staff/orders/${o.id}/reject`, { reason: $('#rjWhy', m).value })) closeModal(); });
}

async function payDialog(o) {
  const methods = o.payment?.requested === 'upi' ? ['upi', 'cash', 'pos'] : ['cash', 'pos'];   // a UPI payer: UPI is already selected
  let method = methods[0];
  const m = openModal({ title: `Payment · ${o.number}`, sub: `${where(o)} · ${o.customer?.name || ''}`, html: `
    <div class="st-bill">${o.items.map((i) => `<div><span>${i.qty}× ${esc(i.name)}</span><b>${rupees(i.price * i.qty)}</b></div>`).join('')}<div class="sum"><span>Subtotal</span><b>${rupees(o.subtotal)}</b></div>${o.service ? `<div><span>Service charge (${o.service_percent}%)</span><b>${rupees(o.service)}</b></div>` : ''}${o.gst ? `<div><span>GST (${o.gst_percent}%)</span><b>${rupees(o.gst)}</b></div>` : ''}</div>
    <label>Tip (₹)</label><input id="pyTip" type="number" min="0" step="1" inputmode="numeric" value="${o.tip || 0}">
    <p class="st-total big"><span>Total to collect</span><b id="pyTotal">${rupees(o.total)}</b></p>
    ${o.payment?.requested === 'counter' ? '<p class="note">The customer asked to pay at the counter.</p>' : ''}${o.payment?.requested === 'upi' ? '<p class="note">The customer is paying by UPI. Check that the money has arrived in your bank or UPI app, then mark it paid.</p>' : ''}
    <label>Received by</label><div class="st-methods" id="pyMethods">${methods.map((x, i) => `<button type="button" class="${i ? 'ghost' : ''}" data-m="${x}">${x.toUpperCase()}</button>`).join('')}</div>
    <div class="err" id="pyErr" role="alert"></div>
    <div class="card-foot"><button class="ghost" type="button" data-close>Close</button><button id="pyGo" type="button">Mark as paid</button></div>` });
  const upd = () => { $('#pyTotal', m).textContent = rupees(o.subtotal + (o.service || 0) + (o.gst || 0) + Math.max(0, Number($('#pyTip', m).value) || 0)); };
  $('#pyTip', m).addEventListener('input', upd);
  const goLabel = () => { $('#pyGo', m).textContent = method === 'pos' ? 'Proceed' : 'Mark as paid'; };
  $('#pyMethods', m).addEventListener('click', (ev) => { const b = ev.target.closest('[data-m]'); if (!b) return; method = b.dataset.m; m.querySelectorAll('[data-m]').forEach((x) => x.classList.toggle('ghost', x !== b)); goLabel(); });
  $('#pyGo', m).addEventListener('click', async () => {
    if (method === 'pos' && me.pos_machine) { // the settings and status are checked first; then the amount (with the tip) goes to the Pine Labs machine and the order is marked paid when it approves
      try {
        const pst = await api('/api/v1/staff/pos-status'); if (!pst.ready) { $('#pyErr', m).textContent = pst.message; return; } const r = await posPayment({ startUrl: `/api/v1/staff/orders/${o.id}/pos`, body: { tip: Number($('#pyTip', m).value) || 0 }, pollUrl: (id) => `/api/v1/staff/pos/${id}`, cancelUrl: (id) => `/api/v1/staff/pos/${id}/cancel` }); if (r) toast('Payment recorded'); } catch (er) { $('#pyErr', m).textContent = er.message; }
      return;
    }
    if (await run($('#pyGo', m), `/api/v1/staff/orders/${o.id}/paid`, { method, tip: Number($('#pyTip', m).value) || 0 })) { closeModal(); toast('Payment recorded'); } else $('#pyErr', m).textContent = 'Could not record the payment. The order may have changed.'; });
}

async function editDialog(o) {
  menu ??= (await api('/api/v1/staff/menu')).categories;
  let cur = o, lines = o.items.map((i) => ({ item_id: i.item_id, name: i.name, price: i.price, qty: i.qty, note: i.note || '' }));
  const m = openModal({ title: `Edit order ${o.number}`, sub: `${where(o)}${o.status === 'confirmed' ? ' · already in the kitchen, they will be told' : ''}`, wide: true, html: `
    <div id="edLines"></div>
    <label>Add an item</label>
    <div class="st-add"><select id="edPick"><option value="">Choose a dish…</option>${menu.map((c) => `<optgroup label="${esc(c.name)}">${c.items.map((i) => `<option value="${i.id}">${esc(i.name)}${role === 'waiter' ? '' : ` — ${rupees(i.price)}`}</option>`).join('')}</optgroup>`).join('')}</select><button type="button" class="ghost" id="edAdd">Add</button></div>
    <p class="st-total big" ${role === 'waiter' ? 'hidden' : ''}><span>Total</span><b id="edTotal"></b></p>
    <div class="err" id="edErr" role="alert"></div>
    <div class="card-foot"><button class="ghost" type="button" data-close>Close</button><button id="edSave" type="button">Save changes</button></div>` });
  const paint = () => {
    $('#edLines', m).innerHTML = lines.length ? lines.map((l, i) => `<div class="st-line"><div class="nm">${esc(l.name)}<small>${role === 'waiter' ? '' : rupees(l.price)}</small></div>
      <div class="qty"><button type="button" class="ghost sm" data-d="-1" data-i="${i}" aria-label="Less">−</button><b>${l.qty}</b><button type="button" class="ghost sm" data-d="1" data-i="${i}" aria-label="More">+</button></div>
      <input class="line-note" data-n="${i}" maxlength="140" placeholder="Note" value="${esc(l.note)}"><button type="button" class="danger sm" data-rm="${i}" aria-label="Remove">✕</button></div>`).join('') : '<p class="muted">No items. Add one below, or reject the order instead.</p>';
    { const sub = Math.round(lines.reduce((s, l) => s + l.price * l.qty, 0) * 100), sv = Math.round(sub * Math.round((cur.service_percent || 0) * 100) / 10000), gs = Math.round((sub + sv) * Math.round((cur.gst_percent || 0) * 100) / 10000); $('#edTotal', m).textContent = rupees((sub + sv + gs) / 100 + (cur.tip || 0)); } // same rounding as the server
  };
  paint();
  m.addEventListener('click', (ev) => {
    const d = ev.target.closest('[data-d]'), rm = ev.target.closest('[data-rm]');
    if (d) { const l = lines[Number(d.dataset.i)]; l.qty = Math.min(50, Math.max(1, l.qty + Number(d.dataset.d))); paint(); }
    if (rm) { lines.splice(Number(rm.dataset.rm), 1); paint(); }
  });
  m.addEventListener('input', (ev) => { const n = ev.target.closest('[data-n]'); if (n) lines[Number(n.dataset.n)].note = n.value; });
  $('#edAdd', m).addEventListener('click', () => {
    const id = Number($('#edPick', m).value); if (!id) return;
    const dish = menu.flatMap((c) => c.items).find((i) => i.id === id); const ex = lines.find((l) => l.item_id === id);
    if (ex) ex.qty = Math.min(50, ex.qty + 1); else lines.push({ item_id: id, name: dish.name, price: dish.price, qty: 1, note: '' });
    $('#edPick', m).value = ''; paint();
  });
  $('#edSave', m).addEventListener('click', async () => {
    $('#edErr', m).textContent = '';
    if (!lines.length) { $('#edErr', m).textContent = 'An order needs at least one item. Reject it instead.'; return; }
    const latest = orders.get(o.id) || cur;
    const r = await run($('#edSave', m), `/api/v1/staff/orders/${o.id}/items`, { version: latest.version, items: lines.map((l) => ({ item_id: l.item_id, qty: l.qty, note: l.note })) }, 'PATCH');
    if (r) { closeModal(); toast('Order updated'); } else { cur = orders.get(o.id) || cur; $('#edErr', m).textContent = 'Someone changed this order at the same time. Check it and save again.'; }
  });
}

/* ---------- live connection ---------- */
function setLive(on) { const el = $('#stLive'); el.classList.toggle('off', !on); el.querySelector('span').textContent = on ? 'Live' : 'Reconnecting…'; }
function connect() {
  const es = new EventSource('/api/v1/staff/stream');
  es.addEventListener('hello', () => { setLive(true); resync(); }); // every (re)connect reloads the truth, so nothing missed while offline stays missed
  es.addEventListener('order', (e) => upsert(JSON.parse(e.data).order));
  es.addEventListener('attention', (e) => { const a = JSON.parse(e.data); if (a.kind === 'new-order') { /* the big popup opens when the order itself arrives */ } else if (a.kind === 'add-request') alertUser(`${where(a)} wants more dishes (${a.number})`); else if (a.kind === 'pay-upi-claim') alertUser(`${where(a)} paid ${a.total} by UPI (${a.number}). Approve it.`); else if (a.kind === 'pay-upi') alertUser(`${where(a)} is paying by UPI (${a.number}). Check your bank app.`); else if (a.kind === 'pay-counter') alertUser(`${where(a)} will pay at the counter (${a.number})`); });
  es.onerror = () => setLive(false);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) resync(); });
setInterval(() => { if (!document.hidden) resync(); }, 30000); // safety net if a stream was silently dropped by a network

(async () => {
  me = await api('/api/v1/staff/me');
  role = me.user.role === 'owner' ? 'manager' : me.user.role;
  if (PARCEL_VIEW && role === 'manager') COLUMNS.manager = [ // the Parcel menu: new orders (waiting for payment), packed (ready to hand over), and the dishes
    { key: 'new', title: 'New orders', empty: 'No new parcel orders', statuses: [], match: (o) => o.status === 'confirmed' || (o.status === 'placed' && !!o.payment?.requested) }, // a parcel shows up once it is paid (or the guest asks to pay at the counter / says they paid by UPI)
    { key: 'ready', title: 'Packed', empty: 'No parcels waiting to be packed', statuses: ['ready'] },
  ];
  if ((grocery = !!me.grocery)) { // the grocery store: the delivery partner only has deliveries; there is no bill-at-the-table step
    COLUMNS.waiter = [{ key: 'ready', title: 'Deliveries to make', empty: 'No deliveries waiting', statuses: ['ready'] }];
    COLUMNS.manager = COLUMNS.manager.filter((c) => c.key !== 'served');
  }
  $('#stName').textContent = me.restaurant.name; $('#stRole').textContent = ROLE_NAME[me.user.role] || 'Order desk';
  if (me.user.role === 'owner') $('#stBack').hidden = false;
  mountFilters();
  try { const { user } = await api('/api/v1/auth/me'); mountProfile(user, { before: document.querySelector('.st-tools .ghost[onclick]') }); } catch {}
  try { soundOn = localStorage.getItem('dm_staff_sound') === '1'; } catch {}
  $('#stSound').textContent = soundOn ? 'Sound on' : 'Sound off'; $('#stSound').classList.toggle('on', soundOn);
  document.addEventListener('pointerdown', () => { if (soundOn && audio?.state === 'suspended') audio.resume(); }, { once: true }); // browsers need one tap before sound may play
  if (!me.restaurant.ordering_enabled) { main.innerHTML = '<div class="card empty">Ordering is switched off for this restaurant. The owner can switch it on in the dashboard under “Orders &amp; staff”.</div>'; setLive(false); $('#stLive span').textContent = 'Off'; return; }
  await resync(); connect();
  if (['owner', 'kitchen'].includes(me.user.role)) { COLUMNS[role].push({ key: 'dishes', title: 'Hide / show dishes', statuses: [], dishes: true }); render(); loadDishes(); } // the kitchen in-charge (and the owner) hide a dish that has run out
})();
