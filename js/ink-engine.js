window.Inkwise = window.Inkwise || {};

Inkwise.createInkEngine = function () {
  const { Utils, Templates } = Inkwise;

  let bgCanvas, inkCanvas, overlayCanvas;
  let stageEl, viewportEl, objectsLayerEl, lassoActionsEl, liveCursorEl;
  let bgCtx, inkCtx, overlayCtx;

  let state = {
    tool: 'fountain', // fountain | ballpoint | pencil | highlighter | eraser | lasso | shape | laser | text | sticky | tape | pan
    color: '#1e293b',
    laserColor: '#ef4444',
    laserMode: 'trail', // 'trail' | 'dot'
    size: 4,
    eraserMode: 'stroke', // 'stroke' | 'precision'
    stylusOnly: false,
    dynamics: {
      fountain: { pressure: true, velocity: true },
      ballpoint: { pressure: true, velocity: true },
      pencil: { pressure: true, velocity: true }
    },
    mode: 'page', // 'page' | 'infinite'
    pageWidth: 850,
    pageHeight: 1120,
    zoom: 1,
    panX: 0,
    panY: 0
  };

  let activePage = null;
  let pdfBgImage = null;
  let pdfBgUrl = null;
  let onCommitCallback = null;
  let onZoomChangeCallback = null;
  let onCreateObjectCallback = null;
  let onActivatePaneCallback = null;

  // Drawing interaction state
  let isDrawing = false;
  let activePointerId = null;
  let currentStroke = null;
  let holdSnapTimer = null;
  let shapeSnapApplied = false;

  // Panning interaction
  let isPanning = false;
  let panStart = { x: 0, y: 0, origX: 0, origY: 0 };

  // Samsung Notes-style Laser pointer & Eraser trail
  let laserStrokes = [];
  let activeLaserStroke = null;
  let laserDot = null;
  let eraserTrail = [];
  let laserAnimId = null;

  // Lasso selection
  let lassoPath = [];
  let selectedStrokeIds = new Set();
  let selectionBox = null;
  let isDraggingSelection = false;
  let dragLast = null;

  function init(elements, callbacks = {}) {
    bgCanvas = elements.bg;
    inkCanvas = elements.ink;
    overlayCanvas = elements.overlay;
    stageEl = elements.stage || document.getElementById('canvas-stage');
    viewportEl = elements.viewport || document.getElementById('primary-viewport');
    objectsLayerEl = elements.objectsLayer || document.getElementById('objects-layer');
    lassoActionsEl = elements.lassoActions || null;

    bgCtx = bgCanvas.getContext('2d');
    inkCtx = inkCanvas.getContext('2d');
    overlayCtx = overlayCanvas.getContext('2d');
    onCommitCallback = callbacks.onCommit || (() => {});
    onZoomChangeCallback = callbacks.onZoomChange || ((z) => setZoomInternal(z));
    onCreateObjectCallback = callbacks.onCreateObject || ((t, x, y) => Inkwise.Objects.createAt(t, x, y));
    onActivatePaneCallback = callbacks.onActivate || (() => {});

    // Create always-visible pen crosshair/dot & eraser cursor inside stage
    liveCursorEl = document.createElement('div');
    liveCursorEl.className = 'ink-live-cursor hidden';
    stageEl.appendChild(liveCursorEl);
    renderLiveCursorShape();
    applyCanvasCursor();

    bindPointerEvents();
  }

  const pdfBlobCache = new Map();

  async function resolvePagePdfSrc(page) {
    if (!page) return null;
    if (page.pdfBackground) return page.pdfBackground;
    if (!page.pdfBlobId) return null;
    if (pdfBlobCache.has(page.pdfBlobId)) {
      const cached = pdfBlobCache.get(page.pdfBlobId);
      // Refresh LRU order
      pdfBlobCache.delete(page.pdfBlobId);
      pdfBlobCache.set(page.pdfBlobId, cached);
      return cached;
    }
    const rec = await Inkwise.DB.getById('blobs', page.pdfBlobId);
    if (!rec || !rec.dataUrl) return null;
    if (pdfBlobCache.size >= 16) {
      const oldestKey = pdfBlobCache.keys().next().value;
      pdfBlobCache.delete(oldestKey);
    }
    pdfBlobCache.set(page.pdfBlobId, rec.dataUrl);
    return rec.dataUrl;
  }

  function setPage(page, mode = 'page') {
    activePage = page;
    state.mode = mode;
    clearSelection();

    // Load PDF background image (supports both legacy inline and lazy blob storage)
    const targetKey = page?.pdfBlobId || page?.pdfBackground || null;
    if (pdfBgUrl !== targetKey) {
      pdfBgUrl = targetKey;
      pdfBgImage = null;
      if (targetKey) {
        const expectedKey = targetKey;
        resolvePagePdfSrc(page).then((src) => {
          if (!src || pdfBgUrl !== expectedKey) return;
          const img = new Image();
          img.onload = () => {
            if (pdfBgUrl !== expectedKey) return;
            pdfBgImage = img;
            renderAll();
          };
          img.src = src;
        });
      }
    }

    resizeCanvases();
    renderAll();
  }

  function resizeCanvases() {
    if (!stageEl || !viewportEl) return;
    const dpr = window.devicePixelRatio || 1;

    let cssW, cssH;
    if (state.mode === 'infinite') {
      cssW = Math.max(300, viewportEl.clientWidth);
      cssH = Math.max(300, viewportEl.clientHeight);
      stageEl.style.width = `${cssW}px`;
      stageEl.style.height = `${cssH}px`;
    } else {
      cssW = Math.round(state.pageWidth * state.zoom);
      cssH = Math.round(state.pageHeight * state.zoom);
      stageEl.style.width = `${cssW}px`;
      stageEl.style.height = `${cssH}px`;
    }

    [bgCanvas, inkCanvas, overlayCanvas].forEach((c) => {
      c.width = Math.round(cssW * dpr);
      c.height = Math.round(cssH * dpr);
    });

    if (objectsLayerEl) {
      if (state.mode === 'infinite') {
        objectsLayerEl.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
        objectsLayerEl.style.transformOrigin = '0 0';
      } else {
        objectsLayerEl.style.transform = `scale(${state.zoom})`;
        objectsLayerEl.style.transformOrigin = '0 0';
      }
    }
  }

  function clientToWorld(clientX, clientY) {
    const rect = inkCanvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    if (state.mode === 'infinite') {
      return {
        x: (sx - state.panX) / state.zoom,
        y: (sy - state.panY) / state.zoom
      };
    }
    return {
      x: sx / state.zoom,
      y: sy / state.zoom
    };
  }

  function applyCanvasCursor() {
    if (!inkCanvas) return;
    if (state.tool === 'pan') {
      inkCanvas.style.cursor = isPanning ? 'grabbing' : 'grab';
    } else if (state.tool === 'text') {
      inkCanvas.style.cursor = 'text';
    } else {
      inkCanvas.style.cursor = 'none';
    }
  }

  function renderLiveCursorShape() {
    if (!liveCursorEl) return;
    if (state.tool === 'pan' || state.tool === 'text') {
      liveCursorEl.classList.add('hidden');
      liveCursorEl.innerHTML = '';
      return;
    }

    if (state.tool === 'eraser') {
      const radius = Math.max(8, state.size * 2.2) * state.zoom;
      const d = Math.max(14, Math.round(radius * 2));
      liveCursorEl.innerHTML = `
        <div class="cursor-eraser" style="width:${d}px;height:${d}px;margin-left:${-d / 2}px;margin-top:${-d / 2}px;">
          <div class="eraser-ring" style="width:${d}px;height:${d}px;"></div>
          <svg class="eraser-badge" viewBox="0 0 24 24" fill="none">
            <path d="M16.24 3.56l4.2 4.2a2 2 0 0 1 0 2.83l-9.9 9.9a2 2 0 0 1-1.41.59H5.5a2 2 0 0 1-1.41-.59l-1.53-1.53a2 2 0 0 1 0-2.83l10.85-10.85a2 2 0 0 1 2.83 0z" fill="#f9a8d4" stroke="#111827" stroke-width="1.8"/>
            <path d="M8.5 10.5l5 5" stroke="#111827" stroke-width="1.8"/>
          </svg>
        </div>
      `;
      return;
    }

    const activeColor = state.tool === 'laser' ? state.laserColor : state.color;
    const dotSize = Math.max(4, Math.min(12, Math.round(state.size * state.zoom)));
    liveCursorEl.innerHTML = `
      <div class="cursor-crosshair">
        <svg viewBox="0 0 24 24" width="24" height="24">
          <path d="M12 2v6M12 16v6M2 12h6M16 12h6" stroke="#ffffff" stroke-width="3" stroke-linecap="round" opacity="0.9"/>
          <path d="M12 2v6M12 16v6M2 12h6M16 12h6" stroke="#111827" stroke-width="1.5" stroke-linecap="round"/>
        </svg>
        <span class="cursor-dot" style="width:${dotSize}px;height:${dotSize}px;background:${activeColor};"></span>
      </div>
    `;
  }

  function updateLiveCursor(e) {
    if (!liveCursorEl || !inkCanvas) return;
    if (e.pointerType === 'touch' || state.tool === 'pan' || state.tool === 'text') {
      liveCursorEl.classList.add('hidden');
      return;
    }
    const rect = inkCanvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    if (!isDrawing && (x < 0 || y < 0 || x > rect.width || y > rect.height)) {
      liveCursorEl.classList.add('hidden');
      return;
    }
    liveCursorEl.classList.remove('hidden');
    liveCursorEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  function bindPointerEvents() {
    inkCanvas.addEventListener('pointerenter', updateLiveCursor);
    inkCanvas.addEventListener('pointerleave', () => {
      if (!isDrawing && liveCursorEl) liveCursorEl.classList.add('hidden');
    });
    inkCanvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);

    viewportEl.addEventListener('wheel', (e) => {
      if (e.ctrlKey || state.mode === 'infinite') {
        if (e.ctrlKey) {
          e.preventDefault();
          const delta = e.deltaY < 0 ? 1.08 : 0.92;
          const nextZoom = Math.min(3, Math.max(0.35, state.zoom * delta));
          onZoomChangeCallback(nextZoom);
        } else if (state.mode === 'infinite') {
          e.preventDefault();
          state.panX -= e.deltaX;
          state.panY -= e.deltaY;
          resizeCanvases();
          renderAll();
        }
      }
    }, { passive: false });
  }

  function isWritingTool(t) {
    return ['fountain', 'ballpoint', 'pencil', 'highlighter', 'shape'].includes(t);
  }

  function onPointerDown(e) {
    if (!activePage) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    // Palm rejection: if stylus-only is enabled, ignore finger/touch for drawing
    if (state.stylusOnly && e.pointerType === 'touch' && state.tool !== 'pan') {
      return;
    }

    onActivatePaneCallback();
    updateLiveCursor(e);
    const world = clientToWorld(e.clientX, e.clientY);

    // Creation tools for objects (Text, Sticky, Recall Tape)
    if (state.tool === 'text' || state.tool === 'sticky' || state.tool === 'tape') {
      onCreateObjectCallback(state.tool, world.x, world.y);
      return;
    }

    // Panning
    if (state.tool === 'pan' || e.buttons === 4) {
      isPanning = true;
      activePointerId = e.pointerId;
      panStart = {
        x: e.clientX,
        y: e.clientY,
        origX: state.panX,
        origY: state.panY,
        scrollLeft: viewportEl.scrollLeft,
        scrollTop: viewportEl.scrollTop
      };
      inkCanvas.style.cursor = 'grabbing';
      return;
    }

    // Active layer lock guard
    const layer = getActiveLayer();
    if (!layer || (layer.locked && state.tool !== 'laser' && state.tool !== 'lasso')) {
      Utils.toast('Active layer is locked');
      return;
    }

    // Samsung Notes-style Laser pointer
    if (state.tool === 'laser') {
      try { inkCanvas.setPointerCapture(e.pointerId); } catch (_) {}
      isDrawing = true;
      activePointerId = e.pointerId;
      if (state.laserMode === 'dot') {
        laserDot = {
          x: world.x,
          y: world.y,
          color: state.laserColor,
          size: state.size,
          trail: [{ x: world.x, y: world.y, t: performance.now() }],
          releasedAt: null
        };
      } else {
        activeLaserStroke = {
          color: state.laserColor,
          size: state.size,
          points: [{ x: world.x, y: world.y }],
          releasedAt: null
        };
        laserStrokes.push(activeLaserStroke);
      }
      startLaserLoop();
      return;
    }

    // Lasso interaction: check if dragging existing selection box
    if (state.tool === 'lasso' && selectionBox && pointInBox(world, selectionBox)) {
      isDraggingSelection = true;
      activePointerId = e.pointerId;
      dragLast = world;
      return;
    }

    if (state.tool === 'lasso') {
      clearSelection();
      isDrawing = true;
      activePointerId = e.pointerId;
      lassoPath = [world];
      return;
    }

    // Eraser
    if (state.tool === 'eraser') {
      try { inkCanvas.setPointerCapture(e.pointerId); } catch (_) {}
      isDrawing = true;
      activePointerId = e.pointerId;
      eraserTrail.push({ x: world.x, y: world.y, t: performance.now() });
      startLaserLoop();
      eraseAt(world.x, world.y);
      return;
    }

    // Writing / Shape tools
    if (isWritingTool(state.tool)) {
      try { inkCanvas.setPointerCapture(e.pointerId); } catch (_) {}
      isDrawing = true;
      activePointerId = e.pointerId;
      shapeSnapApplied = false;

      const isPen = e.pointerType === 'pen';
      const dyn = state.dynamics[state.tool] || { pressure: true, velocity: true };
      const pressure = isPen ? (e.pressure > 0 ? e.pressure : 0.25) : 0.5;
      const nowT = e.timeStamp || performance.now();
      const audioMeta = Inkwise.Audio.getRecordingTimestamp();

      currentStroke = {
        id: Utils.uid('str'),
        tool: state.tool,
        color: state.color,
        size: state.size,
        hasPressure: isPen,
        usePressure: dyn.pressure !== false,
        useVelocity: dyn.velocity !== false,
        isShape: state.tool === 'shape',
        shapeKind: null,
        audioClipId: audioMeta ? audioMeta.clipId : null,
        audioTime: audioMeta ? audioMeta.time : null,
        points: [{ x: world.x, y: world.y, p: pressure, t: nowT }]
      };

      scheduleHoldSnap();
      renderOverlayStroke();
    }
  }

  function onPointerMove(e) {
    if (isDrawing || e.target === inkCanvas) {
      updateLiveCursor(e);
    }

    if (isPanning && e.pointerId === activePointerId) {
      const dx = e.clientX - panStart.x;
      const dy = e.clientY - panStart.y;
      if (state.mode === 'infinite') {
        state.panX = panStart.origX + dx;
        state.panY = panStart.origY + dy;
        resizeCanvases();
        renderAll();
      } else {
        viewportEl.scrollLeft = panStart.scrollLeft - dx;
        viewportEl.scrollTop = panStart.scrollTop - dy;
      }
      return;
    }

    if (isDraggingSelection && e.pointerId === activePointerId) {
      const world = clientToWorld(e.clientX, e.clientY);
      const dx = world.x - dragLast.x;
      const dy = world.y - dragLast.y;
      moveSelectedStrokes(dx, dy);
      dragLast = world;
      renderAll();
      renderLassoOverlay();
      return;
    }

    if (!isDrawing || e.pointerId !== activePointerId) return;
    const world = clientToWorld(e.clientX, e.clientY);

    if (state.tool === 'laser') {
      if (state.laserMode === 'dot' && laserDot) {
        laserDot.x = world.x;
        laserDot.y = world.y;
        laserDot.trail.push({ x: world.x, y: world.y, t: performance.now() });
      } else if (activeLaserStroke) {
        const last = activeLaserStroke.points[activeLaserStroke.points.length - 1];
        if (!last || Math.hypot(world.x - last.x, world.y - last.y) >= 1.5) {
          activeLaserStroke.points.push({ x: world.x, y: world.y });
        }
      }
      return;
    }

    if (state.tool === 'lasso') {
      lassoPath.push(world);
      renderLassoOverlay();
      return;
    }

    if (state.tool === 'eraser') {
      eraserTrail.push({ x: world.x, y: world.y, t: performance.now() });
      startLaserLoop();
      eraseAt(world.x, world.y);
      return;
    }

    if (currentStroke && !shapeSnapApplied) {
      const coalesced = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      const events = coalesced && coalesced.length > 0 ? coalesced : [e];
      let added = false;

      for (const ev of events) {
        const pt = clientToWorld(ev.clientX, ev.clientY);
        const last = currentStroke.points[currentStroke.points.length - 1];
        const dist = Math.hypot(pt.x - last.x, pt.y - last.y);
        if (dist < 1.1) continue;

        const isPen = ev.pointerType === 'pen';
        if (isPen) currentStroke.hasPressure = true;
        const pressure = isPen ? (ev.pressure > 0 ? ev.pressure : last.p) : 0.5;
        const t = ev.timeStamp || performance.now();
        currentStroke.points.push({ x: pt.x, y: pt.y, p: pressure, t });
        added = true;
      }

      if (added) {
        scheduleHoldSnap();
        renderOverlayStroke();
      }
    }
  }

  function onPointerUp(e) {
    if (isPanning && e.pointerId === activePointerId) {
      isPanning = false;
      activePointerId = null;
      applyCanvasCursor();
      return;
    }

    if (e.target === inkCanvas || isDrawing) {
      updateLiveCursor(e);
    }

    if (isDraggingSelection && e.pointerId === activePointerId) {
      isDraggingSelection = false;
      activePointerId = null;
      onCommitCallback('Move selection');
      return;
    }

    if (!isDrawing || e.pointerId !== activePointerId) return;
    clearTimeout(holdSnapTimer);
    isDrawing = false;
    activePointerId = null;

    if (state.tool === 'lasso') {
      finalizeLasso();
      return;
    }

    if (state.tool === 'eraser') {
      onCommitCallback('Erase');
      return;
    }

    if (state.tool === 'laser') {
      const now = performance.now();
      if (activeLaserStroke) {
        activeLaserStroke.releasedAt = now;
        activeLaserStroke = null;
      }
      if (laserDot) {
        laserDot.releasedAt = now;
      }
      return;
    }

    if (currentStroke) {
      if (currentStroke.tool === 'shape' && !shapeSnapApplied) {
        applyShapeRecognition(currentStroke);
      }

      if (currentStroke.points.length === 1) {
        // Tiny dot tap -> duplicate point slightly so single tap renders cleanly
        const p0 = currentStroke.points[0];
        currentStroke.points.push({ x: p0.x + 0.5, y: p0.y + 0.5, p: p0.p });
      }

      const layer = getActiveLayer();
      if (layer) {
        layer.strokes.push(currentStroke);
      }
      currentStroke = null;
      clearOverlay();
      renderInk();
      onCommitCallback('Draw stroke');
    }
  }

  // ==================== HOLD-TO-SNAP SHAPE RECOGNITION ====================
  function scheduleHoldSnap() {
    clearTimeout(holdSnapTimer);
    if (!currentStroke || currentStroke.tool === 'highlighter') return;
    holdSnapTimer = setTimeout(() => {
      if (isDrawing && currentStroke && currentStroke.points.length >= 6 && !shapeSnapApplied) {
        const snapped = applyShapeRecognition(currentStroke);
        if (snapped) {
          shapeSnapApplied = true;
          renderOverlayStroke();
          Utils.toast(`Snapped to ${currentStroke.shapeKind}`, 1100);
        }
      }
    }, 450);
  }

  function applyShapeRecognition(stroke) {
    const pts = stroke.points;
    if (pts.length < 4) return false;

    const first = pts[0];
    const last = pts[pts.length - 1];
    const closeDist = Math.hypot(last.x - first.x, last.y - first.y);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let totalLen = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
      if (i > 0) totalLen += Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y);
    }

    const w = maxX - minX;
    const h = maxY - minY;
    const diag = Math.hypot(w, h);
    if (diag < 18) return false;

    // 1. Straight Line / Arrow check (path length close to end-to-end distance)
    if (closeDist > diag * 0.72 && totalLen / Math.max(1, closeDist) < 1.22) {
      stroke.isShape = true;
      stroke.shapeKind = 'line';
      stroke.points = [
        { x: first.x, y: first.y, p: 0.5 },
        { x: last.x, y: last.y, p: 0.5 }
      ];
      return true;
    }

    // 2. Closed shape: Circle/Ellipse vs Rectangle vs Triangle
    if (closeDist < Math.max(40, diag * 0.35)) {
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const rx = w / 2;
      const ry = h / 2;

      // Measure how well points match an ellipse perimeter
      let ellipseError = 0;
      for (const p of pts) {
        const nx = rx > 2 ? (p.x - cx) / rx : 0;
        const ny = ry > 2 ? (p.y - cy) / ry : 0;
        const r = Math.hypot(nx, ny);
        ellipseError += Math.abs(r - 1);
      }
      ellipseError /= pts.length;

      // Measure how well points match the bounding box edges (rectangle)
      let rectError = 0;
      for (const p of pts) {
        const dLeft = Math.abs(p.x - minX);
        const dRight = Math.abs(p.x - maxX);
        const dTop = Math.abs(p.y - minY);
        const dBot = Math.abs(p.y - maxY);
        rectError += Math.min(dLeft, dRight, dTop, dBot);
      }
      rectError /= pts.length * Math.max(1, diag);

      stroke.isShape = true;
      if (ellipseError < 0.16 && rectError > 0.045) {
        stroke.shapeKind = 'ellipse';
        const ring = [];
        const steps = 40;
        for (let i = 0; i <= steps; i++) {
          const a = (i / steps) * Math.PI * 2;
          ring.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, p: 0.5 });
        }
        stroke.points = ring;
      } else {
        stroke.shapeKind = 'rectangle';
        stroke.points = [
          { x: minX, y: minY, p: 0.5 },
          { x: maxX, y: minY, p: 0.5 },
          { x: maxX, y: maxY, p: 0.5 },
          { x: minX, y: maxY, p: 0.5 },
          { x: minX, y: minY, p: 0.5 }
        ];
      }
      return true;
    }

    return false;
  }

  // ==================== ERASER ====================
  function eraseAt(wx, wy) {
    const layer = getActiveLayer();
    if (!layer || layer.locked) return;
    const radius = Math.max(8, state.size * 2.2);
    let changed = false;

    if (state.eraserMode === 'stroke') {
      const before = layer.strokes.length;
      layer.strokes = layer.strokes.filter((s) => !strokeHitTest(s, wx, wy, radius));
      changed = layer.strokes.length !== before;
    } else {
      // Precision eraser: split strokes at erased points
      const nextStrokes = [];
      for (const s of layer.strokes) {
        if (!strokeHitTest(s, wx, wy, radius)) {
          nextStrokes.push(s);
          continue;
        }
        changed = true;
        let segment = [];
        for (const p of s.points) {
          if (Math.hypot(p.x - wx, p.y - wy) <= radius) {
            if (segment.length >= 2) {
              nextStrokes.push({ ...s, id: Utils.uid('str'), points: segment });
            }
            segment = [];
          } else {
            segment.push(p);
          }
        }
        if (segment.length >= 2) {
          nextStrokes.push({ ...s, id: Utils.uid('str'), points: segment });
        }
      }
      layer.strokes = nextStrokes;
    }

    if (changed) renderInk();
  }

  function strokeHitTest(stroke, wx, wy, radius) {
    for (let i = 0; i < stroke.points.length; i++) {
      const p = stroke.points[i];
      if (Math.hypot(p.x - wx, p.y - wy) <= radius + stroke.size / 2) return true;
      if (i > 0) {
        const prev = stroke.points[i - 1];
        if (distToSegment(wx, wy, prev.x, prev.y, p.x, p.y) <= radius + stroke.size / 2) {
          return true;
        }
      }
    }
    return false;
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const l2 = (x2 - x1) ** 2 + (y2 - y1) ** 2;
    if (l2 === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * (x2 - x1) + (py - y1) * (y2 - y1)) / l2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (x1 + t * (x2 - x1)), py - (y1 + t * (y2 - y1)));
  }

  // ==================== LASSO SELECTION ====================
  function pointInPolygon(pt, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      const intersect = yi > pt.y !== yj > pt.y &&
        pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-9) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointInBox(pt, box) {
    return pt.x >= box.minX && pt.x <= box.maxX && pt.y >= box.minY && pt.y <= box.maxY;
  }

  function finalizeLasso() {
    const layer = getActiveLayer();
    if (!layer || lassoPath.length < 3) {
      lassoPath = [];
      clearOverlay();
      return;
    }

    selectedStrokeIds.clear();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

    for (const s of layer.strokes) {
      const hit = s.points.some((p) => pointInPolygon(p, lassoPath));
      if (hit) {
        selectedStrokeIds.add(s.id);
        for (const p of s.points) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
      }
    }

    lassoPath = [];
    if (selectedStrokeIds.size > 0) {
      selectionBox = { minX: minX - 10, minY: minY - 10, maxX: maxX + 10, maxY: maxY + 10 };
      if (lassoActionsEl) lassoActionsEl.classList.remove('hidden');
      renderLassoOverlay();
    } else {
      clearSelection();
    }
  }

  function clearSelection() {
    selectedStrokeIds.clear();
    selectionBox = null;
    lassoPath = [];
    if (lassoActionsEl) lassoActionsEl.classList.add('hidden');
    clearOverlay();
  }

  function moveSelectedStrokes(dx, dy) {
    const layer = getActiveLayer();
    if (!layer) return;
    for (const s of layer.strokes) {
      if (selectedStrokeIds.has(s.id)) {
        for (const p of s.points) {
          p.x += dx;
          p.y += dy;
        }
      }
    }
    if (selectionBox) {
      selectionBox.minX += dx;
      selectionBox.maxX += dx;
      selectionBox.minY += dy;
      selectionBox.maxY += dy;
    }
  }

  function duplicateSelection() {
    const layer = getActiveLayer();
    if (!layer || selectedStrokeIds.size === 0) return;
    const newIds = new Set();
    const copies = [];
    for (const s of layer.strokes) {
      if (selectedStrokeIds.has(s.id)) {
        const clone = Utils.deepClone(s);
        clone.id = Utils.uid('str');
        clone.points.forEach((p) => { p.x += 24; p.y += 24; });
        copies.push(clone);
        newIds.add(clone.id);
      }
    }
    layer.strokes.push(...copies);
    selectedStrokeIds = newIds;
    if (selectionBox) {
      selectionBox.minX += 24; selectionBox.maxX += 24;
      selectionBox.minY += 24; selectionBox.maxY += 24;
    }
    renderInk();
    renderLassoOverlay();
    onCommitCallback('Duplicate selection');
  }

  function recolorSelection(color) {
    const layer = getActiveLayer();
    if (!layer || selectedStrokeIds.size === 0) return;
    for (const s of layer.strokes) {
      if (selectedStrokeIds.has(s.id)) s.color = color;
    }
    renderInk();
    onCommitCallback('Recolor selection');
  }

  function deleteSelection() {
    const layer = getActiveLayer();
    if (!layer || selectedStrokeIds.size === 0) return;
    layer.strokes = layer.strokes.filter((s) => !selectedStrokeIds.has(s.id));
    clearSelection();
    renderInk();
    onCommitCallback('Delete selection');
  }

  // ==================== RENDERING ====================
  function getActiveLayer() {
    if (!activePage || !activePage.layers.length) return null;
    return activePage.layers.find((l) => l.id === activePage.activeLayerId) || activePage.layers[0];
  }

  function applyWorldTransform(ctx) {
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (state.mode === 'infinite') {
      ctx.translate(state.panX, state.panY);
    }
    ctx.scale(state.zoom, state.zoom);
  }

  function renderAll() {
    renderBackground();
    renderInk();
  }

  function renderBackground() {
    if (!activePage || !bgCtx) return;
    const dpr = window.devicePixelRatio || 1;
    const cssW = bgCanvas.width / dpr;
    const cssH = bgCanvas.height / dpr;

    bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bgCtx.clearRect(0, 0, cssW, cssH);

    if (state.mode === 'infinite') {
      Templates.renderBackground(
        bgCtx,
        cssW,
        cssH,
        activePage.template,
        activePage.paperColor,
        state.panX,
        state.panY,
        state.zoom
      );
    } else {
      bgCtx.save();
      bgCtx.scale(state.zoom, state.zoom);
      Templates.renderBackground(
        bgCtx,
        state.pageWidth,
        state.pageHeight,
        activePage.template,
        activePage.paperColor
      );
      if (pdfBgImage) {
        bgCtx.drawImage(pdfBgImage, 0, 0, state.pageWidth, state.pageHeight);
      }
      bgCtx.restore();
    }
  }

  function renderInk() {
    if (!activePage || !inkCtx) return;
    const dpr = window.devicePixelRatio || 1;
    inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    inkCtx.clearRect(0, 0, inkCanvas.width / dpr, inkCanvas.height / dpr);

    inkCtx.save();
    applyWorldTransform(inkCtx);
    const darkPaper = Templates.isDarkPaper(activePage.paperColor);

    // Draw layers from bottom to top
    for (const layer of activePage.layers) {
      if (!layer.visible) continue;
      // Draw highlighters first so ink stays crisp on top
      for (const s of layer.strokes) {
        if (s.tool === 'highlighter') drawStroke(inkCtx, s, darkPaper);
      }
      for (const s of layer.strokes) {
        if (s.tool !== 'highlighter') drawStroke(inkCtx, s, darkPaper);
      }
    }
    inkCtx.restore();
  }

  function drawStroke(ctx, s, darkPaper = false) {
    const pts = s.points;
    if (!pts || pts.length === 0) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;

    if (s.tool === 'highlighter') {
      ctx.globalAlpha = 0.32;
      ctx.globalCompositeOperation = darkPaper ? 'screen' : 'multiply';
      ctx.lineWidth = Math.max(12, s.size * 3.2);
      strokeSmoothPath(ctx, pts);
      ctx.restore();
      return;
    }

    if ((s.tool === 'fountain' || s.tool === 'ballpoint' || s.tool === 'pencil') && !s.isShape && pts.length > 1) {
      const isPencil = s.tool === 'pencil';
      const baseSize = isPencil ? Math.max(1.2, s.size * 0.85) : s.size;
      const usePressure = s.usePressure !== false && Boolean(s.hasPressure);
      const useVelocity = s.useVelocity !== false;

      if (!usePressure && !useVelocity) {
        ctx.globalAlpha = isPencil ? 0.72 : 1;
        ctx.lineWidth = baseSize;
        if (isPencil) {
          ctx.shadowColor = s.color;
          ctx.shadowBlur = 0.8;
        }
        strokeSmoothPath(ctx, pts);
        ctx.restore();
        return;
      }

      const widths = computeVariableWidths(pts, baseSize, s.tool, usePressure, useVelocity);

      if (isPencil) {
        ctx.shadowColor = s.color;
        ctx.shadowBlur = 0.8;
      }

      drawVariableWidthStroke(ctx, pts, widths, isPencil ? 0.72 : 1, isPencil && usePressure);
      ctx.restore();
      return;
    }

    // Snapped Shapes or single-point fallback
    ctx.lineWidth = s.size;
    if (s.isShape) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();
    } else {
      strokeSmoothPath(ctx, pts);
    }
    ctx.restore();
  }

  function computeVariableWidths(pts, baseSize, tool, usePressure, useVelocity) {
    const widths = new Array(pts.length);
    let smoothVel = 0.35;
    let smoothP = pts[0].p ?? 0.5;

    for (let i = 0; i < pts.length; i++) {
      if (i > 0) {
        const p0 = pts[i - 1];
        const p1 = pts[i];
        const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
        const dt = (p1.t && p0.t) ? Math.max(1.5, p1.t - p0.t) : 16;
        const rawVel = Math.min(4.0, dist / dt); // px per ms
        smoothVel = smoothVel * 0.68 + rawVel * 0.32;
      }

      const rawP = pts[i].p ?? 0.5;
      smoothP = smoothP * 0.5 + rawP * 0.5;

      let velFactor = 1.0;
      let pressFactor = 1.0;

      if (tool === 'fountain') {
        if (useVelocity) velFactor = Math.max(0.32, Math.min(1.38, 1.32 - smoothVel * 0.52));
        if (usePressure) pressFactor = 0.24 + Math.pow(smoothP, 1.25) * 1.55;
      } else if (tool === 'ballpoint') {
        if (useVelocity) velFactor = Math.max(0.72, Math.min(1.14, 1.08 - smoothVel * 0.16));
        if (usePressure) pressFactor = 0.40 + Math.pow(smoothP, 1.15) * 1.15;
      } else if (tool === 'pencil') {
        if (useVelocity) velFactor = Math.max(0.72, Math.min(1.15, 1.10 - smoothVel * 0.18));
        if (usePressure) pressFactor = 0.35 + Math.pow(smoothP, 1.2) * 1.2;
      }

      widths[i] = Math.max(0.7, Math.min(baseSize * 2.1, baseSize * velFactor * pressFactor));
    }

    return widths;
  }

  function drawVariableWidthStroke(ctx, pts, widths, baseAlpha, pressureAlpha) {
    if (pts.length === 1) {
      ctx.globalAlpha = baseAlpha;
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, widths[0] / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    // Build smooth quadratic midpoint knots with interpolated widths
    let prevX = pts[0].x;
    let prevY = pts[0].y;
    let prevW = widths[0];

    for (let i = 1; i < pts.length; i++) {
      const pCur = pts[i];
      const pNext = i < pts.length - 1 ? pts[i + 1] : null;
      const endX = pNext ? (pCur.x + pNext.x) / 2 : pCur.x;
      const endY = pNext ? (pCur.y + pNext.y) / 2 : pCur.y;
      const endW = pNext ? (widths[i] + widths[i + 1]) / 2 : widths[i];

      const segLen = Math.hypot(endX - prevX, endY - prevY);
      const steps = Math.max(1, Math.min(8, Math.ceil(segLen / 4)));

      if (pressureAlpha) {
        const p = pts[i].p ?? 0.5;
        ctx.globalAlpha = Math.max(0.25, Math.min(0.95, baseAlpha * (0.45 + p * 0.75)));
      } else {
        ctx.globalAlpha = baseAlpha;
      }

      let sx = prevX;
      let sy = prevY;
      for (let step = 1; step <= steps; step++) {
        const t = step / steps;
        const omt = 1 - t;
        // Quadratic Bezier evaluation with pCur as control point
        const nx = pNext
          ? omt * omt * prevX + 2 * omt * t * pCur.x + t * t * endX
          : prevX + (endX - prevX) * t;
        const ny = pNext
          ? omt * omt * prevY + 2 * omt * t * pCur.y + t * t * endY
          : prevY + (endY - prevY) * t;

        ctx.lineWidth = prevW + (endW - prevW) * t;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(nx, ny);
        ctx.stroke();

        sx = nx;
        sy = ny;
      }

      prevX = endX;
      prevY = endY;
      prevW = endW;
    }
  }

  function strokeSmoothPath(ctx, pts) {
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, ctx.lineWidth / 2, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) / 2;
      const my = (pts[i].y + pts[i + 1].y) / 2;
      ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  }

  function clearOverlay() {
    if (!overlayCtx) return;
    const dpr = window.devicePixelRatio || 1;
    overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    overlayCtx.clearRect(0, 0, overlayCanvas.width / dpr, overlayCanvas.height / dpr);
  }

  function renderOverlayStroke() {
    clearOverlay();
    if (!currentStroke) return;
    overlayCtx.save();
    applyWorldTransform(overlayCtx);
    drawStroke(overlayCtx, currentStroke, Templates.isDarkPaper(activePage?.paperColor));
    overlayCtx.restore();
  }

  function renderLassoOverlay() {
    clearOverlay();
    overlayCtx.save();
    applyWorldTransform(overlayCtx);
    overlayCtx.strokeStyle = '#4f46e5';
    overlayCtx.lineWidth = 1.5 / state.zoom;
    overlayCtx.setLineDash([6 / state.zoom, 4 / state.zoom]);

    if (lassoPath.length > 1) {
      overlayCtx.beginPath();
      overlayCtx.moveTo(lassoPath[0].x, lassoPath[0].y);
      for (let i = 1; i < lassoPath.length; i++) {
        overlayCtx.lineTo(lassoPath[i].x, lassoPath[i].y);
      }
      overlayCtx.closePath();
      overlayCtx.stroke();
    }

    if (selectionBox) {
      const { minX, minY, maxX, maxY } = selectionBox;
      overlayCtx.fillStyle = 'rgba(79, 70, 229, 0.08)';
      overlayCtx.fillRect(minX, minY, maxX - minX, maxY - minY);
      overlayCtx.strokeRect(minX, minY, maxX - minX, maxY - minY);
    }

    overlayCtx.restore();
  }

  function hexToRgba(hex, alpha) {
    const clean = (hex || '#ef4444').replace('#', '');
    const full = clean.length === 3
      ? clean.split('').map((c) => c + c).join('')
      : clean.padEnd(6, '0').slice(0, 6);
    const r = parseInt(full.slice(0, 2), 16) || 239;
    const g = parseInt(full.slice(2, 4), 16) || 68;
    const b = parseInt(full.slice(4, 6), 16) || 68;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function startLaserLoop() {
    if (laserAnimId) return;
    const HOLD_MS = 450;
    const FADE_MS = 1100;
    const ERASER_TRAIL_MS = 320;

    function frame() {
      const now = performance.now();

      // Prune fully faded laser strokes & eraser trail
      laserStrokes = laserStrokes.filter((st) => !st.releasedAt || (now - st.releasedAt) < (HOLD_MS + FADE_MS));
      eraserTrail = eraserTrail.filter((pt) => (now - pt.t) < ERASER_TRAIL_MS);
      if (laserDot) {
        laserDot.trail = laserDot.trail.filter((pt) => (now - pt.t) < 220);
        if (laserDot.releasedAt && (now - laserDot.releasedAt) > 260) {
          laserDot = null;
        }
      }

      clearOverlay();
      const hasContent = laserStrokes.length > 0 || laserDot !== null || eraserTrail.length > 1;

      if (hasContent) {
        overlayCtx.save();
        applyWorldTransform(overlayCtx);
        overlayCtx.lineCap = 'round';
        overlayCtx.lineJoin = 'round';

        // Render tapering Eraser comet trail
        if (eraserTrail.length > 1) {
          const maxW = Math.max(8, state.size * 1.9);
          for (let i = 1; i < eraserTrail.length; i++) {
            const p0 = eraserTrail[i - 1];
            const p1 = eraserTrail[i];
            const age = (now - p1.t) / ERASER_TRAIL_MS;
            const life = Math.max(0, 1 - age);
            const taper = (i / (eraserTrail.length - 1)) * life;

            // Soft pink-rose outer glow ribbon
            overlayCtx.strokeStyle = `rgba(244, 114, 182, ${0.42 * life})`;
            overlayCtx.lineWidth = Math.max(2, maxW * taper);
            overlayCtx.shadowColor = 'rgba(244, 114, 182, 0.65)';
            overlayCtx.shadowBlur = 10;
            overlayCtx.beginPath();
            overlayCtx.moveTo(p0.x, p0.y);
            overlayCtx.lineTo(p1.x, p1.y);
            overlayCtx.stroke();

            // Crisp inner bright core
            overlayCtx.shadowBlur = 0;
            overlayCtx.strokeStyle = `rgba(255, 255, 255, ${0.72 * life})`;
            overlayCtx.lineWidth = Math.max(1, maxW * 0.42 * taper);
            overlayCtx.beginPath();
            overlayCtx.moveTo(p0.x, p0.y);
            overlayCtx.lineTo(p1.x, p1.y);
            overlayCtx.stroke();
          }
        }

        // Render Laser Trail strokes (Samsung Notes style: colored neon outer aura + white-hot core)
        for (const st of laserStrokes) {
          if (st.points.length === 0) continue;
          let alpha = 1;
          if (st.releasedAt) {
            const elapsed = now - st.releasedAt - HOLD_MS;
            if (elapsed > 0) alpha = Math.max(0, 1 - elapsed / FADE_MS);
          }
          if (alpha <= 0) continue;

          const baseW = Math.max(4, st.size * 1.4);

          // Outer glow stroke
          overlayCtx.save();
          overlayCtx.globalAlpha = alpha;
          overlayCtx.strokeStyle = st.color;
          overlayCtx.lineWidth = baseW;
          overlayCtx.shadowColor = st.color;
          overlayCtx.shadowBlur = 14;
          strokeSmoothPath(overlayCtx, st.points);

          // Inner bright white core
          overlayCtx.shadowBlur = 0;
          overlayCtx.strokeStyle = `rgba(255, 255, 255, ${0.88 * alpha})`;
          overlayCtx.lineWidth = Math.max(1.8, baseW * 0.42);
          strokeSmoothPath(overlayCtx, st.points);
          overlayCtx.restore();
        }

        // Render Laser Dot pointer + short comet tail
        if (laserDot) {
          let dotAlpha = 1;
          if (laserDot.releasedAt) {
            dotAlpha = Math.max(0, 1 - (now - laserDot.releasedAt) / 260);
          }
          const radius = Math.max(7, laserDot.size * 2.1);

          // Comet tail
          if (laserDot.trail.length > 1) {
            for (let i = 1; i < laserDot.trail.length; i++) {
              const p0 = laserDot.trail[i - 1];
              const p1 = laserDot.trail[i];
              const tAge = (now - p1.t) / 220;
              const segAlpha = Math.max(0, (1 - tAge) * 0.55 * dotAlpha);
              overlayCtx.strokeStyle = hexToRgba(laserDot.color, segAlpha);
              overlayCtx.lineWidth = Math.max(2, radius * 0.7 * (1 - tAge));
              overlayCtx.beginPath();
              overlayCtx.moveTo(p0.x, p0.y);
              overlayCtx.lineTo(p1.x, p1.y);
              overlayCtx.stroke();
            }
          }

          // Radial laser dot halo + hot white center
          const grad = overlayCtx.createRadialGradient(
            laserDot.x, laserDot.y, 1,
            laserDot.x, laserDot.y, radius * 1.9
          );
          grad.addColorStop(0, `rgba(255, 255, 255, ${dotAlpha})`);
          grad.addColorStop(0.28, hexToRgba(laserDot.color, 0.95 * dotAlpha));
          grad.addColorStop(0.65, hexToRgba(laserDot.color, 0.35 * dotAlpha));
          grad.addColorStop(1, hexToRgba(laserDot.color, 0));

          overlayCtx.fillStyle = grad;
          overlayCtx.beginPath();
          overlayCtx.arc(laserDot.x, laserDot.y, radius * 1.9, 0, Math.PI * 2);
          overlayCtx.fill();
        }

        overlayCtx.restore();
        laserAnimId = requestAnimationFrame(frame);
      } else {
        laserAnimId = null;
        clearOverlay();
      }
    }
    laserAnimId = requestAnimationFrame(frame);
  }

  // Click stroke with audio check (double-click canvas in pan/ballpoint to jump audio if synced)
  function findAudioStrokeAt(clientX, clientY) {
    if (!activePage) return null;
    const world = clientToWorld(clientX, clientY);
    for (const layer of activePage.layers) {
      if (!layer.visible) continue;
      for (const s of layer.strokes) {
        if (s.audioClipId && strokeHitTest(s, world.x, world.y, 12)) {
          return s;
        }
      }
    }
    return null;
  }

  // Render a standalone page offscreen for PDF/PNG export
  async function renderPageToCanvas(page, width = 850, height = 1120) {
    const out = document.createElement('canvas');
    out.width = width * 2;
    out.height = height * 2;
    const ctx = out.getContext('2d');
    ctx.scale(2, 2);

    Templates.renderBackground(ctx, width, height, page.template, page.paperColor);

    const pdfSrc = await resolvePagePdfSrc(page);
    if (pdfSrc) {
      await new Promise((res) => {
        const img = new Image();
        img.onload = () => { ctx.drawImage(img, 0, 0, width, height); res(); };
        img.onerror = res;
        img.src = pdfSrc;
      });
    }

    const darkPaper = Templates.isDarkPaper(page.paperColor);
    for (const layer of page.layers) {
      if (!layer.visible) continue;
      for (const s of layer.strokes) {
        if (s.tool === 'highlighter') drawStroke(ctx, s, darkPaper);
      }
      for (const s of layer.strokes) {
        if (s.tool !== 'highlighter') drawStroke(ctx, s, darkPaper);
      }
    }

    // Draw objects (images, sticky notes, text boxes, unrevealed recall tapes)
    for (const obj of page.objects || []) {
      if (obj.type === 'image' && obj.src) {
        await new Promise((res) => {
          const img = new Image();
          img.onload = () => { ctx.drawImage(img, obj.x, obj.y, obj.w, obj.h); res(); };
          img.onerror = res;
          img.src = obj.src;
        });
      } else if (obj.type === 'sticky') {
        ctx.fillStyle = obj.color || '#fef08a';
        ctx.fillRect(obj.x, obj.y, obj.w, obj.h);
        ctx.fillStyle = '#1f2937';
        ctx.font = '13px sans-serif';
        wrapText(ctx, obj.text || '', obj.x + 12, obj.y + 24, obj.w - 24, 18);
      } else if (obj.type === 'text') {
        ctx.fillStyle = obj.color || (darkPaper ? '#f8fafc' : '#111827');
        ctx.font = `${obj.fontSize || 16}px sans-serif`;
        wrapText(ctx, obj.text || '', obj.x + 8, obj.y + 22, obj.w - 16, 22);
      } else if (obj.type === 'tape' && !obj.revealed) {
        ctx.fillStyle = obj.color || '#4f46e5';
        ctx.fillRect(obj.x, obj.y, obj.w, obj.h);
      }
    }

    return out;
  }

  function wrapText(ctx, text, x, y, maxWidth, lineHeight) {
    const paragraphs = text.split('\n');
    let curY = y;
    for (const para of paragraphs) {
      const words = para.split(' ');
      let line = '';
      for (const w of words) {
        const test = line ? `${line} ${w}` : w;
        if (ctx.measureText(test).width > maxWidth && line) {
          ctx.fillText(line, x, curY);
          line = w;
          curY += lineHeight;
        } else {
          line = test;
        }
      }
      ctx.fillText(line, x, curY);
      curY += lineHeight;
    }
  }

  function setZoomInternal(z) {
    state.zoom = z;
    resizeCanvases();
    renderAll();
    renderLiveCursorShape();
  }

  return {
    init,
    state,
    setPage,
    resizeCanvases,
    renderAll,
    renderInk,
    renderBackground,
    clearSelection,
    duplicateSelection,
    recolorSelection,
    deleteSelection,
    findAudioStrokeAt,
    renderPageToCanvas,
    setTool(t) {
      state.tool = t;
      clearSelection();
      applyCanvasCursor();
      renderLiveCursorShape();
    },
    setColor(c) {
      state.color = c;
      if (state.tool === 'laser') {
        state.laserColor = c;
      }
      renderLiveCursorShape();
    },
    setLaserMode(m) { state.laserMode = m; },
    setSize(sz) {
      state.size = sz;
      renderLiveCursorShape();
    },
    setPenDynamics(tool, opts) {
      if (!state.dynamics[tool]) state.dynamics[tool] = { pressure: true, velocity: true };
      Object.assign(state.dynamics[tool], opts);
    },
    setEraserMode(m) { state.eraserMode = m; },
    setStylusOnly(flag) {
      state.stylusOnly = flag;
      if (viewportEl) viewportEl.classList.toggle('stylus-only-scroll', flag);
    },
    isInteracting() { return isDrawing || isPanning || isDraggingSelection; },
    handleExternalPointerDown(e) { onPointerDown(e); },
    setZoom: setZoomInternal
  };
};

Inkwise.InkEngine = Inkwise.createInkEngine();
