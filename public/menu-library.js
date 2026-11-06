// "Add menu" popup: browse what other restaurants publish (search, category and restaurant filters) and copy
// dishes or whole categories into this restaurant's menu. Used by the restaurant dashboard and the admin's Manage menu.
// MenuLibrary.open({ base, onDone }): base is '/api/v1' (owner) or '/api/v1/admin/restaurants/:id' (admin).
// Needs app.js (api, esc, rupees, toast, openModal, closeModal).
window.MenuLibrary = (() => {
  function open({ base, onDone } = {}) {
    const dishes = new Map(), categories = new Map(); // selected: dish id -> dish, category id -> category
    let rows = [], total = 0, catalog = [], timer;
    const filter = { q: '', category: '', restaurant_id: '' };

    const m = openModal({ title: 'Add menu', sub: 'Copy dishes or whole categories from other restaurants into this menu. Photos are copied too.', wide: true, html: `
      <div class="subtabs" style="margin-bottom:12px"><button type="button" data-t="items" class="on">Dishes</button><button type="button" data-t="cats">Categories</button></div>
      <div data-p="items">
        <div class="filters lib-filters"><input type="search" data-q placeholder="Search dishes from all restaurants…" aria-label="Search dishes"><select data-rest aria-label="Restaurant"><option value="">All restaurants</option></select></div>
        <div class="lib-chipbar"><button type="button" class="lib-arr" data-sl="-1" aria-label="Scroll categories left">‹</button><div class="lib-chips" data-chips></div><button type="button" class="lib-arr" data-sl="1" aria-label="Scroll categories right">›</button></div>
        <label class="check lib-all"><input type="checkbox" data-all> <span data-alllbl>Select all</span></label>
        <div class="lib-list" data-list>${skelRows(5)}</div>
        <div class="actions" style="justify-content:center;margin-top:10px"><button type="button" class="ghost sm hidden" data-more>Load more</button></div>
      </div>
      <div data-p="cats" class="hidden">
        <label class="check" style="margin-top:0"><input type="checkbox" data-with checked> Also add all the dishes in the categories I select</label>
        <label class="check lib-all"><input type="checkbox" data-allc> Select all categories</label>
        <div class="lib-list" data-catlist style="margin-top:10px">${skelRows(4)}</div>
      </div>
      <div class="err" data-err role="alert"></div>
      <div class="card-foot lib-foot"><span class="muted small" data-count></span><button type="button" class="ghost" data-close>Cancel</button><button type="button" data-add disabled>Add selected</button></div>` });
    m.querySelector('.modal-box').style.maxWidth = '780px';
    const q = (s) => m.querySelector(s);

    const letter = (n) => esc((n || '?').trim().charAt(0).toUpperCase());
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    function counter() {
      const a = dishes.size, b = categories.size;
      q('[data-count]').textContent = [a && plural(a, 'dish', 'dishes'), b && plural(b, 'category', 'categories')].filter(Boolean).join(' · ') || 'Nothing selected yet';
      q('[data-add]').disabled = !(a || b);
    }

    // ---- filters built from the catalogue ----
    function drawFilters() {
      const byName = new Map(), rests = new Map();
      for (const c of catalog) {
        const k = c.name.toLowerCase(), e = byName.get(k) || { name: c.name, n: 0 };
        e.n += c.items; byName.set(k, e); rests.set(c.restaurant_id, c.restaurant);
      }
      const chips = q('[data-chips]'), keep = chips.scrollLeft; // a redraw must not send the row back to the start
      chips.innerHTML = `<button type="button" class="lib-chip ${filter.category ? '' : 'on'}" data-c="">All</button>` +
        [...byName.values()].map((e) => `<button type="button" class="lib-chip ${filter.category.toLowerCase() === e.name.toLowerCase() ? 'on' : ''}" data-c="${esc(e.name)}">${esc(e.name)} <span class="muted">${e.n}</span></button>`).join('');
      chips.scrollLeft = keep;
      q('[data-rest]').innerHTML = '<option value="">All restaurants</option>' + [...rests].sort((a, b) => a[1].localeCompare(b[1])).map(([id, n]) => `<option value="${id}" ${String(id) === filter.restaurant_id ? 'selected' : ''}>${esc(n)}</option>`).join('');
    }

    // the chip row scrolls sideways with the arrows, the mouse wheel, a mouse drag, or touch
    (() => {
      const row = q('[data-chips]'); let down = null, moved = false;
      m.querySelectorAll('[data-sl]').forEach((b) => b.addEventListener('click', () => row.scrollBy({ left: Number(b.dataset.sl) * Math.max(row.clientWidth * 0.7, 120), behavior: 'smooth' })));
      row.addEventListener('wheel', (e) => { if (row.scrollWidth > row.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); row.scrollLeft += e.deltaY; } }, { passive: false });
      row.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') { down = { x: e.clientX, left: row.scrollLeft }; moved = false; } });
      window.addEventListener('pointermove', (e) => { if (!down) return; const dx = e.clientX - down.x; if (Math.abs(dx) > 5) moved = true; if (moved) row.scrollLeft = down.left - dx; });
      window.addEventListener('pointerup', () => { down = null; });
      row.addEventListener('click', (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
    })();

    // ---- dishes ----
    function drawDishes() {
      q('[data-list]').innerHTML = rows.length ? rows.map((d) => `<label class="lib-row ${dishes.has(d.id) ? 'sel' : ''}">
        <input type="checkbox" data-id="${d.id}" ${dishes.has(d.id) ? 'checked' : ''}>
        <div class="lib-thumb">${d.image ? `<img src="${esc(d.image)}" alt="" loading="lazy">` : letter(d.name)}</div>
        <div class="lib-main"><b>${esc(d.name)}</b><div class="muted small">${esc(d.restaurant)} · ${esc(d.category)}</div>${d.description ? `<div class="muted small ds">${esc(d.description)}</div>` : ''}</div>
        <div class="lib-price">${rupees(d.price)}</div></label>`).join('')
        : `<p class="empty">${catalog.length ? 'No new dishes match. Dishes already on your menu are not shown.' : 'Nothing new to add. Dishes already on your menu are not shown.'}</p>`;
      q('[data-more]').classList.toggle('hidden', rows.length >= total); allState();
    }
    async function loadDishes(append = false) {
      const p = new URLSearchParams({ limit: 30, offset: append ? rows.length : 0 });
      for (const k of ['q', 'category', 'restaurant_id']) if (filter[k]) p.set(k, filter[k]);
      q('[data-list]').classList.add('is-busy');
      try {
        const r = await api(`${base}/library/items?${p}`);
        rows = append ? rows.concat(r.items) : r.items; total = r.total; drawDishes();
      } catch (er) { q('[data-err]').textContent = er.message; }
      finally { q('[data-list]').classList.remove('is-busy'); }
    }

    // ---- categories ----
    function drawCats() {
      q('[data-catlist]').innerHTML = catalog.length ? catalog.map((c) => `<label class="lib-row cat ${categories.has(c.category_id) ? 'sel' : ''}">
        <input type="checkbox" data-cid="${c.category_id}" ${categories.has(c.category_id) ? 'checked' : ''}>
        <div class="lib-main"><b>${esc(c.name)}</b><div class="muted small">from ${esc(c.restaurant)}</div></div>
        <div class="muted small">${plural(c.items, 'dish', 'dishes')}</div></label>`).join('')
        : '<p class="empty">Nothing new to add. Categories whose dishes are all on your menu are not shown.</p>';
    }

    // ---- select all ----
    // "Select all" takes every dish that matches the current search and filters (not just the 30 on screen), up to the import limit.
    const MAX = 300;
    function allState() { const all = q('[data-all]'), n = Math.min(total, MAX); q('[data-alllbl]').textContent = total ? `Select all ${n}${total > MAX ? ` (of ${total}, the most we can add at once)` : ''} matching dishes` : 'Select all'; all.disabled = !total; all.checked = !!total && rows.length > 0 && rows.every((d) => dishes.has(d.id)) && dishes.size >= n; }
    async function pickAll(on) {
      const all = q('[data-all]'); all.disabled = true; q('[data-err]').textContent = '';
      try {
        if (!on) { rows.forEach((d) => dishes.delete(d.id)); if (!filter.q && !filter.category && !filter.restaurant_id) dishes.clear(); else { const keep = await fetchAll(); keep.forEach((d) => dishes.delete(d.id)); } }
        else (await fetchAll()).forEach((d) => dishes.set(d.id, d));
      } catch (er) { q('[data-err]').textContent = er.message; }
      drawDishes(); counter(); allState();
    }
    async function fetchAll() {
      const out = [];
      while (out.length < Math.min(total, MAX)) {
        const p = new URLSearchParams({ limit: 100, offset: out.length });
        for (const k of ['q', 'category', 'restaurant_id']) if (filter[k]) p.set(k, filter[k]);
        const r = await api(`${base}/library/items?${p}`); if (!r.items.length) break; out.push(...r.items);
      }
      return out.slice(0, MAX);
    }
    q('[data-all]').addEventListener('change', (e) => pickAll(e.target.checked));
    q('[data-allc]').addEventListener('change', (e) => { catalog.forEach((c) => e.target.checked ? categories.set(c.category_id, c) : categories.delete(c.category_id)); drawCats(); counter(); });

    // ---- wiring ----
    m.addEventListener('click', (e) => {
      const t = e.target.closest('[data-t]');
      if (t) {
        m.querySelectorAll('[data-t]').forEach((b) => b.classList.toggle('on', b === t));
        q('[data-p=items]').classList.toggle('hidden', t.dataset.t !== 'items'); q('[data-p=cats]').classList.toggle('hidden', t.dataset.t !== 'cats');
      }
      const chip = e.target.closest('[data-c]');
      if (chip) { filter.category = chip.dataset.c; drawFilters(); loadDishes(); }
    });
    q('[data-q]').addEventListener('input', (e) => { filter.q = e.target.value.trim(); clearTimeout(timer); timer = setTimeout(() => loadDishes(), 250); });
    q('[data-rest]').addEventListener('change', (e) => { filter.restaurant_id = e.target.value; loadDishes(); });
    q('[data-more]').addEventListener('click', () => loadDishes(true));
    q('[data-list]').addEventListener('change', (e) => {
      const cb = e.target.closest('[data-id]'); if (!cb) return;
      const d = rows.find((x) => x.id == cb.dataset.id);
      cb.checked ? dishes.set(d.id, d) : dishes.delete(d.id);
      cb.closest('.lib-row').classList.toggle('sel', cb.checked); counter(); allState();
    });
    q('[data-catlist]').addEventListener('change', (e) => {
      const cb = e.target.closest('[data-cid]'); if (!cb) return;
      const id = Number(cb.dataset.cid);
      cb.checked ? categories.set(id, catalog.find((c) => c.category_id === id)) : categories.delete(id);
      cb.closest('.lib-row').classList.toggle('sel', cb.checked); counter();
    });
    q('[data-add]').addEventListener('click', async () => {
      q('[data-err]').textContent = ''; q('[data-add]').disabled = true;
      // Added in small batches so the percentage can move: the categories first, then the dishes 20 at a time.
      const prog = document.createElement('div'); prog.innerHTML = '<div class="g3d-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div><div class="small g3d-msg" aria-live="polite">Preparing…</div>';
      q('[data-err]').insertAdjacentElement('beforebegin', prog);
      const fill = prog.querySelector('i'), msg = prog.querySelector('.g3d-msg'), pbar = prog.firstElementChild;
      let done = 0;
      try {
        const withItems = q('[data-with]').checked, cats = [...categories.values()];
        const ids = new Set(dishes.keys());
        if (withItems) for (const c of cats) { // the dishes of each chosen category
          for (let off = 0, total = 1; off < total; off += 100) {
            const r = await api(`${base}/library/items?${new URLSearchParams({ category: c.name, restaurant_id: c.restaurant_id, limit: 100, offset: off })}`);
            total = r.total; r.items.forEach((d) => ids.add(d.id));
            if (!r.items.length) break;
          }
        }
        const list = [...ids], work = cats.length + list.length;
        let added = 0, newCats = 0, skipped = 0;
        const show = () => { const pct = work ? Math.round((done / work) * 100) : 100; fill.style.width = pct + '%'; pbar.setAttribute('aria-valuenow', pct); msg.textContent = `Adding to your menu… ${pct}%  (${done} of ${work})`; };
        show();
        const tally = (r) => { added += r.added_items; newCats += r.added_categories; skipped += r.skipped_items; };
        if (cats.length) { tally(await api(`${base}/library/import`, 'POST', { items: [], categories: cats.map((c) => ({ category_id: c.category_id, with_items: false })) })); done += cats.length; show(); }
        for (let k = 0; k < list.length; k += 20) { const part = list.slice(k, k + 20); tally(await api(`${base}/library/import`, 'POST', { items: part, categories: [] })); done += part.length; show(); }
        closeModal();
        toast([`Added ${plural(added, 'dish', 'dishes')}`, newCats && `${plural(newCats, 'new category', 'new categories')}`, skipped && `${skipped} skipped (already in this menu)`].filter(Boolean).join(', '));
        await onDone?.();
      } catch (er) { prog.remove(); q('[data-err]').textContent = er.message + (done ? ' Some items were already added.' : ''); q('[data-add]').disabled = false; if (done) onDone?.(); }
    });

    counter();
    api(`${base}/library/categories`).then((r) => { catalog = r.categories; drawFilters(); drawCats(); return loadDishes(); })
      .catch((er) => { q('[data-list]').innerHTML = `<p class="err">${esc(er.message)}</p>`; });
  }
  return { open };
})();
