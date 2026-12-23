// Sidebar thumbnails (drag-reorder, rotate, duplicate, delete) + Page Manager modal

import { api } from './api.js';
import { state, pushHistory, emit, toast, uid } from './state.js';
import { scrollToPage } from './renderer.js';

const ICON_ROT = `<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`;
const ICON_DUP = `<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
const ICON_DEL = `<svg viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`;

let dragIdx = null;

export function renderSidebarThumbnails(onPlanChange) {
  const list = document.getElementById('thumb-list');
  if (!list) return;
  list.innerHTML = '';

  state.pagePlan.forEach((spec, idx) => {
    const item = document.createElement('div');
    item.className = 'thumb-item' + (idx === state.currentPage ? ' active' : '');
    item.dataset.idx = String(idx);
    item.draggable = true;

    const frame = document.createElement('div');
    frame.className = 'thumb-frame';
    if (!spec.isBlank && state.docId) {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.src = api.pageRenderUrl(state.docId, spec.sourceIndex, 0.35, spec.rotationDelta || 0);
      img.alt = `Page ${idx + 1}`;
      img.draggable = false;
      frame.appendChild(img);
    } else {
      frame.innerHTML = `<span style="font-size:11px;color:#94a3b8;padding:24px 0;">Blank</span>`;
    }

    const actions = document.createElement('div');
    actions.className = 'thumb-actions';
    actions.innerHTML = `
      <button type="button" data-act="rot" title="Rotate 90°">${ICON_ROT}</button>
      <button type="button" data-act="dup" title="Duplicate">${ICON_DUP}</button>
      <button type="button" data-act="del" class="del" title="Delete page">${ICON_DEL}</button>
    `;
    actions.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      e.stopPropagation();
      const act = btn.dataset.act;
      if (act === 'rot') rotatePage(idx, 90, onPlanChange);
      if (act === 'dup') duplicatePage(idx, onPlanChange);
      if (act === 'del') deletePage(idx, onPlanChange);
    });
    frame.appendChild(actions);

    const num = document.createElement('div');
    num.className = 'thumb-num';
    num.textContent = String(idx + 1);

    item.append(frame, num);
    item.addEventListener('click', () => scrollToPage(idx));

    // Drag & drop reorder
    item.addEventListener('dragstart', () => { dragIdx = idx; item.style.opacity = '0.5'; });
    item.addEventListener('dragend', () => {
      dragIdx = null;
      item.style.opacity = '';
      list.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
    });
    item.addEventListener('dragover', (e) => {
      e.preventDefault();
      item.classList.add('drag-over');
    });
    item.addEventListener('dragleave', () => item.classList.remove('drag-over'));
    item.addEventListener('drop', (e) => {
      e.preventDefault();
      item.classList.remove('drag-over');
      if (dragIdx === null || dragIdx === idx) return;
      movePage(dragIdx, idx, onPlanChange);
    });

    list.appendChild(item);
  });

  const countLabel = document.getElementById('page-count-label');
  if (countLabel) countLabel.textContent = String(state.pagePlan.length);
}

export function renderEditsSidebar(onSelectEdit) {
  const list = document.getElementById('edits-list');
  const badge = document.getElementById('edits-badge');
  if (!list) return;

  if (badge) {
    badge.textContent = String(state.edits.length);
    badge.hidden = state.edits.length === 0;
  }

  if (!state.edits.length) {
    list.innerHTML = `<div class="empty-side">No edits yet.<br>Click any line or word in the PDF to edit it directly.</div>`;
    return;
  }

  list.innerHTML = '';
  const typeNames = {
    text_edit: 'Text Edit',
    text_add: 'Added Text',
    signature: 'Signature',
    image: 'Image',
    whiteout: 'Whiteout',
    highlight: 'Highlight',
    draw: 'Ink Drawing',
    shape: 'Shape',
    stamp: 'Form / Stamp',
    link: 'Link',
  };

  state.edits.forEach((ed) => {
    const pIdx = state.pagePlan.findIndex((p) => p.planId === ed.planId);
    const desc = ed.type === 'text_edit'
      ? (ed.text || '(removed text)')
      : ed.type === 'text_add'
        ? (ed.text || '(empty text)')
        : ed.type === 'link'
          ? ed.uri
          : ed.type === 'whiteout' && ed.mode === 'redact'
            ? 'Permanent redaction'
            : (typeNames[ed.type] || ed.type);

    const row = document.createElement('div');
    row.className = 'edit-row';
    row.innerHTML = `
      <div class="edit-row-main">
        <div class="edit-row-type">${typeNames[ed.type] || ed.type} · p.${pIdx + 1}</div>
        <div class="edit-row-desc">${escapeHtml(String(desc).slice(0, 60))}</div>
      </div>
      <button type="button" class="icon-btn sm" title="${ed.type === 'text_edit' ? 'Revert' : 'Delete'}">${ICON_DEL}</button>
    `;
    row.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      if (pIdx >= 0) scrollToPage(pIdx);
      if (onSelectEdit) onSelectEdit(ed);
    });
    row.querySelector('button').addEventListener('click', (e) => {
      e.stopPropagation();
      pushHistory();
      state.edits = state.edits.filter((x) => x.id !== ed.id);
      if (state.selectedId === ed.id) state.selectedId = null;
      if (state.editingId === ed.id) state.editingId = null;
      emit('edit-deleted');
    });
    list.appendChild(row);
  });
}

export function renderOutlineSidebar() {
  const list = document.getElementById('outline-list');
  if (!list) return;
  if (!state.toc || !state.toc.length) {
    list.innerHTML = `<div class="empty-side">This PDF has no bookmarks or outline.</div>`;
    return;
  }
  list.innerHTML = '';
  state.toc.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'edit-row';
    row.style.paddingLeft = `${10 + Math.max(0, (item.level - 1) * 12)}px`;
    row.innerHTML = `
      <div class="edit-row-main">
        <div class="edit-row-desc">${escapeHtml(item.title)}</div>
      </div>
      <span class="edit-row-page">p.${item.page + 1}</span>
    `;
    row.onclick = () => scrollToPage(Math.min(state.pagePlan.length - 1, item.page));
    list.appendChild(row);
  });
}

export function movePage(fromIdx, toIdx, onPlanChange) {
  pushHistory();
  const [moved] = state.pagePlan.splice(fromIdx, 1);
  state.pagePlan.splice(toIdx, 0, moved);
  state.currentPage = toIdx;
  if (onPlanChange) onPlanChange();
  emit('plan');
}

export function rotatePage(idx, delta, onPlanChange) {
  const spec = state.pagePlan[idx];
  if (!spec) return;
  pushHistory();
  spec.rotationDelta = ((spec.rotationDelta || 0) + delta + 360) % 360;
  if (onPlanChange) onPlanChange();
  emit('plan');
}

export function duplicatePage(idx, onPlanChange) {
  const spec = state.pagePlan[idx];
  if (!spec) return;
  pushHistory();
  const copy = { ...spec, planId: uid('pg') };
  state.pagePlan.splice(idx + 1, 0, copy);
  toast('Page duplicated', 'success');
  if (onPlanChange) onPlanChange();
  emit('plan');
}

export function addBlankPage(afterIdx = state.pagePlan.length - 1, onPlanChange) {
  pushHistory();
  const ref = state.pagePlan[afterIdx] || state.pagePlan[0] || { width: 612, height: 792 };
  state.pagePlan.splice(afterIdx + 1, 0, {
    planId: uid('blank'),
    sourceIndex: -1,
    sourceUid: null,
    width: ref.width,
    height: ref.height,
    baseRotation: 0,
    rotationDelta: 0,
    isBlank: true,
  });
  toast('Blank page inserted', 'success');
  if (onPlanChange) onPlanChange();
  emit('plan');
}

export function deletePage(idx, onPlanChange) {
  if (state.pagePlan.length <= 1) {
    toast('A PDF must keep at least one page', 'error');
    return;
  }
  pushHistory();
  const [removed] = state.pagePlan.splice(idx, 1);
  state.edits = state.edits.filter((e) => e.planId !== removed.planId);
  if (state.currentPage >= state.pagePlan.length) state.currentPage = state.pagePlan.length - 1;
  toast('Page removed', 'info');
  if (onPlanChange) onPlanChange();
  emit('plan');
}

export function openPageManagerModal(onPlanChange) {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot || !state.docId) return;
  const selected = new Set();
  let pmDrag = null;

  modalRoot.hidden = false;

  const render = () => {
    modalRoot.innerHTML = `
      <div class="modal-card wide">
        <div class="modal-header">
          <div>
            <h2>Organize Pages</h2>
            <div class="modal-subtitle">Drag pages to reorder, rotate, duplicate, merge another PDF, or extract selected pages.</div>
          </div>
          <button class="icon-btn" id="pm-close"><svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>
        </div>
        <div class="modal-body">
          <div class="pm-toolbar">
            <button class="tonal-btn sm" id="pm-add-blank">+ Blank page</button>
            <button class="tonal-btn sm" id="pm-merge-in">Merge another PDF</button>
            <button class="text-btn sm" id="pm-sel-all">${selected.size === state.pagePlan.length ? 'Clear selection' : 'Select all'}</button>
            <div style="flex:1;"></div>
            <button class="tonal-btn sm" id="pm-rot-sel" ${selected.size ? '' : 'disabled'}>Rotate selected</button>
            <button class="tonal-btn sm" id="pm-extract" ${selected.size ? '' : 'disabled'}>Extract (${selected.size})</button>
            <button class="text-btn sm" id="pm-del-sel" style="color:var(--red);" ${selected.size ? '' : 'disabled'}>Delete selected</button>
          </div>
          <div class="pm-grid" id="pm-grid"></div>
        </div>
        <div class="modal-footer">
          <span style="font-size:12.5px;color:var(--text-muted);">${state.pagePlan.length} page${state.pagePlan.length === 1 ? '' : 's'} total</span>
          <button class="primary-btn" id="pm-done">Done</button>
        </div>
      </div>
    `;

    const close = () => { modalRoot.hidden = true; modalRoot.innerHTML = ''; };
    modalRoot.querySelector('#pm-close').onclick = close;
    modalRoot.querySelector('#pm-done').onclick = close;
    modalRoot.onclick = (e) => { if (e.target === modalRoot) close(); };

    modalRoot.querySelector('#pm-add-blank').onclick = () => { addBlankPage(state.pagePlan.length - 1, onPlanChange); render(); };
    modalRoot.querySelector('#pm-merge-in').onclick = () => {
      document.getElementById('file-input-append')?.click();
      close();
    };
    modalRoot.querySelector('#pm-sel-all').onclick = () => {
      if (selected.size === state.pagePlan.length) selected.clear();
      else state.pagePlan.forEach((p) => selected.add(p.planId));
      render();
    };
    modalRoot.querySelector('#pm-rot-sel').onclick = () => {
      pushHistory();
      state.pagePlan.forEach((p) => { if (selected.has(p.planId)) p.rotationDelta = ((p.rotationDelta || 0) + 90) % 360; });
      if (onPlanChange) onPlanChange();
      render();
    };
    modalRoot.querySelector('#pm-del-sel').onclick = () => {
      if (state.pagePlan.length - selected.size < 1) {
        toast('Must keep at least one page', 'error');
        return;
      }
      pushHistory();
      state.pagePlan = state.pagePlan.filter((p) => !selected.has(p.planId));
      state.edits = state.edits.filter((e) => !selected.has(e.planId));
      selected.clear();
      if (onPlanChange) onPlanChange();
      render();
    };
    modalRoot.querySelector('#pm-extract').onclick = async () => {
      const indices = state.pagePlan
        .filter((p) => selected.has(p.planId) && !p.isBlank)
        .map((p) => p.sourceIndex);
      if (!indices.length) return;
      try {
        const base = state.filename.replace(/\.pdf$/i, '');
        const fname = `${base}-extracted.pdf`;
        const blob = await api.extractPages(state.docId, indices, fname);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = fname;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        toast(`Extracted ${indices.length} page(s)`, 'success');
      } catch (err) {
        toast(err.message, 'error');
      }
    };

    const grid = modalRoot.querySelector('#pm-grid');
    state.pagePlan.forEach((spec, idx) => {
      const card = document.createElement('div');
      card.className = 'pm-card' + (selected.has(spec.planId) ? ' selected' : '');
      card.draggable = true;
      card.innerHTML = `
        <input type="checkbox" class="pm-check" ${selected.has(spec.planId) ? 'checked' : ''}>
        <div class="pm-thumb">
          ${spec.isBlank ? '<span style="color:#94a3b8;font-size:12px;">Blank Page</span>' : `<img src="${api.pageRenderUrl(state.docId, spec.sourceIndex, 0.35, spec.rotationDelta || 0)}" draggable="false">`}
        </div>
        <div class="pm-meta">
          <span>Page ${idx + 1}</span>
          <div class="pm-card-btns">
            <button data-act="rot" title="Rotate">${ICON_ROT}</button>
            <button data-act="dup" title="Duplicate">${ICON_DUP}</button>
            <button data-act="del" class="del" title="Delete">${ICON_DEL}</button>
          </div>
        </div>
      `;
      card.querySelector('.pm-check').onchange = (e) => {
        if (e.target.checked) selected.add(spec.planId);
        else selected.delete(spec.planId);
        render();
      };
      card.querySelectorAll('.pm-card-btns button').forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          if (btn.dataset.act === 'rot') rotatePage(idx, 90, onPlanChange);
          if (btn.dataset.act === 'dup') duplicatePage(idx, onPlanChange);
          if (btn.dataset.act === 'del') deletePage(idx, onPlanChange);
          render();
        };
      });
      card.addEventListener('dragstart', () => { pmDrag = idx; });
      card.addEventListener('dragover', (e) => { e.preventDefault(); card.classList.add('drag-over'); });
      card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        if (pmDrag === null || pmDrag === idx) return;
        movePage(pmDrag, idx, onPlanChange);
        render();
      });
      grid.appendChild(card);
    });
  };

  render();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
