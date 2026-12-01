window.Inkwise = window.Inkwise || {};

Inkwise.createObjectsManager = function () {
  const { Utils, Templates } = Inkwise;

  const STICKY_COLORS = ['#fef08a', '#bbf7d0', '#bfdbfe', '#fbcfe8', '#ddd6fe'];
  const TAPE_COLORS = ['#4f46e5', '#059669', '#e11d48', '#d97706', '#334155'];

  let layerEl = null;
  let inkCanvasEl = null;
  let viewportEl = null;
  let getZoomFn = () => Inkwise.InkEngine.state.zoom || 1;
  let activePage = null;
  let selectedId = null;
  let onCommit = () => {};
  let onQuickSave = () => Inkwise.Editor.scheduleSaveOnly();
  let allRevealed = false;
  let isPrimaryInstance = true;

  function init(containerEl, commitCb, opts = {}) {
    layerEl = containerEl;
    onCommit = commitCb || (() => {});
    inkCanvasEl = opts.inkCanvas || document.getElementById('ink-canvas');
    viewportEl = opts.viewport || document.getElementById('primary-viewport');
    if (opts.getZoom) getZoomFn = opts.getZoom;
    if (opts.onQuickSave) onQuickSave = opts.onQuickSave;
    if (typeof opts.isPrimary === 'boolean') isPrimaryInstance = opts.isPrimary;

    // Deselect when clicking empty canvas
    if (inkCanvasEl) {
      inkCanvasEl.addEventListener('pointerdown', () => {
        if (selectedId) {
          selectedId = null;
          render();
        }
      });
    }

    // Clipboard paste image support (primary listens globally; editor routes to active pane)
    if (isPrimaryInstance) {
      window.addEventListener('paste', handlePaste);
    }

    // Drag & drop image files onto viewport
    if (viewportEl) {
      viewportEl.addEventListener('dragover', (e) => {
        if (e.dataTransfer && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
        }
      });
      viewportEl.addEventListener('drop', async (e) => {
        if (!activePage || !e.dataTransfer?.files?.length) return;
        const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith('image/'));
        if (!file) return;
        e.preventDefault();
        const src = await Utils.readFileAsDataURL(file);
        insertImage(src);
      });
    }
  }

  function setPage(page) {
    activePage = page;
    selectedId = null;
    allRevealed = false;
    render();
  }

  function createAt(type, x, y) {
    if (!activePage) return;
    if (!activePage.objects) activePage.objects = [];

    let obj;
    if (type === 'sticky') {
      obj = {
        id: Utils.uid('obj'),
        type: 'sticky',
        x: Math.max(10, x - 90),
        y: Math.max(10, y - 60),
        w: 210,
        h: 160,
        color: STICKY_COLORS[0],
        text: ''
      };
    } else if (type === 'text') {
      const darkPaper = Templates.isDarkPaper(activePage.paperColor);
      obj = {
        id: Utils.uid('obj'),
        type: 'text',
        x: Math.max(10, x - 60),
        y: Math.max(10, y - 20),
        w: 240,
        h: 70,
        fontSize: 16,
        color: darkPaper ? '#f8fafc' : '#111827',
        text: ''
      };
    } else if (type === 'tape') {
      obj = {
        id: Utils.uid('obj'),
        type: 'tape',
        x: Math.max(10, x - 100),
        y: Math.max(10, y - 20),
        w: 220,
        h: 38,
        color: TAPE_COLORS[0],
        label: 'Tap to Peek',
        revealed: false
      };
    }

    if (!obj) return;
    activePage.objects.push(obj);
    selectedId = obj.id;
    render();
    onCommit(`Add ${type}`);

    // Focus textarea if text or sticky
    setTimeout(() => {
      const el = layerEl.querySelector(`[data-obj-id="${obj.id}"] textarea`);
      if (el) el.focus();
    }, 30);

    // Switch back to pen/pan smoothly after placing text/sticky if desired (keep tape active for multiple placements)
    if (type === 'sticky' || type === 'text') {
      Inkwise.Editor.selectTool('pan');
    }
  }

  function insertImage(dataUrl) {
    if (!activePage) return;
    const img = new Image();
    img.onload = () => {
      const maxW = 360;
      const ratio = img.width > 0 ? img.height / img.width : 0.75;
      const w = Math.min(maxW, img.width || 280);
      const h = Math.round(w * ratio);
      const obj = {
        id: Utils.uid('obj'),
        type: 'image',
        x: 90,
        y: 90,
        w,
        h,
        src: dataUrl
      };
      activePage.objects.push(obj);
      selectedId = obj.id;
      render();
      onCommit('Insert image');
      Utils.toast('Image added to page');
    };
    img.src = dataUrl;
  }

  async function handlePaste(e) {
    if (!document.getElementById('editor-view').classList.contains('active')) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          const src = await Utils.readFileAsDataURL(file);
          if (Inkwise.Editor.insertImageToActivePane) {
            Inkwise.Editor.insertImageToActivePane(src);
          } else {
            insertImage(src);
          }
        }
      }
    }
  }

  function toggleRevealAllTapes() {
    if (!activePage || !activePage.objects) return;
    allRevealed = !allRevealed;
    activePage.objects.forEach((o) => {
      if (o.type === 'tape') o.revealed = allRevealed;
    });
    render();
    onCommit('Toggle recall tapes');
    return allRevealed;
  }

  function render() {
    if (!layerEl) return;
    layerEl.innerHTML = '';
    if (!activePage || !activePage.objects) return;

    activePage.objects.forEach((obj) => {
      const el = document.createElement('div');
      el.className = `canvas-object obj-${obj.type}` + (selectedId === obj.id ? ' selected' : '');
      el.dataset.objId = obj.id;
      el.style.left = `${obj.x}px`;
      el.style.top = `${obj.y}px`;
      el.style.width = `${obj.w}px`;
      el.style.height = `${obj.h}px`;

      // Floating action bar above object
      const bar = document.createElement('div');
      bar.className = 'obj-handle-bar';

      if (obj.type === 'sticky' || obj.type === 'tape') {
        const colorBtn = document.createElement('button');
        colorBtn.className = 'icon-btn-sm';
        colorBtn.title = 'Cycle Color';
        colorBtn.innerHTML = Utils.svgIcon('palette', 13);
        colorBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const palette = obj.type === 'sticky' ? STICKY_COLORS : TAPE_COLORS;
          const idx = palette.indexOf(obj.color);
          obj.color = palette[(idx + 1) % palette.length];
          render();
          onCommit('Change object color');
        });
        bar.appendChild(colorBtn);
      }

      if (obj.type === 'text') {
        const smaller = document.createElement('button');
        smaller.className = 'icon-btn-sm';
        smaller.textContent = 'A-';
        smaller.addEventListener('click', (e) => {
          e.stopPropagation();
          obj.fontSize = Math.max(11, (obj.fontSize || 16) - 2);
          render();
          onCommit('Text size');
        });
        const larger = document.createElement('button');
        larger.className = 'icon-btn-sm';
        larger.textContent = 'A+';
        larger.addEventListener('click', (e) => {
          e.stopPropagation();
          obj.fontSize = Math.min(40, (obj.fontSize || 16) + 2);
          render();
          onCommit('Text size');
        });
        bar.appendChild(smaller);
        bar.appendChild(larger);
      }

      const delBtn = document.createElement('button');
      delBtn.className = 'icon-btn-sm';
      delBtn.title = 'Delete';
      delBtn.innerHTML = Utils.svgIcon('trash', 13);
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        activePage.objects = activePage.objects.filter((o) => o.id !== obj.id);
        if (selectedId === obj.id) selectedId = null;
        render();
        onCommit('Delete object');
      });
      bar.appendChild(delBtn);
      el.appendChild(bar);

      // Content by type
      if (obj.type === 'sticky') {
        el.style.background = obj.color || '#fef08a';
        const ta = document.createElement('textarea');
        ta.value = obj.text || '';
        ta.placeholder = 'Write a note...';
        ta.addEventListener('pointerdown', (e) => e.stopPropagation());
        ta.addEventListener('input', () => {
          obj.text = ta.value;
          onQuickSave();
        });
        ta.addEventListener('blur', () => onCommit('Edit sticky'));
        el.appendChild(ta);
      } else if (obj.type === 'text') {
        const ta = document.createElement('textarea');
        ta.value = obj.text || '';
        ta.placeholder = 'Type text...';
        ta.style.fontSize = `${obj.fontSize || 16}px`;
        ta.style.color = obj.color || (Templates.isDarkPaper(activePage.paperColor) ? '#f8fafc' : '#111827');
        ta.addEventListener('pointerdown', (e) => e.stopPropagation());
        ta.addEventListener('input', () => {
          obj.text = ta.value;
          onQuickSave();
        });
        ta.addEventListener('blur', () => onCommit('Edit text'));
        el.appendChild(ta);
      } else if (obj.type === 'image') {
        const img = document.createElement('img');
        img.src = obj.src;
        img.alt = 'Inserted note image';
        el.appendChild(img);
      } else if (obj.type === 'tape') {
        el.style.backgroundColor = obj.color || '#4f46e5';
        if (obj.revealed) el.classList.add('revealed');
        el.textContent = obj.revealed ? '' : (obj.label || 'Tap to Peek');
        el.title = 'Click to reveal / hide (drag border to move)';
      }

      // Resize handle
      const resizeHandle = document.createElement('div');
      resizeHandle.className = 'obj-resize-handle';
      resizeHandle.addEventListener('pointerdown', (e) => startResize(e, obj, el));
      el.appendChild(resizeHandle);

      // Drag to move (plus tap-to-reveal for recall tape)
      el.addEventListener('pointerdown', (e) => {
        if (e.target === resizeHandle || e.target.closest('.obj-handle-bar')) return;
        e.stopPropagation();
        selectedId = obj.id;
        startDrag(e, obj, el);
      });

      layerEl.appendChild(el);
    });
  }

  function startDrag(e, obj, el) {
    const zoom = getZoomFn();
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = obj.x;
    const origY = obj.y;
    let moved = false;

    function onMove(ev) {
      const dx = (ev.clientX - startX) / zoom;
      const dy = (ev.clientY - startY) / zoom;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      obj.x = Math.round(origX + dx);
      obj.y = Math.round(origY + dy);
      el.style.left = `${obj.x}px`;
      el.style.top = `${obj.y}px`;
    }

    function onUp() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!moved && obj.type === 'tape') {
        obj.revealed = !obj.revealed;
      }
      render();
      if (moved || obj.type === 'tape') onCommit('Update object');
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function startResize(e, obj, el) {
    e.stopPropagation();
    const zoom = getZoomFn();
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = obj.w;
    const origH = obj.h;

    function onMove(ev) {
      const dx = (ev.clientX - startX) / zoom;
      const dy = (ev.clientY - startY) / zoom;
      obj.w = Math.max(60, Math.round(origW + dx));
      obj.h = Math.max(24, Math.round(origH + dy));
      el.style.width = `${obj.w}px`;
      el.style.height = `${obj.h}px`;
    }

    function onUp() {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      onCommit('Resize object');
    }

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  return {
    init,
    setPage,
    createAt,
    insertImage,
    toggleRevealAllTapes,
    render
  };
};

Inkwise.Objects = Inkwise.createObjectsManager();
