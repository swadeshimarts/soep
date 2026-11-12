/* Homepage motion: soft scrolling (Lenis), eased scroll-to-section, scroll-spy, reveals, counters, parallax. */
(() => {
  const root = document.documentElement;
  root.classList.add('js');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
  // a slow connection or Data Saver: fetch less (only the dish on screen and the next one), do not rotate by itself, no looping animations
  const conn = navigator.connection, lite = !!conn && (conn.saveData === true || /(^|-)2g$/.test(conn.effectiveType || ''));
  if (lite) root.classList.add('lite');
  const ease = (t) => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2); // easeInOutCubic

  document.addEventListener('DOMContentLoaded', () => {
    const navbar = document.getElementById('navbar');
    const prog = document.getElementById('prog');
    const links = [...document.querySelectorAll('#links a')];
    const ind = document.querySelector('.lp-ind');
    const hero = document.querySelector('.lp-hero');
    const navH = () => (navbar ? navbar.offsetHeight : 0);

    /* ---- phone header: the menu button opens the links as a card ---- */
    const burger = document.getElementById('burger'), panel = document.getElementById('panel');
    if (burger && panel) {
      const setMenu = (open) => { navbar && navbar.classList.toggle('menu-open', open); panel.classList.toggle('open', open); burger.classList.toggle('on', open); burger.setAttribute('aria-expanded', open); burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu'); };
      burger.addEventListener('click', () => setMenu(!panel.classList.contains('open')));
      document.addEventListener('click', (e) => { if (!e.target.closest('#panel, #burger')) setMenu(false); else if (e.target.closest('#panel a')) setMenu(false); });
      addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
      addEventListener('scroll', () => { if (panel.classList.contains('open')) setMenu(false); }, { passive: true });
      matchMedia('(min-width: 821px)').addEventListener?.('change', () => setMenu(false));
    }

    /* ---- soft inertial scrolling (Lenis). Touch keeps the phone's own native momentum. ---- */
    let lenis = null;
    if (!reduce && window.Lenis && fine) { // phones keep the browser's own momentum scrolling: smoother, and no extra work per frame
      lenis = new window.Lenis({ lerp: .085, wheelMultiplier: .9, smoothWheel: true, syncTouch: false });
      const frame = (t) => { lenis.raf(t); requestAnimationFrame(frame); };
      requestAnimationFrame(frame);
    }

    /* ---- smooth scroll to a section (menu clicks) ---- */
    let raf = 0;
    const cancel = () => { cancelAnimationFrame(raf); raf = 0; };
    function scrollToY(y) {
      if (lenis) { lenis.scrollTo(y, { duration: Math.min(1.5, .7 + Math.abs(y - scrollY) / 3200), easing: (t) => 1 - Math.pow(1 - t, 4) }); return; }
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

    /* ---- section positions are measured once (and again when the layout changes), never while scrolling ---- */
    const spy = links.map((a) => ({ a, el: document.querySelector(a.getAttribute('href')) })).filter((x) => x.el);
    let tops = [], maxScroll = 0, navHeight = 0, heroH = 0;
    function measure() {
      const y = scrollY;
      navHeight = navH(); heroH = hero ? hero.offsetHeight : 0;
      tops = spy.map((s) => (s.el.id === 'top' ? 0 : s.el.getBoundingClientRect().top + y));
      maxScroll = root.scrollHeight - innerHeight;
    }
    const targetY = (el) => (el.id === 'top' ? 0 : Math.max(0, el.getBoundingClientRect().top + scrollY - navHeight - 14));
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="#"]'); if (!a) return;
      const el = document.querySelector(a.getAttribute('href')); if (!el) return;
      e.preventDefault(); scrollToY(targetY(el));
      history.replaceState(null, '', a.getAttribute('href'));
    });

    /* ---- scroll-spy: highlight the current section and slide the pill ---- */
    function moveInd(a) {
      if (!ind || !a) return;
      ind.style.width = a.offsetWidth + 'px'; ind.style.transform = `translateX(${a.offsetLeft}px)`; ind.style.opacity = 1;
    }
    let current = null;
    function spyUpdate(y) {
      const line = y + navHeight + innerHeight * .35;
      let best = 0;
      for (let i = 0; i < tops.length; i++) if (tops[i] <= line) best = i;
      const hit = spy[best];
      if (hit && hit.a !== current) {
        current = hit.a; links.forEach((l) => l.classList.toggle('on', l === current)); moveInd(current);
        const bar = current.parentElement; if (bar.scrollWidth > bar.clientWidth) bar.scrollTo({ left: current.offsetLeft - 40, behavior: reduce ? 'auto' : 'smooth' });
      }
    }
    addEventListener('resize', () => { measure(); moveInd(current); });
    addEventListener('load', measure);
    if ('ResizeObserver' in window) { let t; new ResizeObserver(() => { clearTimeout(t); t = setTimeout(measure, 120); }).observe(document.body); }

    /* ---- one rAF-throttled scroll handler. It only reads scrollY and writes cheap, compositor-only properties. ---- */
    const stageEl = document.querySelector('.h-stage');
    let ticking = false, wasScrolled = false;
    function onScroll() {
      ticking = false;
      const y = scrollY;
      const sc = y > 8;
      if (sc !== wasScrolled) { wasScrolled = sc; navbar && navbar.classList.toggle('scrolled', sc); }
      prog && (prog.style.transform = `scaleX(${maxScroll > 0 ? Math.min(1, y / maxScroll).toFixed(4) : 0})`);
      if (stageEl && !reduce && fine && y < heroH) stageEl.style.transform = `translate3d(0,${(y * -.05).toFixed(1)}px,0)`;
      spyUpdate(y);
    }
    addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
    measure(); onScroll();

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
      }), { threshold: .15, rootMargin: '0px 0px -6% 0px' });
      targets.forEach((t) => io.observe(t));
    }

    /* ---- hero: dish showcase (morphing colour, spinning plates, drifting ingredients) ---- */
    const heroEl = document.getElementById('top');
    const dishes = [...heroEl.querySelectorAll('.h-title')];
    const N = dishes.length, DUR = 4000;
    if (heroEl && N > 1) {
      const colours = ['c1', 'c2', 'c3'];
      let cur = 0, timer = 0, inView = true, switching = false, queued = null;
      // The plate rolls the full width of the screen: it travels to just past the edge, and turns exactly as much as a wheel of its size would on that distance.
      const setRoll = () => {
        const plate = heroEl.querySelector('.h-plate'), ps = plate ? plate.offsetWidth : 0; if (!ps) return;
        const dist = innerWidth / 2 + ps / 2 + 140;
        heroEl.style.setProperty('--roll-x', dist.toFixed(0) + 'px'); heroEl.style.setProperty('--roll-a', (dist / (ps / 2) * 180 / Math.PI).toFixed(0) + 'deg');
      };
      setRoll(); let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(setRoll, 150); });
      heroEl.style.setProperty('--dur', DUR + 'ms'); // the thin progress line at the bottom runs for exactly one slide
      const bar = document.getElementById('hbar'), strip = heroEl.querySelector('.h-thumbs');
      const all = (i) => heroEl.querySelectorAll(`[data-i="${i}"]`);
      const thumbs = [...heroEl.querySelectorAll('.th')];
      function runBar() { if (!bar) return; bar.classList.remove('run'); void bar.offsetWidth; if (!reduce) bar.classList.add('run'); }
      // the big photos are fetched only when a dish is two steps away, so the page does not download all fourteen up front and a plate never rolls in empty
      const warm = (i) => { const im = heroEl.querySelector(`.h-plate[data-i="${(i + N) % N}"] img`); if (im?.dataset.src) { im.src = im.dataset.src; delete im.dataset.src; } };
      if (!lite) { warm(2); warm(3); } else warm(1);
      function go(n, dir) {
        n = (n + N) % N;
        if (switching) { queued = [n, dir]; return; }   // a click during a transition plays right after it
        if (n === cur) return;
        switching = true;
        heroEl.style.setProperty('--dir', dir);
        const from = cur; cur = n; warm(n); if (!lite) { warm(n + 1); warm(n + 2); }
        all(from).forEach((e) => { e.classList.remove('on'); e.classList.add('out'); });
        all(n).forEach((e) => { e.classList.remove('out'); e.classList.add('on'); });
        colours.forEach((c) => heroEl.style.setProperty('--' + c, dishes[n].dataset[c]));
        thumbs.forEach((t, k) => { t.classList.toggle('on', k === n); t.setAttribute('aria-selected', k === n); });
        const on = thumbs[n]; if (strip && on) strip.scrollTo({ left: on.offsetLeft - (strip.clientWidth - on.offsetWidth) / 2, behavior: reduce ? 'auto' : 'smooth' }); // keep the current dish in view in the thumbnail strip
        setTimeout(() => {
          all(from).forEach((e) => e.classList.remove('out')); switching = false;
          if (queued) { const q = queued; queued = null; go(q[0], q[1]); }
        }, 1350);
        schedule();
      }
      function schedule() {
        clearTimeout(timer); runBar();
        if (reduce || lite || !inView || document.hidden) return;
        timer = setTimeout(() => go(cur + 1, 1), DUR);
      }
      thumbs.forEach((t, k) => t.addEventListener('click', () => go(k, k > cur ? 1 : -1)));
      addEventListener('keydown', (e) => {
        if (!inView || /input|textarea|select/i.test(e.target.tagName)) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight') go(cur + 1, 1); else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') go(cur - 1, -1);
      });
      let sx = 0, sy = 0;
      heroEl.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
      heroEl.addEventListener('touchend', (e) => {
        const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
        if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) go(cur + (dx < 0 ? 1 : -1), dx < 0 ? 1 : -1);
      }, { passive: true });
      new IntersectionObserver((es) => { inView = es[0].isIntersecting; heroEl.classList.toggle('off', !es[0].isIntersecting); schedule(); }, { threshold: 0 }).observe(heroEl);
      document.addEventListener('visibilitychange', schedule);
      schedule();
    }

    const strip = document.querySelector('.lp-marquee');
    if (strip && 'IntersectionObserver' in window) new IntersectionObserver((es) => strip.classList.toggle('off', !es[0].isIntersecting)).observe(strip);



    /* ---- the two feature demos ("Why restaurants love it", "How it works"): one scene per item, auto-advancing and clickable ---- */
    function carousel({ stage, section, items: sel, attr, count, still }) {
      const wy = document.getElementById(stage), sec = document.getElementById(section);
      if (!wy || !sec) return;
      const items = [...document.querySelectorAll(sel)]; let k = 1, timer = 0, running = false;
      // the stage is built at 540px; it is scaled to fit its wrapper on narrower screens
      const anim = wy.classList.contains('wy');   // the animated scenes are built at 540px and scaled; a plain picture stack is not
      const wrap = wy.parentElement;
      const fit = () => { const f = Math.min(1, wrap.clientWidth / 540); wy.style.transform = f < 1 ? `scale(${f.toFixed(4)})` : ''; };
      if (anim) { fit(); addEventListener('resize', fit); }
      const show = (n) => { k = n; wy.dataset.s = n; items.forEach((l) => l.classList.toggle('on', Number(l.dataset[attr]) === n)); };
      const replay = () => { if (!anim) return; wy.dataset.s = 0; void wy.offsetWidth; wy.dataset.s = k; };   // restarts the scene's own animation (the forced reflow makes the browser see the change)
      const stop = () => clearInterval(timer), start = () => { stop(); timer = setInterval(() => show(k % count + 1), 5600); };
      items.forEach((l) => {
        const go = () => { show(Number(l.dataset[attr])); replay(); if (running) start(); };
        l.addEventListener('click', go);
        l.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      });
      if (reduce) show(still);
      else if ('IntersectionObserver' in window) {
        new IntersectionObserver((es) => {
          const vis = es[0].isIntersecting; sec.classList.toggle('off', !vis);
          if (vis && !running) { running = true; replay(); start(); } else if (!vis && running) { running = false; stop(); }
        }, { threshold: .25 }).observe(sec);
      } else { running = true; start(); }
    }
    carousel({ stage: 'wy-demo', section: 'why', items: '#wyList li', attr: 'wy', count: 4, still: 3 });
    carousel({ stage: 'hw-pics', section: 'how', items: '#hwList li', attr: 'hw', count: 3, still: 1 });

    /* ---- AR "on your table" demo: scan -> surface found -> the dish lands on the table -> add to order -> next dish ---- */
    const arEl = document.getElementById('ar-demo'), arSec = document.getElementById('ar');
    if (arEl && arSec) {
      const dishes = [
        { img: 'rice', name: 'Chicken Biryani', price: '₹290' }, { img: 'pizza', name: 'Wood-fired Pizza', price: '₹320' },
        { img: 'burger', name: 'Smash Burger', price: '₹240' }, { img: 'dosa', name: 'Masala Dosa', price: '₹180' },
        { img: 'kebab', name: 'Charcoal Kebab', price: '₹350' }, { img: 'tacos', name: 'Street Tacos', price: '₹220' },
      ];
      const steps = [...document.querySelectorAll('#arSteps li')], status = document.getElementById('arStatus');
      const img = document.getElementById('arImg'), nm = document.getElementById('arName'), pr = document.getElementById('arPrice');
      let n = 0, timers = [], running = false;
      const at = (ms, fn) => timers.push(setTimeout(fn, ms));
      const mark = (k) => steps.forEach((s) => s.classList.toggle('on', Number(s.dataset.st) === k));
      const clear = () => { timers.forEach(clearTimeout); timers = []; };
      function cycle() {
        if (!running) return;
        const d = dishes[n % dishes.length]; n++;
        arEl.classList.remove('found', 'drop', 'show', 'add', 'out');
        const pre = new Image(); pre.src = `/img/hero-${d.img}.jpg`;                                  // the photo is ready before the dish lands
        const next = dishes[n % dishes.length]; new Image().src = `/img/hero-${next.img}.jpg`;
        img.src = pre.src; nm.textContent = d.name; pr.textContent = d.price;
        arEl.classList.add('scan'); status.textContent = 'Scanning the table…'; mark(1);
        at(1300, () => { arEl.classList.add('found'); status.textContent = 'Table found'; });
        at(2000, () => { arEl.classList.add('drop'); mark(2); status.textContent = 'Placing the dish'; });
        at(3300, () => { arEl.classList.add('show'); status.textContent = d.name; });
        at(5600, () => { arEl.classList.add('add'); mark(3); status.textContent = 'Added to order'; });
        at(7400, () => { arEl.classList.add('out'); arEl.classList.remove('scan'); });
        at(8300, cycle);
      }
      const still = () => { arEl.classList.add('found', 'drop', 'show'); status.textContent = dishes[0].name; mark(2); }; // reduced motion: one calm, finished frame
      if (reduce) still();
      else if ('IntersectionObserver' in window) {
        new IntersectionObserver((es) => {
          const vis = es[0].isIntersecting; arSec.classList.toggle('off', !vis);
          if (vis && !running) { running = true; cycle(); } else if (!vis && running) { running = false; clear(); }
        }, { threshold: .25 }).observe(arSec);
      } else { running = true; cycle(); }
    }

    /* ---- pointer parallax on the hero ---- */
    if (heroEl && fine && !reduce) {
      let mx = 0, my = 0, pend = false;
      heroEl.addEventListener('pointermove', (e) => {
        const r = heroEl.getBoundingClientRect();
        mx = ((e.clientX - r.left) / r.width - .5) * 2; my = ((e.clientY - r.top) / r.height - .5) * 2;
        if (!pend) { pend = true; requestAnimationFrame(() => { heroEl.style.setProperty('--mx', mx.toFixed(3)); heroEl.style.setProperty('--my', my.toFixed(3)); pend = false; }); }
      });
      heroEl.addEventListener('pointerleave', () => { heroEl.style.setProperty('--mx', 0); heroEl.style.setProperty('--my', 0); });
    }
  });
})();
