// "Download table poster": a popup to customise the poster and pick one of five premium templates, with a live preview.
// Poster.open({ profile, makeQr, loadImg }): makeQr(size) -> canvas with the restaurant's QR code, loadImg(src) -> Promise<Image>.
// Needs app.js (openModal, esc, toast).
window.Poster = (() => {
  const W = 1200, H = 1600;
  const SERIF = "'Playfair Display', Georgia, 'Times New Roman', serif", SANS = "'Montserrat', 'Inter', system-ui, sans-serif";

  // ---- drawing helpers ----
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  function spaced(g, text, x, y, gap) { // centred text with extra space between letters
    const chars = [...text], widths = chars.map((c) => g.measureText(c).width), total = widths.reduce((a, b) => a + b, 0) + gap * (chars.length - 1);
    let at = x - total / 2; const prev = g.textAlign; g.textAlign = 'left';
    chars.forEach((c, i) => { g.fillText(c, at, y); at += widths[i] + gap; }); g.textAlign = prev;
  }
  function fitFont(g, text, weight, family, size, maxW, gap = 0) { // shrink until it fits the width
    for (let s = size; s > 18; s -= 2) { g.font = `${weight} ${s}px ${family}`; if (g.measureText(text).width + gap * text.length <= maxW) return s; }
    return 18;
  }
  const ornament = (g, cx, y, color, half = 150) => { // line - diamond - line
    g.strokeStyle = color; g.fillStyle = color; g.lineWidth = 2;
    g.beginPath(); g.moveTo(cx - half, y); g.lineTo(cx - 22, y); g.moveTo(cx + 22, y); g.lineTo(cx + half, y); g.stroke();
    g.beginPath(); g.moveTo(cx, y - 11); g.lineTo(cx + 11, y); g.lineTo(cx, y + 11); g.lineTo(cx - 11, y); g.closePath(); g.fill();
  };
  const frame = (g, inset, color, width) => { g.strokeStyle = color; g.lineWidth = width; g.strokeRect(inset, inset, W - 2 * inset, H - 2 * inset); };
  const corners = (g, inset, len, color, width) => {
    g.strokeStyle = color; g.lineWidth = width;
    [[inset, inset, 1, 1], [W - inset, inset, -1, 1], [inset, H - inset, 1, -1], [W - inset, H - inset, -1, -1]].forEach(([x, y, dx, dy]) => { g.beginPath(); g.moveTo(x + dx * len, y); g.lineTo(x, y); g.lineTo(x, y + dy * len); g.stroke(); });
  };
  const lin = (g, c1, c2, vertical = true) => { const k = vertical ? g.createLinearGradient(0, 0, 0, H) : g.createLinearGradient(0, 0, W, H); k.addColorStop(0, c1); k.addColorStop(1, c2); g.fillStyle = k; g.fillRect(0, 0, W, H); };

  // ---- the five templates: background, frame, colours, type ----
  const TEMPLATES = {
    noir: { name: 'Noir Gold', accent: '#d4af37', text: '#f5ecd2', sub: '#d4af37', serif: true, qrBg: '#ffffff',
      bg(g, a) { const r = g.createRadialGradient(W / 2, H * .42, 80, W / 2, H * .42, H * .85); r.addColorStop(0, '#1e1e22'); r.addColorStop(1, '#050506'); g.fillStyle = r; g.fillRect(0, 0, W, H); frame(g, 44, a, 4); frame(g, 68, a, 1.5); } },
    ivory: { name: 'Ivory Elegance', accent: '#a9863f', text: '#2a2318', sub: '#7a6a4a', serif: true, qrBg: '#ffffff',
      bg(g, a) { lin(g, '#fbf7ee', '#f1e8d6'); frame(g, 48, a, 2); corners(g, 72, 70, a, 4); } },
    burgundy: { name: 'Royal Burgundy', accent: '#e4c47c', text: '#f7ead0', sub: '#e4c47c', serif: true, qrBg: '#fbf3e2',
      bg(g, a) { lin(g, '#651529', '#210510'); frame(g, 46, a, 3); corners(g, 74, 90, a, 6); } },
    emerald: { name: 'Emerald Luxe', accent: '#dcbc6e', text: '#eaf5ee', sub: '#dcbc6e', serif: true, qrBg: '#f8f6ec',
      bg(g, a) { lin(g, '#0b4d3d', '#021611', false); frame(g, 50, a, 2); frame(g, 64, a, 6); } },
    marble: { name: 'Marble Minimal', accent: null, text: '#111111', sub: '#555555', serif: false, qrBg: '#ffffff',
      bg(g, a) { lin(g, '#ffffff', '#e9e9ec', false); g.save(); g.globalAlpha = .07; g.strokeStyle = '#000'; g.lineWidth = 2; // soft veins
        for (let i = 0; i < 14; i++) { g.beginPath(); const y0 = (i * 131) % H; g.moveTo(-20, y0); g.bezierCurveTo(W * .3, y0 + 90 * ((i % 3) - 1), W * .6, y0 - 120 * ((i % 2) + .3), W + 20, y0 + 160 * ((i % 3) - 1)); g.stroke(); } g.restore();
        frame(g, 56, '#111', 2); g.fillStyle = a; g.fillRect(56, 56, W - 112, 14); } },
  };

  // draws the whole poster on `canvas` (any size): coordinates are always the 1200 x 1600 design, scaled to fit
  function render(canvas, id, o, qr, logo) {
    const t = TEMPLATES[id], g = canvas.getContext('2d'), accent = o.accent || t.accent || '#ff1844';
    canvas.width = canvas.dataset.w ? Number(canvas.dataset.w) : W; canvas.height = Math.round(canvas.width * H / W);
    g.save(); g.scale(canvas.width / W, canvas.width / W); g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    t.bg(g, accent);
    const fam = t.serif ? SERIF : SANS, caps = !t.serif;
    let y = 190;
    if (o.showLogo && logo) { // logo in a round plate with a thin ring
      const r = 92; g.save(); g.beginPath(); g.arc(W / 2, y + r - 40, r, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 4; g.strokeStyle = accent; g.stroke(); g.clip();
      const k = Math.min((2 * r - 28) / logo.width, (2 * r - 28) / logo.height); g.drawImage(logo, W / 2 - logo.width * k / 2, y + r - 40 - logo.height * k / 2, logo.width * k, logo.height * k); g.restore(); y += 2 * r + 30;
    } else y += 20;
    if (o.showName) {
      const name = cut(o.name, 30), txt = caps ? name.toUpperCase() : name, gap = caps ? 8 : 3;
      g.fillStyle = id === 'marble' ? t.text : accent; g.font = `${t.serif ? 700 : 800} ${fitFont(g, txt, t.serif ? 700 : 800, fam, 84, W - 260, gap)}px ${fam}`; spaced(g, txt, W / 2, y + 40, gap); y += 100;
    }
    ornament(g, W / 2, y + 10, accent); y += 78;
    g.fillStyle = t.text; const hl = cut(o.headline, 40); g.font = `${t.serif ? 'italic 500' : '700'} ${fitFont(g, hl, t.serif ? 'italic 500' : '700', fam, 62, W - 240)}px ${fam}`; g.fillText(hl, W / 2, y + 40);
    g.fillStyle = t.sub; g.font = `500 32px ${SANS}`; spaced(g, cut(o.subline, 50).toUpperCase(), W / 2, y + 100, 5); y += 150;
    // QR on a plate
    const size = Math.min(720, H - y - 190), px = Math.round((W - size) / 2);
    g.save(); g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 40; g.shadowOffsetY = 14; g.fillStyle = t.qrBg; g.beginPath(); g.roundRect(px - 34, y - 34, size + 68, size + 68, 36); g.fill(); g.restore();
    g.lineWidth = 5; g.strokeStyle = accent; g.beginPath(); g.roundRect(px - 34, y - 34, size + 68, size + 68, 36); g.stroke();
    g.drawImage(qr, px, y, size, size);
    g.fillStyle = t.sub; g.font = `500 30px ${SANS}`; spaced(g, cut(o.footer, 46), W / 2, H - 112, 3);
    g.restore();
  }

  async function open({ profile, makeQr, loadImg }) {
    const o = { headline: 'Scan to view our menu', subline: 'and order from your table', footer: profile.menu_url.replace(/^https?:\/\//, ''), accent: '', showLogo: !!profile.logo, showName: true, name: profile.name };
    let id = 'noir';
    await Promise.all(['700 40px Montserrat', '500 40px Montserrat', '800 40px Montserrat', '500 40px Inter'].map((f) => document.fonts.load(f).catch(() => {})));
    const [qr, logo] = await Promise.all([makeQr(900), profile.logo ? loadImg(profile.logo).catch(() => null) : null]);
    const m = openModal({ title: 'Customize your table poster', sub: 'Pick a template, change the words and colour, then download it to print.', wide: true, html: `
      <div class="pz-wrap">
        <div class="pz-prev"><canvas data-prev aria-label="Poster preview"></canvas></div>
        <div class="pz-side">
          <label style="margin-top:0">Template</label>
          <div class="pz-tpls" data-tpls>${Object.entries(TEMPLATES).map(([k, t]) => `<button type="button" class="pz-tpl ${k === id ? 'on' : ''}" data-t="${k}" title="${esc(t.name)}"><canvas data-w="260"></canvas><span>${esc(t.name)}</span></button>`).join('')}</div>
          <label>Heading</label><input data-f="headline" maxlength="40" value="${esc(o.headline)}">
          <div class="row"><div><label>Small line</label><input data-f="subline" maxlength="50" value="${esc(o.subline)}"></div><div><label>Bottom line</label><input data-f="footer" maxlength="46" value="${esc(o.footer)}"></div></div>
          <div class="pz-opts"><label class="check" style="margin:0"><input type="checkbox" data-f="showName" checked> Restaurant name</label>
            <label class="check" style="margin:0"><input type="checkbox" data-f="showLogo" ${profile.logo ? 'checked' : 'disabled'}> Logo</label>
            <label class="check" style="margin:0">Accent <input type="color" data-f="accent" value="${TEMPLATES[id].accent || profile.theme_color || '#ff1844'}" style="width:40px;height:30px;padding:0;margin-left:6px"></label>
            <button type="button" class="ghost sm" data-resetcol>Reset colour</button></div>
          <div class="card-foot"><button type="button" class="ghost" data-close>Close</button><button type="button" data-dl>Download poster (PNG)</button></div>
        </div>
      </div>` });
    m.querySelector('.modal-box').style.maxWidth = '960px';
    const q = (s) => m.querySelector(s), color = q('[data-f="accent"]');
    const draw = () => { render(q('[data-prev]'), id, o, qr, logo); m.querySelectorAll('.pz-tpl').forEach((b) => { b.classList.toggle('on', b.dataset.t === id); render(b.querySelector('canvas'), b.dataset.t, { ...o, accent: o.accent && b.dataset.t === id ? o.accent : '' }, qr, logo); }); };
    m.addEventListener('input', (e) => { const f = e.target.dataset.f; if (!f) return; o[f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; draw(); });
    m.addEventListener('click', (e) => {
      const b = e.target.closest('[data-t]'); if (b) { id = b.dataset.t; o.accent = ''; color.value = TEMPLATES[id].accent || profile.theme_color || '#ff1844'; draw(); }
      if (e.target.closest('[data-resetcol]')) { o.accent = ''; color.value = TEMPLATES[id].accent || profile.theme_color || '#ff1844'; draw(); }
      if (e.target.closest('[data-dl]')) { const c = document.createElement('canvas'); render(c, id, o, qr, logo); const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = `${profile.slug}-${id}-table-poster.png`; a.click(); }
    });
    draw();
  }
  return { open };
})();
