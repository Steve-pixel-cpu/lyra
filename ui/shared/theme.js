/* ============================================================
 * tool-hub 应用独立主题/强调色引擎 + 窗口外壳辅助
 * 每个应用按路径独立存储:
 *   hub.themeMode.<appId>, hub.accent.<appId>, hub.accentRgb.<appId>
 * 首次未单独配置时继承旧全局键，后续在各应用内修改互不影响
 * ============================================================ */
(function () {
  'use strict';

  function detectAppId() {
    const p = (window.location && window.location.pathname) || '';
    const m = /\/tools\/([^/]+)\//i.exec(p);
    if (m) return m[1].toLowerCase();
    if (/\/home\//i.test(p)) return 'home';
    return 'home';
  }

  const APP_ID = detectAppId();
  const LEGACY_KEY_THEME = 'hub.themeMode';
  const LEGACY_KEY_ACCENT = 'hub.accent';
  const LEGACY_KEY_RGB = 'hub.accentRgb';

  const KEY_THEME = `hub.themeMode.${APP_ID}`;
  const KEY_ACCENT = `hub.accent.${APP_ID}`;
  const KEY_RGB = `hub.accentRgb.${APP_ID}`;

  const THEME_LABEL = { dark: '深色', light: '浅色', auto: '跟随系统' };
  const ACCENT_LABEL = { '': '默认', coral: '珊瑚粉', blue: '蓝', violet: '紫', green: '绿', gold: '金' };
  const ACCENT_PRESETS = [
    { id: '', dot: '#845ec2', title: '默认' },
    { id: 'coral', dot: '#ff6f91', title: '珊瑚粉' },
    { id: 'blue', dot: '#6aa6ff', title: '蓝' },
    { id: 'violet', dot: '#8b80f9', title: '紫' },
    { id: 'green', dot: '#4ade80', title: '绿' },
    { id: 'gold', dot: '#e8b54a', title: '金' },
  ];

  const store = {
    get(k, fallback = null) {
      try { const v = localStorage.getItem(k); return v === null ? fallback : v; }
      catch { return fallback; }
    },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };

  /* 首次加载: 仅在本应用尚无独立配置时继承全局/历史默认配置 */
  function migrateLegacy() {
    if (store.get(KEY_THEME) === null) {
      const legacy = store.get(LEGACY_KEY_THEME) || store.get('theme') || store.get('hub.theme') || store.get('proc.theme') || store.get('gw-theme');
      if (legacy === 'light' || legacy === 'dark' || legacy === 'auto') {
        store.set(KEY_THEME, legacy);
      }
    }
    if (store.get(KEY_ACCENT) === null && store.get(KEY_RGB) === null) {
      const la = store.get(LEGACY_KEY_ACCENT) ?? store.get('accent');
      if (la !== null) store.set(KEY_ACCENT, la);
      const lr = store.get(LEGACY_KEY_RGB) ?? store.get('accent-rgb');
      if (lr) store.set(KEY_RGB, lr);
    }
  }
  migrateLegacy();

  function hexRgb(h) {
    const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
    if (!m) return null;
    const v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  function mix(rgb, target, p) {
    return rgb.map(c => Math.round(c + (target - c) * p));
  }
  function rgbHex(rgb) {
    return '#' + rgb.map(c => c.toString(16).padStart(2, '0')).join('');
  }

  let themeMode = store.get(KEY_THEME, 'light');
  if (!THEME_LABEL[themeMode]) themeMode = 'light';
  let accentPreset = store.get(KEY_ACCENT, '');
  let customRgb = store.get(KEY_RGB, null);

  const listeners = new Set();

  function effectiveTheme(mode = themeMode) {
    if (mode === 'light') return 'light';
    if (mode === 'dark') return 'dark';
    const pref = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    return pref ? 'dark' : 'light';
  }

  function applyAccentVars() {
    const root = document.documentElement;
    const keys = ['--accent', '--accent-deep', '--accent-soft', '--accent-border'];
    const rgb = hexRgb(customRgb);
    if (!rgb) {
      keys.forEach(k => root.style.removeProperty(k));
      if (accentPreset) root.dataset.accent = accentPreset;
      else delete root.dataset.accent;
      return;
    }
    delete root.dataset.accent;
    const light = root.dataset.theme === 'light';
    const accent = light ? mix(rgb, 0, .18) : mix(rgb, 255, .10);
    const deep = light ? mix(rgb, 0, .34) : mix(rgb, 0, .12);
    const soft = light
      ? 'rgb(' + mix(rgb, 255, .90).join(',') + ')'
      : 'rgba(' + rgb.join(',') + ', .13)';
    const border = light
      ? 'rgb(' + mix(rgb, 255, .62).join(',') + ')'
      : 'rgba(' + rgb.join(',') + ', .36)';
    root.style.setProperty('--accent', rgbHex(accent));
    root.style.setProperty('--accent-deep', rgbHex(deep));
    root.style.setProperty('--accent-soft', soft);
    root.style.setProperty('--accent-border', border);
  }

  function notify() {
    const state = {
      mode: themeMode,
      theme: effectiveTheme(themeMode),
      accent: accentPreset,
      rgb: customRgb,
    };
    listeners.forEach(fn => { try { fn(state); } catch {} });
  }

  function apply(silent = false) {
    const root = document.documentElement;
    const theme = effectiveTheme(themeMode); /* 先算后写: 不能读 dataset 旧值, 否则首帧空值会把主题锁死在浅色 */
    root.dataset.theme = theme;
    root.dataset.themeMode = themeMode;
    applyAccentVars();
    if (!silent) notify();
  }

  // 首帧同步应用, 避免闪白/闪黑
  apply(true);

  // 禁用 WebView 默认浏览器右键菜单 (返回/刷新/另存为/打印/更多工具);
  // 不调用 stopPropagation, MD 阅读器的 pronounce.js 自定义玻璃右键菜单仍正常工作
  document.addEventListener('contextmenu', e => {
    e.preventDefault();
  });

  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (themeMode === 'auto') apply();
    });
  }

  // 同应用多实例同步 (不影响其他应用的独立配色)
  window.addEventListener('storage', e => {
    if (e.key === KEY_THEME || e.key === KEY_ACCENT || e.key === KEY_RGB) {
      const m = store.get(KEY_THEME, 'light');
      themeMode = THEME_LABEL[m] ? m : 'light';
      accentPreset = store.get(KEY_ACCENT, '');
      customRgb = store.get(KEY_RGB, null);
      apply();
    }
  });

  /* ---------- 图标 SVG 片段 ---------- */
  function themeSvgInner(mode) {
    if (mode === 'light') {
      return '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>';
    }
    if (mode === 'auto') {
      return '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor" stroke="none"/>';
    }
    return '<path d="M20.2 13.4A8.2 8.2 0 1 1 10.6 3.8a6.4 6.4 0 0 0 9.6 9.6z"/>';
  }

  function themeSvg(mode, cls = 'tb-ic') {
    return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${themeSvgInner(mode)}</svg>`;
  }

  const MAX_SVG = '<svg class="tb-ic" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.1"><rect x="0.9" y="0.9" width="8.2" height="8.2" rx="1.2"/></svg>';
  const RESTORE_SVG = '<svg class="tb-ic" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.1"><rect x="0.9" y="2.4" width="6.7" height="6.7" rx="1"/><path d="M2.8 2.4V1.5a.8.8 0 0 1 .8-.8h5a.8.8 0 0 1 .8.8v5a.8.8 0 0 1-.8.8h-.9"/></svg>';

  /* ---------- Toast ---------- */
  let toastTimer = 0;
  function toast(msg, cls = '', ms = 2500) {
    let el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      (document.getElementById('app') || document.body).appendChild(el);
    }
    el.textContent = msg;
    el.className = 'show' + (cls ? ' ' + cls : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = cls || ''; }, ms);
  }

  /* ---------- 主题按钮绑定 ---------- */
  function setMode(m) {
    if (!THEME_LABEL[m]) return;
    themeMode = m;
    store.set(KEY_THEME, m);
    apply();
  }

  function cycleMode() {
    const next = themeMode === 'dark' ? 'light' : themeMode === 'light' ? 'auto' : 'dark';
    setMode(next);
    return next;
  }

  function bindThemeButton(btn, opts = {}) {
    if (!btn) return;
    const svgTarget = opts.svgEl || null;
    const showToast = opts.showToast !== false;
    const sync = () => {
      if (svgTarget) svgTarget.innerHTML = themeSvgInner(themeMode);
      else btn.innerHTML = themeSvg(themeMode);
      btn.setAttribute('data-tip', '主题: ' + THEME_LABEL[themeMode] + ' (点击切换)');
      btn.removeAttribute('title');
    };
    sync();
    listeners.add(sync);
    btn.addEventListener('click', () => {
      const m = cycleMode();
      if (showToast) toast('主题: ' + THEME_LABEL[m]);
    });
  }

  /* ---------- 强调色弹层绑定 ---------- */
  function setAccent(preset) {
    accentPreset = preset || '';
    customRgb = null;
    store.set(KEY_ACCENT, accentPreset);
    store.del(KEY_RGB);
    apply();
  }

  function setCustomRgb(hex) {
    const rgb = hexRgb(hex);
    if (!rgb) return false;
    customRgb = rgbHex(rgb);
    accentPreset = '';
    store.set(KEY_RGB, customRgb);
    store.set(KEY_ACCENT, '');
    apply();
    return true;
  }

  function bindAccentPicker(btn, opts = {}) {
    if (!btn) return;
    const showToast = opts.showToast !== false;
    let pop = document.getElementById('accent-pop');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'accent-pop';
      pop.className = 'hidden';
      pop.innerHTML =
        '<div class="accent-head">本应用配色</div>' +
        '<div class="accent-row">' +
        ACCENT_PRESETS.map(p =>
          `<button class="accent-dot" type="button" data-accent="${p.id}" style="--dot:${p.dot}" data-tip="${p.title}"></button>`
        ).join('') +
        '</div>' +
        '<div class="accent-custom">' +
        '<input type="color" id="accent-rgb" value="#8b80f9" data-tip="自定义颜色">' +
        '<input type="text" id="accent-hex" maxlength="7" spellcheck="false" placeholder="#RRGGBB">' +
        '</div>';
      document.body.appendChild(pop);
    }

    const rgbPick = pop.querySelector('#accent-rgb');
    const hexBox = pop.querySelector('#accent-hex');

    const syncDots = () => {
      const cur = customRgb ? '__custom__' : (accentPreset || '');
      pop.querySelectorAll('.accent-dot').forEach(d => {
        d.classList.toggle('sel', (d.dataset.accent || '') === cur);
      });
      if (customRgb && hexRgb(customRgb)) {
        rgbPick.value = customRgb;
        hexBox.value = customRgb;
      } else {
        hexBox.value = '';
      }
    };
    listeners.add(syncDots);

    const close = () => {
      pop.classList.add('hidden');
      btn.classList.remove('on');
    };
    const open = () => {
      syncDots();
      pop.classList.remove('hidden');
      const r = btn.getBoundingClientRect();
      const pw = pop.offsetWidth;
      const ph = pop.offsetHeight;
      const left = Math.max(8, Math.min(r.left + r.width / 2 - pw / 2, window.innerWidth - pw - 8));
      const top = r.bottom + ph + 10 > window.innerHeight
        ? Math.max(8, r.top - ph - 7)
        : (r.bottom + 7);
      pop.style.left = left + 'px';
      pop.style.top = top + 'px';
      btn.classList.add('on');
    };

    btn.addEventListener('click', e => {
      e.stopPropagation();
      pop.classList.contains('hidden') ? open() : close();
    });

    pop.addEventListener('click', e => {
      const d = e.target.closest('.accent-dot');
      if (!d) return;
      const v = d.dataset.accent || '';
      setAccent(v);
      if (showToast) toast('强调色: ' + (ACCENT_LABEL[v] || '默认'));
    });

    rgbPick.addEventListener('input', () => {
      hexBox.value = rgbPick.value;
      setCustomRgb(rgbPick.value);
    });
    hexBox.addEventListener('input', () => {
      if (hexRgb(hexBox.value)) {
        const val = hexBox.value.startsWith('#') ? hexBox.value : '#' + hexBox.value;
        rgbPick.value = val;
        setCustomRgb(val);
      }
    });
    hexBox.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !setCustomRgb(hexBox.value)) {
        toast('颜色格式错误，例: #6aa6ff', 'bad');
      }
    });

    document.addEventListener('click', e => {
      if (!pop.classList.contains('hidden') && !e.target.closest('#accent-pop') && !e.target.closest('#' + btn.id)) {
        close();
      }
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !pop.classList.contains('hidden')) close();
    });
    window.addEventListener('blur', close);
  }

  /* ---------- 窗口控制 (最小化 / 最大化方角同步 / 关闭) ---------- */
  function bindWindowControls(opts = {}) {
    const minEl = document.getElementById(opts.minId || 'tb-min');
    const maxEl = document.getElementById(opts.maxId || 'tb-max');
    const closeEl = document.getElementById(opts.closeId || 'tb-close');
    const headerEl = opts.headerEl || document.querySelector('header.titlebar');

    const getWin = () => {
      try { return window.__TAURI__ && window.__TAURI__.window && window.__TAURI__.window.getCurrentWindow(); }
      catch { return null; }
    };

    const syncMax = async () => {
      const w = getWin();
      if (!w || !maxEl) return;
      try {
        const m = await w.isMaximized();
        document.documentElement.dataset.max = m ? '1' : '0';
        maxEl.innerHTML = m ? RESTORE_SVG : MAX_SVG;
        maxEl.setAttribute('data-tip', m ? '还原' : '最大化');
      } catch {}
    };

    const toggleMax = async () => {
      const w = getWin();
      if (!w) return;
      try {
        const m = await w.isMaximized();
        if (m) await w.unmaximize();
        else await w.maximize();
        setTimeout(syncMax, 40);
      } catch {}
    };

    if (minEl) {
      minEl.addEventListener('click', async () => {
        const w = getWin();
        try { if (w) await w.minimize(); } catch {}
      });
    }
    if (maxEl) {
      maxEl.addEventListener('click', toggleMax);
      window.addEventListener('resize', () => { syncMax(); });
      syncMax();
      if (headerEl) {
        headerEl.addEventListener('dblclick', e => {
          if (e.target.closest('.tb-controls, button, input')) return;
          toggleMax();
        });
      }
    }
    if (closeEl) {
      closeEl.addEventListener('click', async () => {
        const w = getWin();
        try { if (w) await w.close(); else window.close(); }
        catch { window.close(); }
      });
    }
  }

  window.HubTheme = {
    THEME_LABEL,
    ACCENT_LABEL,
    getMode: () => themeMode,
    effectiveTheme,
    setMode,
    cycleMode,
    setAccent,
    setCustomRgb,
    themeSvg,
    themeSvgInner,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    bindThemeButton,
    bindAccentPicker,
    bindWindowControls,
    toast,
  };
})();
