// Real PDF Find & Replace All — converts matches into undoable native text_edit items

import { api } from './api.js';
import { state, addEdit, pushHistory, emit, toast } from './state.js';
import { getPageElement, populateTextHitboxes, refreshAllSearchHighlights, scrollToPage } from './renderer.js';
import { renderPageOverlays } from './editor.js';

let searchTimer = null;

export function initFindReplace() {
  const bar = document.getElementById('find-bar');
  const input = document.getElementById('find-input');
  const count = document.getElementById('find-count');
  const replaceRow = document.getElementById('replace-row');
  const replaceInput = document.getElementById('replace-input');

  const updateCount = () => {
    const n = state.search.hits.length;
    count.textContent = n ? `${state.search.current + 1} / ${n}` : '0 / 0';
  };

  const runSearch = async () => {
    if (!state.docId) return;
    const q = input.value.trim();
    state.search.query = q;
    if (!q) {
      state.search.hits = [];
      state.search.current = -1;
      updateCount();
      refreshAllSearchHighlights();
      return;
    }
    try {
      const res = await api.search(state.docId, q, false);
      state.search.hits = res.hits || [];
      state.search.current = state.search.hits.length ? 0 : -1;
      updateCount();
      refreshAllSearchHighlights();
      if (state.search.hits.length) {
        jumpToHit(0);
      }
    } catch (err) {
      console.warn(err);
    }
  };

  const jumpToHit = (idx) => {
    if (!state.search.hits.length) return;
    const total = state.search.hits.length;
    state.search.current = ((idx % total) + total) % total;
    const hit = state.search.hits[state.search.current];
    updateCount();
    refreshAllSearchHighlights();
    const pIdx = state.pagePlan.findIndex((p) => p.sourceIndex === hit.pageIndex);
    if (pIdx >= 0) scrollToPage(pIdx);
  };

  const replaceInLines = async (onlyCurrent = false) => {
    const q = input.value;
    const rep = replaceInput.value;
    if (!q || !state.docId) return;

    const targetPages = new Set(
      onlyCurrent && state.search.hits[state.search.current]
        ? [state.search.hits[state.search.current].pageIndex]
        : state.pagePlan.filter((p) => !p.isBlank).map((p) => p.sourceIndex)
    );

    const regex = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    let replacedCount = 0;
    pushHistory();

    for (const srcIdx of targetPages) {
      if (!state.pageContentCache[srcIdx]) {
        try {
          state.pageContentCache[srcIdx] = await api.pageContent(state.docId, srcIdx);
        } catch (_) { continue; }
      }
      const content = state.pageContentCache[srcIdx];
      const spec = state.pagePlan.find((p) => p.sourceIndex === srcIdx);
      if (!content || !spec) continue;

      let touched = false;
      for (const ln of content.lines || []) {
        // Check if already edited
        const existing = state.edits.find((e) => e.planId === spec.planId && e.type === 'text_edit' && e.sourceId === ln.id);
        const currentText = existing ? existing.text : ln.text;
        if (!regex.test(currentText)) continue;
        regex.lastIndex = 0;

        if (existing) {
          existing.text = onlyCurrent ? currentText.replace(regex, (m) => m) : currentText.replace(regex, rep);
          if (onlyCurrent) existing.text = currentText.replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), rep);
          replacedCount++;
          touched = true;
          if (onlyCurrent) break;
        } else {
          const updated = onlyCurrent
            ? currentText.replace(new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), rep)
            : currentText.replace(regex, rep);
          const [x0, y0, x1, y1] = ln.bbox;
          addEdit({
            type: 'text_edit',
            planId: spec.planId,
            pageIndex: spec.sourceIndex,
            sourceId: ln.id,
            granularity: 'line',
            origText: ln.text,
            text: updated,
            origBbox: [...ln.bbox],
            origin: ln.origin ? [...ln.origin] : [x0, y1 - 1],
            x: x0, y: y0,
            w: Math.max(24, x1 - x0 + 18),
            h: Math.max(12, y1 - y0 + 2),
            fontId: ln.fontId || 'sans',
            fontSize: ln.fontSize || 12,
            color: ln.color || '#1f1f1f',
            bgColor: ln.bgColor || '#ffffff',
            bgMode: 'auto',
            bold: !!ln.bold,
            italic: !!ln.italic,
            underline: false,
            strikethrough: false,
            align: 'left',
            lineHeight: 1.22,
            opacity: 1,
            angle: ln.angle || 0,
          }, true);
          replacedCount++;
          touched = true;
          if (onlyCurrent) break;
        }
      }
      if (touched) {
        const sheet = getPageElement(spec.planId);
        if (sheet) {
          populateTextHitboxes(sheet, spec);
          renderPageOverlays(sheet, spec);
        }
      }
      if (onlyCurrent && replacedCount > 0) break;
    }

    if (replacedCount > 0) {
      state.dirty = true;
      emit('edits');
      toast(`Replaced in ${replacedCount} line(s) — press Export PDF to save`, 'success');
    } else {
      toast('No editable line matches found', 'info');
    }
  };

  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 180);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      jumpToHit(state.search.current + (e.shiftKey ? -1 : 1));
    } else if (e.key === 'Escape') {
      closeFindBar();
    }
  });

  document.getElementById('find-prev').onclick = () => jumpToHit(state.search.current - 1);
  document.getElementById('find-next').onclick = () => jumpToHit(state.search.current + 1);
  document.getElementById('find-toggle-replace').onclick = () => {
    replaceRow.hidden = !replaceRow.hidden;
    if (!replaceRow.hidden) replaceInput.focus();
  };
  document.getElementById('find-close').onclick = closeFindBar;
  document.getElementById('btn-replace-one').onclick = () => replaceInLines(true);
  document.getElementById('btn-replace-all').onclick = () => replaceInLines(false);
}

export function openFindBar(showReplace = false) {
  if (!state.docId) return;
  const bar = document.getElementById('find-bar');
  const input = document.getElementById('find-input');
  const replaceRow = document.getElementById('replace-row');
  bar.hidden = false;
  state.search.open = true;
  if (showReplace) replaceRow.hidden = false;
  input.focus();
  input.select();
}

export function closeFindBar() {
  const bar = document.getElementById('find-bar');
  bar.hidden = true;
  state.search.open = false;
  state.search.hits = [];
  state.search.current = -1;
  refreshAllSearchHighlights();
}
