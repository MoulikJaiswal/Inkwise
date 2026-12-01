window.Inkwise = window.Inkwise || {};

Inkwise.App = (function () {
  const { DB, Library, Editor, Audio, YouTube, PDF } = Inkwise;

  async function init() {
    loadSavedTheme();

    await DB.open();
    await DB.seedStarterDataIfEmpty();

    Library.bindEvents();
    Editor.init();
    Audio.init();
    YouTube.init();
    PDF.bindImportInput();

    bindGlobalUI();
    initPWA();
    await Library.refresh();
  }

  function initPWA() {
    if ('serviceWorker' in navigator && (location.protocol === 'http:' || location.protocol === 'https:')) {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('Service worker registration skipped:', err);
      });
    }

    let deferredPrompt = null;
    const installBtn = document.getElementById('btn-install-pwa');

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      if (installBtn) installBtn.classList.remove('hidden');
    });

    if (installBtn) {
      installBtn.addEventListener('click', async () => {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        await deferredPrompt.userChoice;
        deferredPrompt = null;
        installBtn.classList.add('hidden');
      });
    }

    window.addEventListener('appinstalled', () => {
      deferredPrompt = null;
      if (installBtn) installBtn.classList.add('hidden');
      Inkwise.Utils.toast('Inkwise installed!');
    });
  }

  function bindGlobalUI() {
    // Modal close buttons
    document.querySelectorAll('.modal-close').forEach((btn) => {
      btn.addEventListener('click', () => {
        btn.closest('.modal').classList.add('hidden');
      });
    });

    document.querySelectorAll('.modal').forEach((modal) => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.add('hidden');
      });
    });

    // Theme toggles
    document.getElementById('btn-theme-toggle-lib').addEventListener('click', toggleTheme);
    document.getElementById('btn-theme-toggle-ed').addEventListener('click', toggleTheme);

    // Keyboard shortcuts inside editor
    window.addEventListener('keydown', (e) => {
      const editorActive = document.getElementById('editor-view').classList.contains('active');
      if (!editorActive) return;

      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) Editor.redo();
        else Editor.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        Editor.redo();
      } else if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        e.preventDefault();
        Editor.setZoom(1);
      } else if (e.key === 'p' || e.key === 'P') {
        Editor.selectTool('fountain');
      } else if (e.key === 'b' || e.key === 'B') {
        Editor.selectTool('ballpoint');
      } else if (e.key === 'n' || e.key === 'N') {
        Editor.selectTool('pencil');
      } else if (e.key === 'h' || e.key === 'H') {
        Editor.selectTool('highlighter');
      } else if (e.key === 'e' || e.key === 'E') {
        Editor.selectTool('eraser');
      } else if (e.key === 'l' || e.key === 'L') {
        Editor.selectTool('lasso');
      } else if (e.key === 's' || e.key === 'S') {
        Editor.selectTool('shape');
      } else if (e.key === 't' || e.key === 'T') {
        Editor.selectTool('text');
      } else if (e.key === ' ') {
        e.preventDefault();
        Editor.selectTool('pan');
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        Editor.deleteActiveSelection();
      }
    });
  }

  function loadSavedTheme() {
    const saved = localStorage.getItem('inkwise_theme') || 'light';
    document.documentElement.setAttribute('data-theme', saved);
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('inkwise_theme', next);
  }

  async function openNotebook(notebookId) {
    document.getElementById('library-view').classList.remove('active');
    document.getElementById('editor-view').classList.add('active');
    await Editor.open(notebookId);
  }

  async function showLibrary() {
    document.getElementById('editor-view').classList.remove('active');
    document.getElementById('library-view').classList.add('active');
    await Library.refresh();
  }

  window.addEventListener('DOMContentLoaded', init);

  return {
    openNotebook,
    showLibrary
  };
})();
