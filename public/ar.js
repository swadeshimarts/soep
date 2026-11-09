// "View in AR" on the guest menu (phones only). The dish's 3D model (.glb) opens in an interactive viewer; the guest taps
// "View on your table" and the phone's own AR camera takes over: Google Scene Viewer / WebXR on Android, Apple AR Quick Look on iPhone.
// The viewer library (Google model-viewer) is loaded only when a guest opens a model, so the menu stays light.
window.FoodAR = (() => {
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && matchMedia('(pointer: coarse)').matches);
  let lib;
  const load = () => (lib ||= import('/vendor/model-viewer.min.js'));
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function open(item) {
    const el = document.createElement('div'); el.className = 'arv'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
    el.innerHTML = `<div class="arv-top"><div><b>${esc(item.name)}</b><small>Swipe to rotate</small></div><button type="button" class="arv-x" aria-label="Close">✕</button></div>
      <div class="arv-stage"><p class="arv-msg" data-msg>Loading the 3D model…</p></div>
      <div class="arv-foot"><p class="arv-note hidden" data-note>Live AR is not available on this phone or browser. You can still turn the dish around above.</p></div>`;
    const close = () => { el.remove(); document.body.style.overflow = ''; document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    el.querySelector('.arv-x').onclick = close; document.addEventListener('keydown', onKey);
    document.body.appendChild(el); document.body.style.overflow = 'hidden';
    load().then(() => {
      const mv = document.createElement('model-viewer');
      mv.setAttribute('src', item.model); mv.setAttribute('alt', `3D model of ${item.name}`);
      mv.setAttribute('ar', ''); mv.setAttribute('ar-modes', 'webxr scene-viewer quick-look'); mv.setAttribute('ar-placement', 'floor'); mv.setAttribute('ar-scale', 'auto');
      // Centered turntable: the dish can only be spun around; no zoom, no panning, fixed distance and tilt.
      mv.setAttribute('camera-controls', ''); mv.setAttribute('disable-zoom', ''); mv.setAttribute('disable-pan', '');
      mv.setAttribute('camera-target', 'auto auto auto'); mv.setAttribute('camera-orbit', '0deg 70deg auto');
      mv.setAttribute('min-polar-angle', '70deg'); mv.setAttribute('max-polar-angle', '70deg'); mv.setAttribute('auto-rotate', ''); mv.setAttribute('shadow-intensity', '1'); mv.setAttribute('touch-action', 'pan-y');
      mv.innerHTML = '<button slot="ar-button" type="button" class="arv-go">📱 View on your table</button>';
      mv.addEventListener('load', () => { el.querySelector('[data-msg]')?.remove(); if (!mv.canActivateAR) el.querySelector('[data-note]').classList.remove('hidden'); });
      mv.addEventListener('error', () => { const m = el.querySelector('[data-msg]'); if (m) m.textContent = 'Could not load the 3D model. Please try again.'; });
      el.querySelector('.arv-stage').appendChild(mv);
    }).catch(() => { const m = el.querySelector('[data-msg]'); if (m) m.textContent = 'Could not open the 3D viewer. Please try again.'; });
  }
  return { mobile, open };
})();
