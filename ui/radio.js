'use strict';

/* 音乐 — 纯 Rust + Tauri v2 独立轻量桌面播放器
 * 零 Python / 零本地端口: 搜索、直链、曲库、流式下载全部走 Tauri 原生 IPC;
 * B 站与本地音频流走 mstream 自定义协议 (支持 Range 秒拖进度条)。 */

const TAURI_CORE = window.__TAURI__ && window.__TAURI__.core;
const MKEY = 'music-player-pref';
const HubTheme = window.HubTheme;
const I18n = window.I18n;
const t = (k, v) => (I18n ? I18n.t(k, v) : k);
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function toast(msg, cls) { HubTheme.toast(msg, cls || '', 2400); }

/* ---------- 持久化 ---------- */
let pref = {};
try { pref = JSON.parse(localStorage.getItem(MKEY)) || {}; } catch {}

function savePref() {
  try {
    localStorage.setItem(MKEY, JSON.stringify({
      mode: state.mode,
      src: state.src,
      vol: Math.round(audio.volume * 100),
      queue: state.queue,
      qname: state.qname,
      index: state.index,
      view: state.view,
      dlDir: state.dlDir,
      history: state.history,
    }));
  } catch {}
}

/* ---------- 图标 ---------- */
const ICONS = {
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>',
  heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  queueAdd: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="15" y2="6"/><line x1="3" y1="12" x2="15" y2="12"/><line x1="3" y1="18" x2="11" y2="18"/><path d="M18 14v6M15 17h6"/></svg>',
  playlist: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
  del: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="8 5 19 12 8 19 8 5"/></svg>',
  comment: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>',
  thumb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"/></svg>',
};

/* ---------- 状态 ---------- */
const audio = new Audio();
// WebAudio MediaElementSource 要求 CORS-clean 响应: 显式声明 crossOrigin (mstream 协议响应带 ACAO:*)
audio.crossOrigin = 'anonymous';
const state = {
  queue: Array.isArray(pref.queue) ? pref.queue : [],
  qname: pref.qname || '当前队列',
  index: Number.isInteger(pref.index) ? pref.index : -1,
  mode: ['order', 'one', 'shuffle', 'stop'].includes(pref.mode) ? pref.mode : 'order',
  src: pref.src === 'bili' ? 'bili' : 'netease',
  view: typeof pref.view === 'string' && pref.view ? pref.view : 'search', // 'search' | 'fav' | 'downloads' | 'pl:<id>'
  library: { favorites: [], playlists: [] },
  lastSearch: null,     // { kw, src, list }
  hotSearch: null,      // HotSearchItemDto[] | null
  hotLoading: false,
  history: Array.isArray(pref.history) ? pref.history.slice(0, 10) : [],
  downloads: [],        // 本地已下载文件列表 MusicDownloadDto[]
  dlDir: pref.dlDir || '',
  defaultDlDir: '',
  dlTasks: new Map(),   // key -> { name, status: 'downloading'|'done'|'error', bytes: 0, error? }
  selectMode: false,
  selectedKeys: new Set(),
  batch: null,          // { total, done, failed, currentName, currentKey, cancelled }
  filterText: '',
  seeking: false,
  lastVol: 0.7,
  blobUrl: null,
  failedStreak: 0,
};

audio.volume = Math.min(1, Math.max(0, (pref.vol ?? 70) / 100));
if (audio.volume > 0) state.lastVol = audio.volume;
document.body.classList.add('is-paused');

const srcKey = s => (s.source || 'netease') + ':' + String(s.id);
const curSong = () => (state.index >= 0 && state.index < state.queue.length ? state.queue[state.index] : null);

