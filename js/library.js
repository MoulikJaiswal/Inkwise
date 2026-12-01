window.Inkwise = window.Inkwise || {};

Inkwise.Library = (function () {
  const { Utils, DB, Templates } = Inkwise;

  let folders = [];
  let notebooks = [];
  let activeFilter = 'all'; // 'all' | 'favorites' | 'recent' | 'folder:<id>'
  let activeTag = null;
  let searchQuery = '';
  let sortBy = 'updated';
  let selectedCover = 'indigo';

  function bindEvents() {
    document.getElementById('btn-new-notebook').addEventListener('click', openNewNotebookModal);
    document.getElementById('btn-empty-create').addEventListener('click', openNewNotebookModal);
    document.getElementById('btn-new-folder').addEventListener('click', createFolderPrompt);

    document.getElementById('btn-import-pdf-lib').addEventListener('click', () => {
      document.getElementById('file-pdf-input').click();
    });

    document.getElementById('lib-search-input').addEventListener('input', (e) => {
      searchQuery = e.target.value.trim().toLowerCase();
      renderGrid();
    });

    document.getElementById('lib-sort-select').addEventListener('change', (e) => {
      sortBy = e.target.value;
      renderGrid();
    });

    // Sidebar filter clicks
    document.querySelectorAll('.sidebar-nav .nav-item[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeFilter = btn.dataset.filter;
        activeTag = null;
        renderSidebar();
        renderGrid();
      });
    });

    // Modal confirm create
    document.getElementById('btn-create-nb-confirm').addEventListener('click', confirmCreateNotebook);

    // Backup export / import
    document.getElementById('btn-backup-export').addEventListener('click', exportBackup);
    document.getElementById('btn-backup-import').addEventListener('click', () => {
      document.getElementById('file-backup-input').click();
    });
    document.getElementById('file-backup-input').addEventListener('change', handleBackupImport);

    // Render cover swatches
    const picker = document.getElementById('cover-picker');
    picker.innerHTML = '';
    Object.entries(Templates.COVERS).forEach(([key, bg]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cover-swatch' + (key === selectedCover ? ' active' : '');
      btn.style.background = bg;
      btn.title = key;
      btn.addEventListener('click', () => {
        selectedCover = key;
        picker.querySelectorAll('.cover-swatch').forEach((s) => s.classList.remove('active'));
        btn.classList.add('active');
      });
      picker.appendChild(btn);
    });
  }

  async function refresh() {
    [folders, notebooks] = await Promise.all([DB.getAll('folders'), DB.getAll('notebooks')]);
    renderSidebar();
    renderGrid();
  }

  function renderSidebar() {
    document.getElementById('count-all').textContent = notebooks.length;
    document.getElementById('count-fav').textContent = notebooks.filter((n) => n.favorite).length;

    document.querySelectorAll('.sidebar-nav .nav-item[data-filter]').forEach((el) => {
      el.classList.toggle('active', el.dataset.filter === activeFilter && !activeTag);
    });

    // Folders
    const folderList = document.getElementById('folder-list');
    folderList.innerHTML = '';
    folders.sort((a, b) => a.name.localeCompare(b.name)).forEach((f) => {
      const row = document.createElement('div');
      row.className = 'folder-row';

      const count = notebooks.filter((n) => n.folderId === f.id).length;
      const btn = document.createElement('button');
      btn.className = 'nav-item' + (activeFilter === `folder:${f.id}` && !activeTag ? ' active' : '');
      btn.innerHTML = `<span class="nav-icon">${Utils.svgIcon('folder', 15)}</span><span></span><span class="nav-count">${count}</span>`;
      btn.querySelector('span:nth-child(2)').textContent = f.name;
      btn.addEventListener('click', () => {
        activeFilter = `folder:${f.id}`;
        activeTag = null;
        renderSidebar();
        renderGrid();
      });

      const del = document.createElement('button');
      del.className = 'icon-btn-sm folder-del';
      del.title = 'Delete Folder';
      del.innerHTML = Utils.svgIcon('close', 13);
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm(`Delete folder "${f.name}"? Notebooks inside will move to Uncategorized.`)) return;
        for (const nb of notebooks) {
          if (nb.folderId === f.id) {
            nb.folderId = '';
            await DB.put('notebooks', nb);
          }
        }
        await DB.remove('folders', f.id);
        if (activeFilter === `folder:${f.id}`) activeFilter = 'all';
        await refresh();
      });

      row.appendChild(btn);
      row.appendChild(del);
      folderList.appendChild(row);
    });

    // Tags
    const tagSet = new Set();
    notebooks.forEach((nb) => (nb.tags || []).forEach((t) => tagSet.add(t)));
    const tagList = document.getElementById('tag-list');
    tagList.innerHTML = '';
    if (tagSet.size === 0) {
      tagList.innerHTML = '<span class="muted-xs">No tags yet</span>';
    } else {
      Array.from(tagSet).sort().forEach((tag) => {
        const pill = document.createElement('button');
        pill.className = 'tag-pill' + (activeTag === tag ? ' active' : '');
        pill.textContent = `#${tag}`;
        pill.addEventListener('click', () => {
          activeTag = activeTag === tag ? null : tag;
          renderSidebar();
          renderGrid();
        });
        tagList.appendChild(pill);
      });
    }
  }

  function getFilteredNotebooks() {
    let list = notebooks.slice();

    if (activeFilter === 'favorites') {
      list = list.filter((n) => n.favorite);
    } else if (activeFilter.startsWith('folder:')) {
      const fid = activeFilter.slice(7);
      list = list.filter((n) => n.folderId === fid);
    }

    if (activeTag) {
      list = list.filter((n) => (n.tags || []).includes(activeTag));
    }

    if (searchQuery) {
      list = list.filter((n) => {
        const inTitle = (n.title || '').toLowerCase().includes(searchQuery);
        const inTags = (n.tags || []).some((t) => (`#${t}`).toLowerCase().includes(searchQuery));
        return inTitle || inTags;
      });
    }

    if (sortBy === 'title') {
      list.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    } else if (sortBy === 'created') {
      list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } else {
      list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    }

    if (activeFilter === 'recent') {
      list = list.slice(0, 8);
    }
    return list;
  }

  function renderGrid() {
    const titleEl = document.getElementById('lib-view-title');
    if (activeTag) {
      titleEl.textContent = `Tag: #${activeTag}`;
    } else if (activeFilter === 'favorites') {
      titleEl.textContent = 'Favorites';
    } else if (activeFilter === 'recent') {
      titleEl.textContent = 'Recent Notebooks';
    } else if (activeFilter.startsWith('folder:')) {
      const f = folders.find((x) => x.id === activeFilter.slice(7));
      titleEl.textContent = f ? f.name : 'Folder';
    } else {
      titleEl.textContent = 'All Notebooks';
    }

    const grid = document.getElementById('notebook-grid');
    const empty = document.getElementById('lib-empty-state');
    const items = getFilteredNotebooks();

    grid.innerHTML = '';
    if (items.length === 0) {
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    items.forEach((nb) => {
      const card = document.createElement('div');
      card.className = 'nb-card';

      const favBtn = document.createElement('button');
      favBtn.className = 'nb-card-fav' + (nb.favorite ? ' is-fav' : '');
      favBtn.title = nb.favorite ? 'Remove from Favorites' : 'Add to Favorites';
      favBtn.innerHTML = Utils.svgIcon(nb.favorite ? 'starFilled' : 'star', 14);
      favBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        nb.favorite = !nb.favorite;
        await DB.put('notebooks', nb);
        await refresh();
      });

      const cover = document.createElement('div');
      cover.className = 'nb-cover';
      cover.style.background = Templates.COVERS[nb.cover] || Templates.COVERS.indigo;

      const modeBadge = document.createElement('span');
      modeBadge.className = 'nb-cover-badge';
      modeBadge.textContent = nb.mode === 'infinite' ? 'Infinite' : nb.isPdf ? 'PDF' : 'Pages';

      const coverTitle = document.createElement('div');
      coverTitle.className = 'nb-cover-label';
      coverTitle.textContent = nb.title || 'Untitled';

      cover.appendChild(modeBadge);
      cover.appendChild(coverTitle);

      const meta = document.createElement('div');
      meta.className = 'nb-card-meta';
      const folderName = folders.find((f) => f.id === nb.folderId)?.name || 'Uncategorized';
      meta.innerHTML = `
        <div class="nb-card-title"></div>
        <div class="nb-card-sub">
          <span>${folderName}</span>
          <span>${Utils.formatDate(nb.updatedAt)}</span>
        </div>
      `;
      meta.querySelector('.nb-card-title').textContent = nb.title || 'Untitled';

      const actions = document.createElement('div');
      actions.className = 'nb-card-actions';

      const tagsWrap = document.createElement('div');
      tagsWrap.className = 'nb-card-tags';
      (nb.tags || []).slice(0, 2).forEach((t) => {
        const span = document.createElement('span');
        span.className = 'nb-mini-tag';
        span.textContent = `#${t}`;
        tagsWrap.appendChild(span);
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'icon-btn-sm nb-card-del';
      delBtn.title = 'Delete Notebook';
      delBtn.innerHTML = Utils.svgIcon('trash', 14);
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm(`Delete "${nb.title}" permanently?`)) return;
        await DB.deleteNotebookCascade(nb.id);
        Utils.toast('Notebook deleted');
        await refresh();
      });

      actions.appendChild(tagsWrap);
      actions.appendChild(delBtn);

      card.appendChild(favBtn);
      card.appendChild(cover);
      card.appendChild(meta);
      card.appendChild(actions);

      card.addEventListener('click', () => {
        Inkwise.App.openNotebook(nb.id);
      });

      grid.appendChild(card);
    });
  }

  async function createFolderPrompt() {
    const name = prompt('Enter folder name:');
    if (!name || !name.trim()) return;
    await DB.put('folders', {
      id: Utils.uid('fld'),
      name: name.trim(),
      createdAt: Date.now()
    });
    Utils.toast('Folder created');
    await refresh();
  }

  function openNewNotebookModal() {
    const folderSel = document.getElementById('new-nb-folder');
    folderSel.innerHTML = '<option value="">Uncategorized</option>';
    folders.forEach((f) => {
      const opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = f.name;
      if (activeFilter === `folder:${f.id}`) opt.selected = true;
      folderSel.appendChild(opt);
    });

    document.getElementById('new-nb-title').value = '';
    document.getElementById('new-nb-tags').value = '';
    document.getElementById('modal-new-notebook').classList.remove('hidden');
    setTimeout(() => document.getElementById('new-nb-title').focus(), 50);
  }

  async function confirmCreateNotebook() {
    const title = document.getElementById('new-nb-title').value.trim() || 'Untitled Notebook';
    const folderId = document.getElementById('new-nb-folder').value;
    const mode = document.getElementById('new-nb-mode').value;
    const template = document.getElementById('new-nb-template').value;
    const paperColor = document.getElementById('new-nb-paper').value;
    const tagsRaw = document.getElementById('new-nb-tags').value;
    const tags = tagsRaw
      .split(',')
      .map((s) => s.trim().replace(/^#/, '').toLowerCase())
      .filter(Boolean);

    const nbId = Utils.uid('nb');
    const pgId = Utils.uid('pg');
    const now = Date.now();

    await DB.put('notebooks', {
      id: nbId,
      title,
      folderId,
      tags,
      favorite: false,
      mode,
      template,
      paperColor,
      cover: selectedCover,
      audioClips: [],
      createdAt: now,
      updatedAt: now
    });

    await DB.put('pages', {
      id: pgId,
      notebookId: nbId,
      order: 0,
      template,
      paperColor,
      pdfBackground: null,
      layers: [
        { id: Utils.uid('lyr'), name: 'Layer 1', visible: true, locked: false, strokes: [] }
      ],
      activeLayerId: null,
      objects: []
    });

    // Ensure activeLayerId is set cleanly
    const createdPage = await DB.getById('pages', pgId);
    createdPage.activeLayerId = createdPage.layers[0].id;
    await DB.put('pages', createdPage);

    document.getElementById('modal-new-notebook').classList.add('hidden');
    await refresh();
    Inkwise.App.openNotebook(nbId);
  }

  async function exportBackup() {
    try {
      const data = await DB.exportAllJSON();
      const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      const dateStr = new Date().toISOString().slice(0, 10);
      Utils.downloadBlob(blob, `inkwise-backup-${dateStr}.json`);
      Utils.toast('Full library backup exported');
    } catch (err) {
      console.error(err);
      Utils.toast('Backup export failed');
    }
  }

  async function handleBackupImport(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      await DB.importAllJSON(json);
      await refresh();
      Utils.toast('Backup restored successfully!');
    } catch (err) {
      console.error(err);
      Utils.toast('Invalid backup JSON file');
    }
  }

  return {
    bindEvents,
    refresh,
    openNewNotebookModal
  };
})();
