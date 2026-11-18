// Grocery Lens home page: the phone menu, the billing toggle and the little Add buttons of the sample shop.
(() => {
  const burger = document.getElementById('glBurger'), nav = document.getElementById('glNav');
  burger?.addEventListener('click', () => { const on = nav.classList.toggle('open'); burger.setAttribute('aria-expanded', on); });
  nav?.addEventListener('click', (e) => { if (e.target.closest('a')) { nav.classList.remove('open'); burger.setAttribute('aria-expanded', false); } });
  const tog = document.getElementById('glTog');
  tog?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bill]'); if (!b) return;
    tog.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('.gl-amt b[data-m]').forEach((el) => { el.textContent = '₹' + Number(b.dataset.bill === 'yearly' ? el.dataset.y : el.dataset.m).toLocaleString('en-IN'); });
  });
  document.querySelectorAll('[data-add]').forEach((btn) => {
    let n = 0; const paint = () => { btn.parentElement.classList.toggle('has', n > 0); btn.innerHTML = n ? `<span data-d>−</span><b>${n}</b><span data-u>+</span>` : '+ Add'; };
    btn.addEventListener('click', (e) => { n = e.target.closest('[data-d]') ? Math.max(0, n - 1) : n + 1; paint(); });
  });
})();