function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(sec / 60), s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtSize(bytes) {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function makeDownloadFilename(song) {
  const artist = (song.artist || '').trim();
  const name = (song.name || 'music').trim();
  return artist && artist !== '未知歌手' ? `${artist} - ${name}` : name;
}

function isDownloaded(song) {
  if (song.source === 'local') return true;
  const base = makeDownloadFilename(song).toLowerCase().replace(/[<>:"/\\|?*]/g, '_');
  return state.downloads.some(f => {
    const stem = f.name.replace(/\.[^.]+$/, '').toLowerCase();
    return stem === base || stem === (song.name || '').trim().toLowerCase().replace(/[<>:"/\\|?*]/g, '_');
  });
}

function isFaved(song) {
  if (!song || song.source === 'local') return false;
  return state.library.favorites.some(x => srcKey(x) === srcKey(song));
}

/* ---------- 曲库持久化 (走 Tauri 原生文件存储, 无 HTTP/CORS 依赖) ---------- */
const LIB_FALLBACK_KEY = 'hub-radio-lib';

function normalizeLibrary(raw) {
  const favorites = Array.isArray(raw && raw.favorites) ? raw.favorites : [];
  const playlists = Array.isArray(raw && raw.playlists)
    ? raw.playlists.map(p => ({
        id: String(p.id || `pl_${Date.now()}`),
        name: String(p.name || '未命名歌单'),
        songs: Array.isArray(p.songs) ? p.songs : [],
      }))
    : [];
  return { favorites, playlists };
}

function cleanSongForLib(song) {
  return {
    id: song.id,
    name: song.name || '未知歌曲',
    artist: song.artist || '未知歌手',
    duration: song.duration || 0,
    source: song.source || 'netease',
    fee: song.fee || 0,
    pic: song.pic || '',
  };
}

async function persistLibrary() {
  if (TAURI_CORE) {
    await TAURI_CORE.invoke('save_music_library', { data: state.library });
  } else {
    try { localStorage.setItem(LIB_FALLBACK_KEY, JSON.stringify(state.library)); } catch {}
  }
}

async function refreshLibrary() {
  try {
    if (TAURI_CORE) {
      const data = await TAURI_CORE.invoke('load_music_library');
      state.library = normalizeLibrary(data);
    } else {
      const cached = JSON.parse(localStorage.getItem(LIB_FALLBACK_KEY) || 'null');
      state.library = normalizeLibrary(cached);
    }
  } catch {}
  renderSidebar();
  syncDockSongOps();
}

async function refreshDownloads() {
  if (!TAURI_CORE) return;
  try {
    if (!state.defaultDlDir) {
      state.defaultDlDir = await TAURI_CORE.invoke('get_music_download_dir');
    }
    const list = await TAURI_CORE.invoke('list_music_downloads', {
      dir: state.dlDir || null,
    });
    state.downloads = Array.isArray(list) ? list : [];
  } catch {}
  $('n-dl').textContent = state.downloads.length;
  if (state.view === 'downloads') renderCurrentView();
  else if (state.view === 'search' || state.view === 'fav' || state.view.startsWith('pl:')) renderCurrentView();
}

async function toggleFavorite(song) {
  if (!song || song.source === 'local') {
    toast('本地文件无需收藏');
    return;
  }
  const key = srcKey(song);
  const idx = state.library.favorites.findIndex(x => srcKey(x) === key);
  if (idx >= 0) {
    state.library.favorites.splice(idx, 1);
    await persistLibrary();
  } else {
    state.library.favorites.unshift(cleanSongForLib(song));
    await persistLibrary();
  }
  renderSidebar();
  syncDockSongOps();
  renderCurrentView();
}

async function createPlaylist(name, initialSongs = []) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return null;
  const seen = new Set();
  const songs = [];
  for (const s of initialSongs) {
    if (!s || s.source === 'local') continue;
    const k = srcKey(s);
    if (seen.has(k)) continue;
    seen.add(k);
    songs.push(cleanSongForLib(s));
  }
  const pl = {
    id: `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    songs,
  };
  state.library.playlists.unshift(pl);
  await persistLibrary();
  renderSidebar();
  return pl;
}

async function deletePlaylist(plId) {
  const idx = state.library.playlists.findIndex(p => p.id === plId);
  if (idx < 0) return null;
  const [removed] = state.library.playlists.splice(idx, 1);
  await persistLibrary();
  renderSidebar();
  return removed;
}

async function addSongToPlaylist(plId, song) {
  if (!song || song.source === 'local') {
    toast('本地文件暂不支持加入歌单');
    return;
  }
  const pl = state.library.playlists.find(p => p.id === plId);
  if (!pl) return;
  if (pl.songs.some(x => srcKey(x) === srcKey(song))) {
    toast(`已在「${pl.name}」中`);
    return;
  }
  pl.songs.push(cleanSongForLib(song));
  await persistLibrary();
  renderSidebar();
  if (state.view === `pl:${plId}`) renderCurrentView();
  toast(`已添加到「${pl.name}」`, 'ok');
}

async function removeSongFromPlaylist(plId, song) {
  const pl = state.library.playlists.find(p => p.id === plId);
  if (!pl) return;
  const key = srcKey(song);
  pl.songs = pl.songs.filter(x => srcKey(x) !== key);
  await persistLibrary();
  renderSidebar();
  if (state.view === `pl:${plId}`) renderCurrentView();
}

/* ---------- 播放直链与下载核心 (纯 Rust IPC) ---------- */
async function resolveUrl(song) {
  if (!TAURI_CORE) throw new Error('仅支持桌面端运行');
  if (song.source === 'local') {
    const dirParam = state.dlDir ? `&dir=${encodeURIComponent(state.dlDir)}` : '';
    return `http://mstream.localhost/local?path=${encodeURIComponent(song.path)}${dirParam}`;
  }
  if (song.source === 'bili') {
    const d = await TAURI_CORE.invoke('bili_url', { bvid: String(song.id) });
    return d && d.url ? d.url : null;
  }
  // 网易云统一走 mstream 代理 (带 CORS), 供 WebAudio 音效链取流
  const qTag = encodeURIComponent(effectiveSongQuality(song));
  return `http://mstream.localhost/netease/${encodeURIComponent(String(song.id))}?level=${qTag}`;
}

function fmtSpeed(bps) {
  if (!bps || bps <= 0) return '';
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
}

function updateDlIndicator() {
  let activeTask = null;
  let active = 0;
  for (const [k, t] of state.dlTasks.entries()) {
    if (t.status === 'downloading') {
      active++;
      if (!activeTask) activeTask = { key: k, ...t };
    }
  }
  const bar = $('side-dl-bar');
  bar.classList.toggle('hidden', active === 0);
  if (active > 0) {
    $('side-dl-txt').textContent = state.batch
      ? `下载中 ${state.batch.done}/${state.batch.total}`
      : (activeTask && activeTask.pct > 0 ? `下载中 ${Math.round(activeTask.pct)}%` : `正在下载 ${active} 首…`);
  }
  renderDlProgressBanner(activeTask);
  renderActiveDownloadsBox();
}

function renderDlProgressBanner(activeTask) {
  const banner = $('dl-progress-banner');
  const b = state.batch;
  if (!b && !activeTask) {
    banner.classList.add('hidden');
    return;
  }
  banner.classList.remove('hidden');
  const fill = $('dl-prog-fill');
  const cancelBtn = $('dl-prog-cancel');

  if (b) {
    const curTask = b.currentKey ? state.dlTasks.get(b.currentKey) : activeTask;
    const curFrac = curTask && curTask.total > 0 ? (curTask.bytes / curTask.total) : 0;
    const overallPct = Math.min(100, Math.round(((b.done + curFrac) / Math.max(1, b.total)) * 100));
    const speedTxt = curTask && curTask.speed > 0 ? ` · ${fmtSpeed(curTask.speed)}` : '';
    const bytesTxt = curTask && curTask.bytes > 0
      ? (curTask.total > 0 ? `${fmtSize(curTask.bytes)}/${fmtSize(curTask.total)}` : fmtSize(curTask.bytes))
      : '';
    $('dl-prog-title').textContent = `批量下载 (${b.done}/${b.total})${b.currentName ? ' · ' + b.currentName : ''}`;
    $('dl-prog-meta').textContent = `${bytesTxt}${speedTxt} · ${overallPct}%`;
    fill.classList.remove('indet');
    fill.style.width = `${Math.max(3, overallPct)}%`;
    cancelBtn.textContent = '取消下载';
    cancelBtn.classList.remove('hidden');
  } else if (activeTask) {
    const hasTotal = activeTask.total > 0;
    const pct = hasTotal ? Math.round(activeTask.pct || 0) : 0;
    const speedTxt = activeTask.speed > 0 ? ` · ${fmtSpeed(activeTask.speed)}` : '';
    const bytesTxt = activeTask.bytes > 0
      ? (hasTotal ? `${fmtSize(activeTask.bytes)}/${fmtSize(activeTask.total)}` : fmtSize(activeTask.bytes))
      : '连接中…';
    $('dl-prog-title').textContent = `正在下载 · ${activeTask.name}`;
    $('dl-prog-meta').textContent = hasTotal ? `${bytesTxt}${speedTxt} · ${pct}%` : `${bytesTxt}${speedTxt}`;
    if (hasTotal) {
      fill.classList.remove('indet');
      fill.style.width = `${Math.max(3, pct)}%`;
    } else {
      fill.classList.add('indet');
    }
    cancelBtn.textContent = '取消';
    cancelBtn.classList.remove('hidden');
  }
}

function renderActiveDownloadsBox() {
  const box = $('dl-active-box');
  if (state.view !== 'downloads' || state.dlTasks.size === 0) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = Array.from(state.dlTasks.values()).map(t => {
    const cls = t.status === 'error' ? ' err' : '';
    const txt = t.status === 'downloading'
      ? (t.total > 0 ? `${Math.round(t.pct || 0)}% · ${fmtSpeed(t.speed)}` : (t.bytes > 0 ? fmtSize(t.bytes) : '下载中…'))
      : t.status === 'done' ? '已完成' : (t.error || '失败');
    return `<div class="dl-task-row">` +
      (t.status === 'downloading' ? '<span class="dl-spinner"></span>' : '') +
      `<span class="dl-task-name">${esc(t.name)}</span>` +
      `<span class="dl-task-st${cls}">${esc(txt)}</span>` +
      `</div>`;
  }).join('');
}

// 监听 Rust 端推送的实时下载字节/百分比/速度进度
if (window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.listen) {
  window.__TAURI__.event.listen('music-dl-progress', ev => {
    const p = ev && ev.payload;
    if (!p || !p.id) return;
    const t = state.dlTasks.get(p.id);
    if (!t || t.status !== 'downloading') return;
    t.bytes = Number(p.bytes || 0);
    t.total = Number(p.total || 0);
    t.pct = Number(p.pct || 0);
    t.speed = Number(p.speed || 0);
    updateDlIndicator();
    const rowEl = document.querySelector(`#rows .row[data-key="${CSS.escape(p.id)}"] .r-dl-bytes`);
    if (rowEl) rowEl.textContent = t.total > 0 ? `${Math.round(t.pct)}%` : fmtSize(t.bytes);
  }).catch(() => {});
}

async function downloadSong(song, silentToast = false, level = null) {
  if (!song || song.source === 'local') return false;
  if (!TAURI_CORE) {
    toast('仅在桌面端支持下载到本地', 'bad');
    return false;
  }
  const key = srcKey(song);
  if (state.dlTasks.get(key)?.status === 'downloading') {
    if (!silentToast) toast(`正在下载「${song.name}」…`);
    return false;
  }
  state.dlTasks.set(key, { name: `${song.name} - ${song.artist || ''}`, status: 'downloading', bytes: 0, total: 0, pct: 0, speed: 0 });
  updateDlIndicator();
  renderCurrentView();

  try {
    const res = await TAURI_CORE.invoke('download_music', {
      id: String(song.id),
      filename: makeDownloadFilename(song),
      source: song.source || 'netease',
      dir: state.dlDir || null,
      taskId: key,
      level: level || null,
    });
    state.dlTasks.set(key, { name: res.name, status: 'done', bytes: res.size || 0, total: res.size || 0, pct: 100, speed: 0 });
    setTimeout(() => {
      if (state.dlTasks.get(key)?.status === 'done') {
        state.dlTasks.delete(key);
        updateDlIndicator();
      }
    }, 3500);
    await refreshDownloads();
    updateDlIndicator();
    if (!silentToast) toast(`已下载: ${res.name}`, 'ok');
    return true;
  } catch (err) {
    const msg = String(err.message || err);
    state.dlTasks.set(key, { name: song.name, status: 'error', bytes: 0, total: 0, pct: 0, speed: 0, error: msg });
    updateDlIndicator();
    renderCurrentView();
    if (!silentToast) toast(`下载失败「${song.name}」: ${msg}`, 'bad');
    setTimeout(() => {
      if (state.dlTasks.get(key)?.status === 'error') {
        state.dlTasks.delete(key);
        updateDlIndicator();
      }
    }, 6000);
    return false;
  }
}

function exitSelectMode() {
  state.selectMode = false;
  state.selectedKeys.clear();
  $('batch-bar').classList.add('hidden');
  renderCurrentView();
}

function enterSelectMode() {
  const downloadable = getCurrentDisplaySongs().filter(s => s.source !== 'local');
  if (!downloadable.length) {
    toast('当前列表没有可下载的歌曲');
    return;
  }
  state.selectMode = true;
  state.selectedKeys.clear();
  // 默认勾选尚未下载的歌曲，方便直接点下载或再增减
  downloadable.forEach(s => {
    if (!isDownloaded(s)) state.selectedKeys.add(srcKey(s));
  });
  if (state.selectedKeys.size === 0) {
    downloadable.forEach(s => state.selectedKeys.add(srcKey(s)));
  }
  renderCurrentView();
}

function syncBatchBar() {
  const bar = $('batch-bar');
  if (!state.selectMode) {
    bar.classList.add('hidden');
    return;
  }
  const downloadable = getCurrentDisplaySongs().filter(s => s.source !== 'local');
  const selectedCount = downloadable.filter(s => state.selectedKeys.has(srcKey(s))).length;
  bar.classList.remove('hidden');
  $('batch-all-chk').checked = downloadable.length > 0 && selectedCount === downloadable.length;
  $('batch-all-chk').indeterminate = selectedCount > 0 && selectedCount < downloadable.length;
  $('batch-stat').textContent = `已选 ${selectedCount} / ${downloadable.length} 首`;
  const goBtn = $('batch-dl-go');
  goBtn.disabled = selectedCount === 0;
  goBtn.textContent = selectedCount > 0 ? `下载选中 (${selectedCount})` : '下载选中';
}

async function runBatchDownload(list) {
  if (!list.length) return;
  if (state.batch) {
    toast('已有批量下载任务正在进行中');
    return;
  }
  state.batch = {
    total: list.length,
    done: 0,
    failed: 0,
    currentName: '',
    currentKey: '',
    cancelled: false,
  };
  updateDlIndicator();

  let ok = 0;
  for (const s of list) {
    if (state.batch.cancelled) break;
    state.batch.currentName = s.name;
    state.batch.currentKey = srcKey(s);
    updateDlIndicator();
    const success = await downloadSong(s, true);
    if (success) ok++;
    else state.batch.failed++;
    state.batch.done++;
    updateDlIndicator();
  }

  const wasCancelled = state.batch.cancelled;
  const total = state.batch.total;
  state.batch = null;
  updateDlIndicator();
  toast(
    wasCancelled ? `已取消剩余任务 (已完成 ${ok} 首)` : `批量下载完成: 成功 ${ok} / ${total} 首`,
    ok > 0 ? 'ok' : 'bad'
  );
}

/* ---------- 侧栏与视图切换 ---------- */
function renderSidebar() {
  $('n-fav').textContent = state.library.favorites.length;
  $('n-dl').textContent = state.downloads.length;
  $('n-queue').textContent = state.queue.length;
  $('qd-count').textContent = t('qd.count', { n: state.queue.length });

  document.querySelectorAll('#side-nav .side-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === state.view);
  });

  const plBox = $('side-playlists');
  const pls = state.library.playlists || [];
  const plCollapsedBtn = $('btn-side-pl-expand');
  if (plCollapsedBtn) {
    plCollapsedBtn.classList.toggle('active', state.view.startsWith('pl:'));
    plCollapsedBtn.setAttribute('data-tip', t('side.pl_expand', { n: pls.length }));
  }
  if (!pls.length) {
    plBox.innerHTML = `<div class="side-empty-pl">${esc(t('side.empty_pl'))}</div>`;
    return;
  }
  plBox.innerHTML = pls.map(pl => {
    const active = state.view === `pl:${pl.id}`;
    return `<button class="side-item${active ? ' active' : ''}" data-view="pl:${esc(pl.id)}" type="button" data-tip="${esc(pl.name)} (${pl.songs.length} 首)">` +
      ICONS.playlist +
      `<span class="side-lab">${esc(pl.name)}</span>` +
      `<span class="side-badge">${pl.songs.length}</span>` +
      `</button>`;
  }).join('');
}

function switchView(view) {
  state.view = view;
  state.filterText = '';
  state.selectMode = false;
  state.selectedKeys.clear();
  $('list-filter').value = '';
  savePref();
  renderSidebar();
  if (view === 'downloads') refreshDownloads();
  renderCurrentView();
}

$('side-nav').addEventListener('click', e => {
  const btn = e.target.closest('.side-item');
  if (btn) switchView(btn.dataset.view);
});
$('side-playlists').addEventListener('click', e => {
  const btn = e.target.closest('.side-item');
  if (btn) switchView(btn.dataset.view);
});

/* ---------- 视图数据与渲染 ---------- */
function localDownloadToSong(f) {
  const stem = f.name.replace(/\.[^.]+$/, '');
  const parts = stem.split(' - ');
  const artist = parts.length >= 2 ? parts[0].trim() : '本地音乐';
  const name = parts.length >= 2 ? parts.slice(1).join(' - ').trim() : stem;
  return {
    id: f.path,
    name,
    artist,
    source: 'local',
    path: f.path,
    size: f.size,
    filename: f.name,
  };
}

function getCurrentRawSongs() {
  if (state.view === 'search') return (state.lastSearch && state.lastSearch.list) || [];
  if (state.view === 'fav') return state.library.favorites || [];
  if (state.view === 'downloads') return state.downloads.map(localDownloadToSong);
  if (state.view.startsWith('pl:')) {
    const id = state.view.slice(3);
    const pl = state.library.playlists.find(p => p.id === id);
    return pl ? pl.songs : [];
  }
  return [];
}

function getCurrentDisplaySongs() {
  const raw = getCurrentRawSongs();
  const q = state.filterText.trim().toLowerCase();
  if (!q) return raw;
  return raw.filter(s =>
    (s.name || '').toLowerCase().includes(q) ||
    (s.artist || '').toLowerCase().includes(q)
  );
}

function renderSearchHistory() {
  const box = $('search-history');
  if (state.view !== 'search' || !state.history.length) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  box.innerHTML = `<span class="sh-label">${esc(t('search.history'))}</span>` +
    state.history.map(h => `<button class="sh-chip" data-kw="${esc(h)}" type="button">${esc(h)}</button>`).join('') +
    `<button class="sh-clear" id="sh-clear" type="button">${esc(t('search.history_clear'))}</button>`;
}

function fmtHotScore(n) {
  if (!n || n <= 0) return '';
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return String(n);
}

function renderHotSearch() {
  const wrap = $('hot-search-wrap');
  const listEl = $('hot-search-list');
  if (!wrap || !listEl) return;
  const show = state.view === 'search' && !state.lastSearch && state.src === 'netease';
  wrap.classList.toggle('hidden', !show);
  if (!show) return;

  if (state.hotLoading && !state.hotSearch) {
    listEl.innerHTML = Array.from({ length: 10 }, () => '<div class="hot-skel"></div>').join('');
    return;
  }
  if (!state.hotSearch) {
    loadHotSearch(false);
    return;
  }
  if (!state.hotSearch.length) {
    listEl.innerHTML = `<div class="hot-err">${esc(t('search.hot_empty'))}</div>`;
    return;
  }
  listEl.innerHTML = state.hotSearch.map((it, idx) => {
    const rank = idx + 1;
    let badge = '';
    if (it.icon_type === 1) badge = '<span class="hot-badge hot">HOT</span>';
    else if (it.icon_type === 2) badge = '<span class="hot-badge new">NEW</span>';
    else if (it.icon_type === 5) badge = '<span class="hot-badge up">UP</span>';
    const score = fmtHotScore(it.score);
    return `<button class="hot-item" type="button" data-hot-kw="${esc(it.word)}">` +
      `<span class="hot-rank${rank <= 3 ? ' top' : ''}">${rank}</span>` +
      `<span class="hot-meta">` +
        `<span class="hot-word-row"><span class="hot-word">${esc(it.word)}</span>${badge}</span>` +
        (it.content ? `<span class="hot-desc">${esc(it.content)}</span>` : '') +
      `</span>` +
      (score ? `<span class="hot-score">${score}</span>` : '') +
      `</button>`;
  }).join('');
}

async function loadHotSearch(force = false) {
  if (!TAURI_CORE) return;
  if (state.hotLoading) return;
  if (state.hotSearch && !force) { renderHotSearch(); return; }
  state.hotLoading = true;
  renderHotSearch();
  try {
    const list = await TAURI_CORE.invoke('netease_hot_search');
    state.hotSearch = Array.isArray(list) ? list : [];
  } catch (e) {
    state.hotSearch = [];
    if (force) toast(`刷新热搜失败: ${e.message || e}`, 'bad');
  } finally {
    state.hotLoading = false;
    renderHotSearch();
  }
}

$('hot-search-list').addEventListener('click', e => {
  const item = e.target.closest('.hot-item');
  if (!item) return;
  const kw = item.dataset.hotKw;
  if (!kw) return;
  state.src = 'netease';
  $('src').querySelectorAll('.seg').forEach(x => x.classList.toggle('active', x.dataset.src === 'netease'));
  $('q').value = kw;
  syncSearchClear();
  doSearch();
});

$('btn-hot-refresh').addEventListener('click', () => loadHotSearch(true));

$('search-history').addEventListener('click', e => {
  const chip = e.target.closest('.sh-chip');
  if (chip) {
    $('q').value = chip.dataset.kw;
    syncSearchClear();
    doSearch();
    return;
  }
  if (e.target.closest('#sh-clear')) {
    state.history = [];
    savePref();
    renderSearchHistory();
  }
});

function songRowHtml(s, i, opts = {}) {
  const cur = curSong();
  const key = srcKey(s);
  const playing = cur && srcKey(cur) === key;
  const faved = isFaved(s);
  const dlTask = state.dlTasks.get(key);
  const dlBusy = dlTask?.status === 'downloading';
  const dlDone = isDownloaded(s);
  const isLocal = s.source === 'local';
  const checked = state.selectMode && !isLocal && state.selectedKeys.has(key);

  const tags =
    (s.fee === 1 ? '<span class="r-tag vip">VIP</span>' : '') +
    (s.source === 'bili' ? '<span class="r-tag bili">B站</span>' : '') +
    (!isLocal && dlDone ? '<span class="r-tag local">已下载</span>' : '');

  const ops = [];
  if (!isLocal) {
    if (dlBusy) {
      ops.push(`<span class="r-dl-bytes">${dlTask.bytes > 0 ? fmtSize(dlTask.bytes) : '…'}</span>`);
    }
    if (s.source !== 'bili') {
      ops.push(
        `<button class="op-btn cm" type="button" data-act="comments" data-i="${i}" data-tip="${esc(t('row.comments'))}">${ICONS.comment}</button>`
      );
    }
    ops.push(
      `<button class="op-btn fav${faved ? ' on' : ''}" type="button" data-act="fav" data-i="${i}" data-tip="${esc(faved ? t('row.unfav') : t('row.fav'))}">${ICONS.heart}</button>`
    );
    ops.push(
      `<button class="op-btn" type="button" data-act="pl-add" data-i="${i}" data-tip="${esc(t('row.pl_add'))}">${ICONS.plus}</button>`
    );
    ops.push(
      `<button class="op-btn" type="button" data-act="q-add" data-i="${i}" data-tip="${esc(t('row.q_add'))}">${ICONS.queueAdd}</button>`
    );
    ops.push(
      `<button class="op-btn dl${dlBusy ? ' busy' : dlDone ? ' done' : ''}" type="button" data-act="download" data-i="${i}" data-tip="${esc(dlBusy ? t('row.dl_busy') : dlDone ? t('row.dl_again') : t('row.dl'))}">` +
      (dlBusy ? '<span class="dl-spinner"></span>' : dlDone ? ICONS.check : ICONS.download) +
      `</button>`
    );
  } else {
    ops.push(
      `<button class="op-btn" type="button" data-act="reveal" data-i="${i}" data-tip="${esc(t('row.reveal'))}">${ICONS.folder}</button>`
    );
    ops.push(
      `<button class="op-btn" type="button" data-act="q-add" data-i="${i}" data-tip="${esc(t('row.q_add'))}">${ICONS.queueAdd}</button>`
    );
  }
  if (opts.delAct) {
    ops.push(
      `<button class="op-btn del" type="button" data-act="${opts.delAct}" data-i="${i}" data-tip="${esc(opts.delTip || t('row.remove'))}">${ICONS.del}</button>`
    );
  }

  const rightVal = isLocal ? fmtSize(s.size) : (s.duration ? fmtTime(s.duration) : '—');
  const hasActive = faved || dlBusy || dlDone;
  const idxCell = state.selectMode && !isLocal
    ? `<span class="r-idx"><input class="row-chk" type="checkbox" data-chk="${i}"${checked ? ' checked' : ''}></span>`
    : `<span class="r-idx">` +
        `<span class="r-idx-num">${i + 1}</span>` +
        `<span class="r-idx-play">${ICONS.play}</span>` +
        `<span class="r-eq"><i></i><i></i><i></i></span>` +
      `</span>`;

  return `<div class="row${playing ? ' playing' : ''}${checked ? ' selected' : ''}${hasActive ? ' has-active-op' : ''}" data-i="${i}" data-key="${esc(key)}">` +
    idxCell +
    `<span class="r-main">` +
      `<span class="r-top"><span class="r-name">${esc(s.name)}</span>${tags}</span>` +
      `<span class="r-sub">${esc(s.artist || '未知歌手')}</span>` +
    `</span>` +
    `<span class="r-ops">${ops.join('')}</span>` +
    `<span class="r-dur">${rightVal}</span>` +
    `</div>`;
}

function renderCurrentView() {
  const view = state.view;
  const songs = getCurrentDisplaySongs();
  const rawLen = getCurrentRawSongs().length;
  const rowsEl = $('rows');
  const emptyEl = $('empty-state');
  const headEl = $('track-header');

  // 重置所有头部操作按钮
  $('inline-search-bar').classList.toggle('hidden', view !== 'search');
  $('vh-filter-wrap').classList.add('hidden');
  $('act-search-back').classList.add('hidden');
  $('act-play-all').classList.add('hidden');
  $('act-more').classList.add('hidden');
  $('th-dur').textContent = view === 'downloads' ? t('th.size') : t('th.dur');

  let rowOpts = {};

  if (view === 'search') {
    $('vh-ic').innerHTML = ICONS.search;
    if (state.lastSearch) {
      const srcLabel = state.lastSearch.src === 'bili' ? t('search.src.bili') : t('search.src.netease');
      $('vh-title').textContent = t('search.title_result', { kw: state.lastSearch.kw });
      $('vh-sub').textContent = t('search.sub_result', { n: rawLen, src: srcLabel });
      $('act-search-back').classList.remove('hidden');
    } else {
      $('vh-title').textContent = t('search.title_discover');
      $('vh-sub').textContent = state.src === 'bili' ? t('search.sub_bili') : t('search.sub_netease');
    }
    if (songs.length) {
      $('act-play-all').classList.remove('hidden');
      $('act-more').classList.remove('hidden');
    }
    $('empty-ic').innerHTML = ICONS.search;
    $('empty-title').textContent = state.lastSearch ? t('search.empty_res_t') : t('search.empty_init_t');
    $('empty-sub').textContent = state.lastSearch ? t('search.empty_res_s') : t('search.empty_init_s');
  } else if (view === 'fav') {
    $('vh-ic').innerHTML = ICONS.heart;
    $('vh-title').textContent = t('fav.title');
    $('vh-sub').textContent = t('fav.sub', { n: rawLen });
    if (rawLen) {
      $('vh-filter-wrap').classList.remove('hidden');
      $('act-play-all').classList.remove('hidden');
      $('act-more').classList.remove('hidden');
    }
    $('empty-ic').innerHTML = ICONS.heart;
    $('empty-title').textContent = rawLen ? t('fav.empty_filter_t') : t('fav.empty_t');
    $('empty-sub').textContent = rawLen ? t('fav.empty_filter_s') : t('fav.empty_s');
    rowOpts = { delAct: 'unfav', delTip: t('dock.unfav') };
  } else if (view === 'downloads') {
    $('vh-ic').innerHTML = ICONS.download;
    $('vh-title').textContent = t('dl.title');
    $('vh-sub').textContent = t('dl.sub', { n: rawLen, dir: state.dlDir || state.defaultDlDir || t('dl.default_dir') });
    $('act-more').classList.remove('hidden');
    if (rawLen) {
      $('vh-filter-wrap').classList.remove('hidden');
      $('act-play-all').classList.remove('hidden');
    }
    $('empty-ic').innerHTML = ICONS.download;
    $('empty-title').textContent = rawLen ? t('dl.empty_filter_t') : t('dl.empty_t');
    $('empty-sub').textContent = rawLen ? t('dl.empty_filter_s') : t('dl.empty_s');
    rowOpts = { delAct: 'dl-del', delTip: t('row.del_local') };
  } else if (view.startsWith('pl:')) {
    const id = view.slice(3);
    const pl = state.library.playlists.find(p => p.id === id);
    if (!pl) {
      switchView('search');
      return;
    }
    $('vh-ic').innerHTML = ICONS.playlist;
    $('vh-title').textContent = pl.name;
    $('vh-sub').textContent = t('pl.sub', { n: rawLen });
    $('act-more').classList.remove('hidden');
    if (rawLen) {
      $('vh-filter-wrap').classList.remove('hidden');
      $('act-play-all').classList.remove('hidden');
    }
    $('empty-ic').innerHTML = ICONS.playlist;
    $('empty-title').textContent = rawLen ? t('pl.empty_filter_t') : t('pl.empty_t');
    $('empty-sub').textContent = rawLen ? t('pl.empty_filter_s') : t('pl.empty_s');
    rowOpts = { delAct: 'pl-del', delTip: t('row.remove_pl') };
  }

  const showDiscover = view === 'search' && !state.lastSearch;
  $('discover-panel').classList.toggle('hidden', !showDiscover);
  renderSearchHistory();
  renderHotSearch();
  renderActiveDownloadsBox();
  syncBatchBar();

  headEl.classList.toggle('hidden', songs.length === 0);
  const showEmpty = songs.length === 0 && !(showDiscover && (state.src === 'netease' || state.history.length > 0));
  emptyEl.classList.toggle('hidden', !showEmpty);
  rowsEl.innerHTML = songs.map((s, i) => songRowHtml(s, i, rowOpts)).join('');
  if (typeof renderDownloadSettings === 'function') renderDownloadSettings();
}

/* ---------- 列表交互 ---------- */
$('rows').addEventListener('click', async e => {
  const songs = getCurrentDisplaySongs();
  const op = e.target.closest('[data-act]');
  if (op) {
    e.stopPropagation();
    const idx = +op.dataset.i;
    const song = songs[idx];
    if (!song) return;
    const act = op.dataset.act;
    try {
      if (act === 'fav' || act === 'unfav') {
        await toggleFavorite(song);
      } else if (act === 'comments') {
        openComments(song);
      } else if (act === 'q-add') {
        addToQueue(song);
      } else if (act === 'download') {
        if (song.source === 'netease') {
          openQualityMenu(op, song, 'download');
        } else {
          await downloadSong(song);
        }
      } else if (act === 'pl-add') {
        openPlaylistMenu(op, song);
      } else if (act === 'pl-del') {
        const plId = state.view.slice(3);
        await removeSongFromPlaylist(plId, song);
        toast('已从歌单移除');
      } else if (act === 'reveal') {
        if (TAURI_CORE) {
          await TAURI_CORE.invoke('open_music_downloads_dir', {
            dir: state.dlDir || null,
            selectFile: song.path,
          });
        }
      } else if (act === 'dl-del') {
        if (TAURI_CORE) {
          await TAURI_CORE.invoke('delete_music_download', {
            path: song.path,
            dir: state.dlDir || null,
          });
          await refreshDownloads();
          toast(`已删除: ${song.filename || song.name}`);
        }
      }
    } catch (err) {
      toast(String(err.message || err), 'bad');
    }
    return;
  }

  const row = e.target.closest('.row');
  if (row) {
    const idx = +row.dataset.i;
    const song = songs[idx];
    if (!song) return;
    if (state.selectMode && song.source !== 'local') {
      const k = srcKey(song);
      if (state.selectedKeys.has(k)) state.selectedKeys.delete(k);
      else state.selectedKeys.add(k);
      renderCurrentView();
      return;
    }
    playFromList(songs, idx, $('vh-title').textContent);
  }
});

$('list-filter').addEventListener('input', () => {
  state.filterText = $('list-filter').value;
  renderCurrentView();
});

function getSongsForView(view) {
  if (view === 'search') return (state.lastSearch && state.lastSearch.list) || [];
  if (view === 'fav') return state.library.favorites || [];
  if (view === 'downloads') return state.downloads.map(localDownloadToSong);
  if (view && view.startsWith('pl:')) {
    const id = view.slice(3);
    const pl = state.library.playlists.find(p => p.id === id);
    return pl ? pl.songs : [];
  }
  return [];
}

function getTitleForView(view) {
  if (view === 'fav') return t('fav.title');
  if (view === 'downloads') return t('dl.title');
  if (view && view.startsWith('pl:')) {
    const pl = state.library.playlists.find(p => p.id === view.slice(3));
    return pl ? pl.name : '';
  }
  return $('vh-title').textContent;
}

function queueSongsList(songs) {
  if (!songs.length) return;
  const existing = new Set(state.queue.map(srcKey));
  let added = 0;
  for (const s of songs) {
    const k = srcKey(s);
    if (!existing.has(k)) {
      existing.add(k);
      state.queue.push(s);
      added++;
    }
  }
  if (!added) {
    toast(t('act.queue_exists'));
    return;
  }
  savePref();
  renderQueueDrawer();
  pushPlaybackState();
  toast(t('act.queue_added', { n: added }), 'ok');
}

async function openDownloadDir() {
  if (!TAURI_CORE) return;
  try {
    await TAURI_CORE.invoke('open_music_downloads_dir', { dir: state.dlDir || null, selectFile: null });
  } catch (err) { toast(String(err), 'bad'); }
}

async function pickDownloadDir() {
  if (!TAURI_CORE) return;
  try {
    const picked = await TAURI_CORE.invoke('plugin:dialog|open', {
      options: { directory: true, multiple: false, title: t('dl.change_dir') },
    });
    if (picked && typeof picked === 'string') {
      state.dlDir = picked;
      savePref();
      await refreshDownloads();
      toast(`${t('dl.change_dir')}: ${picked}`, 'ok');
    }
  } catch (err) { toast(String(err), 'bad'); }
}

async function deletePlaylistById(plId) {
  try {
    const removed = await deletePlaylist(plId);
    if (!removed) return;
    if (state.view === `pl:${plId}`) switchView('search');
    toast(`${t('pl.delete')}: ${removed.name}`, 'ok');
  } catch (err) { toast(String(err.message || err), 'bad'); }
}

$('act-play-all').addEventListener('click', () => {
  const songs = getCurrentDisplaySongs();
  if (songs.length) playFromList(songs, 0, $('vh-title').textContent);
});

/* ---------- 视图三点菜单 + 侧栏右键菜单 ---------- */
const viewMenu = $('view-menu');
let viewMenuTarget = null;

function closeViewMenu() {
  viewMenu.classList.add('hidden');
  viewMenuTarget = null;
}

function openViewMenu(view, pos) {
  closePlaylistMenu();
  const songs = view === state.view ? getCurrentDisplaySongs() : getSongsForView(view);
  const items = [];
  if (pos && pos.fromSide && songs.length) {
    items.push({ act: 'play-all', icon: ICONS.play, label: t('act.play_all') });
  }
  if (songs.length) {
    items.push({ act: 'queue-all', icon: ICONS.queueAdd, label: t('act.queue_all') });
  }
  if (songs.length && view !== 'downloads') {
    items.push({ act: 'batch-dl', icon: ICONS.download, label: t('act.batch_dl') });
  }
  if (view === 'downloads') {
    if (items.length) items.push({ sep: true });
    items.push({ act: 'dl-dir', icon: ICONS.folder, label: t('dl.change_dir') });
    items.push({ act: 'dl-open', icon: ICONS.folder, label: t('dl.open_dir') });
  }
  if (view && view.startsWith('pl:')) {
    if (items.length) items.push({ sep: true });
    items.push({ act: 'del-pl', icon: ICONS.del, label: t('pl.delete'), danger: true });
  }
  if (!items.length) return;

  viewMenuTarget = view;
  viewMenu.innerHTML = items.map(it =>
    it.sep
      ? '<div class="pm-sep"></div>'
      : `<button class="pm-item${it.danger ? ' danger' : ''}" data-vact="${it.act}" type="button">${it.icon}<span>${esc(it.label)}</span></button>`
  ).join('');
  viewMenu.classList.remove('hidden');

  const w = viewMenu.offsetWidth;
  const h = viewMenu.offsetHeight;
  let left, top;
  if (pos && pos.anchor) {
    const r = pos.anchor.getBoundingClientRect();
    left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
    top = r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6;
  } else {
    left = Math.max(8, Math.min((pos?.x || 0), window.innerWidth - w - 8));
    top = Math.max(8, Math.min((pos?.y || 0), window.innerHeight - h - 8));
  }
  viewMenu.style.left = `${left}px`;
  viewMenu.style.top = `${top}px`;
}

$('act-more').addEventListener('click', e => {
  e.stopPropagation();
  if (!viewMenu.classList.contains('hidden') && viewMenuTarget === state.view) {
    closeViewMenu();
    return;
  }
  openViewMenu(state.view, { anchor: $('act-more'), fromSide: false });
});

function handleSideContextMenu(e) {
  const btn = e.target.closest('.side-item[data-view]');
  if (!btn) return;
  const view = btn.dataset.view;
  if (!view || view === 'search') return;
  e.preventDefault();
  openViewMenu(view, { x: e.clientX, y: e.clientY, fromSide: true });
}
$('side-nav').addEventListener('contextmenu', handleSideContextMenu);
$('side-playlists').addEventListener('contextmenu', handleSideContextMenu);

viewMenu.addEventListener('click', async e => {
  const item = e.target.closest('[data-vact]');
  if (!item || !viewMenuTarget) return;
  const view = viewMenuTarget;
  const act = item.dataset.vact;
  closeViewMenu();

  const songs = view === state.view ? getCurrentDisplaySongs() : getSongsForView(view);
  if (act === 'play-all') {
    if (songs.length) playFromList(songs, 0, getTitleForView(view));
  } else if (act === 'queue-all') {
    queueSongsList(songs);
  } else if (act === 'batch-dl') {
    if (state.view !== view) switchView(view);
    if (state.selectMode) exitSelectMode();
    else enterSelectMode();
  } else if (act === 'dl-dir') {
    await pickDownloadDir();
  } else if (act === 'dl-open') {
    await openDownloadDir();
  } else if (act === 'del-pl' && view.startsWith('pl:')) {
    await deletePlaylistById(view.slice(3));
  }
});

document.addEventListener('click', e => {
  if (!viewMenu.classList.contains('hidden') && !e.target.closest('#view-menu') && !e.target.closest('#act-more')) {
    closeViewMenu();
  }
});

$('batch-all-chk').addEventListener('change', () => {
  const downloadable = getCurrentDisplaySongs().filter(s => s.source !== 'local');
  if ($('batch-all-chk').checked) {
    downloadable.forEach(s => state.selectedKeys.add(srcKey(s)));
  } else {
    downloadable.forEach(s => state.selectedKeys.delete(srcKey(s)));
  }
  renderCurrentView();
});

$('batch-cancel').addEventListener('click', exitSelectMode);

$('batch-dl-go').addEventListener('click', () => {
  const chosen = getCurrentDisplaySongs().filter(s => s.source !== 'local' && state.selectedKeys.has(srcKey(s)));
  if (!chosen.length) return;
  exitSelectMode();
  runBatchDownload(chosen);
});

$('dl-prog-cancel').addEventListener('click', () => {
  if (state.batch) state.batch.cancelled = true;
  if (TAURI_CORE) TAURI_CORE.invoke('cancel_music_download', { taskId: null }).catch(() => {});
  toast('已取消下载');
});

/* ---------- 添加到歌单浮层菜单 ---------- */
const plMenu = $('pl-menu');
let plMenuSong = null;

function closePlaylistMenu() {
  plMenu.classList.add('hidden');
  plMenuSong = null;
}

function openPlaylistMenu(anchorBtn, song) {
  plMenuSong = song;
  const pls = state.library.playlists || [];
  plMenu.innerHTML =
    `<div class="pm-head">${esc(t('pl.menu_head'))}</div>` +
    (pls.length
      ? pls.map(pl => `<button class="pm-item" data-pl-id="${esc(pl.id)}" type="button">${ICONS.playlist}<span>${esc(pl.name)}</span></button>`).join('')
      : `<div class="pm-head" style="font-weight:400">${esc(t('pl.menu_empty'))}</div>`) +
    '<div class="pm-sep"></div>' +
    `<button class="pm-item" data-pl-new="1" type="button">${ICONS.plus}<span>${esc(t('pl.menu_new'))}</span></button>`;

  plMenu.classList.remove('hidden');
  const r = anchorBtn.getBoundingClientRect();
  const w = plMenu.offsetWidth;
  const h = plMenu.offsetHeight;
  const left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
  const top = r.bottom + h + 8 > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6;
  plMenu.style.left = `${left}px`;
  plMenu.style.top = `${top}px`;
}

plMenu.addEventListener('click', async e => {
  const item = e.target.closest('.pm-item');
  if (!item || !plMenuSong) return;
  const song = plMenuSong;
  closePlaylistMenu();
  if (item.dataset.plNew) {
    const name = await openInputModal('新建歌单', '输入歌单名称…');
    if (!name) return;
    try {
      await createPlaylist(name, [song]);
      toast(`已创建歌单「${name}」并添加歌曲`, 'ok');
    } catch (err) { toast(String(err.message || err), 'bad'); }
    return;
  }
  if (item.dataset.plId) {
    try { await addSongToPlaylist(item.dataset.plId, song); }
    catch (err) { toast(String(err.message || err), 'bad'); }
  }
});

document.addEventListener('click', e => {
  if (!plMenu.classList.contains('hidden') && !e.target.closest('#pl-menu') && !e.target.closest('[data-act="pl-add"]')) {
    closePlaylistMenu();
  }
});

/* ---------- 玻璃输入弹窗 (替代丑陋的 window.prompt) ---------- */
let modalResolver = null;
function openInputModal(title, placeholder = '输入名称…', defaultVal = '') {
  $('modal-title').textContent = title;
  const input = $('modal-input');
  input.placeholder = placeholder;
  input.value = defaultVal;
  $('modal-mask').classList.remove('hidden');
  setTimeout(() => { input.focus(); input.select(); }, 20);
  return new Promise(resolve => { modalResolver = resolve; });
}

function closeInputModal(val = null) {
  $('modal-mask').classList.add('hidden');
  if (modalResolver) {
    const fn = modalResolver;
    modalResolver = null;
    fn(val);
  }
}

$('modal-cancel').addEventListener('click', () => closeInputModal(null));
$('modal-ok').addEventListener('click', () => {
  const v = $('modal-input').value.trim();
  if (!v) return;
  closeInputModal(v);
});
$('modal-input').addEventListener('keydown', e => {
  if (e.key === 'Enter') {
    const v = $('modal-input').value.trim();
    if (v) closeInputModal(v);
  } else if (e.key === 'Escape') {
    closeInputModal(null);
  }
});
$('modal-mask').addEventListener('click', e => {
  if (e.target === $('modal-mask')) closeInputModal(null);
});

$('btn-new-pl').addEventListener('click', async () => {
  const name = await openInputModal('新建歌单', '例如: 通勤常听 / 工作白噪音');
  if (!name) return;
  try {
    const pl = await createPlaylist(name);
    if (pl) switchView(`pl:${pl.id}`);
    toast(`歌单「${name}」已创建`, 'ok');
  } catch (err) { toast(String(err.message || err), 'bad'); }
});

/* ---------- 搜索 ---------- */
let searchSeq = 0;
function syncSearchClear() {
  $('q-clear').classList.toggle('hidden', !$('q').value);
}

async function doSearch() {
  const kw = $('q').value.trim();
  if (!kw) return;
  const seq = ++searchSeq;
  const src = state.src;

  // 记录搜索历史
  state.history = [kw, ...state.history.filter(x => x !== kw)].slice(0, 10);
  savePref();

  state.view = 'search';
  renderSidebar();
  $('inline-search-bar').classList.remove('hidden');
  $('discover-panel').classList.add('hidden');
  $('vh-ic').innerHTML = ICONS.search;
  $('vh-title').textContent = `搜索: ${kw}`;
  $('vh-sub').textContent = `正在从${src === 'bili' ? ' B 站' : '网易云'}检索…`;
  $('empty-state').classList.add('hidden');
  $('track-header').classList.remove('hidden');
  const box = $('rows');
  box.classList.add('loading');
  box.innerHTML = Array.from({ length: 8 }, (_, i) =>
    `<div class="row"><span class="r-idx">${i + 1}</span>` +
    `<span class="r-main"><span class="skel" style="width:${42 + (i * 13) % 38}%"></span><span class="skel" style="width:22%;height:9px;margin-top:4px"></span></span>` +
    `<span class="r-ops"></span><span class="r-dur"></span></div>`).join('');

  try {
    if (!TAURI_CORE) throw new Error('仅支持桌面端运行');
    const cmd = src === 'bili' ? 'bili_search' : 'netease_search';
    const d = await TAURI_CORE.invoke(cmd, { kw, limit: 30 });
    if (seq !== searchSeq) return;
    state.lastSearch = { kw, src, list: (d && d.songs) || [] };
    box.classList.remove('loading');
    renderCurrentView();
  } catch (e) {
    if (seq !== searchSeq) return;
    box.classList.remove('loading');
    state.lastSearch = { kw, src, list: [] };
    renderCurrentView();
    $('empty-sub').textContent = `搜索失败: ${e.message || e}`;
  }
}

$('q').addEventListener('input', syncSearchClear);
$('q').addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });
$('btn-search-go').addEventListener('click', () => doSearch());
$('q-clear').addEventListener('click', () => {
  $('q').value = '';
  syncSearchClear();
  state.lastSearch = null;
  renderCurrentView();
  $('q').focus();
});
$('act-search-back').addEventListener('click', () => {
  searchSeq++;
  $('q').value = '';
  syncSearchClear();
  state.src = 'netease';
  $('src').querySelectorAll('.seg').forEach(x => x.classList.toggle('active', x.dataset.src === 'netease'));
  savePref();
  state.lastSearch = null;
  $('rows').classList.remove('loading');
  renderCurrentView();
  loadHotSearch(false);
});

$('src').addEventListener('click', e => {
  const b = e.target.closest('.seg');
  if (!b || b.dataset.src === state.src) return;
  state.src = b.dataset.src;
  $('src').querySelectorAll('.seg').forEach(x => x.classList.toggle('active', x === b));
  savePref();
  if ($('q').value.trim()) doSearch();
  else renderCurrentView();
});

/* ---------- 队列抽屉 ---------- */
function renderQueueDrawer() {
  $('n-queue').textContent = state.queue.length;
  $('qd-count').textContent = `${state.queue.length} 首`;
  const listEl = $('qd-list');
  const emptyEl = $('qd-empty');
  const has = state.queue.length > 0;
  emptyEl.classList.toggle('hidden', has);
  $('qd-save').classList.toggle('hidden', !has);
  $('qd-clear').classList.toggle('hidden', !has);

  listEl.innerHTML = state.queue.map((s, i) => {
    const playing = i === state.index;
    return `<div class="qd-row${playing ? ' playing' : ''}" data-i="${i}">` +
      `<div class="qd-meta"><span class="qd-name">${esc(s.name)}</span><span class="qd-artist">${esc(s.artist || '未知歌手')}</span></div>` +
      `<button class="qd-del" data-qdel="${i}" type="button" data-tip="${esc(t('row.remove'))}">${ICONS.del}</button>` +
      `</div>`;
  }).join('');
}

function toggleQueueDrawer(force) {
  const drawer = $('queue-drawer');
  const open = typeof force === 'boolean' ? force : drawer.classList.contains('hidden');
  if (open) closeCommentsDrawer();
  drawer.classList.toggle('hidden', !open);
  $('btn-queue').classList.toggle('active', open);
  if (open) renderQueueDrawer();
}

/* ---------- 歌曲评论抽屉 (只读查看) ---------- */
const cmState = {
  song: null,
  offset: 0,
  total: 0,
  more: false,
  hot: [],
  latest: [],
  loading: false,
  seq: 0,
};

function fmtCommentTime(item) {
  if (item.time_str) return item.time_str;
  if (!item.time_ms) return '';
  const d = new Date(item.time_ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function fmtCount(n) {
  if (!n || n <= 0) return '';
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  return String(n);
}

function commentItemHtml(c) {
  const avatar = c.avatar
    ? `<img class="cm-avatar" src="${esc(imgParam(c.avatar, '80y80'))}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">`
    : `<div class="cm-avatar"></div>`;
  const replyHtml = c.reply_content
    ? `<div class="cm-reply"><b>@${esc(c.reply_user || '用户')}：</b>${esc(c.reply_content)}</div>`
    : '';
  const timeText = fmtCommentTime(c);
  const locText = c.location ? `<span>${esc(t('cm.ip', { loc: c.location }))}</span>` : '';
  const likes = fmtCount(c.liked_count);
  return `<div class="cm-item">` +
    avatar +
    `<div class="cm-main">` +
      `<div class="cm-top">` +
        `<span class="cm-user">${esc(c.user_name)}</span>` +
      `</div>` +
      `<div class="cm-text">${esc(c.content)}</div>` +
      replyHtml +
      `<div class="cm-foot">` +
        `<div class="cm-meta"><span>${esc(timeText)}</span>${locText}</div>` +
        `<span class="cm-like"><span>${likes || '0'}</span>${ICONS.thumb}</span>` +
      `</div>` +
    `</div>` +
  `</div>`;
}

function renderCommentsBody() {
  const body = $('cm-body');
  if (cmState.loading && !cmState.hot.length && !cmState.latest.length) {
    body.innerHTML = `<div class="cm-state">${esc(t('cm.loading'))}</div>`;
    return;
  }
  if (!cmState.hot.length && !cmState.latest.length) {
    body.innerHTML = `<div class="cm-state">${esc(t('cm.empty'))}</div>`;
    return;
  }
  let html = '';
  if (cmState.hot.length) {
    html += `<div class="cm-sec-title">${esc(t('cm.hot', { n: cmState.hot.length }))}</div>` +
      `<div class="cm-list">${cmState.hot.map(commentItemHtml).join('')}</div>`;
  }
  if (cmState.latest.length) {
    html += `<div class="cm-sec-title">${esc(t('cm.latest'))}</div>` +
      `<div class="cm-list">${cmState.latest.map(commentItemHtml).join('')}</div>`;
  }
  if (cmState.more) {
    html += `<button class="btn-ghost cm-more-btn" id="cm-load-more" type="button"${cmState.loading ? ' disabled' : ''}>` +
      `${esc(cmState.loading ? t('cm.more_loading') : t('cm.more'))}</button>`;
  }
  body.innerHTML = html;
}

function closeCommentsDrawer() {
  $('comment-drawer').classList.add('hidden');
  $('dock-comments').classList.remove('mode-on');
}

async function fetchCommentsPage(append = false) {
  if (!TAURI_CORE || !cmState.song || cmState.loading) return;
  const seq = ++cmState.seq;
  cmState.loading = true;
  renderCommentsBody();
  try {
    const res = await TAURI_CORE.invoke('netease_comments', {
      id: String(cmState.song.id),
      limit: 20,
      offset: append ? cmState.offset : 0,
    });
    if (seq !== cmState.seq) return;
    cmState.total = res.total || 0;
    cmState.more = !!res.more;
    if (append) {
      cmState.latest = cmState.latest.concat(res.comments || []);
    } else {
      cmState.hot = res.hot_comments || [];
      cmState.latest = res.comments || [];
    }
    cmState.offset = cmState.latest.length;
    $('cm-total').textContent = cmState.total > 0 ? t('cm.total', { n: fmtCount(cmState.total) }) : '';
  } catch (e) {
    if (seq !== cmState.seq) return;
    if (!append) {
      $('cm-body').innerHTML = `<div class="cm-state">加载评论失败: ${esc(e.message || e)}</div>`;
      cmState.loading = false;
      return;
    }
    toast(`加载更多失败: ${e.message || e}`, 'bad');
  }
  cmState.loading = false;
  renderCommentsBody();
}

function openComments(song) {
  if (!song || song.source === 'local' || song.source === 'bili') {
    toast('当前仅支持查看网易云音乐评论');
    return;
  }
  toggleQueueDrawer(false);
  $('comment-drawer').classList.remove('hidden');
  $('dock-comments').classList.add('mode-on');
  $('cm-title').textContent = song.name || '歌曲评论';
  $('cm-sub').textContent = song.artist || '未知歌手';
  $('cm-total').textContent = '';

  const same = cmState.song && String(cmState.song.id) === String(song.id);
  if (same && (cmState.hot.length || cmState.latest.length)) {
    $('cm-total').textContent = cmState.total > 0 ? t('cm.total', { n: fmtCount(cmState.total) }) : '';
    renderCommentsBody();
    return;
  }
  cmState.song = song;
  cmState.offset = 0;
  cmState.total = 0;
  cmState.more = false;
  cmState.hot = [];
  cmState.latest = [];
  $('cm-body').scrollTop = 0;
  fetchCommentsPage(false);
}

$('cm-close').addEventListener('click', closeCommentsDrawer);
$('cm-body').addEventListener('click', e => {
  if (e.target.closest('#cm-load-more')) {
    e.stopPropagation();
    fetchCommentsPage(true);
  }
});

function addToQueue(song) {
  const exists = state.queue.findIndex(x => srcKey(x) === srcKey(song));
  if (exists >= 0) {
    toast(`「${song.name}」已在队列中`);
    return;
  }
  state.queue.push(song);
  savePref();
  renderQueueDrawer();
  toast(`已加入队列: ${song.name}`, 'ok');
}

$('btn-queue').addEventListener('click', () => toggleQueueDrawer());
$('qd-close').addEventListener('click', () => toggleQueueDrawer(false));

$('qd-list').addEventListener('click', e => {
  const del = e.target.closest('[data-qdel]');
  if (del) {
    e.stopPropagation();
    const idx = +del.dataset.qdel;
    state.queue.splice(idx, 1);
    if (idx < state.index) state.index--;
    else if (state.index >= state.queue.length) state.index = state.queue.length - 1;
    savePref();
    renderQueueDrawer();
    refreshHighlights();
    return;
  }
  const row = e.target.closest('.qd-row');
  if (row) playIndex(+row.dataset.i);
});

$('qd-clear').addEventListener('click', () => {
  state.queue = [];
  state.index = -1;
  audio.pause();
  audio.removeAttribute('src');
  setPlayingUi(false);
  $('cur-title').textContent = '未在播放';
  $('cur-artist').textContent = '搜索或点击歌曲开始播放';
  $('t-cur').textContent = '0:00';
  $('t-total').textContent = '0:00';
  $('seek-fill').style.width = '0%';
  savePref();
  renderQueueDrawer();
  refreshHighlights();
  syncDockSongOps();
});

$('qd-save').addEventListener('click', async () => {
  const cloudSongs = state.queue.filter(s => s.source !== 'local');
  if (!cloudSongs.length) {
    toast('队列中无可保存到歌单的在线歌曲');
    return;
  }
  const name = await openInputModal('队列存为歌单', '输入新歌单名称…');
  if (!name) return;
  try {
    await createPlaylist(name, cloudSongs);
    toast(`已存为歌单「${name}」`, 'ok');
  } catch (err) { toast(String(err.message || err), 'bad'); }
});

/* ---------- 播放核心 ---------- */
function playFromList(list, i, name) {
  state.queue = list.slice();
  state.qname = name || '当前队列';
  savePref();
  playIndex(i);
  renderQueueDrawer();
}

async function playIndex(i) {
  if (!state.queue.length) return;
  if (i < 0) i = state.queue.length - 1;
  if (i >= state.queue.length) i = 0;
  state.index = i;
  savePref();

  const song = state.queue[i];
  $('cur-title').textContent = song.name || '未知歌曲';
  $('cur-artist').textContent = song.artist || '未知歌手';
  $('t-cur').textContent = '0:00';
  $('t-total').textContent = song.duration ? fmtTime(song.duration) : '0:00';
  $('seek-fill').style.width = '0%';
  setPlayingUi(false);
  syncDockSongOps();
  refreshHighlights();
  renderQueueDrawer();

  if (state.blobUrl) {
    URL.revokeObjectURL(state.blobUrl);
    state.blobUrl = null;
  }
  audio.removeAttribute('src');

  let url = null;
  try {
    url = await resolveUrl(song);
  } catch {}

  if (!url) {
    // 网易云拿不到直链 = 无版权/VIP 且账号无权限 (netease_url 已带 cookie, VIP 账号能拿到)
    toast(`无法播放「${song.name}」(VIP 或版权受限)`);
    setPlayingUi(false);
    return;
  }

  state.failedStreak = 0;
  audio.src = url;
  try {
    if (actx && preampNode) {
      preampNode.gain.cancelScheduledValues(actx.currentTime);
      preampNode.gain.setValueAtTime(0.02, actx.currentTime);
      preampNode.gain.linearRampToValueAtTime(1.0, actx.currentTime + 0.24);
    }
    await audio.play();
    setPlayingUi(true);
    recordTrackPlay(song);
    syncMediaSession(song);
    syncTrackQualityBadge(song);
    if (typeof syncNowPlayingSong === 'function') syncNowPlayingSong(song);
  } catch {
    // 播放失败 (如代理 404): 停在原地提示, 不再连环跳
    audio.removeAttribute('src');
    setPlayingUi(false);
    toast(`无法播放「${song.name}」(资源不可用)`);
  }
}

function skipFailed() {
  state.failedStreak = (state.failedStreak || 0) + 1;
  if (state.failedStreak >= Math.min(state.queue.length || 1, 8)) {
    toast('连续多首不可播放，已暂停');
    setPlayingUi(false);
    state.failedStreak = 0;
    return;
  }
  playIndex(state.index + 1);
}

function nextIndex(dir) {
  if (!state.queue.length) return -1;
  if (state.mode === 'shuffle') {
    if (state.queue.length === 1) return state.index;
    let n;
    do { n = Math.floor(Math.random() * state.queue.length); } while (n === state.index);
    return n;
  }
  if (state.mode === 'one') return state.index;
  return state.index + dir;
}

audio.addEventListener('ended', () => {
  if (typeof sleepState !== 'undefined' && sleepState.afterTrack) {
    setSleepTimer(0, false);
    setPlayingUi(false);
    pushPlaybackState();
    return;
  }
  if (state.mode === 'stop') {
    setPlayingUi(false);
    pushPlaybackState();
    return;
  }
  if (state.mode === 'one') {
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }
  const n = nextIndex(1);
  if (n >= 0) playIndex(n);
});

audio.addEventListener('timeupdate', () => {
  if (state.seeking || !isFinite(audio.duration)) return;
  $('t-cur').textContent = fmtTime(audio.currentTime);
  $('t-total').textContent = fmtTime(audio.duration);
  $('seek-fill').style.width = `${(audio.currentTime / audio.duration * 100) || 0}%`;
  if (typeof syncLyricsTime === 'function') syncLyricsTime(audio.currentTime);
});

/* 进度拖拽 */
$('seek').addEventListener('pointerdown', e => {
  if (!isFinite(audio.duration) || !e.target.closest('.seek-hit')) return;
  state.seeking = true;
  $('seek').classList.add('seeking');
  const track = $('seek').querySelector('.seek-track');
  const move = ev => {
    const rect = track.getBoundingClientRect();
    const p = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
    $('seek-fill').style.width = `${p * 100}%`;
    $('t-cur').textContent = fmtTime(p * audio.duration);
  };
  move(e);
  const up = ev => {
    document.removeEventListener('pointermove', move);
    document.removeEventListener('pointerup', up);
    const rect = track.getBoundingClientRect();
    const p = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
    audio.currentTime = p * audio.duration;
    state.seeking = false;
    $('seek').classList.remove('seeking');
  };
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerup', up);
});

/* ---------- 播控按钮 ---------- */
function setPlayingUi(on) {
  $('btn-play').querySelector('.ic-play').classList.toggle('hidden', on);
  $('btn-play').querySelector('.ic-pause').classList.toggle('hidden', !on);
  $('dock-art').classList.toggle('spin', on);
  const npArt = $('np-art');
  if (npArt) npArt.classList.toggle('spin', on);
  document.body.classList.toggle('is-paused', !on);
  if ('mediaSession' in navigator) {
    try { navigator.mediaSession.playbackState = on ? 'playing' : 'paused'; } catch {}
  }
}

const picCache = new Map();
const picInflight = new Set();

function imgParam(url, size) {
  if (!url) return '';
  return url.includes('?') ? url : `${url}?param=${size}`;
}

async function ensureSongPic(song) {
  if (!song || song.source !== 'netease' || song.pic || !TAURI_CORE) return;
  const id = String(song.id);
  if (picCache.has(id)) {
    const cached = picCache.get(id);
    if (cached) {
      song.pic = cached;
      if (curSong() && srcKey(curSong()) === srcKey(song)) {
        renderDockArt(song);
        syncMediaSession(song);
        const art = $('np-art');
        if (art && npState.open) {
          art.innerHTML = `<img src="${esc(imgParam(song.pic, '320y320'))}" alt="" onerror="this.remove()">`;
        }
      }
    }
    return;
  }
  if (picInflight.has(id)) return;
  picInflight.add(id);
  try {
    const pic = await TAURI_CORE.invoke('netease_song_pic', { id });
    picCache.set(id, pic || '');
    if (pic) {
      song.pic = pic;
      const cur = curSong();
      if (cur && srcKey(cur) === srcKey(song)) {
        cur.pic = pic;
        savePref();
        renderDockArt(cur);
        syncMediaSession(cur);
        const art = $('np-art');
        if (art && npState.open) {
          art.innerHTML = `<img src="${esc(imgParam(pic, '320y320'))}" alt="" onerror="this.remove()">`;
        }
      }
    }
  } catch {}
  picInflight.delete(id);
}

function renderDockArt(song) {
  const el = $('dock-art');
  if (!el) return;
  if (song && song.pic) {
    el.innerHTML = `<img src="${esc(imgParam(song.pic, '96y96'))}" alt="" onerror="this.remove()">`;
  } else {
    el.innerHTML = ICONS.playlist;
    if (song && song.source === 'netease') ensureSongPic(song);
  }
}

function syncDockSongOps() {
  const s = curSong();
  const favBtn = $('dock-fav');
  const cmBtn = $('dock-comments');
  const has = !!s;
  favBtn.disabled = !has || s.source === 'local';
  cmBtn.disabled = !has || s.source === 'local' || s.source === 'bili';
  favBtn.classList.toggle('on', has && isFaved(s));
  favBtn.setAttribute('data-tip', has && isFaved(s) ? t('dock.unfav') : t('dock.fav'));
  renderDockArt(s);
  if (typeof syncDockMoreBtn === 'function') syncDockMoreBtn();
  if (typeof syncTrackQualityBadge === 'function') syncTrackQualityBadge(s);
}

$('dock-fav').addEventListener('click', () => {
  const s = curSong();
  if (s) toggleFavorite(s).catch(err => toast(String(err.message || err), 'bad'));
});
$('dock-comments').addEventListener('click', e => {
  e.stopPropagation();
  const s = curSong();
  if (!s) return;
  if (!$('comment-drawer').classList.contains('hidden') && cmState.song && String(cmState.song.id) === String(s.id)) {
    closeCommentsDrawer();
  } else {
    openComments(s);
  }
});

const DOCK_MORE_ICONS = {
  fx: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="2" y1="14" x2="6" y2="14"/><line x1="10" y1="8" x2="14" y2="8"/><line x1="18" y1="16" x2="22" y2="16"/></svg>',
  sleep: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>',
  mini: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><rect x="11" y="11" width="7" height="6" rx="1" fill="currentColor" stroke="none"/></svg>',
};

const sleepState = { endMs: 0, afterTrack: false, timer: null };

function syncDockMoreBtn() {
  const btn = $('dock-more');
  if (!btn) return;
  const menuOpen = $('dock-more-menu') && !$('dock-more-menu').classList.contains('hidden');
  const fxOpen = $('fx-panel') && !$('fx-panel').classList.contains('hidden');
  const sleepOpen = $('sleep-pop') && !$('sleep-pop').classList.contains('hidden');
  btn.classList.toggle('mode-on', !!(menuOpen || fxOpen || sleepOpen));
}

function closeDockMoreMenu() {
  const menu = $('dock-more-menu');
  if (menu) menu.classList.add('hidden');
  syncDockMoreBtn();
}

function renderDockMoreMenu() {
  const menu = $('dock-more-menu');
  if (!menu) return;
  const s = curSong();
  const canDl = !!s && s.source !== 'local';
  let fxSub = '';
  try { if (fx && fx.on) fxSub = 'ON'; } catch {}
  let sleepSub = '';
  try {
    if (sleepState.afterTrack) sleepSub = t('sleep.after');
    else if (sleepState.endMs > Date.now()) {
      const leftSec = Math.max(0, Math.ceil((sleepState.endMs - Date.now()) / 1000));
      sleepSub = fmtTime(leftSec);
    }
  } catch {}
  menu.innerHTML =
    `<button class="pm-item" data-act="dl" type="button"${canDl ? '' : ' disabled'}>${ICONS.download}<span>${esc(t('dock.dl'))}</span></button>` +
    `<button class="pm-item" data-act="fx" type="button">${DOCK_MORE_ICONS.fx}<span>${esc(t('fx.title'))}</span>${fxSub ? `<span class="pm-sub">${esc(fxSub)}</span>` : ''}</button>` +
    `<button class="pm-item" data-act="sleep" type="button">${DOCK_MORE_ICONS.sleep}<span>${esc(t('sleep.title'))}</span>${sleepSub ? `<span class="pm-sub">${esc(sleepSub)}</span>` : ''}</button>` +
    `<div class="pm-sep"></div>` +
    `<button class="pm-item" data-act="mini" type="button">${DOCK_MORE_ICONS.mini}<span>${esc(t('mini.tip'))}</span></button>`;
}

if ($('dock-more')) {
  $('dock-more').addEventListener('click', e => {
    e.stopPropagation();
    const menu = $('dock-more-menu');
    const open = menu.classList.contains('hidden');
    $('vol-pop').classList.add('hidden');
    $('fx-panel').classList.add('hidden');
    $('sleep-pop').classList.add('hidden');
    if (open) {
      renderDockMoreMenu();
      menu.classList.remove('hidden');
    } else {
      menu.classList.add('hidden');
    }
    syncDockMoreBtn();
  });
}
if ($('dock-more-menu')) {
  $('dock-more-menu').addEventListener('click', e => {
    e.stopPropagation();
    const item = e.target.closest('.pm-item');
    if (!item || item.disabled) return;
    const act = item.dataset.act;
    closeDockMoreMenu();
    if (act === 'dl') {
      const s = curSong();
      if (s) {
        if (s.source === 'netease') openQualityMenu($('dock-more'), s, 'download');
        else downloadSong(s);
      }
    } else if (act === 'fx') {
      $('fx-panel').classList.remove('hidden');
      renderFxPanel();
      syncDockMoreBtn();
    } else if (act === 'sleep') {
      $('sleep-pop').classList.remove('hidden');
      syncSleepUi();
      syncDockMoreBtn();
    } else if (act === 'mini') {
      toggleMiniMode(true);
    }
  });
}
document.addEventListener('click', e => {
  const menu = $('dock-more-menu');
  if (menu && !menu.classList.contains('hidden') && !e.target.closest('#dock-more-menu') && !e.target.closest('#dock-more')) {
    closeDockMoreMenu();
  }
});

function smoothTogglePlay() {
  if (!audio.src) {
    if (state.queue.length) playIndex(Math.max(0, state.index));
    return;
  }
  if (audio.paused) {
    if (actx && preampNode) {
      const now = actx.currentTime;
      preampNode.gain.cancelScheduledValues(now);
      preampNode.gain.setValueAtTime(0.02, now);
      preampNode.gain.linearRampToValueAtTime(1.0, now + 0.22);
    }
    audio.play().catch(() => {});
  } else {
    if (actx && preampNode) {
      const now = actx.currentTime;
      preampNode.gain.cancelScheduledValues(now);
      preampNode.gain.setValueAtTime(preampNode.gain.value, now);
      preampNode.gain.linearRampToValueAtTime(0.001, now + 0.20);
      setTimeout(() => {
        audio.pause();
        if (actx && preampNode) preampNode.gain.setValueAtTime(1.0, actx.currentTime);
      }, 210);
    } else {
      audio.pause();
    }
  }
}

$('btn-play').addEventListener('click', smoothTogglePlay);
audio.addEventListener('pause', () => setPlayingUi(false));
audio.addEventListener('play', () => setPlayingUi(true));

$('btn-next').addEventListener('click', () => { const n = nextIndex(1); if (n >= 0) playIndex(n); });
$('btn-prev').addEventListener('click', () => playIndex(state.index - 1));

$('btn-shuffle').addEventListener('click', () => {
  state.mode = state.mode === 'shuffle' ? 'order' : 'shuffle';
  syncModeUi();
  savePref();
});

$('btn-repeat').addEventListener('click', () => {
  if (state.mode === 'one') state.mode = 'stop';
  else if (state.mode === 'stop') state.mode = 'order';
  else state.mode = 'one';
  syncModeUi();
  savePref();
});

function syncModeUi() {
  const isShuffle = state.mode === 'shuffle';
  const isOne = state.mode === 'one';
  const isStop = state.mode === 'stop';
  $('btn-shuffle').classList.toggle('mode-on', isShuffle);
  $('btn-shuffle').setAttribute('data-tip', isShuffle ? t('dock.shuffle_on') : t('dock.shuffle'));

  $('btn-repeat').classList.toggle('mode-on', isOne || isStop);
  $('btn-repeat').querySelector('.ic-order').classList.toggle('hidden', isOne || isStop);
  $('btn-repeat').querySelector('.ic-one').classList.toggle('hidden', !isOne);
  const stopIc = $('btn-repeat').querySelector('.ic-stop');
  if (stopIc) stopIc.classList.toggle('hidden', !isStop);
  $('btn-repeat').setAttribute(
    'data-tip',
    isOne ? t('dock.repeat_one') : isStop ? t('dock.repeat_stop') : t('dock.repeat')
  );
}

function syncVolumeUi() {
  const pct = Math.round(audio.volume * 100);
  const muted = pct === 0;
  [$('btn-mute'), $('btn-vol-pop')].forEach(btn => {
    btn.querySelector('.ic-vol').classList.toggle('hidden', muted);
    btn.querySelector('.ic-mute').classList.toggle('hidden', !muted);
  });
  $('vol').value = pct;
  $('vol-fill').style.width = `${pct}%`;
  $('vol-num').textContent = pct;
  $('btn-vol-pop').setAttribute('data-tip', muted ? t('dock.vol_mute') : t('dock.vol_pct', { pct }));
}

function toggleVolPop(force) {
  const pop = $('vol-pop');
  const open = typeof force === 'boolean' ? force : pop.classList.contains('hidden');
  pop.classList.toggle('hidden', !open);
  $('btn-vol-pop').classList.toggle('mode-on', open);
}

$('btn-vol-pop').addEventListener('click', e => {
  e.stopPropagation();
  toggleVolPop();
});

document.addEventListener('click', e => {
  if (!$('vol-pop').classList.contains('hidden') && !e.target.closest('#vol-pop') && !e.target.closest('#btn-vol-pop')) {
    toggleVolPop(false);
  }
});

$('vol').addEventListener('input', () => {
  audio.volume = $('vol').value / 100;
  if (audio.volume > 0) state.lastVol = audio.volume;
  syncVolumeUi();
  savePref();
});
$('btn-mute').addEventListener('click', () => {
  if (audio.volume > 0) {
    state.lastVol = audio.volume;
    audio.volume = 0;
  } else {
    audio.volume = state.lastVol || 0.7;
  }
  syncVolumeUi();
  savePref();
});

function refreshHighlights() {
  const cur = curSong();
  const key = cur ? srcKey(cur) : null;
  document.querySelectorAll('#rows .row').forEach(row => {
    row.classList.toggle('playing', !!key && row.dataset.key === key);
  });
}

/* ---------- 快捷键 ---------- */
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
    e.preventDefault();
    if (!$('settings-modal').classList.contains('hidden')) closeSettings();
    if (state.view !== 'search') switchView('search');
    setTimeout(() => { $('q').focus(); $('q').select(); }, 10);
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === ',') {
    e.preventDefault();
    if ($('settings-modal').classList.contains('hidden')) openSettings();
    else closeSettings();
    return;
  }
  if (e.key === 'Escape') {
    if (!$('qr-mask').classList.contains('hidden')) { closeQrModal(); return; }
    if (!$('modal-mask').classList.contains('hidden')) { closeInputModal(null); return; }
    if (!$('settings-modal').classList.contains('hidden')) { closeSettings(); return; }
    if (!viewMenu.classList.contains('hidden')) { closeViewMenu(); return; }
    if (!plMenu.classList.contains('hidden')) { closePlaylistMenu(); return; }
    if (!$('dock-more-menu').classList.contains('hidden')) { closeDockMoreMenu(); return; }
    if (!$('fx-panel').classList.contains('hidden')) { $('fx-panel').classList.add('hidden'); syncDockMoreBtn(); return; }
    if (!$('sleep-pop').classList.contains('hidden')) { $('sleep-pop').classList.add('hidden'); syncDockMoreBtn(); return; }
    if (!$('vol-pop').classList.contains('hidden')) { toggleVolPop(false); return; }
    if (!$('comment-drawer').classList.contains('hidden')) { closeCommentsDrawer(); return; }
    if (!$('queue-drawer').classList.contains('hidden')) { toggleQueueDrawer(false); return; }
    if (npState.open) { closeNowPlaying(); return; }
    if (state.selectMode) { exitSelectMode(); return; }
  }
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;

  if (e.code === 'Space') {
    e.preventDefault();
    $('btn-play').click();
  } else if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowRight') {
    e.preventDefault();
    $('btn-next').click();
  } else if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowLeft') {
    e.preventDefault();
    $('btn-prev').click();
  } else if (e.key === 'ArrowRight' && isFinite(audio.duration)) {
    audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
  } else if (e.key === 'ArrowLeft' && isFinite(audio.duration)) {
    audio.currentTime = Math.max(0, audio.currentTime - 5);
  }
});

