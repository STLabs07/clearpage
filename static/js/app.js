// Clearpage Main Application Bootstrap

import { api } from './api.js';
import { state, subscribe, emit, undo, redo, addEdit, updateEdit, removeEdit, removeManyEdits, pushHistory, getSelected, getSelectedItems, toast, uid } from './state.js';
import { DEFAULT_FONTS, buildFontSelectHtml, loadDocumentFonts } from './fonts.js';
import {
  buildPageStack,
  updateContainerModeClass,
  rescaleAllPages,
  populateTextHitboxes,
  getPageElement,
  getPageSpec,
  scrollToPage,
  computeFitWidthZoom,
} from './renderer.js';
import {
  bindPageInteractions,
  renderPageOverlays,
  refreshAllOverlays,
  applyTextStyleInPlace,
  finishActiveEditing,
  selectItem,
  selectAndEditText,
  placeImageOnCurrentPage,
  nudgeSelected,
  alignSelectedItems,
  duplicateSelectedItems,
  selectAllOnCurrentPage,
} from './editor.js';
import { openSignatureModal, refreshSignatures } from './signature.js';
import {
  renderSidebarThumbnails,
  renderEditsSidebar,
  renderOutlineSidebar,
  addBlankPage,
  openPageManagerModal,
} from './pages.js';
import { initFindReplace, openFindBar, closeFindBar } from './find_replace.js';

// ---------------------------------------------------------------------------
// Document Loading & Exporting
// ---------------------------------------------------------------------------

function mountDocument(meta) {
  state.docId = meta.docId;
  state.filename = meta.filename || 'Untitled.pdf';
  state.sourcePath = meta.sourcePath || null;
  state.fonts = meta.fonts || DEFAULT_FONTS;
  state.docFonts = meta.docFonts || [];
  state.defaultDocFont = meta.defaultDocFont || null;
  state.toc = meta.toc || [];

  // Auto-match Add Text defaults to the PDF's own dominant body font, size & color!
  if (state.defaultDocFont && state.defaultDocFont.fontId) {
    state.opts.textFont = state.defaultDocFont.fontId;
    state.opts.textSize = state.defaultDocFont.fontSize || 12;
    state.opts.textColor = state.defaultDocFont.color || '#1f1f1f';
    const matchedDf = state.docFonts.find((f) => f.id === state.defaultDocFont.fontId);
    state.opts.textBold = !!(matchedDf && matchedDf.bold);
    state.opts.textItalic = !!(matchedDf && matchedDf.italic);
  }
  loadDocumentFonts(state.docFonts);
  state.pageContentCache = {};
  state.edits = [];
  state.formValues = {};
  state.undoStack = [];
  state.redoStack = [];
  state.selectedId = null;
  state.selectedIds = new Set();
  state.editingId = null;
  state.dirty = false;
  state.currentPage = 0;

  state.pagePlan = (meta.pages || []).map((p) => ({
    planId: uid('pg'),
    sourceIndex: p.index,
    sourceUid: p.uid,
    width: p.width,
    height: p.height,
    baseRotation: p.rotation || 0,
    rotationDelta: 0,
    isBlank: false,
  }));

  // Show editor UI
  document.getElementById('welcome-view').hidden = true;
  document.getElementById('pages-container').hidden = false;
  document.getElementById('doc-title-wrap').hidden = false;
  document.getElementById('topbar-center').hidden = false;
  document.getElementById('tool-dock').hidden = false;
  document.getElementById('btn-find').hidden = false;
  document.getElementById('btn-print').hidden = false;
  document.getElementById('btn-export').hidden = false;
  document.getElementById('sidebar').hidden = !state.sidebarOpen;
  document.getElementById('doc-filename').value = state.filename;
  document.title = `${state.filename} — Clearpage`;

  // Pick a crisp Fit Width zoom right on open
  state.zoom = Math.min(1.35, Math.max(0.75, computeFitWidthZoom()));
  updateZoomUi();

  rebuildWorkspace();
  setTool('edit');
  renderOutlineSidebar();
  refreshSignatures();
  loadRecents();
  toast(`Opened ${state.filename} (${state.pagePlan.length} page${state.pagePlan.length === 1 ? '' : 's'})`, 'success', 2000);
}

function rebuildWorkspace() {
  buildPageStack((sheet, spec) => {
    bindPageInteractions(sheet, spec);
    renderPageOverlays(sheet, spec);
  });
  renderSidebarThumbnails(rebuildWorkspace);
  renderEditsSidebar(handleEditRowClick);
  updateStatusUi();
}

function handleEditRowClick(ed) {
  if (ed.type === 'text_edit' || ed.type === 'text_add') selectAndEditText(ed.id);
  else selectItem(ed.id);
}

async function openPdfFile(file) {
  if (!file) return;
  setStatusBusy('Opening…');
  try {
    const meta = await api.openFile(file);
    mountDocument(meta);
  } catch (err) {
    toast(err.message, 'error', 4000);
    updateStatusUi();
  }
}

async function openMergeFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  setStatusBusy('Merging…');
  try {
    const meta = await api.mergeFiles(files, 'Merged.pdf');
    mountDocument(meta);
    toast(`Merged ${files.length} PDF files`, 'success');
  } catch (err) {
    toast(err.message, 'error', 4000);
    updateStatusUi();
  }
}

async function appendPdfFile(file) {
  if (!file || !state.docId) return;
  setStatusBusy('Appending…');
  try {
    const res = await api.appendFile(state.docId, file);
    (res.addedPages || []).forEach((p) => {
      state.pagePlan.push({
        planId: uid('pg'),
        sourceIndex: p.index,
        sourceUid: p.uid,
        width: p.width,
        height: p.height,
        baseRotation: p.rotation || 0,
        rotationDelta: 0,
        isBlank: false,
      });
    });
    state.dirty = true;
    rebuildWorkspace();
    toast(`Added ${res.addedPages.length} page(s) from ${file.name}`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    updateStatusUi();
  }
}

async function exportCurrentPdf() {
  if (!state.docId) return;
  finishActiveEditing();
  setStatusBusy('Exporting…');
  try {
    const fname = document.getElementById('doc-filename').value.trim() || state.filename || 'edited.pdf';
    state.filename = fname;
    const blob = await api.exportPdf(state.docId, {
      filename: fname,
      pagePlan: state.pagePlan,
      edits: state.edits,
      formValues: state.formValues,
      flattenForms: false,
    });
    const outName = fname.toLowerCase().endsWith('.pdf') ? fname : `${fname}.pdf`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = outName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 6000);
    state.dirty = false;
    updateStatusUi();
    toast(`Exported ${outName}`, 'success');
  } catch (err) {
    toast(err.message, 'error', 4500);
    updateStatusUi();
  }
}

function goHome() {
  if (state.docId && state.dirty) {
    if (!window.confirm('Leave current document without exporting your edits?')) return;
  }
  state.docId = null;
  document.getElementById('welcome-view').hidden = false;
  document.getElementById('pages-container').hidden = true;
  document.getElementById('doc-title-wrap').hidden = true;
  document.getElementById('topbar-center').hidden = true;
  document.getElementById('tool-dock').hidden = true;
  document.getElementById('btn-find').hidden = true;
  document.getElementById('btn-print').hidden = true;
  document.getElementById('btn-export').hidden = true;
  document.getElementById('sidebar').hidden = true;
  closeFindBar();
  document.title = 'Clearpage — PDF Editor';
  loadRecents();
}

