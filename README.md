# Inkwise — Personal Handwritten Note-Taking & PDF Studio

Inkwise is a local-first browser web app combining the best workflows of **Goodnotes**, **Notewise**, **Freenotes**, **Noteful**, **Notability**, and **Flexcil**.

## How to Run
1. **Recommended (Local Server):** Double-click `Start Inkwise.bat` (starts a lightweight local server on `http://localhost:8765` using built-in Windows PowerShell and opens your browser).
2. **Direct File:** You can also open `index.html` directly in Chrome, Edge, or Brave. *(Note: Microphone audio recording and consistent IndexedDB storage across sessions work best via `Start Inkwise.bat`.)*

## Features Included
- **Ink Engine:** Fountain Pen (pressure/velocity sensitive), Ballpoint, Pencil, Highlighter, Samsung Notes-style Laser Pointer (**Trail** disappearing ink & **Dot** pointer spot with selectable colors), Stroke & Precision Eraser, Lasso Select (move/duplicate/recolor/delete), and Palm Rejection (Stylus draws, Touch scrolls).
- **Hold-to-Snap Shapes:** Pause briefly at the end of a pen stroke (or use the Shapes tool) to snap lines, rectangles, and ellipses.
- **Notebooks & Canvases:** Continuous **Vertical Page Scrolling** (plus Single Page and Infinite Canvas modes), alongside Blank, Lined, Grid, Dotted, Cornell Notes, and Music Staff templates across White, Cream, Dark Blackboard, and Sage paper themes.
- **Layers (Noteful style):** Multiple layers per page with visibility, lock, rename, and delete controls.
- **Study & Media (Freenotes / Flexcil / Notability):** Active Recall Tape (tap to peek/reveal), Sticky Notes, Text Boxes, Drag-and-Drop / `Ctrl+V` Images, **YouTube Lecture Side/Floating Player** (watch videos or playlists docked beside your notes or as a draggable floating window, saved per notebook), **Writable Split-Screen Notes** (auto-pairs a lined notebook when viewing a PDF, with vertical scrolling, `+ Page`, template picker, and side swap), and Audio Recording synced to stroke timestamps (double-click a stroke written during recording to jump to that audio timestamp).
- **PDF & Backups:** Import local PDFs for markup, export pages as PNG or multi-page PDF, and export/restore full `.json` library backups.

## Keyboard Shortcuts (Editor)
- `P` Fountain Pen | `B` Ballpoint | `N` Pencil | `H` Highlighter
- `E` Eraser | `L` Lasso | `S` Shapes | `T` Text Box | `Space` Pan Hand
- `Ctrl+Z` Undo | `Ctrl+Y` / `Ctrl+Shift+Z` Redo | `Ctrl+0` Reset Zoom
- `Ctrl+V` Paste image from clipboard | `Delete` / `Backspace` Delete lasso selection