/* ---------- 窗口控制 (含最大化/双击顶栏) ---------- */
HubTheme.bindWindowControls({
  minId: 'tb-min',
  maxId: 'tb-max',
  closeId: 'tb-close',
  headerEl: document.querySelector('header.topbar'),
});

/* ---------- 启动初始化 ---------- */
$('src').querySelectorAll('.seg').forEach(x => x.classList.toggle('active', x.dataset.src === state.src));
syncModeUi();
syncVolumeUi();
syncDockSongOps();
renderSidebar();
renderCurrentView();
renderQueueDrawer();

if (curSong()) {
  $('cur-title').textContent = curSong().name || '未知歌曲';
  $('cur-artist').textContent = curSong().artist || '未知歌手';
}

refreshLibrary().then(() => renderCurrentView());
refreshDownloads();
$('q').focus();

/* ---------- 音效引擎 (Web Audio: 均衡器 + 低音增强 + 空间音频) ----------
 * 链路: audio → MediaElementSource → bass → preamp → EQ(10段) → stereoPanner(空间宽度) → destination */
const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_PRESETS = {
  flat:      { label: '原声', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  pop:       { label: '流行', gains: [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2] },
  rock:      { label: '摇滚', gains: [4, 3, 1, 0, -1, -1, 0, 1, 3, 4] },
  jazz:      { label: '爵士', gains: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3] },
  classical: { label: '古典', gains: [3, 2, 0, 0, 0, 0, -1, -1, 2, 3] },
  electronic:{ label: '电子', gains: [4, 3, 1, 0, -2, 2, 1, 2, 3, 4] },
  vocal:     { label: '人声突出', gains: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1] },
  bass:      { label: '低音增强', gains: [6, 5, 4, 2, 1, 0, 0, 0, 0, 0] },
};
const fxPref = (() => {
  try { return JSON.parse(localStorage.getItem('music-player-fx')) || {}; } catch { return {}; }
})();
const fx = {
  on: fxPref.on !== false,                 // 音效总开关
  preset: fxPref.preset || 'flat',
  gains: Array.isArray(fxPref.gains) && fxPref.gains.length === 10 ? fxPref.gains : [...EQ_PRESETS[fxPref.preset || 'flat'].gains],
  bass: typeof fxPref.bass === 'number' ? fxPref.bass : 0,      // 低音增强 0-6 dB
  width: typeof fxPref.width === 'number' ? fxPref.width : 0,   // 空间宽度 0-100
};
let actx = null, mediaSrc = null, eqNodes = [], bassNode = null, preampNode = null, pannerNode = null, analyserNode = null, fxApplied = false;

