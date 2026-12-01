window.Inkwise = window.Inkwise || {};

Inkwise.Templates = (function () {
  const COVERS = {
    indigo: 'linear-gradient(135deg, #4f46e5, #6366f1)',
    emerald: 'linear-gradient(135deg, #059669, #10b981)',
    rose: 'linear-gradient(135deg, #e11d48, #f43f5e)',
    amber: 'linear-gradient(135deg, #d97706, #f59e0b)',
    slate: 'linear-gradient(135deg, #334155, #475569)',
    violet: 'linear-gradient(135deg, #7c3aed, #a855f7)'
  };

  function isDarkPaper(paperColor) {
    if (!paperColor) return false;
    const hex = paperColor.replace('#', '');
    if (hex.length !== 6) return paperColor === '#1e2430' || paperColor === '#000000';
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) < 128;
  }

  function renderBackground(ctx, width, height, template, paperColor, offsetX = 0, offsetY = 0, scale = 1) {
    const bg = paperColor || '#ffffff';
    ctx.save();
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const dark = isDarkPaper(bg);
    const lineColor = dark ? 'rgba(255,255,255,0.11)' : 'rgba(100,116,139,0.22)';
    const marginColor = dark ? 'rgba(248,113,113,0.35)' : 'rgba(239,68,68,0.38)';
    const dotColor = dark ? 'rgba(255,255,255,0.22)' : 'rgba(100,116,139,0.36)';

    ctx.strokeStyle = lineColor;
    ctx.fillStyle = dotColor;
    ctx.lineWidth = 1;

    if (template === 'lined') {
      const gap = 32;
      const startY = ((offsetY % gap) + gap) % gap;
      ctx.beginPath();
      for (let y = startY + gap; y < height; y += gap) {
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(width, y + 0.5);
      }
      ctx.stroke();

      // Left margin line
      const marginX = 88 - (offsetX % width);
      if (marginX >= 0 && marginX <= width) {
        ctx.strokeStyle = marginColor;
        ctx.beginPath();
        ctx.moveTo(marginX + 0.5, 0);
        ctx.lineTo(marginX + 0.5, height);
        ctx.stroke();
      }
    } else if (template === 'grid') {
      const gap = 28;
      const startX = ((offsetX % gap) + gap) % gap;
      const startY = ((offsetY % gap) + gap) % gap;
      ctx.beginPath();
      for (let x = startX; x < width; x += gap) {
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, height);
      }
      for (let y = startY; y < height; y += gap) {
        ctx.moveTo(0, y + 0.5);
        ctx.lineTo(width, y + 0.5);
      }
      ctx.stroke();
    } else if (template === 'dotted') {
      const gap = 26;
      const startX = ((offsetX % gap) + gap) % gap;
      const startY = ((offsetY % gap) + gap) % gap;
      for (let x = startX; x < width; x += gap) {
        for (let y = startY; y < height; y += gap) {
          ctx.beginPath();
          ctx.arc(x, y, 1.3, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (template === 'cornell') {
      const headerY = 96;
      const cueX = Math.round(width * 0.27);
      const summaryY = Math.round(height * 0.82);

      // Faint lines inside notes area
      ctx.beginPath();
      for (let y = headerY + 32; y < summaryY; y += 30) {
        ctx.moveTo(cueX, y + 0.5);
        ctx.lineTo(width - 24, y + 0.5);
      }
      ctx.stroke();

      // Cornell structural dividers
      ctx.strokeStyle = marginColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(24, headerY + 0.5);
      ctx.lineTo(width - 24, headerY + 0.5);
      ctx.moveTo(cueX + 0.5, headerY);
      ctx.lineTo(cueX + 0.5, summaryY);
      ctx.moveTo(24, summaryY + 0.5);
      ctx.lineTo(width - 24, summaryY + 0.5);
      ctx.stroke();

      ctx.fillStyle = dark ? 'rgba(255,255,255,0.35)' : 'rgba(100,116,139,0.55)';
      ctx.font = '600 11px sans-serif';
      ctx.fillText('TOPIC / DATE', 28, 34);
      ctx.fillText('CUES & QUESTIONS', 28, headerY + 20);
      ctx.fillText('NOTES', cueX + 14, headerY + 20);
      ctx.fillText('SUMMARY', 28, summaryY + 20);
    } else if (template === 'music') {
      const staffSpacing = 11;
      const groupGap = 90;
      ctx.strokeStyle = dark ? 'rgba(255,255,255,0.22)' : 'rgba(30,41,59,0.28)';
      for (let top = 64; top < height - 60; top += groupGap) {
        ctx.beginPath();
        for (let line = 0; line < 5; line++) {
          const y = top + line * staffSpacing + 0.5;
          ctx.moveTo(40, y);
          ctx.lineTo(width - 40, y);
        }
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  return {
    COVERS,
    isDarkPaper,
    renderBackground
  };
})();
