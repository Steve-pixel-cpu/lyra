/* ============================================================
 * tool-hub 共享悬浮提示 (玻璃气泡, 接管原生 title 与 data-tip)
 * fixed 定位防裁剪; 悬停 320ms 出现; 顶部放不下自动翻下方
 * ============================================================ */
(function () {
  'use strict';
  if (window.__HUB_TIP_READY__) return;
  window.__HUB_TIP_READY__ = true;

  const tip = document.createElement('div');
  tip.id = 'tip';
  document.body.appendChild(tip);

  let timer = null;
  let anchor = null;
  let saved = null;

  function show(el) {
    if (!el || !el.isConnected) return;
    const side = el.closest && el.closest('#sidebar');
    if (side && !side.classList.contains('collapsed')
      && (el.classList.contains('side-item') || el.classList.contains('side-acct-btn'))) {
      return;
    }
    const nativeTitle = el.getAttribute('title');
    const text = nativeTitle || el.getAttribute('data-tip') || '';
    if (!text) return;
    saved = { el, title: nativeTitle || null };
    if (nativeTitle) el.removeAttribute('title');
    tip.textContent = text;
    tip.classList.add('show');
    const r = el.getBoundingClientRect();
    const x = Math.max(8, Math.min(r.left + r.width / 2 - tip.offsetWidth / 2, window.innerWidth - tip.offsetWidth - 8));
    let y = r.top - tip.offsetHeight - 7;
    if (y < 8) y = r.bottom + 7;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
  }

  function hide() {
    if (timer) { clearTimeout(timer); timer = null; }
    tip.classList.remove('show');
    if (saved) {
      if (saved.title && saved.el.isConnected) saved.el.setAttribute('title', saved.title);
      saved = null;
    }
  }

  document.addEventListener('mouseover', ev => {
    const el = ev.target && ev.target.closest ? ev.target.closest('[title], [data-tip]') : null;
    if (el === anchor) return;
    if (!el && anchor && anchor.contains(ev.target)) return;
    anchor = el;
    hide();
    if (!el) return;
    timer = setTimeout(() => { timer = null; show(el); }, 320);
  });

  document.addEventListener('mousedown', () => { anchor = null; hide(); }, true);
  window.addEventListener('blur', hide);
  document.addEventListener('scroll', hide, true);
})();
