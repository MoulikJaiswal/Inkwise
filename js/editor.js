window.Inkwise = window.Inkwise || {};

Inkwise.Editor = (function () {
  const { Utils, DB, InkEngine, Objects, Audio, PDF } = Inkwise;

  let notebook = null;
  let pages = [];
  let currentPageIndex = 0;

  // Writable Split-Screen Pane instances
  const splitEngine = Inkwise.createInkEngine();
  const splitObjects = Inkwise.createObjectsManager();

  let splitNotebooks = [];
  let splitNotebook = null;
  let splitPages = [];
  let splitPageIndex = 0;
  let isSplitOpen = false;
  let activePane = 'primary'; // 'primary' | 'split'

  // Per-page Undo / Redo stacks (shared across both panes keyed by pageId)
  let historyByPageId = new Map();
  const MAX_HISTORY = 35;

  // Custom palettes & pen dynamics (persisted in localStorage)
  const PALETTE_STORAGE_KEY = 'inkwise_palettes_v1';
  const DYNAMICS_STORAGE_KEY = 'inkwise_pen_dynamics_v1';
  let paletteState = loadPaletteState();
  let penDynamics = loadPenDynamics();
  let editingDynamicsTool = 'fountain';

  let scrollSyncRaf = null;
  let splitScrollSyncRaf = null;
  const paneObservers = new Map();

  function loadPaletteState() {
    const fallback = {
      activeId: 'default',
      palettes: [
        { id: 'default', name: 'Default', colors: ['#1e293b', '#2563eb', '#dc2626', '#16a34a', '#eab308', '#9333ea'] },
        { id: 'dark_paper', name: 'Dark Paper', colors: ['#ffffff', '#60a5fa', '#f87171', '#4ade80', '#facc15', '#c084fc'] },
        { id: 'pastel', name: 'Pastel', colors: ['#334155', '#93c5fd', '#fda4af', '#86efac', '#fde047', '#d8b4fe'] }
      ]
    };
    try {
      const raw = localStorage.getItem(PALETTE_STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.palettes) && parsed.palettes.length > 0) return parsed;
    } catch (_) {}
    return fallback;
  }

  function savePaletteState() {
    try { localStorage.setItem(PALETTE_STORAGE_KEY, JSON.stringify(paletteState)); } catch (_) {}
  }

  function loadPenDynamics() {
    const fallback = {
      fountain: { pressure: true, velocity: true },
      ballpoint: { pressure: true, velocity: true },
      pencil: { pressure: true, velocity: true }
    };
    try {
      const raw = localStorage.getItem(DYNAMICS_STORAGE_KEY);
      if (!raw) return fallback;
      return { ...fallback, ...JSON.parse(raw) };
    } catch (_) {}
    return fallback;
  }

  function savePenDynamics() {
    try { localStorage.setItem(DYNAMICS_STORAGE_KEY, JSON.stringify(penDynamics)); } catch (_) {}
  }

  const saveDebounced = Utils.debounce(persistCurrentPage, 400);
  const saveSplitDebounced = Utils.debounce(persistSplitPage, 400);

  function init() {
    InkEngine.init(
      {
        bg: document.getElementById('bg-canvas'),
        ink: document.getElementById('ink-canvas'),
        overlay: document.getElementById('overlay-canvas'),
        stage: document.getElementById('canvas-stage'),
        viewport: document.getElementById('primary-viewport'),
        objectsLayer: document.getElementById('objects-layer'),
        lassoActions: document.getElementById('lasso-actions')
      },
      {
        onCommit: () => pushHistoryAndSave('primary'),
        onZoomChange: (z) => setZoom(z),
        onCreateObject: (t, x, y) => Objects.createAt(t, x, y),
        onActivate: () => setActivePane('primary')
      }
    );

    Objects.init(document.getElementById('objects-layer'), () => pushHistoryAndSave('primary'), {
      inkCanvas: document.getElementById('ink-canvas'),
      viewport: document.getElementById('primary-viewport'),
      getZoom: () => InkEngine.state.zoom || 1,
      onQuickSave: () => scheduleSaveOnly('primary'),
      isPrimary: true
    });

    splitEngine.init(
      {
        bg: document.getElementById('split-bg-canvas'),
        ink: document.getElementById('split-ink-canvas'),
        overlay: document.getElementById('split-overlay-canvas'),
        stage: document.getElementById('split-canvas-stage'),
        viewport: document.getElementById('split-viewport'),
        objectsLayer: document.getElementById('split-objects-layer'),
        lassoActions: document.getElementById('split-lasso-actions')
      },
      {
        onCommit: () => pushHistoryAndSave('split'),
        onZoomChange: (z) => setSplitZoom(z),
        onCreateObject: (t, x, y) => splitObjects.createAt(t, x, y),
        onActivate: () => setActivePane('split')
      }
    );

    splitObjects.init(document.getElementById('split-objects-layer'), () => pushHistoryAndSave('split'), {
      inkCanvas: document.getElementById('split-ink-canvas'),
      viewport: document.getElementById('split-viewport'),
      getZoom: () => splitEngine.state.zoom || 1,
      onQuickSave: () => scheduleSaveOnly('split'),
      isPrimary: false
    });

    bindUI();

    // Apply persisted pen dynamics & render active custom palette
    Object.entries(penDynamics).forEach(([tool, opts]) => {
      forBothEngines((eng) => eng.setPenDynamics(tool, opts));
    });
    renderToolbarPalettes();
    setPenSize(InkEngine.state.size);
  }

  function setActivePane(pane) {
    activePane = pane;
    document.getElementById('primary-viewport').classList.toggle('active-pane-focus', pane === 'primary' && isSplitOpen);
    document.getElementById('split-viewport').classList.toggle('active-pane-focus', pane === 'split' && isSplitOpen);
    const pg = pane === 'split' && isSplitOpen ? getSplitCurrentPage() : getCurrentPage();
    if (pg) syncPaperControlsUI(pg);
  }

  function getScrollLayout() {
    if (!notebook) return 'vertical';
    return notebook.scrollLayout || 'vertical';
  }

  function isVerticalScrollActive() {
    return notebook && (notebook.mode || 'page') === 'page' && getScrollLayout() === 'vertical';
  }

  function getPageHistory(pageId) {
    if (!historyByPageId.has(pageId)) {
      historyByPageId.set(pageId, { undo: [], redo: [] });
    }
    return historyByPageId.get(pageId);
  }

  function forBothEngines(fn) {
    fn(InkEngine);
    fn(splitEngine);
  }

  function bindUI() {
    document.getElementById('btn-back-library').addEventListener('click', closeToLibrary);

    const titleInput = document.getElementById('editor-nb-title');
    titleInput.addEventListener('change', async () => {
      if (!notebook) return;
      notebook.title = titleInput.value.trim() || 'Untitled Notebook';
      notebook.updatedAt = Date.now();
      await DB.put('notebooks', notebook);
      setSaveStatus('Saved');
    });

    // Undo / Redo (operates on activePane)
    document.getElementById('btn-undo').addEventListener('click', undo);
    document.getElementById('btn-redo').addEventListener('click', redo);

    // Primary Zoom
    document.getElementById('btn-zoom-in').addEventListener('click', () => setZoom(Math.min(2.5, InkEngine.state.zoom + 0.15)));
    document.getElementById('btn-zoom-out').addEventListener('click', () => setZoom(Math.max(0.4, InkEngine.state.zoom - 0.15)));
    document.getElementById('zoom-label').addEventListener('click', () => setZoom(1));

    // Page navigation
    document.getElementById('btn-prev-page').addEventListener('click', () => goToPage(currentPageIndex - 1));
    document.getElementById('btn-next-page').addEventListener('click', () => goToPage(currentPageIndex + 1));
    document.getElementById('btn-add-page').addEventListener('click', addPage);
    document.getElementById('btn-drawer-add-page').addEventListener('click', addPage);

    // Three-dot overflow menu tray
    const moreBtn = document.getElementById('btn-more-menu');
    const moreTray = document.getElementById('more-menu-tray');
    moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = moreTray.classList.contains('hidden');
      moreTray.classList.toggle('hidden', !willOpen);
      moreBtn.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', (e) => {
      if (!moreTray.classList.contains('hidden') && !e.target.closest('#more-menu-wrap')) {
        moreTray.classList.add('hidden');
        moreBtn.setAttribute('aria-expanded', 'false');
      }
    });
    const closeMoreTray = () => {
      moreTray.classList.add('hidden');
      moreBtn.setAttribute('aria-expanded', 'false');
    };

    // Drawers
    document.getElementById('btn-pages-toggle').addEventListener('click', () => toggleDrawer('pages-drawer', 'btn-pages-toggle'));
    document.getElementById('btn-close-pages').addEventListener('click', () => toggleDrawer('pages-drawer', 'btn-pages-toggle', false));
    document.getElementById('btn-layers-toggle').addEventListener('click', () => {
      toggleDrawer('layers-drawer', 'btn-layers-toggle');
      closeMoreTray();
    });
    document.getElementById('btn-close-layers').addEventListener('click', () => toggleDrawer('layers-drawer', 'btn-layers-toggle', false));

    // Mode toggle (Page vs Infinite) & Scroll layout toggle (Vertical vs Single)
    document.getElementById('mode-btn-page').addEventListener('click', () => switchCanvasMode('page'));
    document.getElementById('mode-btn-infinite').addEventListener('click', () => switchCanvasMode('infinite'));
    document.getElementById('scroll-btn-vertical').addEventListener('click', () => switchScrollLayout('vertical'));
    document.getElementById('scroll-btn-single').addEventListener('click', () => switchScrollLayout('single'));

    // Paper template & color (shared across Pages drawer & Three-dot tray)
    const setActivePageTemplate = (tpl) => {
      const useSplit = activePane === 'split' && isSplitOpen;
      const pg = useSplit ? getSplitCurrentPage() : getCurrentPage();
      if (!pg) return;
      pg.template = tpl;
      syncPaperControlsUI(pg);
      if (useSplit) {
        splitEngine.renderBackground();
        pushHistoryAndSave('split');
      } else {
        InkEngine.renderBackground();
        pushHistoryAndSave('primary');
      }
    };

    const setActivePageColor = (color) => {
      const useSplit = activePane === 'split' && isSplitOpen;
      const pg = useSplit ? getSplitCurrentPage() : getCurrentPage();
      if (!pg) return;
      pg.paperColor = color;
      syncPaperControlsUI(pg);
      if (useSplit) {
        splitEngine.renderBackground();
        splitObjects.render();
        pushHistoryAndSave('split');
      } else {
        InkEngine.renderBackground();
        Objects.render();
        pushHistoryAndSave('primary');
      }
    };

    document.getElementById('page-template-select').addEventListener('change', (e) => setActivePageTemplate(e.target.value));
    document.getElementById('tray-template-select').addEventListener('change', (e) => setActivePageTemplate(e.target.value));

    document.querySelectorAll('.paper-swatch').forEach((btn) => {
      btn.addEventListener('click', () => setActivePageColor(btn.dataset.paper));
    });
    document.getElementById('tray-paper-custom').addEventListener('input', (e) => setActivePageColor(e.target.value));

    document.getElementById('btn-apply-paper-all').addEventListener('click', async () => {
      await applyPaperSettingsToAllPages();
      closeMoreTray();
    });

    // Stylus-only palm rejection toggle (applies to both panes)
    document.getElementById('btn-stylus-only').addEventListener('click', (e) => {
      const next = !InkEngine.state.stylusOnly;
      forBothEngines((eng) => eng.setStylusOnly(next));
      e.currentTarget.classList.toggle('active', next);
      document.getElementById('palm-rej-status').textContent = next ? 'ON' : 'OFF';
      Utils.toast(next ? 'Palm Rejection ON (Stylus draws, Touch scrolls)' : 'Palm Rejection OFF (Touch + Mouse + Stylus)');
    });

    // Tool buttons + Double-Click Pen Dynamics & Eraser Clear-Page Dropdown
    const PEN_DYNAMICS_TOOLS = new Set(['fountain', 'ballpoint', 'pencil']);
    const dynMenu = document.getElementById('pen-dynamics-menu');
    const eraserMenu = document.getElementById('eraser-menu');
    const palettePop = document.getElementById('palette-popover');

    document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
      const tool = btn.dataset.tool;
      btn.addEventListener('click', () => selectTool(tool));
      if (PEN_DYNAMICS_TOOLS.has(tool)) {
        btn.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          selectTool(tool);
          openPenDynamicsMenu(tool, btn);
        });
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          selectTool(tool);
          openPenDynamicsMenu(tool, btn);
        });
      } else if (tool === 'eraser') {
        btn.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          selectTool('eraser');
          openEraserMenu(btn);
        });
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          selectTool('eraser');
          openEraserMenu(btn);
        });
      }
    });

    document.getElementById('btn-close-dynamics').addEventListener('click', () => dynMenu.classList.add('hidden'));
    document.getElementById('btn-close-eraser-menu').addEventListener('click', () => eraserMenu.classList.add('hidden'));
    document.getElementById('btn-clear-page-ink').addEventListener('click', () => {
      clearActivePage(false);
      eraserMenu.classList.add('hidden');
    });
    document.getElementById('btn-clear-page-all').addEventListener('click', () => {
      clearActivePage(true);
      eraserMenu.classList.add('hidden');
    });
    document.getElementById('chk-pen-pressure').addEventListener('change', (e) => {
      penDynamics[editingDynamicsTool].pressure = e.target.checked;
      forBothEngines((eng) => eng.setPenDynamics(editingDynamicsTool, { pressure: e.target.checked }));
      savePenDynamics();
    });
    document.getElementById('chk-pen-velocity').addEventListener('change', (e) => {
      penDynamics[editingDynamicsTool].velocity = e.target.checked;
      forBothEngines((eng) => eng.setPenDynamics(editingDynamicsTool, { velocity: e.target.checked }));
      savePenDynamics();
    });

    // Laser pointer sub-mode buttons (Samsung Notes Trail vs Dot)
    document.getElementById('btn-laser-trail').addEventListener('click', () => {
      forBothEngines((eng) => eng.setLaserMode('trail'));
      document.getElementById('btn-laser-trail').classList.add('active');
      document.getElementById('btn-laser-dot').classList.remove('active');
    });
    document.getElementById('btn-laser-dot').addEventListener('click', () => {
      forBothEngines((eng) => eng.setLaserMode('dot'));
      document.getElementById('btn-laser-dot').classList.add('active');
      document.getElementById('btn-laser-trail').classList.remove('active');
    });

    // Custom Color Palettes Popover & Pickers
    document.getElementById('btn-palette-popover').addEventListener('click', (e) => {
      e.stopPropagation();
      dynMenu.classList.add('hidden');
      const willOpen = palettePop.classList.contains('hidden');
      if (willOpen) {
        renderPalettePopover();
        positionPopoverUnder(palettePop, e.currentTarget);
      }
      palettePop.classList.toggle('hidden', !willOpen);
    });
    document.getElementById('btn-close-palette').addEventListener('click', () => palettePop.classList.add('hidden'));

    document.getElementById('palette-select').addEventListener('change', (e) => {
      paletteState.activeId = e.target.value;
      savePaletteState();
      renderToolbarPalettes();
      renderPalettePopover();
    });

    document.getElementById('btn-new-palette').addEventListener('click', () => {
      const name = prompt('New palette name:');
      if (!name || !name.trim()) return;
      const newPal = {
        id: Utils.uid('pal'),
        name: name.trim(),
        colors: [InkEngine.state.color || '#1e293b']
      };
      paletteState.palettes.push(newPal);
      paletteState.activeId = newPal.id;
      savePaletteState();
      renderToolbarPalettes();
      renderPalettePopover();
      Utils.toast(`Created palette "${newPal.name}"`);
    });

    document.getElementById('btn-del-palette').addEventListener('click', () => {
      if (paletteState.palettes.length <= 1) {
        Utils.toast('Keep at least one palette');
        return;
      }
      const activePal = getActivePalette();
      paletteState.palettes = paletteState.palettes.filter((p) => p.id !== activePal.id);
      paletteState.activeId = paletteState.palettes[0].id;
      savePaletteState();
      renderToolbarPalettes();
      renderPalettePopover();
    });

    document.getElementById('custom-color-input').addEventListener('input', (e) => {
      document.getElementById('custom-color-hex').value = e.target.value;
      selectColor(e.target.value);
    });
    document.getElementById('custom-color-hex').addEventListener('change', (e) => {
      const val = e.target.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(val)) {
        document.getElementById('custom-color-input').value = val;
        selectColor(val);
      }
    });
    document.getElementById('btn-add-palette-color').addEventListener('click', () => {
      const col = document.getElementById('custom-color-input').value.toLowerCase();
      const activePal = getActivePalette();
      if (!activePal.colors.some((c) => c.toLowerCase() === col)) {
        activePal.colors.push(col);
        savePaletteState();
        renderToolbarPalettes();
        renderPalettePopover();
      }
      selectColor(col);
    });

    // Close popovers when clicking outside
    document.addEventListener('click', (e) => {
      if (!dynMenu.classList.contains('hidden') && !e.target.closest('#pen-dynamics-menu')) {
        dynMenu.classList.add('hidden');
      }
      if (!eraserMenu.classList.contains('hidden') && !e.target.closest('#eraser-menu')) {
        eraserMenu.classList.add('hidden');
      }
      if (!palettePop.classList.contains('hidden') && !e.target.closest('#palette-popover') && !e.target.closest('#btn-palette-popover')) {
        palettePop.classList.add('hidden');
      }
    });

    // Size presets & Gradual Thickness Slider + Fine Steppers
    document.querySelectorAll('.size-dot').forEach((dot) => {
      dot.addEventListener('click', () => setPenSize(Number(dot.dataset.size)));
    });
    document.getElementById('pen-size-slider').addEventListener('input', (e) => {
      setPenSize(sliderToPenSize(Number(e.target.value)), false);
    });
    document.getElementById('btn-size-dec').addEventListener('click', () => {
      const cur = InkEngine.state.size;
      const step = cur <= 4 ? 0.25 : 0.5;
      setPenSize(Math.max(0.5, Math.round((cur - step) * 100) / 100));
    });
    document.getElementById('btn-size-inc').addEventListener('click', () => {
      const cur = InkEngine.state.size;
      const step = cur < 4 ? 0.25 : 0.5;
      setPenSize(Math.min(20, Math.round((cur + step) * 100) / 100));
    });

    // Eraser mode chip
    document.getElementById('btn-eraser-mode').addEventListener('click', (e) => {
      const next = InkEngine.state.eraserMode === 'stroke' ? 'precision' : 'stroke';
      forBothEngines((eng) => eng.setEraserMode(next));
      e.target.textContent = next === 'stroke' ? 'Stroke' : 'Precision';
      Utils.toast(`Eraser mode: ${next}`);
    });

    // Reveal all recall tape chip
    document.getElementById('btn-reveal-all-tape').addEventListener('click', (e) => {
      const targetMgr = activePane === 'split' && isSplitOpen ? splitObjects : Objects;
      const revealed = targetMgr.toggleRevealAllTapes();
      e.target.textContent = revealed ? 'Cover All' : 'Peek All';
    });

    // Insert image button
    document.getElementById('btn-insert-image').addEventListener('click', () => {
      document.getElementById('file-image-input').click();
    });
    document.getElementById('file-image-input').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const src = await Utils.readFileAsDataURL(file);
      insertImageToActivePane(src);
    });

    // Lasso actions (primary & split)
    document.getElementById('btn-lasso-dup').addEventListener('click', () => InkEngine.duplicateSelection());
    document.getElementById('btn-lasso-recolor').addEventListener('click', () => InkEngine.recolorSelection(InkEngine.state.color));
    document.getElementById('btn-lasso-delete').addEventListener('click', () => InkEngine.deleteSelection());

    document.getElementById('btn-split-lasso-dup').addEventListener('click', () => splitEngine.duplicateSelection());
    document.getElementById('btn-split-lasso-recolor').addEventListener('click', () => splitEngine.recolorSelection(splitEngine.state.color));
    document.getElementById('btn-split-lasso-delete').addEventListener('click', () => splitEngine.deleteSelection());

    // Add Layer
    document.getElementById('btn-add-layer').addEventListener('click', addLayer);

    // Audio toggle
    document.getElementById('btn-audio-toggle').addEventListener('click', () => {
      const bar = document.getElementById('audio-bar');
      const hidden = bar.classList.toggle('hidden');
      document.getElementById('btn-audio-toggle').classList.toggle('active', !hidden);
      closeMoreTray();
    });
    document.getElementById('btn-audio-close').addEventListener('click', () => {
      document.getElementById('audio-bar').classList.add('hidden');
      document.getElementById('btn-audio-toggle').classList.remove('active');
    });

    // Double-click canvas to jump to audio timestamp of stroke
    document.getElementById('ink-canvas').addEventListener('dblclick', (e) => {
      const hit = InkEngine.findAudioStrokeAt(e.clientX, e.clientY);
      if (hit) {
        document.getElementById('audio-bar').classList.remove('hidden');
        document.getElementById('btn-audio-toggle').classList.add('active');
        Audio.jumpToClipTime(hit.audioClipId, hit.audioTime || 0);
      }
    });

    // Continuous vertical scroll observers
    document.getElementById('primary-viewport').addEventListener('scroll', () => {
      if (!isVerticalScrollActive()) return;
      if (scrollSyncRaf) return;
      scrollSyncRaf = requestAnimationFrame(() => {
        scrollSyncRaf = null;
        syncVisiblePageIndicator('primary');
      });
    });

    document.getElementById('split-viewport').addEventListener('scroll', () => {
      if (!isSplitOpen) return;
      if (splitScrollSyncRaf) return;
      splitScrollSyncRaf = requestAnimationFrame(() => {
        splitScrollSyncRaf = null;
        syncVisiblePageIndicator('split');
      });
    });

    // Writable Split-Screen Controls
    document.getElementById('btn-split-toggle').addEventListener('click', () => toggleSplitScreen());
    document.getElementById('btn-close-split').addEventListener('click', () => toggleSplitScreen(false));
    document.getElementById('split-nb-select').addEventListener('change', (e) => loadSplitNotebook(e.target.value));
    document.getElementById('btn-split-new-note').addEventListener('click', createAndOpenSplitNote);
    document.getElementById('split-template-select').addEventListener('change', (e) => {
      const pg = getSplitCurrentPage();
      if (!pg) return;
      pg.template = e.target.value;
      splitEngine.renderBackground();
      if (activePane === 'split') syncPaperControlsUI(pg);
      pushHistoryAndSave('split');
    });
    document.getElementById('split-prev').addEventListener('click', () => goToSplitPage(splitPageIndex - 1));
    document.getElementById('split-next').addEventListener('click', () => goToSplitPage(splitPageIndex + 1));
    document.getElementById('btn-split-add-page').addEventListener('click', addSplitPage);
    document.getElementById('btn-split-zoom-in').addEventListener('click', () => setSplitZoom(Math.min(2.0, splitEngine.state.zoom + 0.1)));
    document.getElementById('btn-split-zoom-out').addEventListener('click', () => setSplitZoom(Math.max(0.35, splitEngine.state.zoom - 0.1)));
    document.getElementById('split-zoom-label').addEventListener('click', fitSplitWidth);
    document.getElementById('btn-split-swap').addEventListener('click', () => {
      const swapped = document.getElementById('canvases-container').classList.toggle('swapped');
      Utils.toast(swapped ? 'Swapped Split Sides' : 'Restored Split Sides');
    });

    // Export modal
    document.getElementById('btn-export-menu').addEventListener('click', () => {
      closeMoreTray();
      document.getElementById('modal-export').classList.remove('hidden');
    });
    document.getElementById('btn-export-png').addEventListener('click', () => {
      document.getElementById('modal-export').classList.add('hidden');
      PDF.exportCurrentPagePNG(notebook, getCurrentPage(), currentPageIndex);
    });
    document.getElementById('btn-export-pdf').addEventListener('click', () => {
      document.getElementById('modal-export').classList.add('hidden');
      PDF.exportNotebookPDF(notebook, pages);
    });
    document.getElementById('btn-export-json').addEventListener('click', () => {
      document.getElementById('modal-export').classList.add('hidden');
      exportNotebookJSON();
    });

    window.addEventListener('resize', () => {
      if (notebook && notebook.mode === 'infinite') {
        InkEngine.resizeCanvases();
        InkEngine.renderAll();
      }
    });
  }

  async function open(notebookId) {
    notebook = await DB.getById('notebooks', notebookId);
    if (!notebook) {
      Utils.toast('Notebook not found');
      return;
    }
    pages = await DB.getPagesByNotebook(notebookId);
    if (pages.length === 0) {
      const pg = createBlankPageFor(notebook.id, 0, notebook.template, notebook.paperColor);
      await DB.put('pages', pg);
      pages = [pg];
    }

    currentPageIndex = 0;
    historyByPageId.clear();
    setActivePane('primary');

    document.getElementById('editor-nb-title').value = notebook.title || 'Untitled';
    applyModeUI(notebook.mode || 'page');
    Audio.loadNotebook(notebook);
    Inkwise.YouTube.loadNotebook(notebook);

    await rebuildWorkspaceLayout();
    document.getElementById('primary-viewport').scrollTop = 0;
    setSaveStatus('Saved locally');

    // Close split pane cleanly when switching primary notebooks
    if (isSplitOpen) {
      await toggleSplitScreen(false);
    }
  }

  function getCurrentPage() {
    return pages[currentPageIndex] || null;
  }

  function getSplitCurrentPage() {
    return splitPages[splitPageIndex] || null;
  }

  function createBlankPageFor(nbId, order, template = 'lined', paperColor = '#ffffff') {
    const lyrId = Utils.uid('lyr');
    return {
      id: Utils.uid('pg'),
      notebookId: nbId,
      order,
      template,
      paperColor,
      pdfBackground: null,
      layers: [{ id: lyrId, name: 'Layer 1', visible: true, locked: false, strokes: [] }],
      activeLayerId: lyrId,
      objects: []
    };
  }

  // ==================== SHARED PAGE-STACK HELPERS ====================
  function getPaneConfig(pane) {
    if (pane === 'split') {
      return {
        pane: 'split',
        engine: splitEngine,
        objectsMgr: splitObjects,
        pages: splitPages,
        getIndex: () => splitPageIndex,
        setIndex: (i) => { splitPageIndex = i; },
        stackEl: document.getElementById('split-pages-stack'),
        viewportEl: document.getElementById('split-viewport'),
        stageEl: document.getElementById('split-canvas-stage'),
        lassoEl: document.getElementById('split-lasso-actions'),
        indicatorEl: document.getElementById('split-page-info'),
        isVertical: () => true,
        onPageActivated: () => loadSplitPageIntoCanvas()
      };
    }
    return {
      pane: 'primary',
      engine: InkEngine,
      objectsMgr: Objects,
      pages,
      getIndex: () => currentPageIndex,
      setIndex: (i) => { currentPageIndex = i; },
      stackEl: document.getElementById('pages-stack'),
      viewportEl: document.getElementById('primary-viewport'),
      stageEl: document.getElementById('canvas-stage'),
      lassoEl: document.getElementById('lasso-actions'),
      indicatorEl: document.getElementById('page-indicator'),
      isVertical: () => isVerticalScrollActive(),
      onPageActivated: () => loadPageIntoCanvas()
    };
  }

  function detachStageToViewport(cfg) {
    if (cfg.stageEl.parentElement !== cfg.viewportEl) {
      cfg.viewportEl.insertBefore(cfg.stageEl, cfg.lassoEl);
    }
  }

  async function rebuildPaneStack(cfg) {
    // Disconnect any previous lazy-render observer for this pane
    if (paneObservers.has(cfg.pane)) {
      paneObservers.get(cfg.pane).disconnect();
      paneObservers.delete(cfg.pane);
    }

    if (!cfg.isVertical()) {
      detachStageToViewport(cfg);
      cfg.stackEl.classList.add('hidden');
      cfg.stackEl.innerHTML = '';
      cfg.onPageActivated();
      const pg = cfg.pages[cfg.getIndex()];
      if (pg && getPageHistory(pg.id).undo.length === 0) snapshotHistory(pg);
      return;
    }

    detachStageToViewport(cfg);
    cfg.stackEl.classList.remove('hidden');
    cfg.stackEl.innerHTML = '';

    const w = Math.round(cfg.engine.state.pageWidth * cfg.engine.state.zoom);
    const h = Math.round(cfg.engine.state.pageHeight * cfg.engine.state.zoom);

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const sheet = entry.target;
          const idx = Number(sheet.dataset.pageIndex);
          if (idx === cfg.getIndex()) continue;
          if (entry.isIntersecting) {
            if (!sheet.dataset.rendered) {
              refreshSheetSnapshot(cfg, idx);
            }
          } else if (cfg.pages.length > 16 && sheet.dataset.rendered) {
            // Release offscreen canvas memory for large PDFs
            const snap = sheet.querySelector('.page-snapshot');
            if (snap) {
              snap.width = 0;
              snap.height = 0;
            }
            delete sheet.dataset.rendered;
          }
        }
      },
      { root: cfg.viewportEl, rootMargin: '900px 0px' }
    );
    paneObservers.set(cfg.pane, observer);

    for (let i = 0; i < cfg.pages.length; i++) {
      const sheet = createPageSheetElement(cfg, cfg.pages[i], i, w, h);
      cfg.stackEl.appendChild(sheet);
      observer.observe(sheet);
    }

    mountStageOnSheet(cfg, cfg.getIndex());
    cfg.onPageActivated();
    const pg = cfg.pages[cfg.getIndex()];
    if (pg && getPageHistory(pg.id).undo.length === 0) snapshotHistory(pg);
  }

  function createPageSheetElement(cfg, pg, idx, w, h) {
    const sheet = document.createElement('div');
    sheet.className = 'page-sheet';
    sheet.dataset.pageIndex = String(idx);
    sheet.style.width = `${w}px`;
    sheet.style.height = `${h}px`;

    const snap = document.createElement('canvas');
    snap.className = 'page-snapshot';
    sheet.appendChild(snap);

    const badge = document.createElement('div');
    badge.className = 'page-sheet-badge';
    badge.textContent = `Page ${idx + 1}`;
    sheet.appendChild(badge);

    sheet.addEventListener('pointerenter', () => {
      const targetIdx = Number(sheet.dataset.pageIndex);
      if (targetIdx !== cfg.getIndex() && !cfg.engine.isInteracting()) {
        activateSheet(cfg, targetIdx);
      }
    });

    sheet.addEventListener('pointerdown', (e) => {
      setActivePane(cfg.pane);
      const targetIdx = Number(sheet.dataset.pageIndex);
      if (targetIdx !== cfg.getIndex()) {
        const hitSnapshot = e.target === snap;
        activateSheet(cfg, targetIdx);
        if (hitSnapshot && !e.target.closest?.('.canvas-object')) {
          cfg.engine.handleExternalPointerDown(e);
        }
      }
    }, { capture: true });

    return sheet;
  }

  async function refreshSheetSnapshot(cfg, idx) {
    const pg = cfg.pages[idx];
    const sheet = cfg.stackEl.querySelector(`.page-sheet[data-page-index="${idx}"]`);
    if (!pg || !sheet) return;
    const snap = sheet.querySelector('.page-snapshot');
    if (!snap) return;
    sheet.dataset.rendered = '1';
    const rendered = await cfg.engine.renderPageToCanvas(pg);
    snap.width = rendered.width;
    snap.height = rendered.height;
    snap.getContext('2d').drawImage(rendered, 0, 0);
  }

  function mountStageOnSheet(cfg, idx) {
    cfg.stackEl.querySelectorAll('.page-sheet').forEach((s) => s.classList.remove('active-sheet'));
    const sheet = cfg.stackEl.querySelector(`.page-sheet[data-page-index="${idx}"]`);
    if (!sheet) return;
    sheet.classList.add('active-sheet');
    sheet.appendChild(cfg.stageEl);
  }

  function activateSheet(cfg, idx) {
    const curIdx = cfg.getIndex();
    if (idx < 0 || idx >= cfg.pages.length || idx === curIdx) return;
    const prevPage = cfg.pages[curIdx];
    if (prevPage) {
      DB.put('pages', prevPage);
      refreshSheetSnapshot(cfg, curIdx);
    }

    cfg.setIndex(idx);
    mountStageOnSheet(cfg, idx);
    cfg.onPageActivated();
    const pg = cfg.pages[idx];
    if (pg && getPageHistory(pg.id).undo.length === 0) snapshotHistory(pg);
  }

  function syncVisiblePageIndicator(pane) {
    const cfg = getPaneConfig(pane);
    const vpRect = cfg.viewportEl.getBoundingClientRect();
    const centerY = vpRect.top + vpRect.height * 0.42;

    let bestIdx = cfg.getIndex();
    let bestDist = Infinity;
    cfg.stackEl.querySelectorAll('.page-sheet').forEach((sheet) => {
      const r = sheet.getBoundingClientRect();
      const mid = (r.top + r.bottom) / 2;
      const dist = Math.abs(mid - centerY);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = Number(sheet.dataset.pageIndex);
      }
    });

    cfg.indicatorEl.textContent = `${bestIdx + 1} / ${cfg.pages.length}`;
    if (pane === 'primary') {
      document.querySelectorAll('.page-thumb-card').forEach((card, i) => {
        card.classList.toggle('active', i === bestIdx);
      });
    }
  }

  // ==================== PRIMARY PANE ====================
  async function rebuildWorkspaceLayout() {
    await rebuildPaneStack(getPaneConfig('primary'));
  }

  function loadPageIntoCanvas() {
    const pg = getCurrentPage();
    if (!pg) return;
    if (!pg.layers || pg.layers.length === 0) {
      pg.layers = [{ id: Utils.uid('lyr'), name: 'Layer 1', visible: true, locked: false, strokes: [] }];
      pg.activeLayerId = pg.layers[0].id;
    }
    if (!pg.activeLayerId) pg.activeLayerId = pg.layers[0].id;

    InkEngine.setPage(pg, notebook.mode || 'page');
    Objects.setPage(pg);

    document.getElementById('page-indicator').textContent = `${currentPageIndex + 1} / ${pages.length}`;
    syncPaperControlsUI(pg);
    renderPageThumbnails();
    renderLayersList();
  }

  async function addPage() {
    await persistCurrentPage();
    const cur = getCurrentPage();
    const pg = createBlankPageFor(
      notebook.id,
      pages.length,
      cur?.template || notebook.template || 'lined',
      cur?.paperColor || notebook.paperColor || '#ffffff'
    );
    pages.push(pg);
    await DB.put('pages', pg);

    const cfg = getPaneConfig('primary');
    if (isVerticalScrollActive()) {
      await refreshSheetSnapshot(cfg, currentPageIndex);
      const w = Math.round(InkEngine.state.pageWidth * InkEngine.state.zoom);
      const h = Math.round(InkEngine.state.pageHeight * InkEngine.state.zoom);
      const newIdx = pages.length - 1;
      const sheet = createPageSheetElement(cfg, pg, newIdx, w, h);
      cfg.stackEl.appendChild(sheet);

      currentPageIndex = newIdx;
      mountStageOnSheet(cfg, newIdx);
      loadPageIntoCanvas();
      snapshotHistory(pg);
      sheet.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      currentPageIndex = pages.length - 1;
      loadPageIntoCanvas();
      snapshotHistory(pg);
    }
    Utils.toast(`Added page ${pages.length}`);
  }

  async function goToPage(idx) {
    if (idx < 0 || idx >= pages.length) return;
    const cfg = getPaneConfig('primary');
    if (isVerticalScrollActive()) {
      if (idx !== currentPageIndex) activateSheet(cfg, idx);
      const sheet = cfg.stackEl.querySelector(`.page-sheet[data-page-index="${idx}"]`);
      if (sheet) sheet.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    if (idx === currentPageIndex) return;
    await persistCurrentPage();
    currentPageIndex = idx;
    loadPageIntoCanvas();
    const pg = getCurrentPage();
    if (pg && getPageHistory(pg.id).undo.length === 0) snapshotHistory(pg);
  }

  async function deletePage(idx) {
    if (pages.length <= 1) {
      Utils.toast('A notebook needs at least 1 page');
      return;
    }
    const target = pages[idx];
    pages.splice(idx, 1);
    historyByPageId.delete(target.id);
    await DB.remove('pages', target.id);
    for (let i = 0; i < pages.length; i++) {
      pages[i].order = i;
      await DB.put('pages', pages[i]);
    }
    currentPageIndex = Math.min(currentPageIndex, pages.length - 1);
    await rebuildWorkspaceLayout();
    Utils.toast('Page deleted');
  }

  function renderPageThumbnails() {
    const list = document.getElementById('page-thumbnails');
    list.innerHTML = '';
    pages.forEach((pg, i) => {
      const row = document.createElement('div');
      row.className = 'page-thumb-card' + (i === currentPageIndex ? ' active' : '');
      row.innerHTML = `<span>Page ${i + 1}${(pg.pdfBackground || pg.pdfBlobId) ? ' (PDF)' : ''}</span>`;

      const acts = document.createElement('div');
      acts.className = 'page-thumb-actions';

      const dup = document.createElement('button');
      dup.className = 'icon-btn-sm';
      dup.title = 'Duplicate Page';
      dup.innerHTML = Utils.svgIcon('duplicate', 13);
      dup.addEventListener('click', async (e) => {
        e.stopPropagation();
        const clone = Utils.deepClone(pg);
        clone.id = Utils.uid('pg');
        pages.splice(i + 1, 0, clone);
        for (let k = 0; k < pages.length; k++) {
          pages[k].order = k;
          await DB.put('pages', pages[k]);
        }
        currentPageIndex = i + 1;
        await rebuildWorkspaceLayout();
        if (isVerticalScrollActive()) {
          const sheet = document.querySelector(`#pages-stack .page-sheet[data-page-index="${currentPageIndex}"]`);
          if (sheet) sheet.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        Utils.toast('Page duplicated');
      });

      const del = document.createElement('button');
      del.className = 'icon-btn-sm';
      del.title = 'Delete Page';
      del.innerHTML = Utils.svgIcon('close', 13);
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        deletePage(i);
      });

      acts.appendChild(dup);
      acts.appendChild(del);
      row.appendChild(acts);
      row.addEventListener('click', () => goToPage(i));
      list.appendChild(row);
    });
  }

  // ==================== LAYERS ====================
  function renderLayersList() {
    const pg = getCurrentPage();
    const list = document.getElementById('layers-list');
    list.innerHTML = '';
    if (!pg) return;

    const reversed = [...pg.layers].reverse();
    reversed.forEach((lyr) => {
      const row = document.createElement('div');
      row.className = 'layer-row' + (lyr.id === pg.activeLayerId ? ' active' : '');

      const visBtn = document.createElement('button');
      visBtn.className = 'icon-btn-sm';
      visBtn.title = lyr.visible ? 'Hide Layer' : 'Show Layer';
      visBtn.innerHTML = Utils.svgIcon(lyr.visible ? 'eye' : 'eyeOff', 14);
      visBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        lyr.visible = !lyr.visible;
        InkEngine.renderInk();
        renderLayersList();
        pushHistoryAndSave('primary');
      });

      const nameEl = document.createElement('span');
      nameEl.className = 'layer-name';
      nameEl.textContent = lyr.name;
      nameEl.title = 'Double-click to rename';
      nameEl.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        const next = prompt('Layer name:', lyr.name);
        if (next && next.trim()) {
          lyr.name = next.trim();
          renderLayersList();
          pushHistoryAndSave('primary');
        }
      });

      const lockBtn = document.createElement('button');
      lockBtn.className = 'icon-btn-sm';
      lockBtn.title = lyr.locked ? 'Unlock Layer' : 'Lock Layer';
      lockBtn.innerHTML = Utils.svgIcon(lyr.locked ? 'lock' : 'unlock', 13);
      lockBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        lyr.locked = !lyr.locked;
        renderLayersList();
        pushHistoryAndSave('primary');
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'icon-btn-sm';
      delBtn.title = 'Delete Layer';
      delBtn.innerHTML = Utils.svgIcon('trash', 13);
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (pg.layers.length <= 1) {
          Utils.toast('Cannot delete the only layer');
          return;
        }
        pg.layers = pg.layers.filter((x) => x.id !== lyr.id);
        if (pg.activeLayerId === lyr.id) pg.activeLayerId = pg.layers[0].id;
        InkEngine.renderInk();
        renderLayersList();
        pushHistoryAndSave('primary');
      });

      row.appendChild(visBtn);
      row.appendChild(nameEl);
      row.appendChild(lockBtn);
      row.appendChild(delBtn);

      row.addEventListener('click', () => {
        pg.activeLayerId = lyr.id;
        renderLayersList();
      });

      list.appendChild(row);
    });
  }

  function addLayer() {
    const pg = getCurrentPage();
    if (!pg) return;
    const lyr = {
      id: Utils.uid('lyr'),
      name: `Layer ${pg.layers.length + 1}`,
      visible: true,
      locked: false,
      strokes: []
    };
    pg.layers.push(lyr);
    pg.activeLayerId = lyr.id;
    renderLayersList();
    pushHistoryAndSave('primary');
  }

  // ==================== UNDO / REDO & SAVING ====================
  function snapshotHistory(pg) {
    if (!pg) return;
    const hist = getPageHistory(pg.id);
    hist.undo.push(JSON.stringify({
      layers: pg.layers,
      activeLayerId: pg.activeLayerId,
      objects: pg.objects,
      template: pg.template,
      paperColor: pg.paperColor
    }));
    if (hist.undo.length > MAX_HISTORY) hist.undo.shift();
  }

  function pushHistoryAndSave(pane = 'primary') {
    const pg = pane === 'split' ? getSplitCurrentPage() : getCurrentPage();
    if (!pg) return;
    snapshotHistory(pg);
    getPageHistory(pg.id).redo = [];
    scheduleSaveOnly(pane);
  }

  function scheduleSaveOnly(pane = activePane) {
    setSaveStatus('Saving...');
    if (pane === 'split') saveSplitDebounced();
    else saveDebounced();
  }

  async function persistCurrentPage() {
    const pg = getCurrentPage();
    if (!pg || !notebook) return;
    await DB.put('pages', pg);
    notebook.updatedAt = Date.now();
    await DB.put('notebooks', notebook);
    setSaveStatus('Saved locally');
  }

  async function persistSplitPage() {
    const pg = getSplitCurrentPage();
    if (!pg || !splitNotebook) return;
    await DB.put('pages', pg);
    splitNotebook.updatedAt = Date.now();
    await DB.put('notebooks', splitNotebook);
    setSaveStatus('Saved locally');
  }

  function undo() {
    const useSplit = activePane === 'split' && isSplitOpen;
    const pg = useSplit ? getSplitCurrentPage() : getCurrentPage();
    if (!pg) return;
    const hist = getPageHistory(pg.id);
    if (hist.undo.length <= 1) return;
    hist.redo.push(hist.undo.pop());
    applyHistoryState(useSplit ? 'split' : 'primary', hist.undo[hist.undo.length - 1]);
  }

  function redo() {
    const useSplit = activePane === 'split' && isSplitOpen;
    const pg = useSplit ? getSplitCurrentPage() : getCurrentPage();
    if (!pg) return;
    const hist = getPageHistory(pg.id);
    if (hist.redo.length === 0) return;
    const next = hist.redo.pop();
    hist.undo.push(next);
    applyHistoryState(useSplit ? 'split' : 'primary', next);
  }

  function applyHistoryState(pane, jsonStr) {
    const useSplit = pane === 'split';
    const pg = useSplit ? getSplitCurrentPage() : getCurrentPage();
    if (!pg) return;
    const snap = JSON.parse(jsonStr);
    pg.layers = snap.layers;
    pg.activeLayerId = snap.activeLayerId;
    pg.objects = snap.objects;
    pg.template = snap.template;
    pg.paperColor = snap.paperColor;
    if (useSplit) {
      splitEngine.setPage(pg, 'page');
      splitObjects.setPage(pg);
    } else {
      InkEngine.setPage(pg, notebook.mode || 'page');
      Objects.setPage(pg);
      renderLayersList();
    }
    scheduleSaveOnly(pane);
  }

  // ==================== WRITABLE SPLIT SCREEN ====================
  async function toggleSplitScreen(force) {
    const pane = document.getElementById('split-pane');
    const btn = document.getElementById('btn-split-toggle');
    const willOpen = typeof force === 'boolean' ? force : pane.classList.contains('hidden');

    if (!willOpen && isSplitOpen) {
      await persistSplitPage();
    }

    isSplitOpen = willOpen;
    pane.classList.toggle('hidden', !willOpen);
    btn.classList.toggle('active', willOpen);

    if (willOpen) {
      await populateSplitSelectorAndOpenDefault();
      // Sync active tool settings to splitEngine
      splitEngine.setTool(InkEngine.state.tool);
      splitEngine.setColor(InkEngine.state.color);
      splitEngine.setSize(InkEngine.state.size);
      splitEngine.setEraserMode(InkEngine.state.eraserMode);
      splitEngine.setLaserMode(InkEngine.state.laserMode);
      splitEngine.setStylusOnly(InkEngine.state.stylusOnly);
      setActivePane('split');
    } else {
      setActivePane('primary');
    }

    if (notebook?.mode === 'infinite') {
      InkEngine.resizeCanvases();
      InkEngine.renderAll();
    }
  }

  async function populateSplitSelectorAndOpenDefault() {
    splitNotebooks = await DB.getAll('notebooks');

    let targetId = null;

    // If viewing a PDF, automatically pair/create a writable lined Notes notebook!
    if (notebook.isPdf) {
      if (notebook.pairedNotesId && splitNotebooks.some((n) => n.id === notebook.pairedNotesId)) {
        targetId = notebook.pairedNotesId;
      } else {
        const created = await createWritableNotesNotebook(`Notes — ${notebook.title || 'PDF'}`);
        notebook.pairedNotesId = created.id;
        await DB.put('notebooks', notebook);
        splitNotebooks = await DB.getAll('notebooks');
        targetId = created.id;
        Utils.toast(`Created paired notes: "${created.title}"`);
      }
    } else {
      const other = splitNotebooks.find((n) => n.id !== notebook.id);
      targetId = other ? other.id : notebook.id;
    }

    refreshSplitDropdown(targetId);
    await loadSplitNotebook(targetId);
  }

  function refreshSplitDropdown(selectedId) {
    const sel = document.getElementById('split-nb-select');
    sel.innerHTML = '';
    splitNotebooks.forEach((n) => {
      const opt = document.createElement('option');
      opt.value = n.id;
      opt.textContent = n.title || 'Untitled';
      if (n.id === selectedId) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  async function createWritableNotesNotebook(titleText) {
    const nbId = Utils.uid('nb');
    const pgId = Utils.uid('pg');
    const lyrId = Utils.uid('lyr');
    const now = Date.now();

    const nbObj = {
      id: nbId,
      title: titleText,
      folderId: notebook?.folderId || '',
      tags: ['notes'],
      favorite: false,
      mode: 'page',
      scrollLayout: 'vertical',
      template: 'lined',
      paperColor: '#ffffff',
      cover: 'indigo',
      audioClips: [],
      createdAt: now,
      updatedAt: now
    };

    await DB.put('notebooks', nbObj);
    await DB.put('pages', {
      id: pgId,
      notebookId: nbId,
      order: 0,
      template: 'lined',
      paperColor: '#ffffff',
      pdfBackground: null,
      layers: [{ id: lyrId, name: 'Layer 1', visible: true, locked: false, strokes: [] }],
      activeLayerId: lyrId,
      objects: []
    });

    return nbObj;
  }

  async function createAndOpenSplitNote() {
    await persistSplitPage();
    const defaultName = notebook?.title ? `Notes — ${notebook.title}` : 'Quick Study Notes';
    const title = prompt('New split notes title:', defaultName);
    if (!title || !title.trim()) return;

    const created = await createWritableNotesNotebook(title.trim());
    if (notebook?.isPdf) {
      notebook.pairedNotesId = created.id;
      await DB.put('notebooks', notebook);
    }
    splitNotebooks = await DB.getAll('notebooks');
    refreshSplitDropdown(created.id);
    await loadSplitNotebook(created.id);
    Utils.toast('Opened new writable notes!');
  }

  async function loadSplitNotebook(nbId) {
    await persistSplitPage();
    splitNotebook = await DB.getById('notebooks', nbId);
    if (!splitNotebook) return;
    splitPages = await DB.getPagesByNotebook(nbId);
    if (splitPages.length === 0) {
      const pg = createBlankPageFor(nbId, 0, splitNotebook.template || 'lined', splitNotebook.paperColor || '#ffffff');
      await DB.put('pages', pg);
      splitPages = [pg];
    }
    splitPageIndex = 0;
    fitSplitWidth(false);
    await rebuildPaneStack(getPaneConfig('split'));
    document.getElementById('split-viewport').scrollTop = 0;
  }

  function loadSplitPageIntoCanvas() {
    const pg = getSplitCurrentPage();
    if (!pg) return;
    if (!pg.layers || pg.layers.length === 0) {
      pg.layers = [{ id: Utils.uid('lyr'), name: 'Layer 1', visible: true, locked: false, strokes: [] }];
      pg.activeLayerId = pg.layers[0].id;
    }
    if (!pg.activeLayerId) pg.activeLayerId = pg.layers[0].id;

    splitEngine.setPage(pg, 'page');
    splitObjects.setPage(pg);
    document.getElementById('split-page-info').textContent = `${splitPageIndex + 1} / ${splitPages.length}`;
    document.getElementById('split-template-select').value = pg.template || 'lined';
    if (activePane === 'split') syncPaperControlsUI(pg);
  }

  async function addSplitPage() {
    if (!splitNotebook) return;
    await persistSplitPage();
    const cur = getSplitCurrentPage();
    const pg = createBlankPageFor(
      splitNotebook.id,
      splitPages.length,
      cur?.template || splitNotebook.template || 'lined',
      cur?.paperColor || splitNotebook.paperColor || '#ffffff'
    );
    splitPages.push(pg);
    await DB.put('pages', pg);

    const cfg = getPaneConfig('split');
    await refreshSheetSnapshot(cfg, splitPageIndex);
    const w = Math.round(splitEngine.state.pageWidth * splitEngine.state.zoom);
    const h = Math.round(splitEngine.state.pageHeight * splitEngine.state.zoom);
    const newIdx = splitPages.length - 1;
    const sheet = createPageSheetElement(cfg, pg, newIdx, w, h);
    cfg.stackEl.appendChild(sheet);

    splitPageIndex = newIdx;
    mountStageOnSheet(cfg, newIdx);
    loadSplitPageIntoCanvas();
    snapshotHistory(pg);
    sheet.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setActivePane('split');
    Utils.toast(`Added note page ${splitPages.length}`);
  }

  function goToSplitPage(idx) {
    if (idx < 0 || idx >= splitPages.length) return;
    const cfg = getPaneConfig('split');
    if (idx !== splitPageIndex) activateSheet(cfg, idx);
    const sheet = cfg.stackEl.querySelector(`.page-sheet[data-page-index="${idx}"]`);
    if (sheet) sheet.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function setSplitZoom(z) {
    const clamped = Math.round(Math.max(0.35, Math.min(2.0, z)) * 100) / 100;
    const w = Math.round(splitEngine.state.pageWidth * clamped);
    const h = Math.round(splitEngine.state.pageHeight * clamped);
    document.querySelectorAll('#split-pages-stack .page-sheet').forEach((s) => {
      s.style.width = `${w}px`;
      s.style.height = `${h}px`;
    });
    splitEngine.setZoom(clamped);
    document.getElementById('split-zoom-label').textContent = `${Math.round(clamped * 100)}%`;
  }

  function fitSplitWidth(applyResize = true) {
    const vp = document.getElementById('split-viewport');
    const avail = Math.max(300, vp.clientWidth - 44);
    const fit = Math.min(1.0, Math.max(0.45, Math.round((avail / 850) * 100) / 100));
    if (applyResize) {
      setSplitZoom(fit);
    } else {
      splitEngine.state.zoom = fit;
      document.getElementById('split-zoom-label').textContent = `${Math.round(fit * 100)}%`;
    }
  }

  // ==================== UI HELPERS ====================
  function getActivePalette() {
    return paletteState.palettes.find((p) => p.id === paletteState.activeId) || paletteState.palettes[0];
  }

  function renderToolbarPalettes() {
    const wrap = document.getElementById('toolbar-color-swatches');
    const pal = getActivePalette();
    wrap.innerHTML = '';
    const activeColor = (InkEngine.state.tool === 'laser' ? InkEngine.state.laserColor : InkEngine.state.color).toLowerCase();

    pal.colors.forEach((col) => {
      const dot = document.createElement('button');
      dot.className = 'color-dot' + (col.toLowerCase() === activeColor ? ' active' : '');
      dot.dataset.color = col;
      dot.style.background = col;
      dot.title = col;
      dot.addEventListener('click', () => selectColor(col));
      wrap.appendChild(dot);
    });
  }

  function renderPalettePopover() {
    const sel = document.getElementById('palette-select');
    const pal = getActivePalette();
    sel.innerHTML = '';
    paletteState.palettes.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      if (p.id === pal.id) opt.selected = true;
      sel.appendChild(opt);
    });

    const grid = document.getElementById('palette-colors-grid');
    grid.innerHTML = '';
    const activeColor = (InkEngine.state.tool === 'laser' ? InkEngine.state.laserColor : InkEngine.state.color).toLowerCase();

    pal.colors.forEach((col, idx) => {
      const item = document.createElement('div');
      item.className = 'palette-swatch-item';

      const dot = document.createElement('button');
      dot.className = 'color-dot' + (col.toLowerCase() === activeColor ? ' active' : '');
      dot.style.background = col;
      dot.title = `Use ${col}`;
      dot.addEventListener('click', () => {
        selectColor(col);
        renderPalettePopover();
      });

      const del = document.createElement('button');
      del.className = 'palette-swatch-del';
      del.title = 'Remove color';
      del.textContent = '×';
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        if (pal.colors.length <= 1) {
          Utils.toast('Keep at least 1 color in palette');
          return;
        }
        pal.colors.splice(idx, 1);
        savePaletteState();
        renderToolbarPalettes();
        renderPalettePopover();
      });

      item.appendChild(dot);
      item.appendChild(del);
      grid.appendChild(item);
    });
  }

  function positionPopoverUnder(popEl, anchorEl) {
    const rect = anchorEl.getBoundingClientRect();
    const left = Math.min(window.innerWidth - 295, Math.max(10, rect.left));
    popEl.style.top = `${Math.round(rect.bottom + 6)}px`;
    popEl.style.left = `${Math.round(left)}px`;
  }

  function openPenDynamicsMenu(tool, anchorEl) {
    document.getElementById('palette-popover').classList.add('hidden');
    document.getElementById('eraser-menu').classList.add('hidden');
    editingDynamicsTool = tool;
    const labels = {
      fountain: 'Fountain Pen Settings',
      ballpoint: 'Ballpoint Pen Settings',
      pencil: 'Pencil Settings'
    };
    const dyn = penDynamics[tool] || { pressure: true, velocity: true };
    document.getElementById('pen-dynamics-title').textContent = labels[tool] || 'Pen Settings';
    document.getElementById('chk-pen-pressure').checked = dyn.pressure !== false;
    document.getElementById('chk-pen-velocity').checked = dyn.velocity !== false;

    const menu = document.getElementById('pen-dynamics-menu');
    positionPopoverUnder(menu, anchorEl);
    menu.classList.remove('hidden');
  }

  function openEraserMenu(anchorEl) {
    document.getElementById('palette-popover').classList.add('hidden');
    document.getElementById('pen-dynamics-menu').classList.add('hidden');
    const menu = document.getElementById('eraser-menu');
    positionPopoverUnder(menu, anchorEl);
    menu.classList.remove('hidden');
  }

  function clearActivePage(includeObjects = false) {
    const useSplit = activePane === 'split' && isSplitOpen;
    const pg = useSplit ? getSplitCurrentPage() : getCurrentPage();
    if (!pg) return;

    let lockedCount = 0;
    for (const lyr of pg.layers || []) {
      if (lyr.locked) {
        lockedCount++;
      } else {
        lyr.strokes = [];
      }
    }
    if (includeObjects) {
      pg.objects = [];
    }

    if (useSplit) {
      splitEngine.clearSelection();
      splitEngine.renderInk();
      splitObjects.render();
      pushHistoryAndSave('split');
    } else {
      InkEngine.clearSelection();
      InkEngine.renderInk();
      Objects.render();
      pushHistoryAndSave('primary');
    }

    if (lockedCount > 0) {
      Utils.toast('Cleared unlocked layers (locked layers kept) — Ctrl+Z to undo');
    } else {
      Utils.toast(includeObjects ? 'Cleared whole page (Ctrl+Z to undo)' : 'Cleared page ink (Ctrl+Z to undo)');
    }
  }

  // Gradual non-linear mapping: 0..100 -> 0.5px..20px (gives fine 0.5-6px range ~65% of slider travel)
  function sliderToPenSize(val) {
    const raw = 0.5 + Math.pow(Math.max(0, Math.min(100, val)) / 100, 1.85) * 19.5;
    const step = raw <= 5 ? 0.25 : 0.5;
    return Math.round(raw / step) * step;
  }

  function penSizeToSlider(sz) {
    const norm = Math.max(0, Math.min(1, (sz - 0.5) / 19.5));
    return Math.round(Math.pow(norm, 1 / 1.85) * 100);
  }

  function setPenSize(sz, syncSlider = true) {
    forBothEngines((eng) => eng.setSize(sz));
    if (syncSlider) {
      document.getElementById('pen-size-slider').value = String(penSizeToSlider(sz));
    }
    document.getElementById('pen-size-readout').textContent = `${sz}px`;
    document.querySelectorAll('.size-dot').forEach((d) => {
      d.classList.toggle('active', Number(d.dataset.size) === sz);
    });
  }

  function selectTool(tool) {
    forBothEngines((eng) => eng.setTool(tool));
    document.querySelectorAll('.tool-btn[data-tool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.tool === tool);
    });
    document.getElementById('btn-eraser-mode').classList.toggle('hidden', tool !== 'eraser');
    document.getElementById('btn-reveal-all-tape').classList.toggle('hidden', tool !== 'tape');
    document.getElementById('laser-controls').classList.toggle('hidden', tool !== 'laser');

    const activeColor = tool === 'laser' ? InkEngine.state.laserColor : InkEngine.state.color;
    document.querySelectorAll('#toolbar-color-swatches .color-dot').forEach((d) => {
      d.classList.toggle('active', d.dataset.color.toLowerCase() === activeColor.toLowerCase());
    });
    document.getElementById('custom-color-input').value = activeColor;
    document.getElementById('custom-color-hex').value = activeColor;
  }

  function selectColor(color) {
    forBothEngines((eng) => eng.setColor(color));
    document.querySelectorAll('#toolbar-color-swatches .color-dot').forEach((d) => {
      d.classList.toggle('active', d.dataset.color.toLowerCase() === color.toLowerCase());
    });
    document.getElementById('custom-color-input').value = color;
    document.getElementById('custom-color-hex').value = color;
  }

  function setZoom(z) {
    const clamped = Math.round(Math.max(0.35, Math.min(2.5, z)) * 100) / 100;
    if (isVerticalScrollActive()) {
      const w = Math.round(InkEngine.state.pageWidth * clamped);
      const h = Math.round(InkEngine.state.pageHeight * clamped);
      document.querySelectorAll('#pages-stack .page-sheet').forEach((s) => {
        s.style.width = `${w}px`;
        s.style.height = `${h}px`;
      });
    }
    InkEngine.setZoom(clamped);
    document.getElementById('zoom-label').textContent = `${Math.round(clamped * 100)}%`;
  }

  function insertImageToActivePane(src) {
    if (activePane === 'split' && isSplitOpen) {
      splitObjects.insertImage(src);
    } else {
      Objects.insertImage(src);
    }
  }

  function deleteActiveSelection() {
    if (activePane === 'split' && isSplitOpen) {
      splitEngine.deleteSelection();
    } else {
      InkEngine.deleteSelection();
    }
  }

  async function switchCanvasMode(mode) {
    if (!notebook) return;
    await persistCurrentPage();
    notebook.mode = mode;
    await DB.put('notebooks', notebook);
    applyModeUI(mode);
    await rebuildWorkspaceLayout();
  }

  async function switchScrollLayout(layout) {
    if (!notebook) return;
    await persistCurrentPage();
    notebook.scrollLayout = layout;
    await DB.put('notebooks', notebook);
    applyModeUI(notebook.mode || 'page');
    await rebuildWorkspaceLayout();
  }

  function applyModeUI(mode) {
    const vp = document.getElementById('primary-viewport');
    const isInf = mode === 'infinite';
    const isVert = getScrollLayout() === 'vertical';
    vp.classList.toggle('infinite-mode', isInf);
    document.getElementById('editor-mode-badge').textContent = isInf
      ? 'Infinite Canvas'
      : isVert
        ? 'Vertical Scroll'
        : 'Single Page';
    document.getElementById('mode-btn-page').classList.toggle('active', !isInf);
    document.getElementById('mode-btn-infinite').classList.toggle('active', isInf);
    document.getElementById('page-scroll-toggle-wrap').classList.toggle('hidden', isInf);
    document.getElementById('scroll-btn-vertical').classList.toggle('active', isVert);
    document.getElementById('scroll-btn-single').classList.toggle('active', !isVert);
    document.getElementById('page-nav-group').classList.toggle('hidden', isInf);
    document.getElementById('pages-thumb-section').classList.toggle('hidden', isInf);
  }

  function syncPaperControlsUI(pg) {
    if (!pg) return;
    const tpl = pg.template || 'blank';
    const col = pg.paperColor || '#ffffff';
    document.getElementById('page-template-select').value = tpl;
    document.getElementById('tray-template-select').value = tpl;
    document.getElementById('tray-paper-custom').value = col;
    updatePaperSwatches(col);
  }

  async function applyPaperSettingsToAllPages() {
    const useSplit = activePane === 'split' && isSplitOpen;
    const targetNb = useSplit ? splitNotebook : notebook;
    const targetPages = useSplit ? splitPages : pages;
    const curPg = useSplit ? getSplitCurrentPage() : getCurrentPage();
    if (!targetNb || !curPg || targetPages.length === 0) return;

    const tpl = curPg.template || 'blank';
    const col = curPg.paperColor || '#ffffff';

    targetNb.template = tpl;
    targetNb.paperColor = col;
    await DB.put('notebooks', targetNb);

    for (const p of targetPages) {
      p.template = tpl;
      p.paperColor = col;
      await DB.put('pages', p);
    }

    const cfg = getPaneConfig(useSplit ? 'split' : 'primary');
    if (useSplit) {
      splitEngine.renderBackground();
      splitObjects.render();
      document.getElementById('split-template-select').value = tpl;
    } else {
      InkEngine.renderBackground();
      Objects.render();
    }

    if (cfg.isVertical()) {
      for (let i = 0; i < targetPages.length; i++) {
        if (i === cfg.getIndex()) continue;
        const sheet = cfg.stackEl.querySelector(`.page-sheet[data-page-index="${i}"]`);
        if (sheet?.dataset.rendered) refreshSheetSnapshot(cfg, i);
      }
    }

    Utils.toast(`Applied ruling & color to all ${targetPages.length} page(s)`);
  }

  function updatePaperSwatches(paperColor) {
    document.querySelectorAll('.paper-swatch').forEach((s) => {
      s.classList.toggle('active', s.dataset.paper.toLowerCase() === (paperColor || '').toLowerCase());
    });
  }

  function toggleDrawer(drawerId, btnId, force) {
    const drawer = document.getElementById(drawerId);
    const btn = document.getElementById(btnId);
    const open = typeof force === 'boolean' ? force : drawer.classList.contains('hidden');
    drawer.classList.toggle('hidden', !open);
    btn.classList.toggle('active', open);
    if (notebook?.mode === 'infinite') {
      InkEngine.resizeCanvases();
      InkEngine.renderAll();
    }
  }

  function setSaveStatus(text) {
    document.getElementById('save-status').textContent = text;
  }

  async function exportNotebookJSON() {
    if (!notebook) return;
    await persistCurrentPage();
    const payload = { app: 'InkwiseNotebook', notebook, pages };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const safeName = (notebook.title || 'notebook').replace(/[^a-z0-9_-]+/gi, '_');
    Utils.downloadBlob(blob, `${safeName}.json`);
    Utils.toast('Notebook JSON exported');
  }

  async function closeToLibrary() {
    await persistCurrentPage();
    if (isSplitOpen) await persistSplitPage();
    Audio.stopAll();
    Inkwise.YouTube.toggle(false);
    Inkwise.App.showLibrary();
  }

  return {
    init,
    open,
    undo,
    redo,
    selectTool,
    selectColor,
    setZoom,
    scheduleSaveOnly,
    insertImageToActivePane,
    deleteActiveSelection,
    getNotebook: () => notebook,
    getPages: () => pages
  };
})();