function saveFxPref() {
  try {
    localStorage.setItem('music-player-fx', JSON.stringify({
      on: fx.on, preset: fx.preset, gains: fx.gains, bass: fx.bass, width: fx.width,
    }));
  } catch {}
}

function ensureAudioGraph() {
  if (actx) return true;
  try {
    actx = new (window.AudioContext || window.webkitAudioContext)();
    mediaSrc = actx.createMediaElementSource(audio);
    bassNode = actx.createBiquadFilter();
    bassNode.type = 'lowshelf';
    bassNode.frequency.value = 120;
    bassNode.gain.value = fx.bass;
    preampNode = actx.createGain();
    preampNode.gain.value = 1.0;
    eqNodes = EQ_BANDS.map((f, i) => {
      const n = actx.createBiquadFilter();
      n.type = 'peaking';
      n.frequency.value = f;
      n.Q.value = 1.1;
      n.gain.value = fx.gains[i] || 0;
      return n;
    });
    pannerNode = actx.createStereoPanner();
    // 空间宽度: 左右声道互反小信号, 模拟展宽 (width 0-100 → ±0.5)
    const spread = actx.createGain();
    spread.gain.value = (fx.width / 100) * 0.5;
    const splitL = actx.createGain(), splitR = actx.createGain();
    pannerNode.pan.value = 0;
    // 简化展宽: 用两个反相微弱支路叠加
    const invL = actx.createGain(); invL.gain.value = -1;
    mediaSrc.connect(bassNode);
    bassNode.connect(preampNode);
    let prev = preampNode;
    for (const n of eqNodes) { prev.connect(n); prev = n; }
    prev.connect(pannerNode);
    analyserNode = actx.createAnalyser();
    analyserNode.fftSize = 128;
    analyserNode.smoothingTimeConstant = 0.78;
    pannerNode.connect(analyserNode);
    analyserNode.connect(actx.destination);
    // width 接线: 每次调整时重建展宽支路 (见 applyFxWidth)
    fxApplied = true;
    return true;
  } catch (e) {
    console.warn('WebAudio init failed', e);
    actx = null;
    return false;
  }
}

