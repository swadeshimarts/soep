// "Request printed standee": pick a design, quantity and delivery address, pay online; Food Lens prints it and sends it once it is finished.
// Needs app.js (api, esc, rupees, toast, openModal, closeModal).
window.Standee = (() => {
  const STATUS = { awaiting_payment: ['Awaiting payment', 'warn'], paid: ['Paid · waiting to be printed', ''], printing: ['Being printed', ''], delivered: ['Sent to you', 'ok'] };
  const loadRzp = () => window.Razorpay ? Promise.resolve() : new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://checkout.razorpay.com/v1/checkout.js'; s.onload = ok; s.onerror = () => no(new Error('Could not load the payment window. Check your internet and try again.')); document.head.appendChild(s); });

  // what each design looks like, drawn with this restaurant's own name, logo, colour and QR code
  // the admin's picture of the product when it has one, otherwise the generated design (built-in products)
  function visual(d, profile, style) {
    return d.image ? `<div class="sd-prodcard"><img src="${esc(d.image)}" alt="${esc(d.name)}" loading="lazy"></div>` : preview(d.design || d.id, profile, style);
  }
  function preview(id, profile, style = 'classic') {
    const mark = profile.logo ? `<img class="sd-logo" src="${esc(profile.logo)}" alt="">` : '';
    if (id.startsWith('sticker')) return `<div class="sd-sticker sd-${id} sd-c-${style}" style="--tc:${esc(profile.theme_color || '#0b55b8')}">
      <b>${esc(profile.name)}</b><div class="sd-qr"><img src="/api/v1/qr.png?size=360&level=H" alt="QR code"></div><span>Scan for the menu</span></div>`;
    return `<div class="sd-card sd-${id}" style="--tc:${esc(profile.theme_color || '#0b55b8')}">
      <div class="sd-top">${mark}<b>${esc(profile.name)}</b></div>
      <div class="sd-scan">Scan to see our menu<br><span>and order from your table</span></div>
      <div class="sd-qr"><img src="/api/v1/qr.png?size=360&level=H" alt="QR code"></div>
      <div class="sd-foot"><img src="/img/food-lens-logo${id === 'classic' || id === 'dark' ? '-white' : ''}.png" alt="Food Lens"></div></div>`;
  }
  async function open({ profile, qty: startQty = 1, fixed = false }) {
    let designs = [], online = false, orders = [];
    try { const [d, o] = await Promise.all([api('/api/v1/standee/designs'), api('/api/v1/standee/orders')]); designs = d.designs; online = d.online; orders = o.orders; }
    catch (er) { toast(er.message); return; }
    if (!designs.length) { toast('No standees or stickers are available yet. Please contact Food Lens.'); return; }
    let style = 'classic', kind = (designs.find((d) => d.kind === 'standee') || designs[0]).kind, design = (designs.find((d) => d.kind === kind)).id, qty = fixed ? 1 : startQty; // fixed: the single main-QR standee (no quantity); otherwise opened from the table QR codes, one per table to begin with
    const m = openModal({ title: fixed ? 'Request your QR standee' : 'Request printed QR standees', sub: 'Choose a standee or stickers. We print them with your QR code and send them to you once they are finished.', wide: true, html: `
      <div class="sd-wrap">
        <div class="sd-left">
          <div class="subtabs sd-kinds" data-kinds><button type="button" class="on" data-kind="standee">Standees</button><button type="button" data-kind="sticker">Stickers</button></div>
          <div class="sd-grid" data-designs></div>
          <div class="sd-colours hidden" data-styles><span class="small muted">Sticker colour</span>${[['classic', 'Classic'], ['clean', 'Clean White'], ['dark', 'Premium Dark'], ['acrylic', 'Acrylic']].map(([k, n]) => `<button type="button" class="sd-chip c-${k} ${k === 'classic' ? 'on' : ''}" data-style="${k}" title="${n}"><i></i>${n}</button>`).join('')}</div>
          <div class="sd-scene" data-scene data-d="${design}" role="img" aria-label="Preview: your QR standee on a restaurant table">
            <div class="sd-spot"><div class="sd-standcard" data-standcard></div><div class="sd-base"></div></div>
            <span class="sd-tag">On your table</span>
            <a class="sd-credit" href="/img/CREDITS.txt" target="_blank" rel="noopener">Photo: PattayaPatrol, CC BY-SA 4.0</a>
          </div>
          <p class="small muted sd-desc" data-desc></p>
          <details class="sd-mine"><summary data-minesum>Your standee requests</summary><div data-mine></div></details>
        </div>
        <form class="sd-right" data-form autocomplete="on">
          ${fixed ? '' : `<div class="sd-qtyrow"><span>How many?</span><div class="m-step sd-qty"><button type="button" data-qq="-1" aria-label="One less">−</button><b data-qty>${qty}</b><button type="button" data-qq="1" aria-label="One more">+</button></div></div>`}
          <label style="margin-top:0">Deliver to</label>
          <div class="row"><div><input name="name" placeholder="Name" maxlength="60" required autocomplete="name"></div><div><input name="phone" type="tel" inputmode="tel" placeholder="Phone number" maxlength="16" required autocomplete="tel"></div></div>
          <input name="line" placeholder="Address (street, area)" maxlength="200" required style="margin-top:8px" autocomplete="street-address">
          <div class="row" style="margin-top:8px"><div><input name="city" placeholder="City" maxlength="60" required autocomplete="address-level2"></div><div><input name="pincode" inputmode="numeric" placeholder="Pincode" maxlength="8" required autocomplete="postal-code"></div></div>
          <div class="sd-sum"><span>Total</span><b data-total></b></div>
          <div class="err" data-err role="alert"></div>
          ${online ? '' : '<div class="note">Online payment for standees is not switched on yet. Please contact Food Lens.</div>'}
          <div class="card-foot"><button type="button" class="ghost" data-close>Close</button><button data-pay ${online ? '' : 'disabled'}>Pay</button></div>
        </form>
      </div>` });
    m.querySelector('.modal-box').style.maxWidth = '1000px';
    const q = (s) => m.querySelector(s);
    const price = () => designs.find((d) => d.id === design).price;
    const cur = () => designs.find((d) => d.id === design);
    const scene = () => { const p = cur(); q('[data-scene]').dataset.d = p.design || `custom-${p.kind}`; q('[data-scene]').classList.toggle('pic', !!p.image); q('[data-standcard]').innerHTML = visual(p, profile, style); q('[data-styles]').classList.toggle('hidden', !(p.kind === 'sticker' && p.design)); };
    const draw = () => { scene(); q('[data-desc]').textContent = designs.find((d) => d.id === design).desc; if (q('[data-qty]')) q('[data-qty]').textContent = qty; q('[data-total]').textContent = rupees(price() * qty); q('[data-pay]').textContent = `Pay ${rupees(price() * qty)}`; };
    const mine = () => { q('[data-minesum]').textContent = `Your standee requests (${orders.length})`; q('.sd-mine').classList.toggle('hidden', !orders.length); q('[data-mine]').innerHTML = orders.length ? `<div class="sd-reqs">${orders.map((o) => { const [t, c] = STATUS[o.status] || [o.status, '']; return `<div class="sd-req"><span><b>${esc(o.design_name)}</b> × ${o.qty} · ${rupees(o.amount)}<br><small class="muted">${esc(o.created_at.slice(0, 10))}</small></span><span class="pill ${c}">${esc(t)}</span></div>`; }).join('')}</div>` : ''; };
    const grid = () => { // the cards of the chosen kind (standees or stickers), with the price the admin has set
      q('[data-designs]').innerHTML = designs.filter((d) => d.kind === kind).map((d) => `<label class="sd-opt ${d.id === design ? 'on' : ''}"><input type="radio" name="sd" value="${d.id}" ${d.id === design ? 'checked' : ''}>${visual(d, profile, style)}<span class="sd-name"><b>${esc(d.name)}</b><span>${rupees(d.price)}${kind === 'standee' ? ' each' : ' a pack'}</span></span></label>`).join('');
      q('[data-designs]').classList.toggle('two', kind === 'sticker');
      if (!q('[data-designs]').children.length) q('[data-designs]').innerHTML = '<p class="small muted">Nothing here yet.</p>';
    };
    grid(); draw(); mine();
    q('[data-designs]').addEventListener('change', (e) => { design = e.target.value; m.querySelectorAll('.sd-opt').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked)); draw(); });
    q('[data-styles]').addEventListener('click', (e) => { const b = e.target.closest('[data-style]'); if (!b) return; style = b.dataset.style; m.querySelectorAll('[data-style]').forEach((x) => x.classList.toggle('on', x === b)); grid(); draw(); });
    q('[data-kinds]').addEventListener('click', (e) => {
      const b = e.target.closest('[data-kind]'); if (!b || b.dataset.kind === kind) return;
      const first = designs.find((d) => d.kind === b.dataset.kind); if (!first) { toast('Nothing in this group yet'); return; }
      kind = b.dataset.kind; design = first.id; m.querySelectorAll('[data-kind]').forEach((x) => x.classList.toggle('on', x === b)); grid(); draw();
    });
    m.addEventListener('click', (e) => { const b = e.target.closest('[data-qq]'); if (b) { qty = Math.max(1, Math.min(200, qty + Number(b.dataset.qq))); draw(); } });
    q('[data-form]').addEventListener('submit', async (e) => {
      e.preventDefault(); const err = q('[data-err]'), btn = q('[data-pay]'); err.textContent = ''; btn.disabled = true;
      try {
        const address = Object.fromEntries(new FormData(e.target));
        const { request, checkout } = await api('/api/v1/standee/orders', 'POST', { design, qty, address, style: cur().kind === 'sticker' && cur().design ? style : undefined });
        await loadRzp();
        const done = await new Promise((resolve, reject) => {
          const rz = new window.Razorpay({ key: checkout.key_id, amount: checkout.amount, currency: checkout.currency, order_id: checkout.order_id, name: 'Swadeshi Marts', description: `${qty} × ${designs.find((d) => d.id === design).name} QR standee`,
            prefill: { name: address.name, contact: address.phone }, theme: { color: profile.theme_color || '#0b55b8' },
            handler: (r) => resolve(r), modal: { ondismiss: () => reject(new Error('Payment was not completed. Your request is saved; you can pay by sending a new request.')) } });
          rz.on('payment.failed', (r) => reject(new Error(r.error?.description || 'The payment failed. Please try again.'))); rz.open();
        });
        const paid = await api(`/api/v1/standee/orders/${request.id}/confirm`, 'POST', { payment_id: done.razorpay_payment_id, signature: done.razorpay_signature });
        orders = (await api('/api/v1/standee/orders')).orders;
        q('[data-form]').innerHTML = `<div class="o-state" style="text-align:center;padding:16px 8px"><div style="font-size:2.4rem">✅</div><h3 style="margin:6px 0">Request received</h3><p class="muted">Payment of ${rupees(paid.amount)} received. Your ${paid.qty} × ${esc(paid.design_name)} standees will be sent to you once they are finished.</p><div class="card-foot" style="justify-content:center"><button type="button" data-close>Done</button></div></div>`;
        mine();
      } catch (er) { err.textContent = er.message; btn.disabled = false; }
    });
  }
  return { open };
})();
