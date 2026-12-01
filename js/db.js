window.Inkwise = window.Inkwise || {};

Inkwise.DB = (function () {
  const DB_NAME = 'inkwise_studio_db';
  const DB_VERSION = 1;
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('folders')) {
          db.createObjectStore('folders', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('notebooks')) {
          const nbStore = db.createObjectStore('notebooks', { keyPath: 'id' });
          nbStore.createIndex('folderId', 'folderId', { unique: false });
          nbStore.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('pages')) {
          const pgStore = db.createObjectStore('pages', { keyPath: 'id' });
          pgStore.createIndex('notebookId', 'notebookId', { unique: false });
        }
        if (!db.objectStoreNames.contains('blobs')) {
          db.createObjectStore('blobs', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function tx(storeName, mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const store = transaction.objectStore(storeName);
      const req = fn(store);
      transaction.oncomplete = () => resolve(req ? req.result : undefined);
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async function getAll(storeName) {
    return tx(storeName, 'readonly', (s) => s.getAll());
  }

  async function getById(storeName, id) {
    return tx(storeName, 'readonly', (s) => s.get(id));
  }

  async function put(storeName, value) {
    return tx(storeName, 'readwrite', (s) => s.put(value));
  }

  async function remove(storeName, id) {
    return tx(storeName, 'readwrite', (s) => s.delete(id));
  }

  async function getPagesByNotebook(notebookId) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('pages', 'readonly');
      const store = transaction.objectStore('pages');
      const index = store.index('notebookId');
      const req = index.getAll(notebookId);
      req.onsuccess = () => {
        const pages = req.result || [];
        pages.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        resolve(pages);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function deleteNotebookCascade(notebookId) {
    const pages = await getPagesByNotebook(notebookId);
    for (const p of pages) {
      await remove('pages', p.id);
    }
    const allBlobs = await getAll('blobs');
    for (const b of allBlobs) {
      if (b.notebookId === notebookId) {
        await remove('blobs', b.id);
      }
    }
    await remove('notebooks', notebookId);
  }

  async function exportAllJSON() {
    const [folders, notebooks, pages, blobs] = await Promise.all([
      getAll('folders'),
      getAll('notebooks'),
      getAll('pages'),
      getAll('blobs')
    ]);
    return {
      app: 'Inkwise',
      version: 1,
      exportedAt: Date.now(),
      folders,
      notebooks,
      pages,
      blobs
    };
  }

  async function importAllJSON(data) {
    if (!data || !Array.isArray(data.notebooks)) {
      throw new Error('Invalid Inkwise backup file');
    }
    for (const f of data.folders || []) await put('folders', f);
    for (const nb of data.notebooks || []) await put('notebooks', nb);
    for (const p of data.pages || []) await put('pages', p);
    for (const b of data.blobs || []) await put('blobs', b);
  }

  async function seedStarterDataIfEmpty() {
    const notebooks = await getAll('notebooks');
    const folders = await getAll('folders');
    if (notebooks.length > 0 || folders.length > 0) return;

    const welcomeFolder = { id: 'fld_personal', name: 'Personal', createdAt: Date.now() };
    await put('folders', welcomeFolder);

    const nbId = Inkwise.Utils.uid('nb');
    const pageId = Inkwise.Utils.uid('pg');
    const now = Date.now();

    await put('notebooks', {
      id: nbId,
      title: 'Welcome to Inkwise',
      folderId: 'fld_personal',
      tags: ['guide', 'getting-started'],
      favorite: true,
      mode: 'page',
      template: 'dotted',
      paperColor: '#fdf8ec',
      cover: 'indigo',
      audioClips: [],
      createdAt: now,
      updatedAt: now
    });

    await put('pages', {
      id: pageId,
      notebookId: nbId,
      order: 0,
      template: 'dotted',
      paperColor: '#fdf8ec',
      pdfBackground: null,
      layers: [
        { id: 'lyr_1', name: 'Notes', visible: true, locked: false, strokes: [] }
      ],
      activeLayerId: 'lyr_1',
      objects: [
        {
          id: Inkwise.Utils.uid('obj'),
          type: 'sticky',
          x: 60,
          y: 60,
          w: 240,
          h: 170,
          color: '#fef08a',
          text: 'Welcome to Inkwise!\n\n• Draw with Fountain, Pen, Pencil, or Highlighter\n• Hold at the end of a stroke to snap Shapes\n• Double-click pens for pressure/velocity or Eraser to clear page\n• Use Active Recall Tape for studying and Ctrl+V to paste images'
        },
        {
          id: Inkwise.Utils.uid('obj'),
          type: 'tape',
          x: 60,
          y: 270,
          w: 280,
          h: 44,
          color: '#4f46e5',
          label: 'Recall Tape — Click to Peek!',
          revealed: false
        }
      ]
    });
  }

  return {
    open,
    getAll,
    getById,
    put,
    remove,
    getPagesByNotebook,
    deleteNotebookCascade,
    exportAllJSON,
    importAllJSON,
    seedStarterDataIfEmpty
  };
})();