function applyFxWidth() {
  if (!actx || !pannerNode) return;
  // 用周期性自动摆位模拟空间感 (width>0 时轻微左右交替, 0 时居中)
  const w = fx.width / 100;
  if (w > 0) {
    const t = actx.currentTime;
    pannerNode.pan.linearRampToValueAtTime(0, t);
    clearInterval(fx._widthTimer);
    fx._widthTimer = setInterval(() => {
      if (!actx || audio.paused) return;
      const now = actx.currentTime;
      const phase = Math.sin(now * 0.4) * 0.5 * w; // 缓慢左右漂移, 深度随 width
      pannerNode.pan.setTargetAtTime(phase, now, 0.3);
    }, 250);
  } else {
    clearInterval(fx._widthTimer);
    pannerNode.pan.setTargetAtTime(0, actx.currentTime, 0.1);
  }
}

function applyFxGainAll() {
  if (!actx) return;
  const t = actx.currentTime;
  eqNodes.forEach((n, i) => n.gain.setTargetAtTime(fx.gains[i] || 0, t, 0.05));
  bassNode.gain.setTargetAtTime(fx.bass, t, 0.05);
}

function toggleFx(on) {
  fx.on = on;
  if (on && !actx) ensureAudioGraph();
  if (actx) {
    if (on) {
      if (actx.state === 'suspended') actx.resume().catch(() => {});
      applyFxGainAll();
      applyFxWidth();
    } else {
      // 平滑拉平所有增益 (不断开链路, 避免重建 MediaElementSource)
      const t = actx.currentTime;
      eqNodes.forEach(n => n.gain.setTargetAtTime(0, t, 0.05));
      bassNode.gain.setTargetAtTime(0, t, 0.05);
      clearInterval(fx._widthTimer);
      pannerNode.pan.setTargetAtTime(0, t, 0.1);
    }
  }
  saveFxPref();
  renderFxPanel();
}

/* 音频首次 play 手势时接线 (此时 AudioContext 可 resume, 避免 suspended 丢声音) */
function tryHookFx() {
  if (!fx.on) return;
  const hook = () => {
    if (!actx) {
      if (!ensureAudioGraph()) return;
      applyFxGainAll();
      if (fx.width > 0) applyFxWidth();
    }
    if (actx && actx.state === 'suspended') actx.resume().catch(() => {});
  };
  if (audio.src && !audio.paused) {
    hook(); // 已在播放: 立即接线
  }
  audio.addEventListener('play', hook); // 每次播放都确保 resume
}

function renderFxPanel() {
  const panel = $('fx-panel');
  if (!panel) return;
  $('fx-toggle').checked = fx.on;
  $('fx-bass-val').textContent = `${fx.bass > 0 ? '+' : ''}${fx.bass} dB`;
  $('fx-width-val').textContent = `${fx.width}%`;
  document.querySelectorAll('#fx-presets .fx-preset').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.preset === fx.preset);
  });
  document.querySelectorAll('#fx-eq .fx-band input').forEach((inp, i) => {
    inp.value = fx.gains[i] || 0;
    const fill = inp.parentElement.querySelector('.fx-band-fill');
    if (fill) {
      const pct = ((+inp.value + 12) / 24) * 100; // -12..+12 → 0..100
      fill.style.width = `${pct}%`;
    }
  });
  panel.classList.toggle('fx-off', !fx.on);
}

function initFxPanel() {
  const eqBox = $('fx-eq');
  eqBox.innerHTML = EQ_BANDS.map((f, i) => `
    <div class="fx-band">
      <span class="fx-band-hz">${f >= 1000 ? f / 1000 + 'k' : f}</span>
      <div class="fx-band-track">
        <div class="fx-band-fill"></div>
        <input type="range" min="-12" max="12" step="1" value="${fx.gains[i] || 0}" data-band="${i}" orient="horizontal">
      </div>
      <span class="fx-band-db">0</span>
    </div>`).join('');
  $('fx-presets').innerHTML = Object.entries(EQ_PRESETS).map(([k]) =>
    `<button class="fx-preset${k === fx.preset ? ' active' : ''}" data-preset="${k}" type="button">${esc(t('fx.p.' + k))}</button>`
  ).join('');

  eqBox.addEventListener('input', e => {
    const inp = e.target.closest('input[data-band]');
    if (!inp) return;
    const i = +inp.dataset.band;
    fx.gains[i] = +inp.value;
    inp.parentElement.parentElement.querySelector('.fx-band-db').textContent =
      `${+inp.value > 0 ? '+' : ''}${inp.value}`;
    if (fx.on && actx) applyFxGainAll();
    fx.preset = 'custom';
    document.querySelectorAll('#fx-presets .fx-preset').forEach(b => b.classList.remove('active'));
    saveFxPref();
  });
  $('fx-presets').addEventListener('click', e => {
    const btn = e.target.closest('.fx-preset');
    if (!btn) return;
    fx.preset = btn.dataset.preset;
    fx.gains = [...EQ_PRESETS[fx.preset].gains];
    if (fx.on && actx) applyFxGainAll();
    saveFxPref();
    renderFxPanel();
  });
  $('fx-bass').addEventListener('input', e => {
    fx.bass = +e.target.value;
    $('fx-bass-val').textContent = `${fx.bass > 0 ? '+' : ''}${fx.bass} dB`;
    if (fx.on && actx) bassNode.gain.setTargetAtTime(fx.bass, actx.currentTime, 0.05);
    saveFxPref();
  });
  $('fx-width').addEventListener('input', e => {
    fx.width = +e.target.value;
    $('fx-width-val').textContent = `${fx.width}%`;
    if (fx.on && actx) applyFxWidth();
    saveFxPref();
  });
  $('fx-toggle').addEventListener('change', e => {
    toggleFx(e.target.checked);
    syncDockMoreBtn();
  });
  document.addEventListener('click', e => {
    if (!$('fx-panel').classList.contains('hidden')
      && !e.target.closest('#fx-panel')
      && !e.target.closest('#dock-more')
      && !e.target.closest('#dock-more-menu')) {
      $('fx-panel').classList.add('hidden');
      syncDockMoreBtn();
    }
  });
}

/* ---------- 网易云扫码登录 (统一收口至设置页) ---------- */
const NETEASE_SVG = '<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M11.5 2.2c.4-.1.8.1 1 .5.2.4.1.9-.3 1.2-.8.6-1.3 1.4-1.5 2.4.5-.2 1.1-.3 1.7-.3 3.9 0 7.1 3.2 7.1 7.1 0 2.4-1.2 4.6-3.1 5.9.2.5.2 1.1 0 1.7-.2.7-.9 1.1-1.6 1-.3 0-.6-.2-.8-.4-.7.2-1.5.3-2.3.3-.6 0-1.2-.1-1.8-.2l-.4 1.2c-.1.4-.5.7-.9.7h-.3c-.5-.2-.8-.7-.7-1.2l.3-1.1c-2.8-1.2-4.8-4-4.8-7.2 0-2.3 1-4.4 2.7-5.8-.2-.5-.2-1 0-1.6.2-.7.9-1.2 1.6-1 .3.1.5.2.7.4.7-.6 1.5-1 2.4-1.2.3-1.1 1-2 1.9-2.6l-.7-.6zm.9 6.3c-2.5 0-4.6 2.1-4.6 4.6 0 1.8 1 3.3 2.6 4.1l.5-1.9c-.5-.5-.8-1.3-.8-2.2 0-.3 0-.6.1-.9l2.5-.6 1.6 5.5c1.6-.7 2.7-2.2 2.7-4 0-2.5-2.1-4.6-4.6-4.6zm-.4 2.4l-2.1.5c.3-.9 1.1-1.5 2.1-1.5.7 0 1.3.3 1.7.8l-1.7.2z"/></svg>';

const netease = {
  qrKey: null,
  pollTimer: null,
  loggedIn: false,
  account: null,
  syncing: false,
};

function stopQrPoll() {
  if (netease.pollTimer) { clearInterval(netease.pollTimer); netease.pollTimer = null; }
}

function renderNeteaseSettings(account) {
  netease.account = account && account.logged_in ? account : null;
  netease.loggedIn = !!netease.account;

  const avatarEl = $('set-acct-avatar');
  const nameEl = $('set-acct-name');
  const vipEl = $('set-acct-vip');
  const subEl = $('set-acct-sub');
  const loginBtn = $('set-acct-login');
  const actionsEl = $('set-acct-actions');
  const syncBtn = $('set-acct-sync');
  const tbBtn = $('tb-account');
  const tbAvatar = $('tb-acct-avatar');
  const tbName = $('tb-acct-name');
  const tbVip = $('tb-acct-vip');
  const miniSvg = '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor"><path d="M11.5 2.2c.4-.1.8.1 1 .5.2.4.1.9-.3 1.2-.8.6-1.3 1.4-1.5 2.4.5-.2 1.1-.3 1.7-.3 3.9 0 7.1 3.2 7.1 7.1 0 2.4-1.2 4.6-3.1 5.9.2.5.2 1.1 0 1.7-.2.7-.9 1.1-1.6 1-.3 0-.6-.2-.8-.4-.7.2-1.5.3-2.3.3-.6 0-1.2-.1-1.8-.2l-.4 1.2c-.1.4-.5.7-.9.7h-.3c-.5-.2-.8-.7-.7-1.2l.3-1.1c-2.8-1.2-4.8-4-4.8-7.2 0-2.3 1-4.4 2.7-5.8-.2-.5-.2-1 0-1.6.2-.7.9-1.2 1.6-1 .3.1.5.2.7.4.7-.6 1.5-1 2.4-1.2.3-1.1 1-2 1.9-2.6l-.7-.6zm.9 6.3c-2.5 0-4.6 2.1-4.6 4.6 0 1.8 1 3.3 2.6 4.1l.5-1.9c-.5-.5-.8-1.3-.8-2.2 0-.3 0-.6.1-.9l2.5-.6 1.6 5.5c1.6-.7 2.7-2.2 2.7-4 0-2.5-2.1-4.6-4.6-4.6zm-.4 2.4l-2.1.5c.3-.9 1.1-1.5 2.1-1.5.7 0 1.3.3 1.7.8l-1.7.2z"/></svg>';

  if (!nameEl) return;
  if (netease.loggedIn) {
    const a = netease.account;
    if (a.avatar) {
      avatarEl.innerHTML = `<img src="${esc(a.avatar)}?param=120y120" alt="" onerror="this.parentElement.innerHTML='${NETEASE_SVG.replace(/'/g, '&#39;')}'">`;
      if (tbAvatar) tbAvatar.innerHTML = `<img src="${esc(a.avatar)}?param=48y48" alt="" onerror="this.parentElement.innerHTML='${miniSvg.replace(/'/g, '&#39;')}'">`;
    } else {
      avatarEl.innerHTML = NETEASE_SVG;
      if (tbAvatar) tbAvatar.innerHTML = miniSvg;
    }
    nameEl.textContent = a.nickname || t('set.acct.logged_sub_plain');
    vipEl.classList.toggle('hidden', !(a.vip_type > 0));
    subEl.textContent = a.user_id ? t('set.acct.logged_sub', { uid: a.user_id }) : t('set.acct.logged_sub_plain');
    loginBtn.classList.add('hidden');
    actionsEl.classList.remove('hidden');
    if (syncBtn) {
      syncBtn.disabled = netease.syncing;
      syncBtn.textContent = netease.syncing ? t('set.acct.syncing') : t('set.acct.sync_btn');
    }
    if (tbBtn && tbName && tbVip) {
      tbBtn.classList.add('logged-in');
      tbName.textContent = a.nickname || t('set.acct.logged_sub_plain');
      tbVip.classList.toggle('hidden', !(a.vip_type > 0));
      tbBtn.setAttribute('data-tip', `${t('set.nav.account')}: ${a.nickname || ''}`);
    }
  } else {
    avatarEl.innerHTML = NETEASE_SVG;
    nameEl.textContent = t('set.acct.not_logged');
    vipEl.classList.add('hidden');
    subEl.textContent = t('set.acct.not_logged_sub');
    loginBtn.classList.remove('hidden');
    actionsEl.classList.add('hidden');
    if (tbBtn && tbAvatar && tbName && tbVip) {
      tbBtn.classList.remove('logged-in');
      tbAvatar.innerHTML = miniSvg;
      tbName.textContent = t('set.acct.not_logged_short');
      tbVip.classList.add('hidden');
      tbBtn.setAttribute('data-tip', t('set.acct.not_logged'));
    }
  }
}

