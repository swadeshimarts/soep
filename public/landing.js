/* Homepage motion: eased scroll-to-section, scroll-spy, reveals, counters, parallax. No libraries. */
(() => {
  const root = document.documentElement;
  root.classList.add('js');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  const ease = (t) => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2); // easeInOutCubic

  document.addEventListener('DOMContentLoaded', () => {
    const navbar = document.getElementById('navbar');
    const prog = document.getElementById('prog');
    const links = [...document.querySelectorAll('#links a')];
    const ind = document.querySelector('.lp-ind');
    const hero = document.querySelector('.lp-hero');
    const navH = () => (navbar ? navbar.offsetHeight : 0);

    /* ---- smooth scroll to a section (menu clicks) ---- */
    let raf = 0;
    const cancel = () => { cancelAnimationFrame(raf); raf = 0; };
    const targetY = (el) => (el.id === 'top' ? 0 : Math.max(0, el.getBoundingClientRect().top + scrollY - navH() - 14));
    function scrollToY(y) {
      cancel();
      const from = scrollY, dist = y - from;
      if (reduce || Math.abs(dist) < 2) { scrollTo(0, y); return; }
      const dur = Math.min(1300, 600 + Math.abs(dist) * .22), t0 = performance.now();
      const step = (now) => {
        const p = Math.min(1, (now - t0) / dur);
        scrollTo(0, from + dist * ease(p));
        raf = p < 1 ? requestAnimationFrame(step) : 0;
      };
      raf = requestAnimationFrame(step);
    }
    ['wheel', 'touchstart', 'keydown'].forEach((e) => addEventListener(e, cancel, { passive: true }));
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="#"]'); if (!a) return;
      const el = document.querySelector(a.getAttribute('href')); if (!el) return;
      e.preventDefault(); scrollToY(targetY(el));
      history.replaceState(null, '', a.getAttribute('href'));
    });

    /* ---- scroll-spy: highlight the current section and slide the pill ---- */
    const spy = links.map((a) => ({ a, el: document.querySelector(a.getAttribute('href')) })).filter((x) => x.el);
    function moveInd(a) {
      if (!ind || !a) return;
      ind.style.width = a.offsetWidth + 'px'; ind.style.transform = `translateX(${a.offsetLeft}px)`; ind.style.opacity = 1;
    }
    let current = null;
    function spyUpdate() {
      const line = scrollY + navH() + innerHeight * .35;
      let best = spy[0];
      for (const s of spy) if (s.el.id === 'top' ? true : s.el.getBoundingClientRect().top + scrollY <= line) best = s;
      if (best && best.a !== current) {
        current = best.a; links.forEach((l) => l.classList.toggle('on', l === current)); moveInd(current);
        const bar = current.parentElement; if (bar.scrollWidth > bar.clientWidth) bar.scrollTo({ left: current.offsetLeft - 40, behavior: reduce ? 'auto' : 'smooth' });
      }
    }
    addEventListener('resize', () => moveInd(current));

    /* ---- one rAF-throttled scroll handler: bar, progress, hero parallax ---- */
    let ticking = false;
    function onScroll() {
      const y = scrollY, max = root.scrollHeight - innerHeight;
      navbar && navbar.classList.toggle('scrolled', y > 8);
      prog && prog.style.setProperty('--p', max > 0 ? (y / max).toFixed(4) : 0);
      if (hero && !reduce) hero.style.setProperty('--sy', Math.min(y, 700));
      spyUpdate(); ticking = false;
    }
    addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
    onScroll();

    /* ---- reveal on scroll (with automatic stagger inside [data-stagger]) ---- */
    document.querySelectorAll('[data-stagger]').forEach((p) => [...p.children].forEach((c, i) => {
      if (!c.hasAttribute('data-reveal')) c.setAttribute('data-reveal', '');
      c.style.setProperty('--d', (i * .09).toFixed(2) + 's');
    }));
    const targets = [...document.querySelectorAll('[data-reveal]')];
    if (reduce || !('IntersectionObserver' in window)) targets.forEach((t) => t.classList.add('in'));
    else {
      const io = new IntersectionObserver((es) => es.forEach((en) => {
        if (!en.isIntersecting) return;
        en.target.classList.add('in'); io.unobserve(en.target);
        en.target.querySelectorAll('[data-count]').forEach(count);
        if (en.target.hasAttribute('data-count')) count(en.target);
      }), { threshold: .15, rootMargin: '0px 0px -6% 0px' });
      targets.forEach((t) => io.observe(t));
    }

    /* ---- count-up numbers ---- */
    function count(el) {
      const end = Number(el.dataset.count), suf = el.dataset.suffix || '';
      if (reduce || !isFinite(end)) return;
      const t0 = performance.now(), dur = 1500;
      const tick = (now) => { const p = Math.min(1, (now - t0) / dur); el.textContent = Math.round(end * (1 - Math.pow(1 - p, 3))) + suf; if (p < 1) requestAnimationFrame(tick); };
      el.textContent = '0' + suf; requestAnimationFrame(tick);
    }

    /* ---- pointer parallax on the hero visual ---- */
    const stage = document.querySelector('.lp-stage');
    if (stage && fine && !reduce) {
      let mx = 0, my = 0, pend = false;
      hero.addEventListener('pointermove', (e) => {
        const r = hero.getBoundingClientRect();
        mx = ((e.clientX - r.left) / r.width - .5) * 2; my = ((e.clientY - r.top) / r.height - .5) * 2;
        if (!pend) { pend = true; requestAnimationFrame(() => { stage.style.setProperty('--mx', mx.toFixed(3)); stage.style.setProperty('--my', my.toFixed(3)); pend = false; }); }
      });
      hero.addEventListener('pointerleave', () => { stage.style.setProperty('--mx', 0); stage.style.setProperty('--my', 0); });
    }
  });
})();