// ---------------------------------------------------------------------------
// Tool & Contextual Formatting Bar
// ---------------------------------------------------------------------------

function updateEraserClass() {
  const c = document.getElementById('pages-container');
  if (!c) return;
  c.classList.toggle('eraser-active', state.tool === 'draw' && !!state.opts.drawEraser);
}

function setTool(toolName) {
  finishActiveEditing();
  if (toolName !== 'select' && (state.selectedId || state.selectedIds.size)) {
    state.selectedId = null;
    state.selectedIds.clear();
    document.querySelectorAll('.overlay-item.selected, .overlay-item.multi-selected').forEach((el) => {
      el.classList.remove('selected', 'multi-selected');
    });
    document.querySelectorAll('.group-selection-box').forEach((el) => el.remove());
  }
  state.tool = toolName;
  if (toolName !== 'draw') state.opts.drawEraser = false;
  state.pendingPlacement = null;
  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === toolName);
  });
  updateContainerModeClass();
  updateEraserClass();
  renderContextBar();
}

function renderContextBar() {
  const bar = document.getElementById('context-bar');
  if (!bar) return;

  // Priority 0: Figma-style Multi-Selection Toolbar (2+ items selected!)
  if (state.selectedIds.size > 1) {
    const n = state.selectedIds.size;
    bar.hidden = false;
    bar.innerHTML = `
      <span class="ctx-label">${n} selected</span>
      <div class="tool-sep"></div>
      <button class="ctx-btn" data-al="left" title="Align left"><svg viewBox="0 0 24 24"><line x1="4" y1="3" x2="4" y2="21"/><rect x="7" y="6" width="12" height="4" rx="1"/><rect x="7" y="14" width="7" height="4" rx="1"/></svg></button>
      <button class="ctx-btn" data-al="center" title="Align horizontal centers"><svg viewBox="0 0 24 24"><line x1="12" y1="3" x2="12" y2="21"/><rect x="5" y="6" width="14" height="4" rx="1"/><rect x="8" y="14" width="8" height="4" rx="1"/></svg></button>
      <button class="ctx-btn" data-al="right" title="Align right"><svg viewBox="0 0 24 24"><line x1="20" y1="3" x2="20" y2="21"/><rect x="5" y="6" width="12" height="4" rx="1"/><rect x="10" y="14" width="7" height="4" rx="1"/></svg></button>
      <div class="tool-sep"></div>
      <button class="ctx-btn" data-al="top" title="Align top"><svg viewBox="0 0 24 24"><line x1="3" y1="4" x2="21" y2="4"/><rect x="6" y="7" width="4" height="12" rx="1"/><rect x="14" y="7" width="4" height="7" rx="1"/></svg></button>
      <button class="ctx-btn" data-al="middle" title="Align vertical centers"><svg viewBox="0 0 24 24"><line x1="3" y1="12" x2="21" y2="12"/><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="8" width="4" height="8" rx="1"/></svg></button>
      <button class="ctx-btn" data-al="bottom" title="Align bottom"><svg viewBox="0 0 24 24"><line x1="3" y1="20" x2="21" y2="20"/><rect x="6" y="5" width="4" height="12" rx="1"/><rect x="14" y="10" width="4" height="7" rx="1"/></svg></button>
      <div class="tool-sep"></div>
      <button class="ctx-btn" id="ms-dup" title="Duplicate all selected">Duplicate</button>
      <button class="ctx-btn danger" id="ms-del" title="Delete all selected (Delete)">Delete all</button>
    `;
    bar.querySelectorAll('[data-al]').forEach((b) => {
      b.onclick = () => alignSelectedItems(b.dataset.al);
    });
    bar.querySelector('#ms-dup').onclick = () => duplicateSelectedItems();
    bar.querySelector('#ms-del').onclick = () => {
      const removed = removeManyEdits(state.selectedIds);
      document.querySelectorAll('.page-sheet').forEach((sheet) => {
        const spec = getPageSpec(sheet.dataset.planId);
        if (spec) populateTextHitboxes(sheet, spec);
      });
      refreshAllOverlays();
      renderContextBar();
      toast(`Deleted ${removed} item${removed === 1 ? '' : 's'}`, 'info', 1400);
    };
    return;
  }

  const sel = getSelected();

  // Priority 1: Show live formatting controls for selected/active text edit or text box
  if (sel && (sel.type === 'text_edit' || sel.type === 'text_add')) {
    bar.hidden = false;
    const fmtSize = Number.isInteger(Number(sel.fontSize)) ? String(Number(sel.fontSize)) : Number(sel.fontSize).toFixed(1);
    const fontOptions = buildFontSelectHtml(sel.fontId, state.fonts, state.docFonts);
    const isPdfFont = sel.fontId && sel.fontId.startsWith('pdf_');
    const pdfFontTip = isPdfFont ? 'Matched directly from this PDF' : 'Font family';
    bar.innerHTML = `
      <select id="ctx-font" class="ctx-select" title="${pdfFontTip}">${fontOptions}</select>
      <div style="display:flex;align-items:center;gap:2px;">
        <button class="ctx-btn" id="ctx-size-dec" title="Smaller">−</button>
        <input id="ctx-size" class="ctx-input" type="number" min="5" max="144" step="0.5" value="${fmtSize}" style="width:48px;text-align:center;">
        <button class="ctx-btn" id="ctx-size-inc" title="Larger">+</button>
      </div>
      <div class="tool-sep"></div>
      <button class="ctx-btn ${sel.bold ? 'active' : ''}" id="ctx-bold" title="Bold"><b>B</b></button>
      <button class="ctx-btn ${sel.italic ? 'active' : ''}" id="ctx-italic" title="Italic"><i>I</i></button>
      <button class="ctx-btn ${sel.underline ? 'active' : ''}" id="ctx-under" title="Underline"><u>U</u></button>
      <button class="ctx-btn ${sel.strikethrough ? 'active' : ''}" id="ctx-strike" title="Strikethrough"><s>S</s></button>
      <div class="tool-sep"></div>
      <input type="color" id="ctx-color" class="ctx-color" value="${normHex(sel.color)}" title="Text color">
      <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;color:var(--text-muted);" title="Background match color">
        BG <input type="color" id="ctx-bg" class="ctx-color" value="${sel.bgColor && sel.bgColor !== 'transparent' ? normHex(sel.bgColor) : '#ffffff'}">
      </label>
      <button class="ctx-btn ${sel.bgMode === 'transparent' || sel.bgColor === 'transparent' ? 'active' : ''}" id="ctx-bg-none" title="Transparent background">No BG</button>
      <div class="tool-sep"></div>
      <button class="ctx-btn ${sel.align === 'left' ? 'active' : ''}" data-align="left" title="Align left"><svg viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="14" y2="12"/><line x1="4" y1="18" x2="18" y2="18"/></svg></button>
      <button class="ctx-btn ${sel.align === 'center' ? 'active' : ''}" data-align="center" title="Align center"><svg viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6"/><line x1="7" y1="12" x2="17" y2="12"/><line x1="5" y1="18" x2="19" y2="18"/></svg></button>
      <button class="ctx-btn ${sel.align === 'right' ? 'active' : ''}" data-align="right" title="Align right"><svg viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6"/><line x1="10" y1="12" x2="20" y2="12"/><line x1="6" y1="18" x2="20" y2="18"/></svg></button>
      <div class="tool-sep"></div>
      <button class="ctx-btn danger" id="ctx-del" title="${sel.type === 'text_edit' ? 'Revert to original' : 'Delete'}">${sel.type === 'text_edit' ? 'Revert' : 'Delete'}</button>
    `;

    const applyPatch = (patch, saveHist = false, forceRerender = false) => {
      const updated = updateEdit(sel.id, patch, !saveHist);
      if (forceRerender || !updated || !applyTextStyleInPlace(updated)) {
        const sheet = getPageElement(sel.planId);
        const spec = getPageSpec(sel.planId);
        if (sheet && spec) renderPageOverlays(sheet, spec);
      }
      renderContextBar();
    };

    bar.querySelector('#ctx-font').onchange = (e) => applyPatch({ fontId: e.target.value }, true);
    bar.querySelector('#ctx-size').onchange = (e) => applyPatch({ fontSize: Math.max(5, Math.min(144, parseFloat(e.target.value) || 12)) }, true);
    bar.querySelector('#ctx-size-dec').onclick = () => applyPatch({ fontSize: Math.max(5, (sel.fontSize || 12) - 1) }, true);
    bar.querySelector('#ctx-size-inc').onclick = () => applyPatch({ fontSize: Math.min(144, (sel.fontSize || 12) + 1) }, true);
    bar.querySelector('#ctx-bold').onclick = () => applyPatch({ bold: !sel.bold }, true);
    bar.querySelector('#ctx-italic').onclick = () => applyPatch({ italic: !sel.italic }, true);
    bar.querySelector('#ctx-under').onclick = () => applyPatch({ underline: !sel.underline }, true);
    bar.querySelector('#ctx-strike').onclick = () => applyPatch({ strikethrough: !sel.strikethrough }, true);
    bar.querySelector('#ctx-color').oninput = (e) => {
      updateEdit(sel.id, { color: e.target.value }, true);
      applyTextStyleInPlace(sel);
    };
    bar.querySelector('#ctx-bg').oninput = (e) => {
      updateEdit(sel.id, { bgColor: e.target.value, bgMode: 'solid' }, true);
      applyTextStyleInPlace(sel);
    };
    bar.querySelector('#ctx-bg-none').onclick = () => {
      if (sel.type === 'text_edit') {
        applyPatch({ bgMode: sel.bgMode === 'transparent' ? 'auto' : 'transparent' }, true);
      } else {
        applyPatch({ bgColor: sel.bgColor === 'transparent' ? '#ffffff' : 'transparent' }, true);
      }
    };
    bar.querySelectorAll('[data-align]').forEach((btn) => {
      btn.onclick = () => applyPatch({ align: btn.dataset.align }, true);
    });
    bar.querySelector('#ctx-del').onclick = () => {
      removeEdit(sel.id);
      const sheet = getPageElement(sel.planId);
      const spec = getPageSpec(sel.planId);
      if (sheet && spec) {
        populateTextHitboxes(sheet, spec);
        renderPageOverlays(sheet, spec);
      }
    };
    return;
  }

  // Priority 2: Selected image / signature
  if (sel && (sel.type === 'signature' || sel.type === 'image')) {
    bar.hidden = false;
    bar.innerHTML = `
      <span class="ctx-label">${sel.type === 'signature' ? 'Signature' : 'Image'}</span>
      <label style="font-size:12px;color:var(--text-muted);">Opacity</label>
      <input id="ctx-opacity" type="range" min="0.15" max="1" step="0.05" value="${sel.opacity ?? 1}" class="ctx-range">
      <button class="ctx-btn" id="ctx-rot90">Rotate 90°</button>
      <div class="tool-sep"></div>
      <button class="ctx-btn danger" id="ctx-del">Delete</button>
    `;
    bar.querySelector('#ctx-opacity').oninput = (e) => {
      updateEdit(sel.id, { opacity: parseFloat(e.target.value) }, true);
      const el = document.querySelector(`.overlay-item[data-id="${sel.id}"]`);
      if (el) el.style.opacity = e.target.value;
    };
    bar.querySelector('#ctx-rot90').onclick = () => {
      updateEdit(sel.id, { rotation: ((sel.rotation || 0) + 90) % 360 }, false);
      refreshAllOverlays();
    };
    bar.querySelector('#ctx-del').onclick = () => { removeEdit(sel.id); refreshAllOverlays(); };
    return;
  }

  // Priority 2b: Selected annotation / shape / whiteout / highlight / draw / stamp / link
  if (sel && ['whiteout', 'highlight', 'draw', 'shape', 'stamp', 'link'].includes(sel.type)) {
    bar.hidden = false;
    if (sel.type === 'whiteout') {
      bar.innerHTML = `
        <span class="ctx-label">Whiteout</span>
        <div class="ctx-seg">
          <button data-wm="cover" class="${sel.mode !== 'redact' ? 'active' : ''}">Cover</button>
          <button data-wm="redact" class="${sel.mode === 'redact' ? 'active' : ''}">Permanent redact</button>
        </div>
        ${sel.mode !== 'redact' ? `<input id="sel-col" type="color" class="ctx-color" value="${normHex(sel.color || '#ffffff')}">` : ''}
        <div class="tool-sep"></div>
        <button class="ctx-btn danger" id="ctx-del">Delete</button>
      `;
      bar.querySelectorAll('[data-wm]').forEach((b) => {
        b.onclick = () => {
          updateEdit(sel.id, { mode: b.dataset.wm, color: b.dataset.wm === 'redact' ? '#000000' : '#ffffff' }, false);
          refreshAllOverlays();
          renderContextBar();
        };
      });
      const sc = bar.querySelector('#sel-col');
      if (sc) sc.oninput = (e) => { updateEdit(sel.id, { color: e.target.value }, true); refreshAllOverlays(); };
    } else if (sel.type === 'highlight') {
      const cols = ['#ffe047', '#86efac', '#7dd3fc', '#f9a8d4', '#fdba74', '#000000'];
      const curOp = Number(sel.opacity ?? 0.38);
      bar.innerHTML = `
        <span class="ctx-label">Highlight</span>
        ${cols.map((c) => `<button class="ctx-swatch ${sel.color === c ? 'active' : ''}" data-c="${c}" style="background:${c};" title="${c === '#000000' ? 'Black (solid blackout)' : c}"></button>`).join('')}
        <input id="sel-col" type="color" class="ctx-color" value="${normHex(sel.color || '#ffe047')}" title="Custom highlight color">
        <label style="font-size:11.5px;color:var(--text-muted);margin-left:4px;">Opacity</label>
        <input id="sel-op" type="range" min="0.15" max="1" step="0.05" value="${curOp}" class="ctx-range" style="width:70px;">
        <span id="sel-op-pct" style="font-size:11.5px;font-weight:700;min-width:32px;color:var(--text-secondary);">${Math.round(curOp * 100)}%</span>
        <div class="tool-sep"></div>
        <button class="ctx-btn danger" id="ctx-del">Delete</button>
      `;
      bar.querySelectorAll('[data-c]').forEach((b) => {
        b.onclick = () => {
          const isBlack = b.dataset.c === '#000000';
          const patch = { color: b.dataset.c };
          if (isBlack) patch.opacity = 1.0;
          updateEdit(sel.id, patch, false);
          refreshAllOverlays();
          renderContextBar();
        };
      });
      bar.querySelector('#sel-col').oninput = (e) => { updateEdit(sel.id, { color: e.target.value }, true); refreshAllOverlays(); };
      bar.querySelector('#sel-op').oninput = (e) => {
        const v = parseFloat(e.target.value);
        updateEdit(sel.id, { opacity: v }, true);
        bar.querySelector('#sel-op-pct').textContent = `${Math.round(v * 100)}%`;
        refreshAllOverlays();
      };
    } else if (sel.type === 'shape') {
      bar.innerHTML = `
        <span class="ctx-label">Shape</span>
        <label style="font-size:11.5px;color:var(--text-muted);">Stroke</label>
        <input id="sel-st" type="color" class="ctx-color" value="${normHex(sel.strokeColor)}">
        ${sel.shape === 'rect' || sel.shape === 'ellipse' ? `<label style="font-size:11.5px;color:var(--text-muted);">Fill</label><input id="sel-fl" type="color" class="ctx-color" value="${sel.fillColor === 'transparent' ? '#ffffff' : normHex(sel.fillColor)}"><button class="ctx-btn ${sel.fillColor === 'transparent' ? 'active' : ''}" id="sel-nofill">No fill</button>` : ''}
        <input id="sel-sw" type="range" min="1" max="10" step="0.5" value="${sel.strokeWidth || 2}" class="ctx-range" style="width:64px;">
        <div class="tool-sep"></div>
        <button class="ctx-btn danger" id="ctx-del">Delete</button>
      `;
      bar.querySelector('#sel-st').oninput = (e) => { updateEdit(sel.id, { strokeColor: e.target.value }, true); refreshAllOverlays(); };
      const sf = bar.querySelector('#sel-fl');
      if (sf) sf.oninput = (e) => { updateEdit(sel.id, { fillColor: e.target.value }, true); refreshAllOverlays(); };
      const snf = bar.querySelector('#sel-nofill');
      if (snf) snf.onclick = () => { updateEdit(sel.id, { fillColor: sel.fillColor === 'transparent' ? '#d3e3fd' : 'transparent' }, false); refreshAllOverlays(); renderContextBar(); };
      bar.querySelector('#sel-sw').oninput = (e) => { updateEdit(sel.id, { strokeWidth: parseFloat(e.target.value) }, true); refreshAllOverlays(); };
    } else if (sel.type === 'draw') {
      bar.innerHTML = `
        <span class="ctx-label">Ink Stroke</span>
        <input id="sel-col" type="color" class="ctx-color" value="${normHex(sel.color)}">
        <input id="sel-sw" type="range" min="1" max="12" step="0.5" value="${sel.strokeWidth || 2.5}" class="ctx-range">
        <div class="tool-sep"></div>
        <button class="ctx-btn danger" id="ctx-del">Delete</button>
      `;
      bar.querySelector('#sel-col').oninput = (e) => { updateEdit(sel.id, { color: e.target.value }, true); refreshAllOverlays(); };
      bar.querySelector('#sel-sw').oninput = (e) => { updateEdit(sel.id, { strokeWidth: parseFloat(e.target.value) }, true); refreshAllOverlays(); };
    } else if (sel.type === 'stamp') {
      bar.innerHTML = `
        <span class="ctx-label">Stamp</span>
        <input id="sel-col" type="color" class="ctx-color" value="${normHex(sel.color)}">
        ${sel.stamp === 'badge' ? `<input id="sel-lbl" class="ctx-input" type="text" value="${sel.label || 'APPROVED'}" style="width:130px;">` : ''}
        <div class="tool-sep"></div>
        <button class="ctx-btn danger" id="ctx-del">Delete</button>
      `;
      bar.querySelector('#sel-col').oninput = (e) => { updateEdit(sel.id, { color: e.target.value }, true); refreshAllOverlays(); };
      const lbl = bar.querySelector('#sel-lbl');
      if (lbl) lbl.oninput = (e) => { updateEdit(sel.id, { label: e.target.value }, true); refreshAllOverlays(); };
    } else if (sel.type === 'link') {
      bar.innerHTML = `
        <span class="ctx-label">Link</span>
        <input id="sel-uri" class="ctx-input" type="text" value="${sel.uri || ''}" style="width:240px;">
        <div class="tool-sep"></div>
        <button class="ctx-btn danger" id="ctx-del">Delete</button>
      `;
      bar.querySelector('#sel-uri').onchange = (e) => { updateEdit(sel.id, { uri: e.target.value.trim() }, false); refreshAllOverlays(); };
    }
    bar.querySelector('#ctx-del').onclick = () => { removeEdit(sel.id); refreshAllOverlays(); };
    return;
  }

  // Priority 3: Active tool options (always fixed height — zero menu shifting!)
  bar.hidden = false;
  const pinHtml = `<button class="ctx-pin-btn ${state.keepToolActive ? 'active' : ''}" id="ctx-pin-tool" title="Keep this tool active after placing (otherwise auto-switches to Select)">${state.keepToolActive ? '📌 Pinned' : 'Auto-select'}</button>`;
  const t = state.tool;
  if (t === 'edit') {
    bar.innerHTML = `
      <span class="ctx-label">Click any text to edit</span>
      <div class="ctx-seg">
        <button data-gran="line" class="${state.editGranularity === 'line' ? 'active' : ''}">Line</button>
        <button data-gran="word" class="${state.editGranularity === 'word' ? 'active' : ''}">Word</button>
      </div>
      <span style="font-size:12px;color:var(--text-muted);padding-left:4px;">Hover over PDF text to edit lines or individual words</span>
    `;
    bar.querySelectorAll('[data-gran]').forEach((btn) => {
      btn.onclick = () => {
        state.editGranularity = btn.dataset.gran;
        document.querySelectorAll('.page-sheet').forEach((sheet) => {
          const spec = getPageSpec(sheet.dataset.planId);
          if (spec) populateTextHitboxes(sheet, spec);
        });
        renderContextBar();
      };
    });
  } else if (t === 'add_text') {
    const opts = buildFontSelectHtml(state.opts.textFont, state.fonts, state.docFonts);
    const isDocMatched = state.opts.textFont && state.opts.textFont.startsWith('pdf_');
    bar.innerHTML = `
      <span class="ctx-label">New text</span>
      <select id="t-font" class="ctx-select" style="max-width:175px;" title="${isDocMatched ? 'Auto-matched to PDF body font' : 'Font family'}">${opts}</select>
      <input id="t-size" class="ctx-input" type="number" min="6" max="96" value="${state.opts.textSize}" style="width:52px;text-align:center;">
      <input id="t-color" type="color" class="ctx-color" value="${state.opts.textColor}">
      <button class="ctx-btn ${state.opts.textBold ? 'active' : ''}" id="t-bold"><b>B</b></button>
      <button class="ctx-btn ${state.opts.textItalic ? 'active' : ''}" id="t-italic"><i>I</i></button>
      <div class="tool-sep"></div>
      ${pinHtml}
      <span style="font-size:12px;color:var(--text-muted);">Click page to place</span>
    `;
    bar.querySelector('#t-font').onchange = (e) => { state.opts.textFont = e.target.value; };
    bar.querySelector('#t-size').onchange = (e) => { state.opts.textSize = parseFloat(e.target.value) || 13; };
    bar.querySelector('#t-color').oninput = (e) => { state.opts.textColor = e.target.value; };
    bar.querySelector('#t-bold').onclick = () => { state.opts.textBold = !state.opts.textBold; renderContextBar(); };
    bar.querySelector('#t-italic').onclick = () => { state.opts.textItalic = !state.opts.textItalic; renderContextBar(); };
    bindPin();
  } else if (t === 'whiteout') {
    bar.innerHTML = `
      <div class="ctx-seg">
        <button data-wm="cover" class="${state.opts.whiteoutMode === 'cover' ? 'active' : ''}">Whiteout cover</button>
        <button data-wm="redact" class="${state.opts.whiteoutMode === 'redact' ? 'active' : ''}">Permanent redact</button>
      </div>
      ${state.opts.whiteoutMode === 'cover' ? `<input id="wo-col" type="color" class="ctx-color" value="${state.opts.whiteoutColor}" title="Cover fill color">` : `<span style="font-size:12px;color:var(--red);font-weight:600;">Permanently removes underlying text</span>`}
      <div class="tool-sep"></div>
      ${pinHtml}
      <span style="font-size:12px;color:var(--text-muted);">Drag a box over any area</span>
    `;
    bar.querySelectorAll('[data-wm]').forEach((b) => {
      b.onclick = () => { state.opts.whiteoutMode = b.dataset.wm; renderContextBar(); };
    });
    const woCol = bar.querySelector('#wo-col');
    if (woCol) woCol.oninput = (e) => { state.opts.whiteoutColor = e.target.value; };
    bindPin();
  } else if (t === 'highlight') {
    const cols = ['#ffe047', '#86efac', '#7dd3fc', '#f9a8d4', '#fdba74', '#000000'];
    const isMarker = (state.opts.highlightMode || 'marker') === 'marker';
    const curOp = Number(state.opts.highlightOpacity ?? 0.38);
    bar.innerHTML = `
      <div class="ctx-seg">
        <button data-hm="marker" class="${isMarker ? 'active' : ''}">Marker</button>
        <button data-hm="box" class="${!isMarker ? 'active' : ''}">Box</button>
      </div>
      ${cols.map((c) => `<button class="ctx-swatch ${state.opts.highlightColor === c ? 'active' : ''}" data-c="${c}" style="background:${c};" title="${c === '#000000' ? 'Deep Black (100% solid blackout)' : c}"></button>`).join('')}
      <input id="hl-col" type="color" class="ctx-color" value="${normHex(state.opts.highlightColor)}" title="Custom color">
      <label style="font-size:11.5px;color:var(--text-muted);">Opacity</label>
      <input id="hl-op" type="range" min="0.15" max="1" step="0.05" value="${curOp}" class="ctx-range" style="width:62px;">
      <span id="hl-op-pct" style="font-size:11.5px;font-weight:700;min-width:30px;color:var(--text-secondary);">${Math.round(curOp * 100)}%</span>
      ${isMarker ? `<label style="font-size:11.5px;color:var(--text-muted);">Size</label><input id="hl-w" type="range" min="6" max="32" step="1" value="${state.opts.highlightWidth || 14}" class="ctx-range" style="width:48px;">` : ''}
      <div class="tool-sep"></div>
      <button class="ctx-btn" id="hl-undo" title="Undo last highlight (Ctrl+Z)" ${state.undoStack.length ? '' : 'disabled'}>Undo</button>
      <span style="font-size:11.5px;color:var(--text-muted);">Shift = straight · V to select</span>
    `;
    bar.querySelectorAll('[data-hm]').forEach((b) => {
      b.onclick = () => { state.opts.highlightMode = b.dataset.hm; renderContextBar(); };
    });
    bar.querySelectorAll('[data-c]').forEach((b) => {
      b.onclick = () => {
        state.opts.highlightColor = b.dataset.c;
        // One-click deep jet-black blackout highlight!
        if (b.dataset.c === '#000000') state.opts.highlightOpacity = 1.0;
        else if (state.opts.highlightOpacity >= 0.95) state.opts.highlightOpacity = 0.4;
        renderContextBar();
      };
    });
    bar.querySelector('#hl-col').oninput = (e) => { state.opts.highlightColor = e.target.value; };
    bar.querySelector('#hl-op').oninput = (e) => {
      const v = parseFloat(e.target.value);
      state.opts.highlightOpacity = v;
      bar.querySelector('#hl-op-pct').textContent = `${Math.round(v * 100)}%`;
    };
    const hlw = bar.querySelector('#hl-w');
    if (hlw) hlw.oninput = (e) => { state.opts.highlightWidth = parseFloat(e.target.value); };
    bar.querySelector('#hl-undo').onclick = () => { if (undo()) toast('Undone', 'info', 900); };
  } else if (t === 'draw') {
    const cols = ['#1a73e8', '#111827', '#b3261e', '#137333', '#b06000', '#7e22ce'];
    const drawCount = state.edits.filter((e) => e.type === 'draw').length;
    bar.innerHTML = `
      <button class="ctx-btn ${!state.opts.drawEraser ? 'active' : ''}" id="dr-pen" title="Ink Pen (hold Shift for straight line)">Pen</button>
      <button class="ctx-btn ${state.opts.drawEraser ? 'active' : ''}" id="dr-eraser" title="Click any ink or highlight stroke to erase it">Eraser</button>
      <div class="tool-sep"></div>
      ${cols.map((c) => `<button class="ctx-swatch ${state.opts.drawColor === c ? 'active' : ''}" data-c="${c}" style="background:${c};"></button>`).join('')}
      <input id="dr-col" type="color" class="ctx-color" value="${state.opts.drawColor}" title="Custom ink color">
      <label style="font-size:11.5px;color:var(--text-muted);">Width</label>
      <input id="dr-w" type="range" min="1" max="12" step="0.5" value="${state.opts.drawWidth}" class="ctx-range" style="width:58px;">
      <div class="tool-sep"></div>
      <button class="ctx-btn" id="dr-undo" title="Undo last stroke (Ctrl+Z)" ${state.undoStack.length ? '' : 'disabled'}>Undo</button>
      <button class="ctx-btn danger" id="dr-clear" title="Clear all drawings on this page" ${drawCount ? '' : 'disabled'}>Clear</button>
      <span style="font-size:11.5px;color:var(--text-muted);">${state.opts.drawEraser ? 'Click stroke to erase' : 'Shift = straight line'}</span>
    `;
    bar.querySelector('#dr-pen').onclick = () => { state.opts.drawEraser = false; updateEraserClass(); refreshAllOverlays(); renderContextBar(); };
    bar.querySelector('#dr-eraser').onclick = () => { state.opts.drawEraser = true; updateEraserClass(); refreshAllOverlays(); renderContextBar(); };
    bar.querySelectorAll('[data-c]').forEach((b) => {
      b.onclick = () => { state.opts.drawColor = b.dataset.c; state.opts.drawEraser = false; updateEraserClass(); renderContextBar(); };
    });
    bar.querySelector('#dr-col').oninput = (e) => { state.opts.drawColor = e.target.value; state.opts.drawEraser = false; updateEraserClass(); };
    bar.querySelector('#dr-w').oninput = (e) => { state.opts.drawWidth = parseFloat(e.target.value); };
    bar.querySelector('#dr-undo').onclick = () => { if (undo()) toast('Undone', 'info', 900); };
    bar.querySelector('#dr-clear').onclick = () => {
      const curPlan = state.pagePlan[state.currentPage]?.planId;
      const before = state.edits.length;
      pushHistory();
      state.edits = state.edits.filter((e) => !(e.type === 'draw' && (!curPlan || e.planId === curPlan)));
      if (state.edits.length !== before) {
        refreshAllOverlays();
        emit('edits');
        toast('Cleared drawings on this page', 'info', 1400);
      }
      renderContextBar();
    };
  } else if (t === 'shape') {
    bar.innerHTML = `
      <div class="ctx-seg">
        ${['rect', 'ellipse', 'line', 'arrow'].map((s) => `<button data-sh="${s}" class="${state.opts.shapeKind === s ? 'active' : ''}">${s[0].toUpperCase() + s.slice(1)}</button>`).join('')}
      </div>
      <label style="font-size:11.5px;color:var(--text-muted);">Stroke</label>
      <input id="sh-st" type="color" class="ctx-color" value="${state.opts.shapeStroke}">
      <label style="font-size:11.5px;color:var(--text-muted);">Fill</label>
      <input id="sh-fl" type="color" class="ctx-color" value="${state.opts.shapeFill === 'transparent' ? '#ffffff' : state.opts.shapeFill}">
      <button class="ctx-btn ${state.opts.shapeFill === 'transparent' ? 'active' : ''}" id="sh-nofill">No fill</button>
      <input id="sh-w" type="range" min="1" max="10" step="0.5" value="${state.opts.shapeWidth}" class="ctx-range" style="width:56px;">
      <div class="tool-sep"></div>
      ${pinHtml}
      <span style="font-size:11.5px;color:var(--text-muted);">Shift locks angle/square</span>
    `;
    bar.querySelectorAll('[data-sh]').forEach((b) => {
      b.onclick = () => { state.opts.shapeKind = b.dataset.sh; renderContextBar(); };
    });
    bar.querySelector('#sh-st').oninput = (e) => { state.opts.shapeStroke = e.target.value; };
    bar.querySelector('#sh-fl').oninput = (e) => { state.opts.shapeFill = e.target.value; renderContextBar(); };
    bar.querySelector('#sh-nofill').onclick = () => {
      state.opts.shapeFill = state.opts.shapeFill === 'transparent' ? '#d3e3fd' : 'transparent';
      renderContextBar();
    };
    bar.querySelector('#sh-w').oninput = (e) => { state.opts.shapeWidth = parseFloat(e.target.value); };
    bindPin();
  } else if (t === 'stamp') {
    bar.innerHTML = `
      <span class="ctx-label">Click to place</span>
      <input id="st-col" type="color" class="ctx-color" value="${state.opts.stampColor}">
      ${state.opts.stampKind === 'badge' ? `<input id="st-lbl" class="ctx-input" type="text" value="${state.opts.stampLabel}" placeholder="Stamp label" style="width:120px;">` : ''}
      <span style="font-size:12px;color:var(--text-muted);">${state.opts.stampKind.replace('_', ' ')}</span>
      <div class="tool-sep"></div>
      ${pinHtml}
    `;
    bar.querySelector('#st-col').oninput = (e) => { state.opts.stampColor = e.target.value; };
    const lbl = bar.querySelector('#st-lbl');
    if (lbl) lbl.oninput = (e) => { state.opts.stampLabel = e.target.value; };
    bindPin();
  } else if (t === 'link') {
    bar.innerHTML = `<span class="ctx-label">Add Link</span><span style="font-size:12.5px;color:var(--text-secondary);">Drag over text or an area to attach a clickable URL or email.</span>`;
  } else {
    bar.innerHTML = `
      <span class="ctx-label">Select</span>
      <span style="font-size:12px;color:var(--text-secondary);">Drag box to mass-select · <kbd style="background:#fff;border:1px solid var(--border);border-radius:4px;padding:0 4px;font-size:10.5px;">Shift</kbd>+Click multi · <kbd style="background:#fff;border:1px solid var(--border);border-radius:4px;padding:0 4px;font-size:10.5px;">Arrows</kbd> nudge · <kbd style="background:#fff;border:1px solid var(--border);border-radius:4px;padding:0 4px;font-size:10.5px;">Del</kbd> removes</span>
    `;
  }

  function bindPin() {
    const p = bar.querySelector('#ctx-pin-tool');
    if (p) {
      p.onclick = () => {
        state.keepToolActive = !state.keepToolActive;
        renderContextBar();
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Dropdown Popovers (Signatures, Shapes, Forms/Stamps)
// ---------------------------------------------------------------------------

function closePopovers() {
  const layer = document.getElementById('popover-layer');
  if (layer) layer.innerHTML = '';
}

function showPopover(anchorEl, buildContent) {
  const layer = document.getElementById('popover-layer');
  if (!layer) return;
  closePopovers();
  const rect = anchorEl.getBoundingClientRect();
  const pop = document.createElement('div');
  pop.className = 'popover';
  pop.style.top = `${rect.bottom + 6}px`;
  pop.style.left = `${Math.min(window.innerWidth - 230, Math.max(10, rect.left))}px`;
  buildContent(pop, closePopovers);
  layer.appendChild(pop);

  const onOutside = (e) => {
    if (!pop.contains(e.target) && !anchorEl.contains(e.target)) {
      closePopovers();
      document.removeEventListener('pointerdown', onOutside);
    }
  };
  setTimeout(() => document.addEventListener('pointerdown', onOutside), 0);
}

// ---------------------------------------------------------------------------
// Zoom & Status UI
// ---------------------------------------------------------------------------

function setZoom(val) {
  state.zoom = Math.max(0.35, Math.min(3.0, Math.round(val * 100) / 100));
  updateZoomUi();
  rescaleAllPages(renderPageOverlays);
}

function updateZoomUi() {
  const inp = document.getElementById('zoom-input');
  if (inp) inp.value = `${Math.round(state.zoom * 100)}%`;
}

function setStatusBusy(label) {
  const pill = document.getElementById('status-pill');
  if (!pill) return;
  pill.className = 'status-pill busy';
  pill.textContent = label;
}

function updateStatusUi() {
  const pill = document.getElementById('status-pill');
  if (pill) {
    if (state.dirty) {
      pill.className = 'status-pill dirty';
      pill.textContent = `${state.edits.length} edit${state.edits.length === 1 ? '' : 's'} · Unsaved`;
    } else {
      pill.className = 'status-pill';
      pill.textContent = 'Ready';
    }
  }
  const u = document.getElementById('btn-undo');
  const r = document.getElementById('btn-redo');
  if (u) u.disabled = state.undoStack.length === 0;
  if (r) r.disabled = state.redoStack.length === 0;
}

function normHex(c) {
  if (!c || c === 'transparent') return '#1f1f1f';
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  return '#1f1f1f';
}

// ---------------------------------------------------------------------------
// Recents & Shortcuts Modal
// ---------------------------------------------------------------------------

async function loadRecents() {
  try {
    const res = await api.recents();
    const recents = (res.recents || []).filter((r) => r.exists);
    const sec = document.getElementById('recents-section');
    const list = document.getElementById('recents-list');
    if (!recents.length) {
      sec.hidden = true;
      return;
    }
    sec.hidden = false;
    list.innerHTML = '';
    recents.slice(0, 6).forEach((r) => {
      const card = document.createElement('div');
      card.className = 'recent-item';
      card.innerHTML = `
        <svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
        <div class="recent-meta">
          <div class="recent-name">${r.filename}</div>
          <div class="recent-info">${r.pageCount} page${r.pageCount === 1 ? '' : 's'}</div>
        </div>
      `;
      card.onclick = async () => {
        try {
          const meta = await api.openPath(r.sourcePath);
          mountDocument(meta);
        } catch (err) { toast(err.message, 'error'); }
      };
      list.appendChild(card);
    });
  } catch (_) {}
}

function openShortcutsModal() {
  const modalRoot = document.getElementById('modal-root');
  modalRoot.hidden = false;
  const rows = [
    ['Edit existing text', 'E'],
    ['Add new text box', 'T'],
    ['Select / move items', 'V'],
    ['Sign document', 'S'],
    ['Whiteout / redact', 'W'],
    ['Highlight', 'H'],
    ['Freehand draw', 'D'],
    ['Find & Replace', 'Ctrl + F'],
    ['Open PDF', 'Ctrl + O'],
    ['Export PDF', 'Ctrl + S'],
    ['Undo', 'Ctrl + Z'],
    ['Redo', 'Ctrl + Y'],
    ['Zoom in / out', 'Ctrl + / -'],
    ['Fit width', 'Ctrl + 0'],
    ['Toggle sidebar', 'Ctrl + \\'],
    ['Delete selected', 'Delete'],
    ['Nudge item 1pt', 'Arrows'],
    ['Nudge item 10pt', 'Shift + Arrows'],
    ['Disable drag snap', 'Hold Alt'],
  ];
  modalRoot.innerHTML = `
    <div class="modal-card">
      <div class="modal-header">
        <div>
          <h2>Keyboard Shortcuts</h2>
          <div class="modal-subtitle">Move through any PDF at full speed</div>
        </div>
        <button class="icon-btn" id="sc-close"><svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
      </div>
      <div class="modal-body">
        <div class="shortcuts-grid">
          ${rows.map(([lbl, k]) => `<div class="shortcut-row"><span>${lbl}</span><kbd>${k}</kbd></div>`).join('')}
        </div>
      </div>
      <div class="modal-footer">
        <span style="font-size:12px;color:var(--text-muted);">Clearpage · 100% local & private</span>
        <button class="primary-btn sm" id="sc-done">Got it</button>
      </div>
    </div>
  `;
  const close = () => { modalRoot.hidden = true; modalRoot.innerHTML = ''; };
  modalRoot.querySelector('#sc-close').onclick = close;
  modalRoot.querySelector('#sc-done').onclick = close;
  modalRoot.onclick = (e) => { if (e.target === modalRoot) close(); };
}

// ---------------------------------------------------------------------------
// Wire Up Events & Launch
// ---------------------------------------------------------------------------

function init() {
  initFindReplace();
  loadRecents();

  subscribe((reason) => {
    updateStatusUi();
    if (reason === 'edits' || reason === 'history' || reason === 'history-edits' || reason === 'plan' || reason === 'edit-deleted') {
      renderEditsSidebar(handleEditRowClick);
      if (reason === 'history') {
        rebuildWorkspace();
      } else if (reason === 'history-edits' || reason === 'edit-deleted') {
        document.querySelectorAll('.page-sheet').forEach((sheet) => {
          const spec = getPageSpec(sheet.dataset.planId);
          if (spec) populateTextHitboxes(sheet, spec);
        });
        refreshAllOverlays();
        renderContextBar();
      } else if (reason === 'edits' && (state.tool === 'draw' || state.tool === 'highlight')) {
        renderContextBar(); // Keep Undo / Clear enabled immediately after drawing a stroke!
      }
    }
    if (reason === 'selection' || reason === 'tool') {
      renderContextBar();
    }
  });

  // Topbar actions
  const filePdf = document.getElementById('file-input-pdf');
  const fileMerge = document.getElementById('file-input-merge');
  const fileAppend = document.getElementById('file-input-append');
  const fileImage = document.getElementById('file-input-image');

  document.getElementById('btn-open').onclick = () => filePdf.click();
  document.getElementById('btn-welcome-open').onclick = (e) => { e.stopPropagation(); filePdf.click(); };
  document.getElementById('btn-welcome-merge').onclick = (e) => { e.stopPropagation(); fileMerge.click(); };
  document.getElementById('btn-welcome-blank').onclick = async (e) => {
    e.stopPropagation();
    const meta = await api.createBlank({ filename: 'Untitled.pdf', pages: 1, preset: 'letter' });
    mountDocument(meta);
    setTool('add_text');
  };
  document.getElementById('btn-home').onclick = goHome;
  document.getElementById('btn-export').onclick = exportCurrentPdf;
  document.getElementById('btn-find').onclick = () => openFindBar(false);
  document.getElementById('btn-print').onclick = () => window.print();
  document.getElementById('btn-shortcuts').onclick = openShortcutsModal;

  document.getElementById('doc-filename').onchange = (e) => {
    state.filename = e.target.value.trim() || 'document.pdf';
    document.title = `${state.filename} — Clearpage`;
  };

  document.getElementById('btn-undo').onclick = () => { if (undo()) toast('Undone', 'info', 1000); };
  document.getElementById('btn-redo').onclick = () => { if (redo()) toast('Redone', 'info', 1000); };

  document.getElementById('btn-zoom-out').onclick = () => setZoom(state.zoom - 0.15);
  document.getElementById('btn-zoom-in').onclick = () => setZoom(state.zoom + 0.15);
  document.getElementById('btn-zoom-fit').onclick = () => setZoom(computeFitWidthZoom());
  document.getElementById('zoom-input').onchange = (e) => {
    const n = parseFloat(e.target.value.replace(/[^0-9.]/g, ''));
    if (n >= 25 && n <= 400) setZoom(n / 100);
    else updateZoomUi();
  };

  document.getElementById('page-jump-input').onchange = (e) => {
    const n = parseInt(e.target.value, 10);
    if (n >= 1 && n <= state.pagePlan.length) scrollToPage(n - 1);
  };

  // Sidebar toggle & tabs
  document.getElementById('btn-sidebar-toggle').onclick = () => {
    state.sidebarOpen = !state.sidebarOpen;
    if (state.docId) document.getElementById('sidebar').hidden = !state.sidebarOpen;
  };
  document.querySelectorAll('.sidebar-tab').forEach((tab) => {
    tab.onclick = () => {
      document.querySelectorAll('.sidebar-tab').forEach((t) => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.sidebar-pane').forEach((p) => p.classList.toggle('active', p.id === `sidebar-${tab.dataset.tab}`));
    };
  });
  document.getElementById('btn-add-blank-page').onclick = () => addBlankPage(state.pagePlan.length - 1, rebuildWorkspace);
  document.getElementById('btn-append-pdf').onclick = () => fileAppend.click();

  // File inputs
  filePdf.onchange = () => { openPdfFile(filePdf.files[0]); filePdf.value = ''; };
  fileMerge.onchange = () => { openMergeFiles(fileMerge.files); fileMerge.value = ''; };
  fileAppend.onchange = () => { appendPdfFile(fileAppend.files[0]); fileAppend.value = ''; };
  fileImage.onchange = () => {
    const f = fileImage.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      const im = new Image();
      im.onload = () => placeImageOnCurrentPage(reader.result, im.width, im.height, 'image');
      im.src = reader.result;
    };
    reader.readAsDataURL(f);
    fileImage.value = '';
  };

  // Dropzone & global drag-drop
  const dz = document.getElementById('dropzone');
  dz.onclick = () => filePdf.click();
  ['dragenter', 'dragover'].forEach((evt) => {
    dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.add('drag-active'); });
    window.addEventListener(evt, (e) => { e.preventDefault(); });
  });
  ['dragleave', 'drop'].forEach((evt) => {
    dz.addEventListener(evt, () => dz.classList.remove('drag-active'));
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf'));
    if (files.length === 1) openPdfFile(files[0]);
    else if (files.length > 1) openMergeFiles(files);
  });

  // Main Tool Dock
  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    const t = btn.dataset.tool;
    if (t === 'sign' || t === 'shape' || t === 'stamp') return;
    btn.onclick = () => { closePopovers(); setTool(t); };
  });

  document.getElementById('btn-image').onclick = () => { closePopovers(); fileImage.click(); };
  document.getElementById('btn-pages-modal').onclick = () => { closePopovers(); openPageManagerModal(rebuildWorkspace); };

  // Sign popover (opens INSTANTLY from cached signatures, refreshes silently in background)
  document.getElementById('btn-sign-menu').onclick = (e) => {
    const anchor = e.currentTarget;
    showPopover(anchor, (pop, close) => {
      const populate = () => {
        pop.innerHTML = '';
        if (state.signatures.length) {
          state.signatures.slice(0, 4).forEach((sig) => {
            const row = document.createElement('button');
            row.className = 'popover-sig-preview';
            row.innerHTML = `<img src="${sig.dataUrl}" alt="${sig.label}"><span style="font-size:11px;color:var(--blue);font-weight:700;">Place</span>`;
            row.onclick = () => {
              placeImageOnCurrentPage(sig.dataUrl, sig.width || 280, sig.height || 90, 'signature');
              close();
            };
            pop.appendChild(row);
          });
          const div = document.createElement('div');
          div.className = 'popover-divider';
          pop.appendChild(div);
        }
        const createBtn = document.createElement('button');
        createBtn.className = 'popover-item';
        createBtn.innerHTML = `<svg viewBox="0 0 24 24"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/></svg><span>New signature…</span>`;
        createBtn.onclick = () => { close(); openSignatureModal(); };
        pop.appendChild(createBtn);
      };
      populate();
      refreshSignatures().then(() => {
        if (pop.isConnected) populate();
      });
    });
  };

  // Shapes popover
  document.getElementById('btn-shapes-menu').onclick = (e) => {
    showPopover(e.currentTarget, (pop, close) => {
      const items = [
        ['rect', 'Rectangle'],
        ['ellipse', 'Circle / Ellipse'],
        ['line', 'Line'],
        ['arrow', 'Arrow'],
      ];
      items.forEach(([k, lbl]) => {
        const b = document.createElement('button');
        b.className = 'popover-item';
        b.textContent = lbl;
        b.onclick = () => { state.opts.shapeKind = k; setTool('shape'); close(); };
        pop.appendChild(b);
      });
    });
  };

  // Forms / Stamps popover
  document.getElementById('btn-stamps-menu').onclick = (e) => {
    showPopover(e.currentTarget, (pop, close) => {
      const items = [
        ['check', '✓  Checkmark', '#137333'],
        ['cross', '✕  Cross / X mark', '#b3261e'],
        ['checkbox_box', '☑  Filled Checkbox', '#1a73e8'],
        ['dot', '●  Radio Dot', '#1f1f1f'],
        ['badge', 'APPROVED Stamp', '#137333'],
      ];
      items.forEach(([k, lbl, col]) => {
        const b = document.createElement('button');
        b.className = 'popover-item';
        b.textContent = lbl;
        b.onclick = () => {
          state.opts.stampKind = k;
          state.opts.stampColor = col;
          setTool('stamp');
          close();
        };
        pop.appendChild(b);
      });
      const div = document.createElement('div');
      div.className = 'popover-divider';
      pop.appendChild(div);
      const dateBtn = document.createElement('button');
      dateBtn.className = 'popover-item';
      const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
      dateBtn.textContent = `📅  Insert date (${today})`;
      dateBtn.onclick = () => {
        const spec = state.pagePlan[state.currentPage] || state.pagePlan[0];
        if (spec) {
          const item = addEdit({
            type: 'text_add',
            planId: spec.planId,
            pageIndex: spec.sourceIndex,
            text: today,
            x: 80, y: 80, w: 150, h: 24,
            fontId: 'sans', fontSize: 12, color: '#1f1f1f', bgColor: 'transparent',
            bold: false, italic: false, underline: false, strikethrough: false,
            align: 'left', lineHeight: 1.25, opacity: 1,
          });
          setTool('select');
          refreshAllOverlays();
          selectItem(item.id);
          toast('Date inserted — drag anywhere', 'success');
        }
        close();
      };
      pop.appendChild(dateBtn);
    });
  };

  // Global keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    const mod = e.ctrlKey || e.metaKey;

    if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); filePdf.click(); return; }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); exportCurrentPdf(); return; }
    if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); openFindBar(false); return; }
    if (mod && e.key.toLowerCase() === 'h' && state.docId) { e.preventDefault(); openFindBar(true); return; }
    if (mod && (e.key === '\\' || e.key === '|')) { e.preventDefault(); document.getElementById('btn-sidebar-toggle').click(); return; }
    if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); setZoom(state.zoom + 0.15); return; }
    if (mod && e.key === '-') { e.preventDefault(); setZoom(state.zoom - 0.15); return; }
    if (mod && e.key === '0') { e.preventDefault(); setZoom(computeFitWidthZoom()); return; }

    if (inInput) return;

    if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === 'a' && state.docId) {
      const count = selectAllOnCurrentPage();
      if (count > 0) {
        e.preventDefault();
        toast(`Selected ${count} item${count === 1 ? '' : 's'} on page`, 'info', 1200);
      }
      return;
    }

    if (e.key === 'Escape') {
      closePopovers();
      if (state.search.open) closeFindBar();
      const mr = document.getElementById('modal-root');
      if (!mr.hidden) { mr.hidden = true; mr.innerHTML = ''; }
      return;
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && (state.selectedIds.size > 0 || state.selectedId) && !state.editingId) {
      e.preventDefault();
      if (state.selectedIds.size > 1) {
        const removed = removeManyEdits(state.selectedIds);
        document.querySelectorAll('.page-sheet').forEach((sheet) => {
          const sp = getPageSpec(sheet.dataset.planId);
          if (sp) populateTextHitboxes(sheet, sp);
        });
        refreshAllOverlays();
        renderContextBar();
        toast(`Deleted ${removed} items`, 'info', 1300);
      } else {
        const sel = getSelected();
        if (sel) {
          removeEdit(sel.id);
          const sh = getPageElement(sel.planId);
          const sp = getPageSpec(sel.planId);
          if (sh && sp) { populateTextHitboxes(sh, sp); renderPageOverlays(sh, sp); }
          toast(sel.type === 'text_edit' ? 'Reverted to original text' : 'Deleted', 'info', 1200);
        }
      }
      return;
    }

    // Arrow key nudging (1 pt, or 10 pt with Shift — works for single OR mass selection!)
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key) && (state.selectedIds.size > 0 || state.selectedId) && !state.editingId) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : (e.key === 'ArrowRight' ? step : 0);
      const dy = e.key === 'ArrowUp' ? -step : (e.key === 'ArrowDown' ? step : 0);
      nudgeSelected(dx, dy);
      return;
    }

    if (!state.docId) return;
    const k = e.key.toLowerCase();
    if (k === 'e') setTool('edit');
    else if (k === 't') setTool('add_text');
    else if (k === 'v') setTool('select');
    else if (k === 's') openSignatureModal();
    else if (k === 'w') setTool('whiteout');
    else if (k === 'h') setTool('highlight');
    else if (k === 'd') setTool('draw');
    else if (e.key === '?') openShortcutsModal();
  });

  // Check if launched with a file path query param (?file=/path/to/doc.pdf)
  const params = new URLSearchParams(window.location.search);
  const startFile = params.get('file');
  if (startFile) {
    api.openPath(startFile).then(mountDocument).catch((err) => toast(err.message, 'error'));
  }

  // Warn before closing tab with unsaved edits
  window.addEventListener('beforeunload', (e) => {
    if (state.dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

init();
