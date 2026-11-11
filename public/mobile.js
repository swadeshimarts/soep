// Phone behaviour for the guest menu (Android and iOS): the on-screen keyboard, the Back button / swipe-back closing sheets,
// and the real height of the sticky bar. No libraries; everything here is optional, the menu works without it.
(() => {
  const root = document.documentElement, SHEETS = '.sheet, .o-sheet, .arv';

  // ---- keyboard: the visible height (iOS and Android shrink the visual viewport, not the layout one) ----
  const vv = window.visualViewport;
  function viewport() {
    const h = vv ? vv.height : innerHeight, kb = Math.max(0, innerHeight - h - (vv ? vv.offsetTop : 0));
    root.style.setProperty('--vvh', `${Math.round(h)}px`);
    document.body.classList.toggle('kb-open', kb > 120); // the bottom order bar steps aside while typing
  }
  if (vv) { vv.addEventListener('resize', viewport); vv.addEventListener('scroll', viewport); } addEventListener('resize', viewport); viewport();

  // a field you tap is scrolled into the middle of its sheet, above the keyboard
  document.addEventListener('focusin', (e) => {
    const f = e.target; if (!f.matches?.('input, textarea, select') || !f.closest('.o-box, .sheet-box')) return;
    setTimeout(() => f.scrollIntoView({ block: 'center', behavior: 'smooth' }), 320);
  });
  // Return moves to the next field; on the last one it sends the form (a note box keeps its own Return)
  document.addEventListener('keydown', (e) => {
    const f = e.target; if (e.key !== 'Enter' || !f.matches?.('.o-body input:not([type=submit]):not([type=checkbox])')) return;
    const form = f.form; if (!form) return;
    const all = [...form.querySelectorAll('input:not([type=hidden]):not([readonly]):not([disabled]), select, textarea')], i = all.indexOf(f);
    const next = all[i + 1]; if (next) { e.preventDefault(); next.focus(); }
  });
  // a search box: the search key hides the keyboard so the results can be seen
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches?.('input[type=search]')) { e.preventDefault(); e.target.blur(); } });

  // ---- the Back button / swipe-back closes the top sheet instead of leaving the menu ----
  let depth = 0, ignore = 0;
  new MutationObserver((list) => {
    for (const m of list) {
      m.addedNodes.forEach((n) => { if (n.nodeType === 1 && n.matches?.(SHEETS)) { n._h = ++depth; history.pushState({ fl: depth }, ''); } });
      m.removedNodes.forEach((n) => {
        if (n.nodeType !== 1 || !n._h) return; const mine = n._h; n._h = 0;
        setTimeout(() => { if (mine === depth && history.state?.fl === mine && !document.querySelector(SHEETS)) { depth--; ignore++; history.back(); } else if (mine === depth) depth--; }, 0);
      });
    }
  }).observe(document.body, { childList: true });
  addEventListener('popstate', () => {
    if (ignore) { ignore--; return; }
    const open = [...document.querySelectorAll(SHEETS)].pop(); if (!open) return;
    open._h = 0; depth = Math.max(0, depth - 1);
    (open.querySelector('.o-x, .sheet-close, .arv-x') || open).click();
  });

  // ---- the sticky search + category bar: its real height, so a tapped category lands just below it (the menu calls this once drawn) ----
  window.FoodMobile = { watchBar() {
    const bar = document.querySelector('.m-bar'); if (!bar) return;
    const set = () => root.style.setProperty('--barh', `${bar.offsetHeight}px`); set();
    if ('ResizeObserver' in window) new ResizeObserver(set).observe(bar);
  } };
})();
