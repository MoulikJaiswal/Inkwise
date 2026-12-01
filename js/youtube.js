window.Inkwise = window.Inkwise || {};

Inkwise.YouTube = (function () {
  const { Utils, DB } = Inkwise;

  const HISTORY_KEY = 'inkwise_yt_history_v1';
  const MODE_KEY = 'inkwise_yt_mode_v1';
  const SIDE_KEY = 'inkwise_yt_side_v1';
  const DOCK_WIDTH_KEY = 'inkwise_yt_dock_width_v1';

  let currentNotebook = null;
  let isFloating = (localStorage.getItem(MODE_KEY) || 'dock') === 'float';
  let dockSide = localStorage.getItem(SIDE_KEY) || 'right';
  let historyList = loadHistory();

  function loadHistory() {
    try {
      const raw = localStorage.getItem(HISTORY_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return [];
  }

  function saveHistory() {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(historyList)); } catch (_) {}
  }

  function init() {
    const widget = document.getElementById('yt-widget');
    const toggleBtn = document.getElementById('btn-yt-toggle');
    const closeBtn = document.getElementById('btn-yt-close');
    const sideBtn = document.getElementById('btn-yt-side');
    const modeBtn = document.getElementById('btn-yt-mode');
    const form = document.getElementById('yt-url-form');
    const header = document.getElementById('yt-widget-header');
    const resizeHandle = document.getElementById('yt-resize-handle');
    const dockResizer = document.getElementById('yt-dock-resizer');

    toggleBtn.addEventListener('click', () => toggle());
    closeBtn.addEventListener('click', () => toggle(false));
    sideBtn.addEventListener('click', () => setDockSide(dockSide === 'left' ? 'right' : 'left'));
    modeBtn.addEventListener('click', () => setFloating(!isFloating));

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = document.getElementById('yt-url-input').value.trim();
      if (!raw) return;
      loadFromInput(raw, true);
    });

    if (window.location.protocol === 'file:') {
      document.getElementById('yt-file-warning').classList.remove('hidden');
    }

    applyFloatModeUI(true);
    renderHistory();

    // Drag floating window by header
    header.addEventListener('pointerdown', (e) => {
      if (!isFloating || e.target.closest('button, a')) return;
      const rect = widget.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const origLeft = rect.left;
      const origTop = rect.top;
      const iframe = document.getElementById('yt-iframe');
      iframe.style.pointerEvents = 'none';

      widget.style.right = 'auto';
      widget.style.bottom = 'auto';
      widget.style.left = `${origLeft}px`;
      widget.style.top = `${origTop}px`;

      function onMove(ev) {
        const nextL = Math.max(8, Math.min(window.innerWidth - rect.width - 8, origLeft + ev.clientX - startX));
        const nextT = Math.max(54, Math.min(window.innerHeight - 120, origTop + ev.clientY - startY));
        widget.style.left = `${nextL}px`;
        widget.style.top = `${nextT}px`;
      }

      function onUp() {
        iframe.style.pointerEvents = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      }

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    // Resize docked side panel by left edge handle
    dockResizer.addEventListener('pointerdown', (e) => {
      if (isFloating) return;
      e.preventDefault();
      const startX = e.clientX;
      const origW = widget.getBoundingClientRect().width;
      const iframe = document.getElementById('yt-iframe');
      iframe.style.pointerEvents = 'none';

      function onMove(ev) {
        const delta = ev.clientX - startX;
        const nextW = dockSide === 'left'
          ? Math.max(340, Math.min(780, origW + delta))
          : Math.max(340, Math.min(780, origW - delta));
        widget.style.width = `${Math.round(nextW)}px`;
      }

      function onUp() {
        iframe.style.pointerEvents = '';
        try { localStorage.setItem(DOCK_WIDTH_KEY, widget.style.width); } catch (_) {}
        if (Inkwise.Editor.getNotebook()?.mode === 'infinite') {
          Inkwise.InkEngine.resizeCanvases();
          Inkwise.InkEngine.renderAll();
        }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      }

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });

    // Resize floating window by corner handle
    resizeHandle.addEventListener('pointerdown', (e) => {
      if (!isFloating) return;
      e.stopPropagation();
      const startX = e.clientX;
      const origW = widget.getBoundingClientRect().width;
      const iframe = document.getElementById('yt-iframe');
      iframe.style.pointerEvents = 'none';

      function onMove(ev) {
        const nextW = Math.max(320, Math.min(860, origW + (ev.clientX - startX)));
        widget.style.width = `${Math.round(nextW)}px`;
      }

      function onUp() {
        iframe.style.pointerEvents = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      }

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  function parseTimeSeconds(tStr) {
    if (!tStr) return 0;
    if (/^\d+$/.test(tStr)) return parseInt(tStr, 10);
    let total = 0;
    const h = tStr.match(/(\d+)h/);
    const m = tStr.match(/(\d+)m/);
    const s = tStr.match(/(\d+)s/);
    if (h) total += parseInt(h[1], 10) * 3600;
    if (m) total += parseInt(m[1], 10) * 60;
    if (s) total += parseInt(s[1], 10);
    return total;
  }

  function parseYouTube(raw) {
    const input = raw.trim();
    if (!input) return null;

    // Raw 11-char video ID
    if (/^[A-Za-z0-9_-]{11}$/.test(input)) {
      return {
        videoId: input,
        listId: null,
        start: 0,
        embedUrl: `https://www.youtube.com/embed/${input}?rel=0`,
        watchUrl: `https://www.youtube.com/watch?v=${input}`,
        label: `Video (${input})`
      };
    }

    let url;
    try {
      url = new URL(input.startsWith('http') ? input : `https://${input}`);
    } catch (_) {
      return null;
    }

    const host = url.hostname.replace(/^www\./, '').toLowerCase();
    let videoId = null;
    const listId = url.searchParams.get('list');
    const start = parseTimeSeconds(url.searchParams.get('t') || url.searchParams.get('start'));

    if (host === 'youtu.be') {
      videoId = url.pathname.split('/').filter(Boolean)[0] || null;
    } else if (host.endsWith('youtube.com') || host === 'youtube-nocookie.com') {
      if (url.searchParams.get('v')) {
        videoId = url.searchParams.get('v');
      } else {
        const parts = url.pathname.split('/').filter(Boolean);
        if (['embed', 'shorts', 'live', 'v'].includes(parts[0]) && parts[1]) {
          videoId = parts[1];
        }
      }
    }

    if (!videoId && !listId) return null;

    const params = new URLSearchParams({ rel: '0' });
    if (start > 0) params.set('start', String(start));
    if (listId) params.set('list', listId);

    const embedUrl = videoId
      ? `https://www.youtube.com/embed/${videoId}?${params.toString()}`
      : `https://www.youtube.com/embed/videoseries?${params.toString()}`;

    const watchUrl = videoId
      ? `https://www.youtube.com/watch?v=${videoId}${listId ? `&list=${listId}` : ''}${start > 0 ? `&t=${start}s` : ''}`
      : `https://www.youtube.com/playlist?list=${listId}`;

    const label = videoId
      ? `Lecture • ${videoId}${start > 0 ? ` (${Utils.formatTime(start)})` : ''}`
      : `Playlist • ${listId.slice(0, 12)}…`;

    return { videoId, listId, start, embedUrl, watchUrl, label };
  }

  async function loadFromInput(raw, saveToNotebook = true) {
    const parsed = parseYouTube(raw);
    if (!parsed) {
      Utils.toast('Paste a valid YouTube video or playlist link');
      return;
    }

    const iframe = document.getElementById('yt-iframe');
    const empty = document.getElementById('yt-empty');
    const extBtn = document.getElementById('btn-yt-ext');

    iframe.src = parsed.embedUrl;
    iframe.classList.remove('hidden');
    empty.classList.add('hidden');
    extBtn.href = parsed.watchUrl;
    extBtn.classList.remove('hidden');

    document.getElementById('yt-url-input').value = parsed.watchUrl;

    // Update recent history
    historyList = historyList.filter((h) => h.watchUrl !== parsed.watchUrl);
    historyList.unshift({ watchUrl: parsed.watchUrl, label: parsed.label });
    if (historyList.length > 8) historyList.pop();
    saveHistory();
    renderHistory();

    if (saveToNotebook && currentNotebook) {
      currentNotebook.youtubeUrl = parsed.watchUrl;
      await DB.put('notebooks', currentNotebook);
    }
  }

  function renderHistory() {
    const wrap = document.getElementById('yt-history-wrap');
    const list = document.getElementById('yt-history-list');
    list.innerHTML = '';

    if (historyList.length === 0) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');

    historyList.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'yt-hist-item';
      btn.innerHTML = `${Utils.svgIcon('play', 11)}<span class="yt-hist-label"></span>`;
      btn.querySelector('.yt-hist-label').textContent = item.label;
      btn.addEventListener('click', () => loadFromInput(item.watchUrl, true));

      const del = document.createElement('span');
      del.innerHTML = Utils.svgIcon('close', 11);
      del.style.display = 'inline-flex';
      del.style.opacity = '0.6';
      del.title = 'Remove from history';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        historyList = historyList.filter((h) => h.watchUrl !== item.watchUrl);
        saveHistory();
        renderHistory();
      });

      btn.appendChild(del);
      list.appendChild(btn);
    });
  }

  function toggle(force) {
    const widget = document.getElementById('yt-widget');
    const btn = document.getElementById('btn-yt-toggle');
    const willOpen = typeof force === 'boolean' ? force : widget.classList.contains('hidden');

    widget.classList.toggle('hidden', !willOpen);
    btn.classList.toggle('active', willOpen);

    if (willOpen) {
      // Auto-load saved notebook lecture if iframe isn't loaded yet
      const iframe = document.getElementById('yt-iframe');
      if (!iframe.src && currentNotebook?.youtubeUrl) {
        loadFromInput(currentNotebook.youtubeUrl, false);
      } else if (!iframe.src) {
        setTimeout(() => document.getElementById('yt-url-input').focus(), 40);
      }
    } else {
      // Stop playback cleanly when closed
      clearIframePlayback();
    }

    if (Inkwise.Editor.getNotebook()?.mode === 'infinite') {
      Inkwise.InkEngine.resizeCanvases();
      Inkwise.InkEngine.renderAll();
    }
  }

  function clearIframePlayback() {
    const iframe = document.getElementById('yt-iframe');
    const empty = document.getElementById('yt-empty');
    iframe.removeAttribute('src');
    iframe.classList.add('hidden');
    empty.classList.remove('hidden');
  }

  function setFloating(flag) {
    isFloating = flag;
    try { localStorage.setItem(MODE_KEY, flag ? 'float' : 'dock'); } catch (_) {}
    applyFloatModeUI();
    if (Inkwise.Editor.getNotebook()?.mode === 'infinite') {
      Inkwise.InkEngine.resizeCanvases();
      Inkwise.InkEngine.renderAll();
    }
  }

  function setDockSide(side) {
    dockSide = side === 'left' ? 'left' : 'right';
    try { localStorage.setItem(SIDE_KEY, dockSide); } catch (_) {}
    if (isFloating) {
      isFloating = false;
      try { localStorage.setItem(MODE_KEY, 'dock'); } catch (_) {}
    }
    applyFloatModeUI(true);
    Utils.toast(`Lecture player docked on ${dockSide} side`, 1400);
    if (Inkwise.Editor.getNotebook()?.mode === 'infinite') {
      Inkwise.InkEngine.resizeCanvases();
      Inkwise.InkEngine.renderAll();
    }
  }

  function applyFloatModeUI(silent = false) {
    const widget = document.getElementById('yt-widget');
    const resizeHandle = document.getElementById('yt-resize-handle');
    widget.classList.toggle('floating', isFloating);
    widget.classList.toggle('dock-left', !isFloating && dockSide === 'left');
    resizeHandle.classList.toggle('hidden', !isFloating);
    if (!isFloating) {
      widget.style.left = '';
      widget.style.top = '';
      widget.style.right = '';
      widget.style.bottom = '';
      const savedW = localStorage.getItem(DOCK_WIDTH_KEY);
      widget.style.width = savedW || '';
    } else {
      widget.style.width = '';
    }
    if (!silent) {
      Utils.toast(isFloating ? 'Floating lecture window (drag header or resize corner)' : `Docked lecture player on ${dockSide} side`, 1400);
    }
  }

  function loadNotebook(nb) {
    currentNotebook = nb;
    toggle(false);
    document.getElementById('yt-url-input').value = nb?.youtubeUrl || '';
    document.getElementById('btn-yt-ext').classList.toggle('hidden', !nb?.youtubeUrl);
    if (nb?.youtubeUrl) {
      document.getElementById('btn-yt-ext').href = nb.youtubeUrl;
    }
  }

  return {
    init,
    loadNotebook,
    toggle
  };
})();