function drawQr(text) {
  const canvas = $('qr-canvas');
  try {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const size = canvas.width;
    const cell = Math.floor(size / count);
    const offset = Math.floor((size - cell * count) / 2);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          ctx.fillRect(offset + c * cell, offset + r * cell, cell, cell);
        }
      }
    }
  } catch (e) {
    console.warn('qr draw failed', e);
  }
}

async function startQrLogin() {
  stopQrPoll();
  $('qr-refresh').classList.add('hidden');
  $('qr-success').classList.add('hidden');
  $('qr-status').classList.remove('hidden');
  $('qr-status').textContent = t('qr.fetching');
  $('qr-canvas').style.opacity = '.25';
  try {
    const key = await TAURI_CORE.invoke('netease_qr_key');
    netease.qrKey = key;
    drawQr(`https://music.163.com/login?codekey=${key}`);
    $('qr-canvas').style.opacity = '1';
    $('qr-status').textContent = t('qr.scan');
    const started = Date.now();
    netease.pollTimer = setInterval(async () => {
      if (Date.now() - started > 5 * 60 * 1000) {
        stopQrPoll();
        $('qr-status').classList.add('hidden');
        $('qr-refresh').classList.remove('hidden');
        return;
      }
      try {
        const res = await TAURI_CORE.invoke('netease_qr_check', { key: netease.qrKey });
        if (res.code === 800) {
          stopQrPoll();
          $('qr-status').classList.add('hidden');
          $('qr-refresh').classList.remove('hidden');
        } else if (res.code === 802) {
          $('qr-status').textContent = t('qr.scanned');
        } else if (res.code === 803) {
          stopQrPoll();
          $('qr-status').classList.add('hidden');
          $('qr-success').classList.remove('hidden');
          const acct = await TAURI_CORE.invoke('netease_account');
          $('qr-success-name').textContent = acct.nickname || '登录成功';
          renderNeteaseSettings(acct);
          toast(`网易云已登录: ${acct.nickname}`, 'ok');
          setTimeout(async () => {
            closeQrModal();
            await syncNeteaseLibrary();
          }, 1200);
        }
      } catch (e) {
        console.warn('qr check err', e);
      }
    }, 2000);
  } catch (e) {
    $('qr-status').textContent = `获取失败: ${e.message || e}`;
  }
}

function closeQrModal() {
  stopQrPoll();
  $('qr-mask').classList.add('hidden');
}

async function loadNeteaseAccount() {
  if (!TAURI_CORE) return;
  try {
    const acct = await TAURI_CORE.invoke('netease_account');
    renderNeteaseSettings(acct);
    if (acct.logged_in && !localStorage.getItem('music-player-wy-synced')) {
      localStorage.setItem('music-player-wy-synced', '1');
      syncNeteaseLibrary();
    }
  } catch {
    renderNeteaseSettings(null);
  }
}

/* 把网易云歌单/收藏合并进本地曲库: 收藏并入 favorites, 同名歌单合并 */
async function syncNeteaseLibrary() {
  if (netease.syncing) return;
  netease.syncing = true;
  renderNeteaseSettings(netease.account);
  let favCount = 0, plCount = 0, songCount = 0;
  try {
    const pls = await TAURI_CORE.invoke('netease_user_playlists');
    if (!pls.length) throw new Error('没有可同步的歌单');
    const favPl = pls[0];
    const favTracks = await TAURI_CORE.invoke('netease_playlist_tracks', { playlistId: favPl.id });
    for (const t of favTracks) {
      if (!state.library.favorites.some(x => srcKey(x) === srcKey(t))) {
        state.library.favorites.push(cleanSongForLib(t));
        favCount++;
      }
    }
    for (const pl of pls.slice(1)) {
      if (!pl.name || pl.track_count === 0) continue;
      let local = state.library.playlists.find(p => p.name === pl.name);
      if (!local) {
        local = {
          id: `wy-${pl.id}`,
          name: pl.name,
          songs: [],
        };
        state.library.playlists.push(local);
        plCount++;
      }
      const tracks = await TAURI_CORE.invoke('netease_playlist_tracks', { playlistId: pl.id });
      for (const t of tracks) {
        if (!local.songs.some(x => srcKey(x) === srcKey(t))) {
          local.songs.push(cleanSongForLib(t));
          songCount++;
        }
      }
    }
    await persistLibrary();
    localStorage.setItem('music-player-wy-synced', '1');
    renderSidebar();
    renderCurrentView();
    toast(`同步完成: 收藏 +${favCount}, 新歌单 ${plCount} 个, 歌单曲目 +${songCount}`, 'ok');
  } catch (e) {
    toast(`同步失败: ${e.message || e}`, 'bad');
  } finally {
    netease.syncing = false;
    renderNeteaseSettings(netease.account);
  }
}

$('set-acct-login').addEventListener('click', () => {
  if (!TAURI_CORE) return;
  $('qr-mask').classList.remove('hidden');
  startQrLogin();
});
$('set-acct-rescan').addEventListener('click', () => {
  if (!TAURI_CORE) return;
  $('qr-mask').classList.remove('hidden');
  startQrLogin();
});
$('set-acct-sync').addEventListener('click', () => syncNeteaseLibrary());
$('set-acct-logout').addEventListener('click', async () => {
  if (!TAURI_CORE) return;
  try {
    await TAURI_CORE.invoke('netease_logout');
    renderNeteaseSettings(null);
    toast('已退出网易云登录', 'ok');
  } catch (err) {
    toast(`退出失败: ${err.message || err}`, 'bad');
  }
});
$('qr-cancel').addEventListener('click', closeQrModal);
$('qr-refresh-btn').addEventListener('click', startQrLogin);
$('qr-mask').addEventListener('click', e => {
  if (e.target === $('qr-mask')) closeQrModal();
});

/* ---------- MCP 点歌服务桥接 (开关与状态统一收口至设置页) ---------- */
const mcpEnabled = () => localStorage.getItem('music-player-mcp') !== 'off';

function mcpRequestSong(song) {
  const key = srcKey(song);
  const existing = state.queue.findIndex(x => srcKey(x) === key);
  if (existing >= 0) {
    playIndex(existing);
    toast(`MCP 点歌: ${song.name}`, 'ok');
    return;
  }
  const at = Math.max(0, state.index) + 1;
  state.queue.splice(at, 0, song);
  savePref();
  playIndex(at);
  toast(`MCP 点歌: ${song.name}`, 'ok');
}

function mcpQueueAdd(song) {
  if (state.queue.some(x => srcKey(x) === srcKey(song))) {
    toast(`「${song.name}」已在队列中`);
    return;
  }
  state.queue.push(song);
  savePref();
  renderQueueDrawer();
  toast(`MCP 加队列: ${song.name}`, 'ok');
}

function mcpControl(payload) {
  const action = payload && payload.action;
  if (action === 'volume') {
    const v = Math.min(100, Math.max(0, Number(payload.value || 0)));
    audio.volume = v / 100;
    if (audio.volume > 0) state.lastVol = audio.volume;
    syncVolumeUi();
    savePref();
    return;
  }
  switch (action) {
    case 'play':
      if (!audio.src && state.queue.length) playIndex(Math.max(0, state.index));
      else audio.play().catch(() => {});
      break;
    case 'pause': audio.pause(); break;
    case 'toggle': $('btn-play').click(); break;
    case 'next': { const n = nextIndex(1); if (n >= 0) playIndex(n); break; }
    case 'prev': playIndex(state.index - 1); break;
    case 'seek':
      if (isFinite(audio.duration)) {
        audio.currentTime = Math.min(audio.duration, Math.max(0, Number(payload.value || 0)));
      }
      break;
    case 'set_mode':
      if (['order', 'one', 'shuffle', 'stop'].includes(payload.value)) {
        state.mode = payload.value;
        syncModeUi();
        savePref();
      }
      break;
    case 'clear_queue':
      $('qd-clear').click();
      break;
    case 'favorite_current': {
      const s = curSong();
      if (s) toggleFavorite(s).catch(() => {});
      break;
    }
    case 'sleep_timer':
      setSleepTimer(Number(payload.minutes || 0), !!payload.after_track);
      break;
    case 'eq':
      if (typeof payload.enabled === 'boolean') toggleFx(payload.enabled);
      if (payload.preset && EQ_PRESETS[payload.preset]) {
        fx.preset = payload.preset;
        fx.gains = [...EQ_PRESETS[fx.preset].gains];
        if (fx.on && actx) applyFxGainAll();
        saveFxPref();
        renderFxPanel();
      }
      break;
    case 'play_playlist': {
      const tgt = String(payload.target || '').trim();
      const append = !!payload.append;
      let songs = [];
      let title = tgt;
      if (tgt === 'favorites' || tgt === '我喜欢的') {
        songs = state.library.favorites || [];
        title = t('fav.title');
      } else if (tgt === 'downloads' || tgt === '本地下载') {
        songs = state.downloads.map(localDownloadToSong);
        title = t('dl.title');
      } else {
        const pl = state.library.playlists.find(p => p.id === tgt || p.name === tgt || p.name.toLowerCase().includes(tgt.toLowerCase()));
        if (pl) { songs = pl.songs; title = pl.name; }
      }
      if (songs.length) {
        if (append) queueSongsList(songs);
        else playFromList(songs, 0, title);
      }
      break;
    }
    case 'mini_mode':
      toggleMiniMode(!!payload.value);
      break;
  }
}

function songForMcp(s) {
  if (!s) return null;
  return { id: s.id, name: s.name, artist: s.artist, album: s.album || '', source: s.source || 'netease' };
}

let mcpLastPush = 0;
function pushPlaybackState() {
  if (!TAURI_CORE) return;
  const now = Date.now();
  if (now - mcpLastPush < 800) return;
  mcpLastPush = now;
  const sleepRem = typeof sleepState !== 'undefined' && sleepState.endMs
    ? Math.max(0, Math.round((sleepState.endMs - now) / 1000))
    : (typeof sleepState !== 'undefined' && sleepState.afterTrack ? -1 : 0);
  TAURI_CORE.invoke('report_playback_state', {
    state: {
      song: songForMcp(curSong()),
      playing: !audio.paused,
      position: audio.currentTime || 0,
      duration: isFinite(audio.duration) ? audio.duration : 0,
      volume: Math.round(audio.volume * 100),
      queue: state.queue.map(songForMcp),
      index: state.index,
      mode: state.mode,
      sleep_remaining_sec: sleepRem,
      stats: getStatsSummary(),
    },
  }).catch(() => {});
}

let mcpAlive = false;
let mcpPort = 8766;

function renderMcpSettings() {
  const on = mcpEnabled();
  const toggle = $('set-mcp-toggle');
  const badge = $('set-mcp-badge');
  const urlEl = $('set-mcp-url');
  if (toggle) toggle.checked = on;
  if (urlEl) urlEl.textContent = `http://127.0.0.1:${mcpPort}/mcp`;
  if (badge) {
    badge.className = 'mcp-status-badge' + (on ? (mcpAlive ? ' ok' : ' bad') : '');
    badge.textContent = !on ? t('set.mcp.off') : (mcpAlive ? t('set.mcp.on', { port: mcpPort }) : t('set.mcp.err'));
  }
}

async function mcpInit() {
  if (!TAURI_CORE) { renderMcpSettings(); return; }
  try {
    const st = await TAURI_CORE.invoke('mcp_status');
    mcpPort = st.port || 8766;
    if (!mcpEnabled()) {
      await TAURI_CORE.invoke('mcp_set_enabled', { enabled: false });
      mcpAlive = false;
    } else {
      mcpAlive = true;
    }
  } catch { mcpAlive = false; }
  renderMcpSettings();
}

$('set-mcp-toggle').addEventListener('change', async () => {
  if (!TAURI_CORE) return;
  const next = $('set-mcp-toggle').checked;
  localStorage.setItem('music-player-mcp', next ? 'on' : 'off');
  try {
    await TAURI_CORE.invoke('mcp_set_enabled', { enabled: next });
    mcpAlive = next;
  } catch (e) {
    toast(`切换失败: ${e.message || e}`, 'bad');
  }
  renderMcpSettings();
});

$('set-mcp-copy').addEventListener('click', async () => {
  const text = `http://127.0.0.1:${mcpPort}/mcp`;
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制 MCP 服务地址', 'ok');
  } catch {
    toast(text);
  }
});

if (window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.listen) {
  window.__TAURI__.event.listen('mcp-req-play', ev => {
    const song = ev && ev.payload && ev.payload.song;
    if (song && song.id != null) mcpRequestSong(song);
  }).catch(() => {});
  window.__TAURI__.event.listen('mcp-req-queue', ev => {
    const song = ev && ev.payload && ev.payload.song;
    if (song && song.id != null) mcpQueueAdd(song);
  }).catch(() => {});
  window.__TAURI__.event.listen('mcp-req-control', ev => {
    mcpControl(ev && ev.payload);
  }).catch(() => {});
  window.__TAURI__.event.listen('mcp-req-list', ev => {
    const p = ev && ev.payload;
    if (!p || !Array.isArray(p.songs) || !p.songs.length) return;
    if (p.append) queueSongsList(p.songs);
    else playFromList(p.songs, 0, p.name || 'MCP');
  }).catch(() => {});
  window.__TAURI__.event.listen('mcp-state-changed', ev => {
    const p = ev && ev.payload;
    mcpAlive = !!(p && p.enabled);
    if (p && p.error) toast(`MCP 服务异常: ${p.error}`, 'bad');
    renderMcpSettings();
  }).catch(() => {});
}

/* ---------- 设置弹窗 (参考 Aulos 双栏导航 + Win11 分组卡片) ---------- */
function switchSettingsSection(sec) {
  const valid = ['account', 'mcp', 'appearance', 'download', 'about'].includes(sec) ? sec : 'account';
  $('sp-title').textContent = t(`set.meta.${valid}.t`);
  $('sp-desc').textContent = t(`set.meta.${valid}.d`);
  document.querySelectorAll('#sp-nav .sp-nav-item').forEach(btn => {
    btn.classList.toggle('on', btn.dataset.section === valid);
  });
  document.querySelectorAll('#settings-page .sp-section-body').forEach(body => {
    body.classList.toggle('hidden', body.dataset.section !== valid);
  });
  if (valid === 'download') renderDownloadSettings();
  if (valid === 'mcp') renderMcpSettings();
  if (valid === 'account') renderNeteaseSettings(netease.account);
}

function openSettings(sec) {
  $('settings-modal').classList.remove('hidden');
  $('btn-settings').classList.add('active');
  if (sec) switchSettingsSection(sec);
  else {
    const cur = document.querySelector('#sp-nav .sp-nav-item.on');
    switchSettingsSection((cur && cur.dataset.section) || 'account');
  }
}

function closeSettings() {
  $('settings-modal').classList.add('hidden');
  $('btn-settings').classList.remove('active');
}

$('btn-settings').addEventListener('click', () => openSettings());
$('tb-account').addEventListener('click', () => openSettings('account'));
$('btn-settings-close').addEventListener('click', closeSettings);

/* ---------- Win11 风格可折叠侧栏 + 所有侧栏点击外部自动收起 ---------- */
(() => {
  const sb = $('sidebar');
  const btn = $('btn-side-toggle');
  if (!sb || !btn) return;
  const KEY = 'music-player-side-collapsed';
  const apply = collapsed => {
    sb.classList.toggle('collapsed', collapsed);
    btn.setAttribute('data-tip', collapsed ? t('side.toggle.expand') : t('side.toggle.collapse'));
  };
  apply(localStorage.getItem(KEY) === '1');
  btn.addEventListener('click', e => {
    e.stopPropagation();
    const next = !sb.classList.contains('collapsed');
    localStorage.setItem(KEY, next ? '1' : '0');
    apply(next);
  });
  const plExpandBtn = $('btn-side-pl-expand');
  if (plExpandBtn) {
    plExpandBtn.addEventListener('click', e => {
      e.stopPropagation();
      localStorage.setItem(KEY, '0');
      apply(false);
    });
  }

  // 点击右侧抽屉外部区域时自动收起 (左侧导航栏仅由 ☰ 按钮手动切换折叠)
  document.addEventListener('click', e => {
    const target = e.target;
    if (!target || !document.contains(target)) return;
    if (target.closest('#settings-modal, #modal-mask, #qr-mask, #pl-menu, #fx-panel, #vol-pop')) return;

    const qd = $('queue-drawer');
    if (qd && !qd.classList.contains('hidden') && !target.closest('#queue-drawer') && !target.closest('#btn-queue')) {
      toggleQueueDrawer(false);
    }
    const cd = $('comment-drawer');
    if (cd && !cd.classList.contains('hidden') && !target.closest('#comment-drawer') && !target.closest('#dock-comments') && !target.closest('[data-act="comments"]')) {
      closeCommentsDrawer();
    }
  });
  if (I18n) {
    I18n.onChange(() => {
      btn.setAttribute('data-tip', sb.classList.contains('collapsed') ? t('side.toggle.expand') : t('side.toggle.collapse'));
    });
  }
})();
$('settings-modal').addEventListener('click', e => {
  if (e.target === $('settings-modal')) closeSettings();
});
$('sp-nav').addEventListener('click', e => {
  const btn = e.target.closest('.sp-nav-item');
  if (btn && btn.dataset.section) switchSettingsSection(btn.dataset.section);
});

function renderDownloadSettings() {
  const pathEl = $('set-dl-path');
  const statsEl = $('set-lib-stats');
  if (pathEl) pathEl.textContent = state.dlDir || state.defaultDlDir || t('dl.default_dir');
  if (statsEl) {
    statsEl.textContent = t('set.dl.stats_v', {
      fav: state.library.favorites.length,
      pl: state.library.playlists.length,
      dl: state.downloads.length,
    });
  }
}

