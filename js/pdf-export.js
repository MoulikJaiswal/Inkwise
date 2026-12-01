window.Inkwise = window.Inkwise || {};

Inkwise.PDF = (function () {
  const { Utils, DB, InkEngine } = Inkwise;

  let pdfjsLoaded = false;
  let jspdfLoaded = false;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.appendChild(s);
    });
  }

  async function ensurePdfJs() {
    if (pdfjsLoaded && window.pdfjsLib) return window.pdfjsLib;
    try {
      await loadScript('./vendor/pdf.min.js');
    } catch (_) {
      await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
    }
    pdfjsLoaded = true;
    // Disable external worker script so file:// and offline PWA contexts work cleanly
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = '';
    return window.pdfjsLib;
  }

  async function ensureJsPdf() {
    if (jspdfLoaded && window.jspdf) return window.jspdf.jsPDF;
    try {
      await loadScript('./vendor/jspdf.umd.min.js');
    } catch (_) {
      await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
    }
    jspdfLoaded = true;
    return window.jspdf.jsPDF;
  }

  function bindImportInput() {
    document.getElementById('file-pdf-input').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      await importPDFFile(file);
    });
  }

  async function importPDFFile(file) {
    Utils.toast('Importing PDF pages...');
    try {
      const pdfjsLib = await ensurePdfJs();
      const buf = await Utils.readFileAsArrayBuffer(file);
      const doc = await pdfjsLib.getDocument({ data: buf, disableWorker: true }).promise;

      const nbId = Utils.uid('nb');
      const now = Date.now();
      const title = file.name.replace(/\.pdf$/i, '') || 'Imported PDF';

      await DB.put('notebooks', {
        id: nbId,
        title,
        folderId: '',
        tags: ['pdf'],
        favorite: false,
        isPdf: true,
        mode: 'page',
        template: 'blank',
        paperColor: '#ffffff',
        cover: 'slate',
        audioClips: [],
        createdAt: now,
        updatedAt: now
      });

      const targetW = 850;
      const targetH = 1120;

      for (let i = 1; i <= doc.numPages; i++) {
        const pdfPage = await doc.getPage(i);
        const vp0 = pdfPage.getViewport({ scale: 1 });
        const scale = Math.min((targetW * 2) / vp0.width, (targetH * 2) / vp0.height);
        const viewport = pdfPage.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = targetW * 2;
        canvas.height = targetH * 2;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const offsetX = (canvas.width - viewport.width) / 2;
        const offsetY = (canvas.height - viewport.height) / 2;
        ctx.save();
        ctx.translate(offsetX, offsetY);
        await pdfPage.render({ canvasContext: ctx, viewport }).promise;
        ctx.restore();

        const bgDataUrl = canvas.toDataURL('image/jpeg', 0.88);
        const blobId = Utils.uid('pdfpg');
        await DB.put('blobs', {
          id: blobId,
          notebookId: nbId,
          kind: 'pdfPage',
          dataUrl: bgDataUrl
        });

        const lyrId = Utils.uid('lyr');
        await DB.put('pages', {
          id: Utils.uid('pg'),
          notebookId: nbId,
          order: i - 1,
          template: 'blank',
          paperColor: '#ffffff',
          pdfBackground: null,
          pdfBlobId: blobId,
          layers: [{ id: lyrId, name: 'Annotations', visible: true, locked: false, strokes: [] }],
          activeLayerId: lyrId,
          objects: []
        });
      }

      Utils.toast(`Imported ${doc.numPages} PDF page(s)!`);
      await Inkwise.Library.refresh();
      Inkwise.App.openNotebook(nbId);
    } catch (err) {
      console.error(err);
      Utils.toast('PDF import requires internet once to load pdf.js (or check if PDF is encrypted)');
    }
  }

  async function exportCurrentPagePNG(notebook, page, pageIndex) {
    if (!page) return;
    Utils.toast('Rendering PNG...');
    const canvas = await InkEngine.renderPageToCanvas(page);
    canvas.toBlob((blob) => {
      const safeName = (notebook?.title || 'inkwise').replace(/[^a-z0-9_-]+/gi, '_');
      Utils.downloadBlob(blob, `${safeName}-page-${pageIndex + 1}.png`);
      Utils.toast('PNG exported!');
    }, 'image/png');
  }

  async function exportNotebookPDF(notebook, pages) {
    if (!pages || pages.length === 0) return;
    Utils.toast('Generating PDF...');
    try {
      const JsPDF = await ensureJsPdf();
      const doc = new JsPDF({ orientation: 'portrait', unit: 'px', format: [850, 1120] });

      for (let i = 0; i < pages.length; i++) {
        if (i > 0) doc.addPage([850, 1120], 'portrait');
        const canvas = await InkEngine.renderPageToCanvas(pages[i]);
        const imgData = canvas.toDataURL('image/jpeg', 0.92);
        doc.addImage(imgData, 'JPEG', 0, 0, 850, 1120);
      }

      const safeName = (notebook?.title || 'inkwise').replace(/[^a-z0-9_-]+/gi, '_');
      doc.save(`${safeName}.pdf`);
      Utils.toast('PDF exported!');
    } catch (err) {
      console.warn('jsPDF unavailable offline, falling back to browser Print-to-PDF', err);
      // Offline fallback: open rendered pages in a clean print window
      const win = window.open('', '_blank');
      if (!win) {
        Utils.toast('Allow popups to use Print-to-PDF fallback');
        return;
      }
      win.document.write('<html><head><title>Inkwise Export</title><style>body{margin:0;} img{display:block;width:100%;page-break-after:always;}</style></head><body>');
      for (const pg of pages) {
        const canvas = await InkEngine.renderPageToCanvas(pg);
        win.document.write(`<img src="${canvas.toDataURL('image/png')}" />`);
      }
      win.document.write('</body></html>');
      win.document.close();
      win.focus();
      setTimeout(() => win.print(), 400);
    }
  }

  return {
    bindImportInput,
    importPDFFile,
    exportCurrentPagePNG,
    exportNotebookPDF
  };
})();
