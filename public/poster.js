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

  // ---- the Custom template: every colour, the font, sizes, spacing and alignment come from the controls ----
  const FONTS = { montserrat: ['Montserrat', SANS], inter: ['Inter', "'Inter', system-ui, sans-serif"], fredoka: ['Fredoka (rounded)', "'Fredoka', 'Montserrat', sans-serif"], serif: ['Serif (elegant)', SERIF], mono: ['Typewriter', "ui-monospace, 'SF Mono', Menlo, monospace"] };
  const CUSTOM_DEFAULT = { bg: '#ffffff', text: '#111111', qr: '#000000', border: '#111111', showBorder: true, font: 'montserrat', size: 100, letter: 2, gap: 100, align: 'center' };
  const lum = (hex) => { const n = parseInt(hex.slice(1), 16), f = (v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }; return .2126 * f(n >> 16) + .7152 * f((n >> 8) & 255) + .0722 * f(n & 255); };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  function tint(qr, color) { // dark modules of the code in `color`, light ones left alone
    if (color.toLowerCase() === '#000000') return qr;
    const c = document.createElement('canvas'); c.width = qr.width; c.height = qr.height; const g = c.getContext('2d'); g.drawImage(qr, 0, 0);
    const img = g.getImageData(0, 0, c.width, c.height), d = img.data, n = parseInt(color.slice(1), 16), R = n >> 16, G = (n >> 8) & 255, B = n & 255;
    for (let i = 0; i < d.length; i += 4) { const t = 1 - (d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11) / 255; d[i] = d[i] + (R - d[i]) * t; d[i + 1] = d[i + 1] + (G - d[i + 1]) * t; d[i + 2] = d[i + 2] + (B - d[i + 2]) * t; }
    g.putImageData(img, 0, 0); return c;
  }
  const spacedAlign = (g, text, x, y, gap, align) => { // letter-spaced text anchored left / centre / right
    const chars = [...text], widths = chars.map((c) => g.measureText(c).width), total = widths.reduce((a, b) => a + b, 0) + gap * (chars.length - 1);
    let at = align === 'left' ? x : align === 'right' ? x - total : x - total / 2; const prev = g.textAlign; g.textAlign = 'left';
    chars.forEach((c, i) => { g.fillText(c, at, y); at += widths[i] + gap; }); g.textAlign = prev;
  };
  function renderCustom(canvas, o, qr, logo) {
    const c = o.c, g = canvas.getContext('2d'), fam = FONTS[c.font][1], k = c.size / 100, sp = c.gap / 100, M = 120, align = c.align;
    canvas.width = canvas.dataset.w ? Number(canvas.dataset.w) : W; canvas.height = Math.round(canvas.width * H / W);
    g.save(); g.scale(canvas.width / W, canvas.width / W); g.textBaseline = 'alphabetic';
    g.fillStyle = c.bg; g.fillRect(0, 0, W, H);
    if (c.showBorder) { g.strokeStyle = c.border; g.lineWidth = 6; g.strokeRect(50, 50, W - 100, H - 100); }
    const ax = align === 'left' ? M : align === 'right' ? W - M : W / 2, ls = c.letter;
    const line = (text, weight, size, y, alpha = 1) => { const sz = fitFont(g, text, weight, fam, size, W - 2 * M, ls); g.font = `${weight} ${sz}px ${fam}`; g.globalAlpha = alpha; g.fillStyle = c.text; spacedAlign(g, text, ax, y, ls, align); g.globalAlpha = 1; return sz; };
    let y = 150 * sp + 60;
    if (o.showLogo && logo) {
      const r = 80, cx = align === 'left' ? M + r : align === 'right' ? W - M - r : W / 2;
      g.save(); g.beginPath(); g.arc(cx, y + r, r, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 4; g.strokeStyle = c.border; g.stroke(); g.clip();
      const f = Math.min((2 * r - 24) / logo.width, (2 * r - 24) / logo.height); g.drawImage(logo, cx - logo.width * f / 2, y + r - logo.height * f / 2, logo.width * f, logo.height * f); g.restore(); y += 2 * r + 50 * sp;
    }
    if (o.showName) { const sz = line(cut(o.name, 30), 800, 84 * k, y + 60 * k); y += sz + 50 * sp; }
    const hs = line(cut(o.headline, 40), 700, 62 * k, y + 50 * k); y += hs + 24 * sp;
    const ss = line(cut(o.subline, 50), 500, 34 * k, y + 40 * k, .8); y += ss + 70 * sp;
    const foot = 34 * k, size = Math.max(380, Math.min(760, H - y - 150 - foot - 40 * sp)), pad = 34;
    const px = align === 'left' ? M + pad : align === 'right' ? W - M - pad - size : (W - size) / 2;
    g.save(); g.shadowColor = 'rgba(0,0,0,.25)'; g.shadowBlur = 30; g.shadowOffsetY = 10; g.fillStyle = '#fff'; g.beginPath(); g.roundRect(px - pad, y - pad, size + 2 * pad, size + 2 * pad, 32); g.fill(); g.restore();
    g.lineWidth = 5; g.strokeStyle = c.border; g.beginPath(); g.roundRect(px - pad, y - pad, size + 2 * pad, size + 2 * pad, 32); g.stroke();
    g.drawImage(tint(qr, c.qr), px, y, size, size);
    line(cut(o.footer, 46), 500, 30 * k, H - 100, .75);
    g.restore();
  }

  TEMPLATES.custom = { name: 'Custom', accent: null }; // last in the list

  // draws the whole poster on `canvas` (any size): coordinates are always the 1200 x 1600 design, scaled to fit
  function render(canvas, id, o, qr, logo) {
    if (id === 'custom') return renderCustom(canvas, o, qr, logo);
    const t = TEMPLATES[id], g = canvas.getContext('2d'), accent = o.accent || t.accent || '#0b55b8';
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
    o.c = { ...CUSTOM_DEFAULT };
    let id = 'noir', tab = 'words';
    await Promise.all(['700 40px Montserrat', '500 40px Montserrat', '800 40px Montserrat', '500 40px Inter'].map((f) => document.fonts.load(f).catch(() => {})));
    const [qr, logo] = await Promise.all([makeQr(900), profile.logo ? loadImg(profile.logo).catch(() => null) : null]);
    const m = openModal({ title: 'Customize your table poster', sub: 'Pick a template, change the words and colour, then download it to print.', wide: true, html: `
      <div class="pz-wrap">
        <div class="pz-prev"><canvas data-prev aria-label="Poster preview"></canvas></div>
        <div class="pz-side">
          <label style="margin-top:0">Template</label>
          <div class="pz-tpls" data-tpls>${Object.entries(TEMPLATES).map(([k, t]) => `<button type="button" class="pz-tpl ${k === id ? 'on' : ''}" data-t="${k}" title="${esc(t.name)}"><canvas data-w="260"></canvas><span>${esc(t.name)}</span></button>`).join('')}</div>
          <div class="pz-tabs hidden" data-ptabs><button type="button" class="on" data-pt="words">Words</button><button type="button" data-pt="style">Style</button></div>
          <div data-pane="words">
          <label>Heading</label><input data-f="headline" maxlength="40" value="${esc(o.headline)}">
          <div class="row"><div><label>Small line</label><input data-f="subline" maxlength="50" value="${esc(o.subline)}"></div><div><label>Bottom line</label><input data-f="footer" maxlength="46" value="${esc(o.footer)}"></div></div>
          <div class="pz-opts"><label class="check" style="margin:0"><input type="checkbox" data-f="showName" checked> Restaurant name</label>
            <label class="check" style="margin:0"><input type="checkbox" data-f="showLogo" ${profile.logo ? 'checked' : 'disabled'}> Logo</label>
            <label class="check" style="margin:0">Accent <input type="color" data-f="accent" value="${TEMPLATES[id].accent || profile.theme_color || '#0b55b8'}" style="width:40px;height:30px;padding:0;margin-left:6px"></label>
            <button type="button" class="ghost sm" data-resetcol>Reset colour</button></div>
          </div>
          <div data-pane="style" class="hidden pz-style">
            <div class="pz-colors"><div><label>Background</label><input type="color" data-c="bg" value="${o.c.bg}"></div><div><label>Text</label><input type="color" data-c="text" value="${o.c.text}"></div><div><label>QR code</label><input type="color" data-c="qr" value="${o.c.qr}"></div><div><label>Border</label><input type="color" data-c="border" value="${o.c.border}"></div></div>
            <div class="pz-opts" style="margin-top:6px"><label class="check" style="margin:0"><input type="checkbox" data-c="showBorder" checked> Show border</label><span class="small" style="color:#b45309" data-warn></span></div>
            <div class="row"><div><label>Font</label><select data-c="font">${Object.entries(FONTS).map(([k, f]) => `<option value="${k}">${esc(f[0])}</option>`).join('')}</select></div>
              <div><label>Alignment</label><div class="pz-align" data-aligns><button type="button" data-al="left" aria-label="Align left">⟸</button><button type="button" data-al="center" class="on" aria-label="Centre">≡</button><button type="button" data-al="right" aria-label="Align right">⟹</button></div></div></div>
            <div class="pz-sliders"><div><label>Font size <small class="muted" data-v="size">100%</small></label><input type="range" data-c="size" min="70" max="140" step="2" value="${o.c.size}"></div>
              <div><label>Letter space <small class="muted" data-v="letter">2px</small></label><input type="range" data-c="letter" min="0" max="14" step="1" value="${o.c.letter}"></div>
              <div><label>Block space <small class="muted" data-v="gap">100%</small></label><input type="range" data-c="gap" min="50" max="180" step="5" value="${o.c.gap}"></div></div>
            <button type="button" class="ghost sm" data-resetstyle style="margin-top:6px">Reset style</button>
          </div>
          <div class="card-foot"><button type="button" class="ghost" data-close>Close</button><button type="button" data-dl>Download poster (PNG)</button></div>
        </div>
      </div>` });
    m.querySelector('.modal-box').style.maxWidth = '960px';
    const q = (s) => m.querySelector(s), color = q('[data-f="accent"]');
    const draw = () => { render(q('[data-prev]'), id, o, qr, logo); m.querySelectorAll('.pz-tpl').forEach((b) => { b.classList.toggle('on', b.dataset.t === id); render(b.querySelector('canvas'), b.dataset.t, { ...o, accent: o.accent && b.dataset.t === id ? o.accent : '' }, qr, logo); }); };
    const showTab = () => { // Style needs the Custom template; the others only have the accent colour
      q('[data-ptabs]').classList.toggle('hidden', id !== 'custom'); if (id !== 'custom') tab = 'words';
      m.querySelectorAll('[data-pt]').forEach((b) => b.classList.toggle('on', b.dataset.pt === tab)); m.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== tab));
      q('[data-f="accent"]').closest('label').classList.toggle('hidden', id === 'custom'); q('[data-resetcol]').classList.toggle('hidden', id === 'custom');
    };
    const units = { size: '%', letter: 'px', gap: '%' };
    const warn = () => { q('[data-warn]').textContent = contrast(o.c.qr, '#ffffff') < 3 ? 'The QR colour is too light to scan reliably' : ''; };
    m.addEventListener('input', async (e) => {
      const f = e.target.dataset.f, cc = e.target.dataset.c;
      if (f) { o[f] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; draw(); }
      if (cc) {
        o.c[cc] = e.target.type === 'checkbox' ? e.target.checked : ['size', 'letter', 'gap'].includes(cc) ? Number(e.target.value) : e.target.value;
        if (units[cc]) q(`[data-v="${cc}"]`).textContent = o.c[cc] + units[cc];
        if (cc === 'font') await document.fonts.load(`700 40px ${FONTS[o.c.font][1]}`).catch(() => {});
        warn(); draw();
      }
    });
    m.addEventListener('click', (e) => {
      const pt = e.target.closest('[data-pt]'); if (pt) { tab = pt.dataset.pt; showTab(); }
      const al = e.target.closest('[data-al]'); if (al) { o.c.align = al.dataset.al; m.querySelectorAll('[data-al]').forEach((x) => x.classList.toggle('on', x === al)); draw(); }
      if (e.target.closest('[data-resetstyle]')) { o.c = { ...CUSTOM_DEFAULT }; m.querySelectorAll('[data-c]').forEach((i) => { const k = i.dataset.c; if (i.type === 'checkbox') i.checked = o.c[k]; else i.value = o.c[k]; }); Object.keys(units).forEach((k) => { q(`[data-v="${k}"]`).textContent = o.c[k] + units[k]; }); m.querySelectorAll('[data-al]').forEach((x) => x.classList.toggle('on', x.dataset.al === 'center')); warn(); draw(); }
      const b = e.target.closest('[data-t]'); if (b) { id = b.dataset.t; o.accent = ''; color.value = TEMPLATES[id].accent || profile.theme_color || '#0b55b8'; if (id === 'custom') tab = 'style'; showTab(); draw(); }
      if (e.target.closest('[data-resetcol]')) { o.accent = ''; color.value = TEMPLATES[id].accent || profile.theme_color || '#0b55b8'; draw(); }
      if (e.target.closest('[data-dl]')) { const c = document.createElement('canvas'); render(c, id, o, qr, logo); const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = `${profile.slug}-${id}-table-poster.png`; a.click(); }
    });
    showTab(); draw();
  }
  return { open };
})();