$('set-dl-change').addEventListener('click', () => pickDownloadDir());
$('set-dl-open').addEventListener('click', () => openDownloadDir());

/* 设置页外观 (主题 + 强调色, 复用 HubTheme 引擎) */
function initAppearanceSettings() {
  const PRESETS = [
    { id: '', dot: '#845ec2', title: '鸢尾紫 (#845EC2)' },
    { id: 'coral', dot: '#ff6f91', title: '珊瑚粉 (#FF6F91)' },
    { id: 'blue', dot: '#6aa6ff', title: '天蓝' },
    { id: 'violet', dot: '#8b80f9', title: '霓虹紫' },
    { id: 'green', dot: '#00c9a7', title: '翡翠绿' },
    { id: 'gold', dot: '#c9972e', title: '琥珀金' },
  ];
  const dotsBox = $('set-accent-dots');
  const rgbPick = $('set-accent-rgb');
  const hexBox = $('set-accent-hex');
  const themeSeg = $('set-theme-seg');

  dotsBox.innerHTML = PRESETS.map(p =>
    `<button class="accent-dot" type="button" data-accent="${p.id}" style="--dot:${p.dot}" data-tip="${p.title}"></button>`
  ).join('');

  const syncAppearance = () => {
    const mode = HubTheme.getMode();
    themeSeg.querySelectorAll('.seg').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    const curAccent = document.documentElement.dataset.accent || '';
    const custom = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    const hasInline = !!document.documentElement.style.getPropertyValue('--accent');
    dotsBox.querySelectorAll('.accent-dot').forEach(d => {
      d.classList.toggle('sel', !hasInline && (d.dataset.accent || '') === curAccent);
    });
    if (/^#[0-9a-f]{6}$/i.test(custom)) {
      rgbPick.value = custom;
      hexBox.value = hasInline ? custom : '';
    }
  };

  themeSeg.addEventListener('click', e => {
    const b = e.target.closest('.seg');
    if (!b || !b.dataset.mode) return;
    HubTheme.setMode(b.dataset.mode);
  });
  dotsBox.addEventListener('click', e => {
    const d = e.target.closest('.accent-dot');
    if (!d) return;
    HubTheme.setAccent(d.dataset.accent || '');
  });
  rgbPick.addEventListener('input', () => {
    hexBox.value = rgbPick.value;
    HubTheme.setCustomRgb(rgbPick.value);
  });
  hexBox.addEventListener('input', () => {
    const v = hexBox.value.trim();
    if (/^#?[0-9a-f]{6}$/i.test(v)) {
      const hex = v.startsWith('#') ? v : '#' + v;
      rgbPick.value = hex;
      HubTheme.setCustomRgb(hex);
    }
  });
  hexBox.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !HubTheme.setCustomRgb(hexBox.value.trim())) {
      toast('颜色格式错误，例: #2d72d2', 'bad');
    }
  });

  let appearanceHydrating = false;
  const persistAppearance = () => {
    if (appearanceHydrating || !TAURI_CORE) return;
    const mode = HubTheme.getMode();
    const accent = document.documentElement.dataset.accent || '';
    const inlineAccent = document.documentElement.style.getPropertyValue('--accent').trim();
    const rgb = inlineAccent ? (localStorage.getItem('hub.accentRgb.home') || inlineAccent) : null;
    TAURI_CORE.invoke('save_appearance', { mode, accent, rgb }).catch(() => {});
  };

  HubTheme.onChange(() => {
    syncAppearance();
    persistAppearance();
  });
  syncAppearance();

  if (TAURI_CORE) {
    TAURI_CORE.invoke('load_appearance').then(saved => {
      if (!saved || typeof saved !== 'object') return;
      appearanceHydrating = true;
      try {
        if (saved.mode && saved.mode !== HubTheme.getMode()) {
          HubTheme.setMode(saved.mode);
        }
        if (saved.rgb) {
          HubTheme.setCustomRgb(saved.rgb);
        } else if (typeof saved.accent === 'string') {
          HubTheme.setAccent(saved.accent);
        }
      } finally {
        appearanceHydrating = false;
      }
      syncAppearance();
    }).catch(() => {});
  }

  /* 语言切换 (中文 / English) */
  const langSeg = $('set-lang-seg');
  if (langSeg && I18n) {
    const syncLang = () => {
      const cur = I18n.getLang();
      langSeg.querySelectorAll('.seg').forEach(b => {
        b.classList.toggle('active', b.dataset.lang === cur);
      });
    };
    langSeg.addEventListener('click', e => {
      const b = e.target.closest('.seg');
      if (!b || !b.dataset.lang) return;
      I18n.setLang(b.dataset.lang);
      syncLang();
    });
    I18n.onChange(() => {
      syncLang();
      syncModeUi();
      syncVolumeUi();
      syncDockSongOps();
      renderSidebar();
      renderCurrentView();
      renderQueueDrawer();
      renderNeteaseSettings(netease.account);
      renderMcpSettings();
      renderDownloadSettings();
      if (!curSong()) {
        $('cur-title').textContent = t('dock.idle_title');
        $('cur-artist').textContent = t('dock.idle_artist');
      }
      if ($('fx-presets')) {
        $('fx-presets').innerHTML = Object.entries(EQ_PRESETS).map(([k]) =>
          `<button class="fx-preset${k === fx.preset ? ' active' : ''}" data-preset="${k}" type="button">${esc(t('fx.p.' + k))}</button>`
        ).join('');
      }
      const curSec = document.querySelector('#sp-nav .sp-nav-item.on');
      if (curSec) switchSettingsSection(curSec.dataset.section);
      if (!$('comment-drawer').classList.contains('hidden')) renderCommentsBody();
    });
    I18n.applyDom();
    syncModeUi();
    syncVolumeUi();
    syncDockSongOps();
    syncLang();
  }
}

// 播放状态变化时上报 (节流 800ms), 播放中每秒推送一次进度
['play', 'pause', 'ended', 'loadedmetadata'].forEach(ev =>
  audio.addEventListener(ev, pushPlaybackState)
);
setInterval(() => { if (!audio.paused) pushPlaybackState(); }, 1000);
const _origPush1 = addToQueue;
addToQueue = function (song) { _origPush1(song); pushPlaybackState(); };

initAppearanceSettings();
initFxPanel();
renderFxPanel();
tryHookFx();
loadNeteaseAccount();
mcpInit();

/* ============================================================
 * 新增进阶体验: 听歌统计 / SMTC 媒体键 / 沉浸歌词+频谱 / 睡眠定时 / 迷你模式 / 每日推荐与 FM
 * ============================================================ */

/* ---------- 1. 本地听歌统计 ---------- */
const STATS_KEY = 'lyra-stats';
const stats = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(STATS_KEY) || '{}');
    return {
      totalSec: Number(raw.totalSec || 0),
      totalPlays: Number(raw.totalPlays || 0),
      songs: raw.songs && typeof raw.songs === 'object' ? raw.songs : {},
      artists: raw.artists && typeof raw.artists === 'object' ? raw.artists : {},
    };
  } catch {
    return { totalSec: 0, totalPlays: 0, songs: {}, artists: {} };
  }
})();

function saveStats() {
  try { localStorage.setItem(STATS_KEY, JSON.stringify(stats)); } catch {}
}

function recordTrackPlay(song) {
  if (!song || !song.name) return;
  stats.totalPlays += 1;
  const k = srcKey(song);
  if (!stats.songs[k]) stats.songs[k] = { name: song.name, artist: song.artist || '', count: 0 };
  stats.songs[k].count += 1;
  const artist = (song.artist || '').split('/')[0].trim();
  if (artist && artist !== '未知歌手') {
    stats.artists[artist] = (stats.artists[artist] || 0) + 1;
  }
  saveStats();
  renderStatsSettings();
}

function getStatsSummary() {
  const topSongs = Object.values(stats.songs)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);
  const topArtists = Object.entries(stats.artists)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, count]) => ({ name, count }));
  return {
    total_minutes: Math.round(stats.totalSec / 60),
    total_plays: stats.totalPlays,
    top_songs: topSongs,
    top_artists: topArtists,
  };
}

function renderStatsSettings() {
  const sumEl = $('set-stats-summary');
  const topEl = $('set-stats-top');
  if (!sumEl || !topEl) return;
  const s = getStatsSummary();
  sumEl.textContent = t('stats.summary', { min: s.total_minutes, plays: s.total_plays });
  if (s.top_songs.length) {
    topEl.textContent = t('stats.top_songs', {
      list: s.top_songs.slice(0, 3).map(x => `${x.name} (${x.count})`).join(' · '),
    });
  } else {
    topEl.textContent = t('stats.empty');
  }
}

setInterval(() => {
  if (!audio.paused && curSong()) {
    stats.totalSec += 5;
    saveStats();
  }
}, 5000);

if ($('set-stats-reset')) {
  $('set-stats-reset').addEventListener('click', () => {
    stats.totalSec = 0;
    stats.totalPlays = 0;
    stats.songs = {};
    stats.artists = {};
    saveStats();
    renderStatsSettings();
    toast('听歌统计已清空', 'ok');
  });
}
renderStatsSettings();

/* ---------- 2. Windows SMTC 系统媒体控制 (MediaSession API) ---------- */
function syncMediaSession(song) {
  if (!('mediaSession' in navigator) || !song) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.name || 'Lyra',
      artist: song.artist || '',
      album: song.album || 'Lyra',
      artwork: song.pic ? [{ src: `${song.pic}?param=256y256`, sizes: '256x256', type: 'image/jpeg' }] : [],
    });
  } catch {}
}

if ('mediaSession' in navigator) {
  try {
    navigator.mediaSession.setActionHandler('play', () => smoothTogglePlay());
    navigator.mediaSession.setActionHandler('pause', () => smoothTogglePlay());
    navigator.mediaSession.setActionHandler('previoustrack', () => $('btn-prev').click());
    navigator.mediaSession.setActionHandler('nexttrack', () => $('btn-next').click());
    navigator.mediaSession.setActionHandler('seekto', details => {
      if (details && typeof details.seekTime === 'number' && isFinite(audio.duration)) {
        audio.currentTime = Math.min(audio.duration, Math.max(0, details.seekTime));
      }
    });
  } catch {}
}

/* ---------- 3. 沉浸式正在播放页 + 同步滚动歌词 + 实时频谱 ---------- */
const npState = {
  open: false,
  songKey: null,
  lines: [],          // [{ time, text, trans }]
  activeIdx: -1,
  showTrans: true,
  vizRaf: 0,
};

function parseLrcText(raw) {
  const map = new Map();
  if (!raw) return map;
  for (const line of raw.split(/\r?\n/)) {
    const matches = [...line.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
    if (!matches.length) continue;
    const text = line.replace(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g, '').trim();
    if (!text) continue;
    for (const m of matches) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const ms = m[3] ? parseInt(m[3].padEnd(3, '0'), 10) : 0;
      const time = Math.round((min * 60 + sec + ms / 1000) * 100) / 100;
      map.set(time, text);
    }
  }
  return map;
}

function renderLyricsList() {
  const box = $('np-lyrics');
  if (!box) return;
  if (!npState.lines.length) {
    box.innerHTML = `<div class="lrc-empty">${esc(t('np.no_lrc'))}</div>`;
    return;
  }
  box.innerHTML = npState.lines.map((l, i) =>
    `<div class="lrc-line${i === npState.activeIdx ? ' active' : ''}" data-lrc-t="${l.time}" data-lrc-i="${i}">` +
      `<div class="lrc-orig">${esc(l.text)}</div>` +
      (npState.showTrans && l.trans ? `<div class="lrc-trans">${esc(l.trans)}</div>` : '') +
    `</div>`
  ).join('');
}

function syncLyricsTime(curSec) {
  if (!npState.open || !npState.lines.length) return;
  let idx = -1;
  for (let i = 0; i < npState.lines.length; i++) {
    if (curSec + 0.15 >= npState.lines[i].time) idx = i;
    else break;
  }
  if (idx === npState.activeIdx) return;
  npState.activeIdx = idx;
  const box = $('np-lyrics');
  if (!box) return;
  box.querySelectorAll('.lrc-line.active').forEach(el => el.classList.remove('active'));
  if (idx >= 0) {
    const activeEl = box.querySelector(`.lrc-line[data-lrc-i="${idx}"]`);
    if (activeEl) {
      activeEl.classList.add('active');
      const targetTop = activeEl.offsetTop - box.clientHeight / 2 + activeEl.clientHeight / 2;
      box.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
    }
  }
}

const npCmState = {
  songKey: '',
  song: null,
  hot: [],
  latest: [],
  total: 0,
  offset: 0,
  more: false,
  loading: false,
  seq: 0,
};

function renderNpComments() {
  const body = $('np-cm-body');
  const totalEl = $('np-cm-total');
  if (!body) return;
  if (!npCmState.song || npCmState.song.source !== 'netease') {
    if (totalEl) totalEl.textContent = '';
    body.innerHTML = `<div class="cm-state">${esc(t('np.only_netease'))}</div>`;
    return;
  }
  if (totalEl) {
    totalEl.textContent = npCmState.total > 0 ? t('cm.total', { n: fmtCount(npCmState.total) }) : '';
  }
  if (npCmState.loading && !npCmState.hot.length && !npCmState.latest.length) {
    body.innerHTML = `<div class="cm-state">${esc(t('cm.loading'))}</div>`;
    return;
  }
  if (!npCmState.hot.length && !npCmState.latest.length) {
    body.innerHTML = `<div class="cm-state">${esc(t('cm.empty'))}</div>`;
    return;
  }
  let html = '';
  if (npCmState.hot.length) {
    html += `<div class="cm-sec-title">${esc(t('cm.hot', { n: npCmState.hot.length }))}</div>` +
      `<div class="cm-list">${npCmState.hot.map(commentItemHtml).join('')}</div>`;
  }
  if (npCmState.latest.length) {
    html += `<div class="cm-sec-title">${esc(t('cm.latest'))}</div>` +
      `<div class="cm-list">${npCmState.latest.map(commentItemHtml).join('')}</div>`;
  }
  if (npCmState.more) {
    html += `<button class="btn-ghost cm-more-btn" id="np-cm-more" type="button"${npCmState.loading ? ' disabled' : ''}>` +
      `${esc(npCmState.loading ? t('cm.more_loading') : t('cm.more'))}</button>`;
  }
  body.innerHTML = html;
}

async function fetchNpComments(append = false) {
  if (!TAURI_CORE || !npCmState.song || npCmState.song.source !== 'netease' || npCmState.loading) return;
  const seq = ++npCmState.seq;
  npCmState.loading = true;
  renderNpComments();
  try {
    const res = await TAURI_CORE.invoke('netease_comments', {
      id: String(npCmState.song.id),
      limit: 20,
      offset: append ? npCmState.offset : 0,
    });
    if (seq !== npCmState.seq) return;
    npCmState.total = res.total || 0;
    npCmState.more = !!res.more;
    if (append) {
      npCmState.latest = npCmState.latest.concat(res.comments || []);
    } else {
      npCmState.hot = res.hot_comments || [];
      npCmState.latest = res.comments || [];
    }
    npCmState.offset = npCmState.latest.length;
  } catch (e) {
    if (seq !== npCmState.seq) return;
    if (!append) {
      const body = $('np-cm-body');
      if (body) body.innerHTML = `<div class="cm-state">加载评论失败: ${esc(e.message || e)}</div>`;
      npCmState.loading = false;
      return;
    }
    toast(`加载更多失败: ${e.message || e}`, 'bad');
  }
  npCmState.loading = false;
  renderNpComments();
}

function loadNpCommentsFor(song) {
  if (!song || song.source !== 'netease') {
    npCmState.songKey = song ? srcKey(song) : '';
    npCmState.song = song || null;
    npCmState.hot = [];
    npCmState.latest = [];
    npCmState.total = 0;
    npCmState.offset = 0;
    npCmState.more = false;
    npCmState.loading = false;
    renderNpComments();
    return;
  }
  const key = srcKey(song);
  if (npCmState.songKey === key && (npCmState.hot.length || npCmState.latest.length || npCmState.loading)) {
    renderNpComments();
    return;
  }
  npCmState.songKey = key;
  npCmState.song = song;
  npCmState.hot = [];
  npCmState.latest = [];
  npCmState.total = 0;
  npCmState.offset = 0;
  npCmState.more = false;
  npCmState.loading = false;
  fetchNpComments(false);
}

async function syncNowPlayingSong(song) {
  const art = $('np-art');
  const title = $('np-title');
  const artist = $('np-artist');
  const box = $('np-lyrics');
  if (!art || !title || !artist || !box) return;
  if (!song) {
    title.textContent = t('dock.idle_title');
    artist.textContent = '';
    art.innerHTML = ICONS.playlist;
    npState.lines = [];
    renderLyricsList();
    loadNpCommentsFor(null);
    return;
  }
  title.textContent = song.name || '';
  artist.textContent = song.artist || '';
  if (song.pic) {
    art.innerHTML = `<img src="${esc(imgParam(song.pic, '320y320'))}" alt="" onerror="this.remove()">`;
  } else {
    art.innerHTML = ICONS.playlist;
    if (song.source === 'netease') ensureSongPic(song);
  }
  art.classList.toggle('spin', !audio.paused);
  loadNpCommentsFor(song);

  const key = srcKey(song);
  if (npState.songKey === key && npState.lines.length) return;
  const changed = npState.songKey !== key;
  npState.songKey = key;
  npState.lines = [];
  npState.activeIdx = -1;
  if (changed) {
    const npScroll = $('np-scroll');
    if (npScroll) npScroll.scrollTo({ top: 0, behavior: 'instant' });
    box.scrollTo({ top: 0, behavior: 'instant' });
  }

  if (song.source !== 'netease') {
    box.innerHTML = `<div class="lrc-empty">${esc(t('np.only_netease'))}</div>`;
    return;
  }
  box.innerHTML = `<div class="lrc-empty">${esc(t('np.loading_lrc'))}</div>`;
  if (!TAURI_CORE) return;
  try {
    const res = await TAURI_CORE.invoke('netease_lyric', { id: String(song.id) });
    if (npState.songKey !== key) return;
    const origMap = parseLrcText(res && res.lrc);
    const transMap = parseLrcText(res && res.tlyric);
    npState.lines = Array.from(origMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([time, text]) => ({ time, text, trans: transMap.get(time) || '' }));
    renderLyricsList();
    syncLyricsTime(audio.currentTime || 0);
  } catch {
    if (npState.songKey === key) {
      box.innerHTML = `<div class="lrc-empty">${esc(t('np.no_lrc'))}</div>`;
    }
  }
}

function drawVizFrame() {
  if (!npState.open) { npState.vizRaf = 0; return; }
  npState.vizRaf = requestAnimationFrame(drawVizFrame);
  const canvas = $('np-viz');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const bars = 28;
  const gap = 4;
  const bw = (w - gap * (bars - 1)) / bars;
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#845ec2';
  ctx.fillStyle = accent;

  let data = null;
  if (analyserNode && !audio.paused) {
    data = new Uint8Array(analyserNode.frequencyBinCount);
    analyserNode.getByteFrequencyData(data);
  }
  const now = performance.now() / 1000;
  for (let i = 0; i < bars; i++) {
    let v = 0.08;
    if (data && data.length) {
      const bin = Math.min(data.length - 1, Math.floor(i * (data.length * 0.72) / bars));
      v = Math.max(0.08, data[bin] / 255);
    } else if (!audio.paused) {
      v = 0.14 + 0.12 * Math.abs(Math.sin(now * 3.2 + i * 0.45));
    }
    const bh = Math.max(4, v * (h - 6));
    const x = i * (bw + gap);
    const y = h - bh;
    ctx.globalAlpha = 0.42 + v * 0.58;
    ctx.beginPath();
    ctx.roundRect(x, y, bw, bh, bw / 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function openNowPlaying() {
  const ov = $('np-overlay');
  if (!ov) return;
  npState.open = true;
  ov.classList.remove('hidden');
  const npScroll = $('np-scroll');
  if (npScroll) npScroll.scrollTo({ top: 0, behavior: 'instant' });
  syncNowPlayingSong(curSong());
  if (!npState.vizRaf) drawVizFrame();
}

function closeNowPlaying() {
  const ov = $('np-overlay');
  if (!ov) return;
  npState.open = false;
  ov.classList.add('hidden');
  if (npState.vizRaf) { cancelAnimationFrame(npState.vizRaf); npState.vizRaf = 0; }
}

$('dock-art').addEventListener('click', () => {
  if (npState.open) closeNowPlaying();
  else openNowPlaying();
});
$('np-close').addEventListener('click', closeNowPlaying);
$('np-tlyric-btn').addEventListener('click', () => {
  npState.showTrans = !npState.showTrans;
  $('np-tlyric-btn').classList.toggle('active-pill', npState.showTrans);
  renderLyricsList();
});
$('np-cm-btn').addEventListener('click', () => {
  const sec = $('np-comments-sec');
  if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
if ($('np-cm-body')) {
  $('np-cm-body').addEventListener('click', e => {
    const btn = e.target.closest('#np-cm-more');
    if (btn) {
      e.stopPropagation();
      fetchNpComments(true);
    }
  });
}
$('np-lyrics').addEventListener('click', e => {
  const line = e.target.closest('.lrc-line[data-lrc-t]');
  if (!line || !isFinite(audio.duration)) return;
  const sec = parseFloat(line.dataset.lrcT);
  if (isFinite(sec)) {
    audio.currentTime = Math.min(audio.duration, Math.max(0, sec));
    syncLyricsTime(audio.currentTime);
  }
});

/* ---------- 4. 睡眠定时器 ---------- */
function syncSleepUi() {
  const remEl = $('sleep-rem');
  const active = sleepState.afterTrack || sleepState.endMs > Date.now();
  if (sleepState.afterTrack) {
    if (remEl) remEl.textContent = t('sleep.after');
  } else if (sleepState.endMs > Date.now()) {
    const leftSec = Math.max(0, Math.ceil((sleepState.endMs - Date.now()) / 1000));
    if (remEl) remEl.textContent = fmtTime(leftSec);
  } else {
    if (remEl) remEl.textContent = '';
  }
  document.querySelectorAll('#sleep-opts .sleep-opt').forEach(b => {
    const m = parseInt(b.dataset.min, 10);
    const on = (m === -1 && sleepState.afterTrack) || (m === 0 && !active);
    b.classList.toggle('active', on);
  });
  syncDockMoreBtn();
  const moreMenu = $('dock-more-menu');
  if (moreMenu && !moreMenu.classList.contains('hidden')) renderDockMoreMenu();
}

function setSleepTimer(minutes, afterTrack = false) {
  if (sleepState.timer) { clearInterval(sleepState.timer); sleepState.timer = null; }
  sleepState.afterTrack = !!afterTrack;
  sleepState.endMs = (!afterTrack && minutes > 0) ? Date.now() + minutes * 60 * 1000 : 0;
  if (sleepState.endMs > 0) {
    sleepState.timer = setInterval(() => {
      if (Date.now() >= sleepState.endMs) {
        setSleepTimer(0, false);
        if (!audio.paused) smoothTogglePlay();
        toast('睡眠定时结束，已暂停播放', 'ok');
      } else {
        syncSleepUi();
      }
    }, 1000);
  }
  syncSleepUi();
  pushPlaybackState();
}

$('sleep-opts').addEventListener('click', e => {
  const b = e.target.closest('.sleep-opt');
  if (!b) return;
  const m = parseInt(b.dataset.min, 10);
  if (m === -1) {
    setSleepTimer(0, true);
  } else if (m === 0) {
    setSleepTimer(0, false);
  } else {
    setSleepTimer(m, false);
  }
  $('sleep-pop').classList.add('hidden');
  syncDockMoreBtn();
});
document.addEventListener('click', e => {
  const pop = $('sleep-pop');
  if (pop && !pop.classList.contains('hidden')
    && !e.target.closest('#sleep-pop')
    && !e.target.closest('#dock-more')
    && !e.target.closest('#dock-more-menu')) {
    pop.classList.add('hidden');
    syncDockMoreBtn();
  }
});

/* ---------- 5. 迷你置顶模式 ---------- */
let isMiniMode = false;
async function toggleMiniMode(force) {
  const next = typeof force === 'boolean' ? force : !isMiniMode;
  isMiniMode = next;
  document.documentElement.dataset.mini = next ? '1' : '0';
  const exitBtn = $('tb-mini-exit');
  if (exitBtn) exitBtn.hidden = !next;
  if (next) {
    closeNowPlaying();
    toggleQueueDrawer(false);
    closeCommentsDrawer();
  }
  if (TAURI_CORE) {
    try { await TAURI_CORE.invoke('set_mini_mode', { on: next }); } catch {}
  }
}
$('tb-mini-exit').addEventListener('click', () => toggleMiniMode(false));

/* ---------- 6. 每日推荐 & 私人漫游 FM ---------- */
$('btn-daily-rec').addEventListener('click', async () => {
  if (!TAURI_CORE) return;
  try {
    const songs = await TAURI_CORE.invoke('netease_daily_recommend');
    if (!songs.length) { toast('今日暂无推荐歌曲'); return; }
    state.lastSearch = { kw: t('rec.daily.t'), src: 'netease', list: songs };
    renderCurrentView();
    toast(`${t('rec.daily.t')}: ${songs.length} 首`, 'ok');
  } catch (e) {
    toast(String(e.message || e), 'bad');
  }
});

$('btn-personal-fm').addEventListener('click', async () => {
  if (!TAURI_CORE) return;
  try {
    const songs = await TAURI_CORE.invoke('netease_personal_fm');
    if (!songs.length) { toast('未获取到漫游歌曲'); return; }
    playFromList(songs, 0, t('rec.fm.t'));
    toast(`${t('rec.fm.t')}: ${songs[0].name}`, 'ok');
  } catch (e) {
    toast(String(e.message || e), 'bad');
  }
});

if (I18n) {
  I18n.onChange(() => {
    renderStatsSettings();
    syncSleepUi();
    renderNpComments();
  });
}

/* ---------- 7. 应用内自动更新 (tauri-plugin-updater) ---------- */
const updState = { phase: 'idle', latestVer: '', poll: null };

async function initAppVersion() {
  if (!TAURI_CORE) return;
  try {
    const v = await TAURI_CORE.invoke('app_version');
    const tag = $('upd-ver-tag');
    if (tag && v) tag.textContent = `v${v}`;
  } catch {}
}

async function runCheckUpdate(silent = false) {
  if (!TAURI_CORE) return;
  const checkBtn = $('btn-check-update');
  const applyBtn = $('btn-apply-update');
  const desc = $('upd-desc');
  if (checkBtn) checkBtn.disabled = true;
  if (!silent && desc) desc.textContent = t('upd.checking');
  try {
    const res = await TAURI_CORE.invoke('check_update');
    if (res && res.hasUpdate && res.version) {
      updState.phase = 'found';
      updState.latestVer = res.version;
      if (desc) desc.textContent = t('upd.found', { v: res.version });
      if (applyBtn) {
        applyBtn.textContent = t('upd.download');
        applyBtn.classList.remove('hidden');
        applyBtn.disabled = false;
      }
      if (silent) toast(t('upd.toast_found', { v: res.version }), 'ok');
    } else {
      updState.phase = 'latest';
      const cur = (res && res.currentVersion) || '1.0.1';
      if (!silent && desc) desc.textContent = t('upd.latest', { v: cur });
      if (applyBtn) applyBtn.classList.add('hidden');
    }
  } catch (e) {
    if (!silent && desc) desc.textContent = t('upd.fail', { e: e.message || e });
  }
  if (checkBtn) checkBtn.disabled = false;
}

function startUpdatePoll() {
  if (updState.poll) clearInterval(updState.poll);
  updState.poll = setInterval(async () => {
    if (!TAURI_CORE) return;
    try {
      const st = await TAURI_CORE.invoke('update_status');
      const desc = $('upd-desc');
      const applyBtn = $('btn-apply-update');
      if (st.phase === 1) {
        const pct = st.total > 0 ? Math.min(99, Math.round((st.received / st.total) * 100)) : 0;
        if (desc) desc.textContent = t('upd.downloading', { pct });
      } else if (st.phase === 4) {
        clearInterval(updState.poll);
        updState.poll = null;
        updState.phase = 'ready';
        if (desc) desc.textContent = t('upd.ready');
        if (applyBtn) {
          applyBtn.textContent = t('upd.install');
          applyBtn.disabled = false;
          applyBtn.classList.remove('hidden');
        }
        toast(t('upd.ready'), 'ok');
      } else if (st.phase === 3) {
        clearInterval(updState.poll);
        updState.poll = null;
        updState.phase = 'found';
        if (desc) desc.textContent = t('upd.fail', { e: 'download error' });
        if (applyBtn) {
          applyBtn.textContent = t('upd.download');
          applyBtn.disabled = false;
        }
      }
    } catch {}
  }, 400);
}

if ($('btn-check-update')) {
  $('btn-check-update').addEventListener('click', () => runCheckUpdate(false));
}
if ($('btn-apply-update')) {
  $('btn-apply-update').addEventListener('click', async () => {
    if (!TAURI_CORE) return;
    const applyBtn = $('btn-apply-update');
    const desc = $('upd-desc');
    if (updState.phase === 'ready') {
      applyBtn.disabled = true;
      if (desc) desc.textContent = t('upd.installing');
      try {
        await TAURI_CORE.invoke('apply_update');
      } catch (e) {
        applyBtn.disabled = false;
        toast(String(e.message || e), 'bad');
      }
    } else if (updState.phase === 'found') {
      applyBtn.disabled = true;
      if (desc) desc.textContent = t('upd.downloading', { pct: 0 });
      try {
        await TAURI_CORE.invoke('install_update');
        startUpdatePoll();
      } catch (e) {
        applyBtn.disabled = false;
        toast(String(e.message || e), 'bad');
      }
    }
  });
}

initAppVersion();
setTimeout(() => runCheckUpdate(true), 4500);

/* ---------- 8. 网易云单曲播放音质 & 单曲下载音质 ---------- */
var audioQuality = 'exhigh';
const SONG_Q_KEY = 'lyra-song-quality';
var songQualityMap = {};
try { songQualityMap = JSON.parse(localStorage.getItem(SONG_Q_KEY)) || {}; } catch {}

var QUALITY_TIERS = [
  { id: 'standard', short: '128k' },
  { id: 'higher',   short: '192k' },
  { id: 'exhigh',   short: 'HQ' },
  { id: 'lossless', short: 'SQ' },
  { id: 'hires',    short: 'Hi-Res' },
  { id: 'jyeffect', short: '环绕' },
  { id: 'sky',      short: '沉浸' },
  { id: 'jymaster', short: '母带' },
];

function effectiveSongQuality(song) {
  if (song && song.source === 'netease') {
    const custom = songQualityMap[String(song.id)];
    if (custom) return custom;
  }
  return audioQuality || 'exhigh';
}

function saveSongQualityMap() {
  try { localStorage.setItem(SONG_Q_KEY, JSON.stringify(songQualityMap)); } catch {}
}

function qualityShortLabel(lvl, format, br) {
  const hit = QUALITY_TIERS.find(x => x.id === lvl);
  if (hit) return hit.short;
  if (format === 'flac') return 'SQ';
  if (br && br >= 300000) return 'HQ';
  return 'HQ';
}

async function syncTrackQualityBadge(song, requestedLvl = null) {
  const btn = $('dock-q-btn');
  if (!btn) return;
  if (!song || song.source !== 'netease' || !TAURI_CORE) {
    btn.classList.add('hidden');
    delete btn.dataset.q;
    return;
  }
  const reqLvl = requestedLvl || effectiveSongQuality(song);
  btn.textContent = qualityShortLabel(reqLvl);
  btn.dataset.q = reqLvl;
  btn.classList.remove('hidden');
  const key = srcKey(song);
  try {
    const info = await TAURI_CORE.invoke('netease_url', { id: String(song.id), level: reqLvl });
    const cur = curSong();
    if (!cur || srcKey(cur) !== key) return;
    const realLvl = (info && info.level) || reqLvl;
    const lbl = qualityShortLabel(realLvl, info && info.format, info && info.br);
    btn.textContent = lbl;
    btn.dataset.q = realLvl;
    const parts = [t('q.' + realLvl) || lbl];
    if (info && info.format) parts.push(String(info.format).toUpperCase());
    if (info && info.br) parts.push(`${Math.round(info.br / 1000)} kbps`);
    btn.setAttribute('data-tip', parts.join(' · '));
    if (requestedLvl && realLvl !== requestedLvl) {
      songQualityMap[String(song.id)] = realLvl;
      saveSongQualityMap();
      toast(`当前歌曲最高可用音质: ${lbl}（已自动回退）`);
    }
  } catch {}
}

const qMenuEl = $('quality-menu');
let qMenuCtx = null; // { song, mode: 'play' | 'download' }

function closeQualityMenu() {
  if (qMenuEl) qMenuEl.classList.add('hidden');
  qMenuCtx = null;
}

function openQualityMenu(anchorEl, song, mode) {
  if (!qMenuEl || !song || song.source !== 'netease') return;
  closePlaylistMenu();
  closeViewMenu();
  qMenuCtx = { song, mode };
  const activeLvl = effectiveSongQuality(song);
  const title = mode === 'download'
    ? (I18n && I18n.getLang() === 'en' ? 'Download Quality' : '选择下载音质')
    : (I18n && I18n.getLang() === 'en' ? 'Track Quality' : '切换本曲音质');
  qMenuEl.innerHTML =
    `<div class="pm-head">${esc(title)}</div>` +
    QUALITY_TIERS.map(item => {
      const sel = item.id === activeLvl;
      return `<button class="pm-item${sel ? ' active' : ''}" data-qlvl="${item.id}" type="button">` +
        `<span>${esc(t('q.' + item.id))}</span>` +
        `<span class="pm-sub">${sel ? '✓' : esc(item.short)}</span>` +
      `</button>`;
    }).join('');
  qMenuEl.classList.remove('hidden');
  const r = anchorEl.getBoundingClientRect();
  const mw = qMenuEl.offsetWidth || 200;
  const mh = qMenuEl.offsetHeight || 280;
  const left = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8));
  const top = (r.top - mh - 8 > 8) ? (r.top - mh - 8) : Math.min(r.bottom + 6, window.innerHeight - mh - 8);
  qMenuEl.style.left = `${left}px`;
  qMenuEl.style.top = `${top}px`;
}

async function applyTrackQuality(song, lvl) {
  if (!song || song.source !== 'netease') return;
  songQualityMap[String(song.id)] = lvl;
  saveSongQualityMap();
  const cur = curSong();
  if (cur && srcKey(cur) === srcKey(song)) {
    syncTrackQualityBadge(cur, lvl);
    if (audio.src) {
      const wasPlaying = !audio.paused;
      const pos = isFinite(audio.currentTime) ? audio.currentTime : 0;
      const url = await resolveUrl(cur);
      if (url) {
        audio.src = url;
        audio.addEventListener('loadedmetadata', () => {
          if (pos > 0 && isFinite(audio.duration)) {
            audio.currentTime = Math.min(pos, Math.max(0, audio.duration - 0.5));
          }
        }, { once: true });
        if (wasPlaying) audio.play().catch(() => {});
      }
    }
  }
}

async function applyAudioQuality(nextLevel) {
  if (!TAURI_CORE) return;
  try {
    const saved = await TAURI_CORE.invoke('set_audio_quality', { level: nextLevel });
    audioQuality = saved || nextLevel;
    const sel = $('set-quality-select');
    if (sel) sel.value = audioQuality;
    const s = curSong();
    if (s && s.source === 'netease' && !songQualityMap[String(s.id)]) {
      syncTrackQualityBadge(s, audioQuality);
      if (audio.src) {
        const wasPlaying = !audio.paused;
        const pos = isFinite(audio.currentTime) ? audio.currentTime : 0;
        const url = await resolveUrl(s);
        if (url) {
          audio.src = url;
          audio.addEventListener('loadedmetadata', () => {
            if (pos > 0 && isFinite(audio.duration)) {
              audio.currentTime = Math.min(pos, Math.max(0, audio.duration - 0.5));
            }
          }, { once: true });
          if (wasPlaying) audio.play().catch(() => {});
        }
      }
    }
  } catch (e) {
    toast(String(e.message || e), 'bad');
  }
}

if ($('dock-q-btn')) {
  $('dock-q-btn').addEventListener('click', e => {
    e.stopPropagation();
    const s = curSong();
    if (!s || s.source !== 'netease') return;
    if (qMenuEl && !qMenuEl.classList.contains('hidden') && qMenuCtx && qMenuCtx.mode === 'play') {
      closeQualityMenu();
    } else {
      openQualityMenu($('dock-q-btn'), s, 'play');
    }
  });
}
if (qMenuEl) {
  qMenuEl.addEventListener('click', e => {
    e.stopPropagation();
    const item = e.target.closest('.pm-item[data-qlvl]');
    if (!item || !qMenuCtx) return;
    const lvl = item.dataset.qlvl;
    const { song, mode } = qMenuCtx;
    closeQualityMenu();
    if (mode === 'download') {
      downloadSong(song, false, lvl);
    } else {
      applyTrackQuality(song, lvl);
    }
  });
}
document.addEventListener('click', e => {
  if (qMenuEl && !qMenuEl.classList.contains('hidden')
    && !e.target.closest('#quality-menu') && !e.target.closest('#dock-q-btn')) {
    closeQualityMenu();
  }
});

(async function initAudioQuality() {
  const sel = $('set-quality-select');
  if (TAURI_CORE) {
    try {
      const q = await TAURI_CORE.invoke('get_audio_quality');
      if (q) audioQuality = q;
    } catch {}
  }
  if (sel) {
    sel.value = audioQuality;
    sel.addEventListener('change', () => applyAudioQuality(sel.value));
  }
  syncTrackQualityBadge(curSong());
})();
