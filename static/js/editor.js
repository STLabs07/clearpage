// Overlay item rendering, Sejda-style click-to-edit existing PDF text,
// drag/resize/rotate interactions, and drawing/placing handlers.

import { state, addEdit, updateEdit, removeEdit, getSelectedItems, syncSelectedId, pushHistory, emit, toast, uid } from './state.js';
import { fontCss } from './fonts.js';
import { getPageElement, getPageSpec, populateTextHitboxes, updateContainerModeClass } from './renderer.js';
import { getItemBounds, collectSnapTargets, computeSnap, renderGuides, clearGuides } from './guides.js';

let nudgeTimer = null;
let nudgeHistoryArmed = false;
let nudgePillEl = null;
let nudgePillTimer = null;

function showNudgeCoords(x, y, snapLabel = '') {
  if (!nudgePillEl) {
    nudgePillEl = document.createElement('div');
    nudgePillEl.className = 'nudge-pill';
    document.body.appendChild(nudgePillEl);
  }
  const extra = snapLabel ? ` · ${snapLabel}` : '';
  nudgePillEl.textContent = `X ${Math.round(x)}  Y ${Math.round(y)}${extra}`;
  nudgePillEl.hidden = false;
  if (nudgePillTimer) clearTimeout(nudgePillTimer);
  nudgePillTimer = setTimeout(() => {
    if (nudgePillEl) nudgePillEl.hidden = true;
  }, 1100);
}

/**
 * Nudge the currently selected item by (dx, dy) PDF points via arrow keys.
 * Batches rapid consecutive nudges into a single Undo entry (just like Figma/Photoshop),
 * moves covers/points/endpoints consistently, and flashes smart alignment guides.
 */
export function nudgeSelected(dx, dy) {
  if (state.editingId) return false;
  const items = getSelectedItems();
  if (!items.length) return false;
  const first = items[0];
  const spec = getPageSpec(first.planId);
  const sheet = getPageElement(first.planId);
  if (!spec || !sheet) return false;

  if (!nudgeHistoryArmed) {
    pushHistory();
    nudgeHistoryArmed = true;
  }
  if (nudgeTimer) clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(() => {
    nudgeHistoryArmed = false;
    emit('edits');
  }, 550);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const movingIds = new Set(items.map((it) => it.id));
  for (const item of items) {
    item.x = Number((item.x + dx).toFixed(2));
    item.y = Number((item.y + dy).toFixed(2));
    if (item.points) {
      item.points = item.points.map((p) => [p[0] + dx, p[1] + dy]);
    }
    if (item.type === 'shape' && (item.shape === 'line' || item.shape === 'arrow')) {
      item.x1 += dx; item.y1 += dy; item.x2 += dx; item.y2 += dy;
    }
    const el = sheet.querySelector(`.overlay-item[data-id="${item.id}"]`);
    if (el) {
      el.style.left = `${item.x * state.zoom}px`;
      el.style.top = `${item.y * state.zoom}px`;
      if (item.type === 'text_edit' && item.origBbox) {
        const cov = el.querySelector('.overlay-text-cover');
        if (cov) {
          cov.style.left = `${(item.origBbox[0] - item.x) * state.zoom - 1.5}px`;
          cov.style.top = `${(item.origBbox[1] - item.y) * state.zoom - 1}px`;
        }
      }
      const qb = el.querySelector('.item-quickbar');
      if (qb) qb.classList.toggle('flip-below', item.y * state.zoom < 44);
    }
    const b = getItemBounds(item, el);
    minX = Math.min(minX, b.left);
    minY = Math.min(minY, b.top);
    maxX = Math.max(maxX, b.right);
    maxY = Math.max(maxY, b.bottom);
  }
  updateGroupSelectionBox(sheet);

  // Evaluate exact alignment guides against everything NOT in the moving group
  const snapCtx = collectSnapTargets(spec, sheet, items.length === 1 ? first.id : null);
  snapCtx.targets = snapCtx.targets.filter((t) => !t.id || !movingIds.has(t.id));
  const res = computeSnap({ x: minX, y: minY, w: maxX - minX, h: maxY - minY }, snapCtx, { doSnap: false, exactTolerance: 1.0 });
  renderGuides(sheet, res.guides, res.gaps, 950);

  const label = res.guides.map((g) => g.label).filter(Boolean).join(' + ');
  showNudgeCoords(minX, minY, items.length > 1 ? `${items.length} items${label ? ' · ' + label : ''}` : label);
  state.dirty = true;
  return true;
}

/** Figma-style mass align for multi-selected items! */
export function alignSelectedItems(mode) {
  const items = getSelectedItems();
  if (items.length < 2) return;
  const sheet = getPageElement(items[0].planId);
  if (!sheet) return;
  pushHistory();

  const boundsList = items.map((it) => ({
    item: it,
    b: getItemBounds(it, sheet.querySelector(`.overlay-item[data-id="${it.id}"]`)),
  }));
  const minL = Math.min(...boundsList.map((x) => x.b.left));
  const maxR = Math.max(...boundsList.map((x) => x.b.right));
  const minT = Math.min(...boundsList.map((x) => x.b.top));
  const maxB = Math.max(...boundsList.map((x) => x.b.bottom));
  const midX = (minL + maxR) / 2;
  const midY = (minT + maxB) / 2;

  for (const { item, b } of boundsList) {
    let dx = 0, dy = 0;
    if (mode === 'left') dx = minL - b.left;
    else if (mode === 'center') dx = midX - b.cx;
    else if (mode === 'right') dx = maxR - b.right;
    else if (mode === 'top') dy = minT - b.top;
    else if (mode === 'middle') dy = midY - b.cy;
    else if (mode === 'bottom') dy = maxB - b.bottom;
    if (!dx && !dy) continue;
    item.x = Number((item.x + dx).toFixed(2));
    item.y = Number((item.y + dy).toFixed(2));
    if (item.points) item.points = item.points.map((p) => [p[0] + dx, p[1] + dy]);
    if (item.type === 'shape' && (item.shape === 'line' || item.shape === 'arrow')) {
      item.x1 += dx; item.y1 += dy; item.x2 += dx; item.y2 += dy;
    }
  }
  refreshAllOverlays();
  emit('edits');
  toast(`Aligned ${items.length} items (${mode})`, 'success', 1200);
}

/** Duplicate every selected item cleanly with a small offset. */
export function duplicateSelectedItems() {
  const items = getSelectedItems();
  if (!items.length) return;
  pushHistory();
  const newIds = new Set();
  for (const item of items) {
    const copy = { ...JSON.parse(JSON.stringify(item)), id: uid(item.type), x: item.x + 14, y: item.y + 14, z: state.zCounter++ };
    if (copy.points) copy.points = copy.points.map((p) => [p[0] + 14, p[1] + 14]);
    if (copy.type === 'shape' && (copy.shape === 'line' || copy.shape === 'arrow')) {
      copy.x1 += 14; copy.y1 += 14; copy.x2 += 14; copy.y2 += 14;
    }
    if (copy.type === 'text_edit') {
      copy.type = 'text_add';
      delete copy.sourceId;
      delete copy.origBbox;
    }
    state.edits.push(copy);
    newIds.add(copy.id);
  }
  state.selectedIds = newIds;
  syncSelectedId();
  refreshAllOverlays();
  emit('edits');
  emit('selection');
  toast(`Duplicated ${newIds.size} item${newIds.size === 1 ? '' : 's'}`, 'success', 1200);
}

export function selectAllOnCurrentPage() {
  const spec = state.pagePlan[state.currentPage] || state.pagePlan[0];
  if (!spec) return 0;
  const pageItems = state.edits.filter((e) => e.planId === spec.planId);
  if (!pageItems.length) return 0;
  finishActiveEditing();
  state.selectedIds = new Set(pageItems.map((e) => e.id));
  syncSelectedId();
  refreshSelectionVisuals();
  emit('selection');
  return pageItems.length;
}

export function updateGroupSelectionBox(sheet = null) {
  document.querySelectorAll('.group-selection-box').forEach((n) => n.remove());
  if (state.selectedIds.size < 2) return;
  const items = getSelectedItems();
  if (items.length < 2) return;
  const targetSheet = sheet || getPageElement(items[0].planId);
  if (!targetSheet) return;
  const layer = targetSheet.querySelector('.overlay-layer');
  if (!layer) return;

  const z = state.zoom || 1;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const it of items) {
    if (it.planId !== targetSheet.dataset.planId) continue;
    const el = targetSheet.querySelector(`.overlay-item[data-id="${it.id}"]`);
    const b = getItemBounds(it, el);
    minX = Math.min(minX, b.left);
    minY = Math.min(minY, b.top);
    maxX = Math.max(maxX, b.right);
    maxY = Math.max(maxY, b.bottom);
  }
  if (!Number.isFinite(minX)) return;
  const box = document.createElement('div');
  box.className = 'group-selection-box';
  box.style.left = `${(minX - 4) * z}px`;
  box.style.top = `${(minY - 4) * z}px`;
  box.style.width = `${(maxX - minX + 8) * z}px`;
  box.style.height = `${(maxY - minY + 8) * z}px`;
  layer.appendChild(box);
}

/** Snap endpoint relative to start to the nearest 45° increment (0°, 45°, 90°, ...), exact Figma behavior. */
function snapAngle45(start, cur) {
  const dx = cur.x - start.x;
  const dy = cur.y - start.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { x: cur.x, y: cur.y };
  const angle = Math.atan2(dy, dx);
  const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
  return {
    x: start.x + Math.cos(snapped) * dist,
    y: start.y + Math.sin(snapped) * dist,
  };
}

function buildPolylinePoints(pts, z) {
  return pts.map((q) => `${q[0] * z},${q[1] * z}`).join(' ');
}

function autoSwitchToSelect() {
  if (state.keepToolActive) return;
  state.tool = 'select';
  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === 'select');
  });
  updateContainerModeClass();
}

const ICON_DUP = `<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
const ICON_FRONT = `<svg viewBox="0 0 24 24"><polyline points="17 11 12 6 7 11"/><line x1="12" y1="6" x2="12" y2="18"/></svg>`;
const ICON_DEL = `<svg viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>`;
const ICON_REVERT = `<svg viewBox="0 0 24 24"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><polyline points="3 3 3 8 8 8"/></svg>`;

export function bindPageInteractions(sheet, spec) {
  const hitLayer = sheet.querySelector('.text-hit-layer');
  const drawLayer = sheet.querySelector('.draw-layer');
  const overlayLayer = sheet.querySelector('.overlay-layer');

  // 1) Click existing PDF line or word to edit directly in place
  hitLayer.addEventListener('click', (e) => {
    if (state.tool !== 'edit') return;
    const hb = e.target.closest('.text-hitbox');
    if (!hb) {
      finishActiveEditing();
      deselect();
      return;
    }
    e.stopPropagation();
    const content = state.pageContentCache[spec.sourceIndex];
    if (!content) return;
    const gran = hb.dataset.granularity || state.editGranularity;
    const pool = gran === 'word' ? content.words : content.lines;
    const src = pool.find((x) => x.id === hb.dataset.itemId);
    if (!src) return;

    // Check if already edited
    const existing = state.edits.find((ed) => ed.planId === spec.planId && ed.type === 'text_edit' && ed.sourceId === src.id);
    if (existing) {
      selectAndEditText(existing.id);
      return;
    }

    const [x0, y0, x1, y1] = src.bbox;
    const newItem = addEdit({
      type: 'text_edit',
      planId: spec.planId,
      pageIndex: spec.sourceIndex,
      sourceId: src.id,
      granularity: gran,
      origText: src.text,
      text: src.text,
      origBbox: [...src.bbox],
      origin: src.origin ? [...src.origin] : [x0, y1 - 1],
      x: x0,
      y: y0,
      w: Math.max(24, x1 - x0 + 6),
      h: Math.max(12, y1 - y0 + 2),
      fontId: src.fontId || 'sans',
      fontSize: src.fontSize || 12,
      color: src.color || '#1f1f1f',
      bgColor: src.bgColor || '#ffffff',
      bgMode: 'auto',
      bold: !!src.bold,
      italic: !!src.italic,
      underline: false,
      strikethrough: false,
      align: 'left',
      lineHeight: 1.22,
      opacity: 1,
      angle: src.angle || 0,
    });

    populateTextHitboxes(sheet, spec);
    renderPageOverlays(sheet, spec);
    selectAndEditText(newItem.id);
  });

  // 2) Empty page click/drag: handles pending placement, deselect, AND Figma-style marquee mass select!
  sheet.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target === sheet || e.target.classList.contains('page-bg') || e.target === hitLayer || e.target === overlayLayer) {
      if (state.pendingPlacement) {
        const pt = clientToPdf(sheet, e.clientX, e.clientY);
        placePendingAt(spec, pt.x, pt.y);
        return;
      }
      if (state.editingId) finishActiveEditing();

      // In Select mode, dragging on empty canvas draws a Figma-style marquee box to mass-select items!
      if (state.tool === 'select') {
        const additive = e.shiftKey;
        const baseIds = additive ? new Set(state.selectedIds) : new Set();
        const start = clientToPdf(sheet, e.clientX, e.clientY);
        const z = state.zoom;
        let marqueeEl = null;
        let dragged = false;

        const onMove = (ev) => {
          const cur = clientToPdf(sheet, ev.clientX, ev.clientY);
          const x = Math.min(start.x, cur.x);
          const y = Math.min(start.y, cur.y);
          const w = Math.abs(cur.x - start.x);
          const h = Math.abs(cur.y - start.y);
          if (!dragged && Math.hypot(w, h) < 4) return;
          dragged = true;
          if (!marqueeEl) {
            marqueeEl = document.createElement('div');
            marqueeEl.className = 'marquee-box';
            sheet.appendChild(marqueeEl);
          }
          marqueeEl.style.left = `${x * z}px`;
          marqueeEl.style.top = `${y * z}px`;
          marqueeEl.style.width = `${w * z}px`;
          marqueeEl.style.height = `${h * z}px`;

          // Live marquee intersection highlighting (Figma feel!)
          const nextIds = new Set(baseIds);
          for (const it of state.edits) {
            if (it.planId !== spec.planId) continue;
            const el = sheet.querySelector(`.overlay-item[data-id="${it.id}"]`);
            const b = getItemBounds(it, el);
            const hit = b.right >= x && b.left <= x + w && b.bottom >= y && b.top <= y + h;
            if (hit) nextIds.add(it.id);
          }
          state.selectedIds = nextIds;
          syncSelectedId();
          refreshSelectionVisuals();
        };

        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (marqueeEl) marqueeEl.remove();
          if (!dragged && !additive) {
            deselect();
          } else {
            refreshSelectionVisuals();
            emit('selection');
          }
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        return;
      }

      if ((state.selectedId || state.selectedIds.size) && !e.target.closest('.overlay-item')) {
        deselect();
      }
    }
  });

  // 3) Interactive drawing / rubber-banding layer (Add Text, Whiteout, Highlight, Draw, Shape, Link, Stamp)
  drawLayer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (state.pendingPlacement) {
      const pt = clientToPdf(sheet, e.clientX, e.clientY);
      placePendingAt(spec, pt.x, pt.y);
      return;
    }

    const tool = state.tool;
    const start = clientToPdf(sheet, e.clientX, e.clientY);

    if (tool === 'add_text') {
      e.preventDefault();
      const box = addEdit({
        type: 'text_add',
        planId: spec.planId,
        pageIndex: spec.sourceIndex,
        text: '',
        x: start.x,
        y: Math.max(0, start.y - 6),
        w: Math.max(160, Math.min(280, spec.width - start.x - 16)),
        h: Math.max(24, state.opts.textSize * 1.45),
        fontId: state.opts.textFont,
        fontSize: state.opts.textSize,
        color: state.opts.textColor,
        bgColor: state.opts.textBg,
        bold: state.opts.textBold,
        italic: state.opts.textItalic,
        underline: state.opts.textUnderline,
        strikethrough: false,
        align: state.opts.textAlign,
        lineHeight: 1.25,
        opacity: 1,
        angle: 0,
      });
      // Immediately switch back to Select so clicking elsewhere doesn't spam-create text boxes!
      autoSwitchToSelect();
      renderPageOverlays(sheet, spec);
      selectAndEditText(box.id);
      return;
    }

    if (tool === 'stamp') {
      e.preventDefault();
      const kind = state.opts.stampKind;
      const isBadge = kind === 'badge';
      const w = isBadge ? 116 : 24;
      const h = isBadge ? 34 : 24;
      const item = addEdit({
        type: 'stamp',
        stamp: kind,
        label: state.opts.stampLabel || 'APPROVED',
        checked: true,
        planId: spec.planId,
        pageIndex: spec.sourceIndex,
        x: Math.max(0, start.x - w / 2),
        y: Math.max(0, start.y - h / 2),
        w,
        h,
        color: state.opts.stampColor,
        opacity: 1,
      });
      autoSwitchToSelect();
      renderPageOverlays(sheet, spec);
      selectItem(item.id);
      return;
    }

    if (tool === 'draw') {
      if (state.opts.drawEraser) return; // Eraser clicks are handled directly on stroke items
      e.preventDefault();
      drawLayer.setPointerCapture(e.pointerId);
      let pts = [[start.x, start.y]];
      const z = state.zoom;
      const svgNS = 'http://www.w3.org/2000/svg';
      const previewSvg = document.createElementNS(svgNS, 'svg');
      previewSvg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
      const poly = document.createElementNS(svgNS, 'polyline');
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', state.opts.drawColor);
      poly.setAttribute('stroke-width', String(state.opts.drawWidth * z));
      poly.setAttribute('stroke-linecap', 'round');
      poly.setAttribute('stroke-linejoin', 'round');
      poly.setAttribute('points', `${start.x * z},${start.y * z}`);
      previewSvg.appendChild(poly);
      drawLayer.appendChild(previewSvg);

      const onMove = (ev) => {
        const rawP = clientToPdf(sheet, ev.clientX, ev.clientY);
        if (ev.shiftKey) {
          // Hold Shift = crisp straight line locked to 0° / 45° / 90° (exact Figma feel!)
          const locked = snapAngle45(start, rawP);
          pts = [[start.x, start.y], [locked.x, locked.y]];
          poly.setAttribute('points', buildPolylinePoints(pts, z));
          return;
        }
        const last = pts[pts.length - 1];
        if (Math.hypot(rawP.x - last[0], rawP.y - last[1]) < 1.2) return;
        pts.push([rawP.x, rawP.y]);
        poly.setAttribute('points', buildPolylinePoints(pts, z));
      };
      const onUp = () => {
        drawLayer.removeEventListener('pointermove', onMove);
        drawLayer.removeEventListener('pointerup', onUp);
        previewSvg.remove();
        if (pts.length >= 2) {
          const xs = pts.map((p) => p[0]);
          const ys = pts.map((p) => p[1]);
          const pad = state.opts.drawWidth + 3;
          const x = Math.min(...xs) - pad;
          const y = Math.min(...ys) - pad;
          const w = Math.max(10, Math.max(...xs) - Math.min(...xs) + pad * 2);
          const h = Math.max(10, Math.max(...ys) - Math.min(...ys) + pad * 2);
          addEdit({
            type: 'draw',
            planId: spec.planId,
            pageIndex: spec.sourceIndex,
            points: pts,
            x, y, w, h,
            color: state.opts.drawColor,
            strokeWidth: state.opts.drawWidth,
            opacity: 1,
          });
          renderPageOverlays(sheet, spec);
        }
      };
      drawLayer.addEventListener('pointermove', onMove);
      drawLayer.addEventListener('pointerup', onUp);
      return;
    }

    // Highlight MARKER stroke mode (smooth freehand OR Shift = razor-sharp straight line!)
    if (tool === 'highlight' && (state.opts.highlightMode || 'marker') === 'marker') {
      e.preventDefault();
      drawLayer.setPointerCapture(e.pointerId);
      let pts = [[start.x, start.y]];
      const z = state.zoom;
      const hw = state.opts.highlightWidth || 14;
      const svgNS = 'http://www.w3.org/2000/svg';
      const previewSvg = document.createElementNS(svgNS, 'svg');
      previewSvg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;mix-blend-mode:multiply;';
      const poly = document.createElementNS(svgNS, 'polyline');
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', state.opts.highlightColor);
      poly.setAttribute('stroke-opacity', String(state.opts.highlightOpacity));
      poly.setAttribute('stroke-width', String(hw * z));
      poly.setAttribute('stroke-linecap', 'butt');
      poly.setAttribute('stroke-linejoin', 'round');
      poly.setAttribute('points', `${start.x * z},${start.y * z}`);
      previewSvg.appendChild(poly);
      drawLayer.appendChild(previewSvg);

      const onMove = (ev) => {
        const rawP = clientToPdf(sheet, ev.clientX, ev.clientY);
        if (ev.shiftKey) {
          const locked = snapAngle45(start, rawP);
          pts = [[start.x, start.y], [locked.x, locked.y]];
          poly.setAttribute('points', buildPolylinePoints(pts, z));
          return;
        }
        const last = pts[pts.length - 1];
        if (Math.hypot(rawP.x - last[0], rawP.y - last[1]) < 1.5) return;
        pts.push([rawP.x, rawP.y]);
        poly.setAttribute('points', buildPolylinePoints(pts, z));
      };
      const onUp = () => {
        drawLayer.removeEventListener('pointermove', onMove);
        drawLayer.removeEventListener('pointerup', onUp);
        previewSvg.remove();
        if (pts.length >= 2) {
          const xs = pts.map((p) => p[0]);
          const ys = pts.map((p) => p[1]);
          const pad = hw / 2 + 2;
          const x = Math.min(...xs) - pad;
          const y = Math.min(...ys) - pad;
          const w = Math.max(12, Math.max(...xs) - Math.min(...xs) + pad * 2);
          const h = Math.max(12, Math.max(...ys) - Math.min(...ys) + pad * 2);
          const item = addEdit({
            type: 'highlight',
            points: pts,
            flatCap: true,
            planId: spec.planId,
            pageIndex: spec.sourceIndex,
            x, y, w, h,
            color: state.opts.highlightColor,
            strokeWidth: hw,
            opacity: state.opts.highlightOpacity,
          });
          renderPageOverlays(sheet, spec);
          // Stay in Highlight mode by default so you can swipe multiple lines in a row!
          if (state.opts.highlightAutoSelect) {
            autoSwitchToSelect();
            selectItem(item.id);
          }
        }
      };
      drawLayer.addEventListener('pointermove', onMove);
      drawLayer.addEventListener('pointerup', onUp);
      return;
    }

    if (tool === 'whiteout' || tool === 'highlight' || tool === 'shape' || tool === 'link') {
      e.preventDefault();
      drawLayer.setPointerCapture(e.pointerId);
      const preview = document.createElement('div');
      preview.style.position = 'absolute';
      preview.style.pointerEvents = 'none';
      const z = state.zoom;
      if (tool === 'whiteout') {
        preview.style.background = state.opts.whiteoutColor;
        preview.style.border = state.opts.whiteoutMode === 'redact' ? '2px solid #b3261e' : '1.5px dashed #1a73e8';
        preview.style.opacity = '0.9';
      } else if (tool === 'highlight') {
        preview.style.background = state.opts.highlightColor;
        preview.style.opacity = String(state.opts.highlightOpacity);
        preview.style.borderRadius = '2px';
      } else if (tool === 'link') {
        preview.style.background = 'rgba(26,115,232,0.12)';
        preview.style.border = '1.5px dashed #1a73e8';
      } else if (tool === 'shape') {
        preview.style.border = `${Math.max(1, state.opts.shapeWidth * z)}px solid ${state.opts.shapeStroke}`;
        if (state.opts.shapeFill !== 'transparent') preview.style.background = state.opts.shapeFill;
        if (state.opts.shapeKind === 'ellipse') preview.style.borderRadius = '50%';
      }
      drawLayer.appendChild(preview);

      let end = { ...start };
      let previewLine = null;
      if (tool === 'shape' && (state.opts.shapeKind === 'line' || state.opts.shapeKind === 'arrow')) {
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(svgNS, 'svg');
        svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;';
        previewLine = document.createElementNS(svgNS, 'line');
        previewLine.setAttribute('stroke', state.opts.shapeStroke);
        previewLine.setAttribute('stroke-width', String(state.opts.shapeWidth * z));
        previewLine.setAttribute('stroke-linecap', 'round');
        svg.appendChild(previewLine);
        preview.replaceChildren(svg);
        preview.style.border = 'none';
        preview.style.inset = '0';
      }

      const updatePrev = () => {
        if (previewLine) {
          previewLine.setAttribute('x1', String(start.x * z));
          previewLine.setAttribute('y1', String(start.y * z));
          previewLine.setAttribute('x2', String(end.x * z));
          previewLine.setAttribute('y2', String(end.y * z));
          return;
        }
        const x = Math.min(start.x, end.x);
        const y = Math.min(start.y, end.y);
        const w = Math.abs(end.x - start.x);
        const h = Math.abs(end.y - start.y);
        preview.style.left = `${x * z}px`;
        preview.style.top = `${y * z}px`;
        preview.style.width = `${w * z}px`;
        preview.style.height = `${h * z}px`;
      };
      updatePrev();

      const onMove = (ev) => {
        const rawEnd = clientToPdf(sheet, ev.clientX, ev.clientY);
        if (ev.shiftKey && tool === 'shape') {
          if (state.opts.shapeKind === 'line' || state.opts.shapeKind === 'arrow') {
            end = snapAngle45(start, rawEnd);
          } else {
            // Perfect Square / Circle lock when holding Shift!
            const side = Math.max(Math.abs(rawEnd.x - start.x), Math.abs(rawEnd.y - start.y));
            end = {
              x: start.x + (rawEnd.x >= start.x ? side : -side),
              y: start.y + (rawEnd.y >= start.y ? side : -side),
            };
          }
        } else {
          end = rawEnd;
        }
        updatePrev();
      };
      const onUp = () => {
        drawLayer.removeEventListener('pointermove', onMove);
        drawLayer.removeEventListener('pointerup', onUp);
        preview.remove();
        const x = Math.min(start.x, end.x);
        const y = Math.min(start.y, end.y);
        const w = Math.abs(end.x - start.x);
        const h = Math.abs(end.y - start.y);
        if (w < 6 && h < 6) return;

        if (tool === 'whiteout') {
          const item = addEdit({
            type: 'whiteout',
            mode: state.opts.whiteoutMode,
            planId: spec.planId,
            pageIndex: spec.sourceIndex,
            x, y, w, h,
            color: state.opts.whiteoutMode === 'redact' ? '#000000' : state.opts.whiteoutColor,
            opacity: 1,
          });
          autoSwitchToSelect();
          renderPageOverlays(sheet, spec);
          selectItem(item.id);
        } else if (tool === 'highlight') {
          const item = addEdit({
            type: 'highlight',
            planId: spec.planId,
            pageIndex: spec.sourceIndex,
            x, y, w: Math.max(8, w), h: Math.max(8, h),
            color: state.opts.highlightColor,
            opacity: state.opts.highlightOpacity,
          });
          // Stay in Highlight mode by default so you can highlight multiple areas in a row!
          renderPageOverlays(sheet, spec);
          if (state.opts.highlightAutoSelect) {
            autoSwitchToSelect();
            selectItem(item.id);
          }
        } else if (tool === 'shape') {
          const item = addEdit({
            type: 'shape',
            shape: state.opts.shapeKind,
            planId: spec.planId,
            pageIndex: spec.sourceIndex,
            x, y, w: Math.max(6, w), h: Math.max(6, h),
            x1: start.x, y1: start.y, x2: end.x, y2: end.y,
            strokeColor: state.opts.shapeStroke,
            fillColor: state.opts.shapeFill,
            strokeWidth: state.opts.shapeWidth,
            opacity: 1,
          });
          autoSwitchToSelect();
          renderPageOverlays(sheet, spec);
          selectItem(item.id);
        } else if (tool === 'link') {
          const url = window.prompt('Enter destination URL or email (e.g. https://example.com):', 'https://');
          if (url && url.trim() && url.trim() !== 'https://') {
            const item = addEdit({
              type: 'link',
              planId: spec.planId,
              pageIndex: spec.sourceIndex,
              x, y, w: Math.max(16, w), h: Math.max(12, h),
              uri: url.trim(),
              showUnderline: true,
            });
            autoSwitchToSelect();
            renderPageOverlays(sheet, spec);
            selectItem(item.id);
            toast('Clickable link added', 'success');
          }
        }
      };
      drawLayer.addEventListener('pointermove', onMove);
      drawLayer.addEventListener('pointerup', onUp);
    }
  });
}

export function clientToPdf(sheet, clientX, clientY) {
  const r = sheet.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(r.width / state.zoom, (clientX - r.left) / state.zoom)),
    y: Math.max(0, Math.min(r.height / state.zoom, (clientY - r.top) / state.zoom)),
  };
}

export function placePendingAt(spec, x, y) {
  const p = state.pendingPlacement;
  if (!p) return;
  const w = p.w || 160;
  const h = p.h || 56;
  const item = addEdit({
    ...p,
    planId: spec.planId,
    pageIndex: spec.sourceIndex,
    x: Math.max(4, Math.min(spec.width - w - 4, x - w / 2)),
    y: Math.max(4, Math.min(spec.height - h - 4, y - h / 2)),
    w,
    h,
    rotation: 0,
    opacity: p.opacity ?? 1,
  });
  state.pendingPlacement = null;
  state.tool = 'select';
  const sheet = getPageElement(spec.planId);
  if (sheet) renderPageOverlays(sheet, spec);
  selectItem(item.id);
  emit('tool');
}

export function placeImageOnCurrentPage(dataUrl, natW, natH, kind = 'image') {
  const spec = state.pagePlan[state.currentPage] || state.pagePlan[0];
  if (!spec) return;
  const maxW = kind === 'signature' ? 185 : Math.min(280, spec.width * 0.52);
  const ratio = natH && natW ? natH / natW : 0.38;
  const w = Math.max(48, Math.min(maxW, natW || maxW));
  const h = Math.max(24, w * ratio);

  const item = addEdit({
    type: kind,
    planId: spec.planId,
    pageIndex: spec.sourceIndex,
    dataUrl,
    x: (spec.width - w) / 2,
    y: Math.min(spec.height - h - 60, Math.max(60, spec.height * 0.35)),
    w,
    h,
    rotation: 0,
    opacity: 1,
    aspectRatio: w / h,
  });
  const sheet = getPageElement(spec.planId);
  // Always switch to Select after placing a signature or image
  state.tool = 'select';
  document.querySelectorAll('.tool-btn[data-tool]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tool === 'select');
  });
  updateContainerModeClass();
  if (sheet) renderPageOverlays(sheet, spec);
  selectItem(item.id);
  toast(kind === 'signature' ? 'Signature placed — drag or resize anywhere' : 'Image inserted — drag or resize', 'success');
}

export function selectItem(id, additive = false) {
  if (state.editingId && state.editingId !== id) finishActiveEditing();
  if (state.editingId !== id && document.activeElement?.isContentEditable) {
    document.activeElement.blur();
  }
  if (additive) {
    if (state.selectedIds.has(id)) state.selectedIds.delete(id);
    else state.selectedIds.add(id);
  } else {
    state.selectedIds = new Set([id]);
  }
  syncSelectedId();
  refreshSelectionVisuals();
  emit('selection');
}

export function deselect() {
  if (state.editingId) finishActiveEditing();
  if (document.activeElement?.isContentEditable) {
    document.activeElement.blur();
  }
  if (state.selectedId || state.selectedIds.size) {
    state.selectedId = null;
    state.selectedIds.clear();
    refreshSelectionVisuals();
    emit('selection');
  }
}

export function finishActiveEditing() {
  if (!state.editingId) return;
  const id = state.editingId;
  const item = state.edits.find((e) => e.id === id);
  state.editingId = null;
  const el = document.querySelector(`.overlay-item[data-id="${id}"]`);
  if (el) {
    el.classList.remove('editing');
    const ed = el.querySelector('.overlay-text-editor');
    if (ed) {
      ed.contentEditable = 'false';
      ed.blur();
    }
  }
  if (document.activeElement?.isContentEditable) {
    document.activeElement.blur();
  }
  try { window.getSelection()?.removeAllRanges(); } catch (_) {}
  // Remove completely empty newly added text boxes so canvas stays clean
  if (item && item.type === 'text_add' && !(item.text || '').trim()) {
    removeEdit(id);
    const sheet = getPageElement(item.planId);
    const spec = getPageSpec(item.planId);
    if (sheet && spec) renderPageOverlays(sheet, spec);
  }
  emit('selection');
}

export function selectAndEditText(id) {
  state.selectedId = id;
  state.selectedIds = new Set([id]);
  state.editingId = id;
  refreshSelectionVisuals();
  const el = document.querySelector(`.overlay-item[data-id="${id}"]`);
  if (el) {
    el.classList.add('editing');
    const ed = el.querySelector('.overlay-text-editor');
    if (ed) {
      ed.contentEditable = 'true';
      ed.focus();
      // Move cursor to end cleanly
      const range = document.createRange();
      range.selectNodeContents(ed);
      range.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }
  emit('selection');
}

export function refreshSelectionVisuals() {
  const isMulti = state.selectedIds.size > 1;
  document.querySelectorAll('.overlay-item').forEach((el) => {
    const id = el.dataset.id;
    const inSet = state.selectedIds.has(id) || id === state.selectedId;
    el.classList.toggle('selected', !isMulti && inSet);
    el.classList.toggle('multi-selected', isMulti && inSet);
    el.classList.toggle('editing', id === state.editingId);
  });
  updateGroupSelectionBox();
}

export function refreshAllOverlays() {
  document.querySelectorAll('.page-sheet').forEach((sheet) => {
    const spec = getPageSpec(sheet.dataset.planId);
    if (spec) renderPageOverlays(sheet, spec);
  });
}

export function renderPageOverlays(sheet, spec) {
  const layer = sheet.querySelector('.overlay-layer');
  if (!layer) return;
  layer.innerHTML = '';

  const z = state.zoom;
  const items = state.edits
    .filter((e) => e.planId === spec.planId)
    .sort((a, b) => (a.z || 0) - (b.z || 0));

  for (const item of items) {
    const el = buildOverlayElement(item, spec, z);
    if (!el) continue;
    layer.appendChild(el);
  }
  refreshSelectionVisuals();
}

function buildOverlayElement(item, spec, z) {
  const el = document.createElement('div');
  el.className = 'overlay-item';
  el.dataset.id = item.id;
  if (item.id === state.selectedId) el.classList.add('selected');
  if (item.id === state.editingId) el.classList.add('editing');

  el.style.left = `${item.x * z}px`;
  el.style.top = `${item.y * z}px`;
  el.style.width = `${Math.max(10, item.w * z)}px`;
  el.style.height = `${Math.max(10, item.h * z)}px`;
  if (item.rotation) {
    el.style.transform = `rotate(${item.rotation}deg)`;
    el.style.transformOrigin = 'center center';
  }
  if (item.type === 'text_edit' && item.angle) {
    el.style.transform = `rotate(${item.angle}deg)`;
    el.style.transformOrigin = 'left top';
  }
  el.style.opacity = String(item.opacity ?? 1);

  if (item.type === 'text_edit' || item.type === 'text_add') {
    el.classList.add('text-item');
    el.style.height = 'auto';
    el.style.minHeight = `${Math.max(12, item.fontSize * z * 1.15)}px`;

    // For edited existing PDF text, cover the exact original text bbox seamlessly with sampled bgColor
    if (item.type === 'text_edit' && item.origBbox && item.bgMode !== 'transparent') {
      const [ox0, oy0, ox1, oy1] = item.origBbox;
      const cover = document.createElement('div');
      cover.className = 'overlay-text-cover';
      cover.style.left = `${(ox0 - item.x) * z - 1.5}px`;
      cover.style.top = `${(oy0 - item.y) * z - 1}px`;
      cover.style.width = `${(ox1 - ox0) * z + 3}px`;
      cover.style.height = `${(oy1 - oy0) * z + 2}px`;
      cover.style.background = item.bgColor || '#ffffff';
      el.appendChild(cover);
    }

    const ed = document.createElement('div');
    ed.className = 'overlay-text-editor';
    ed.contentEditable = item.id === state.editingId ? 'true' : 'false';
    ed.spellcheck = false;
    ed.dataset.placeholder = 'Type or paste text…';
    ed.textContent = item.text || '';
    applyTextStyle(ed, item, z);
    if (item.type === 'text_add' && item.bgColor && item.bgColor !== 'transparent') {
      ed.style.background = item.bgColor;
      ed.style.padding = `${2 * z}px ${4 * z}px`;
      ed.style.borderRadius = `${2 * z}px`;
    }

    ed.addEventListener('pointerdown', (e) => {
      if (state.editingId === item.id) {
        e.stopPropagation(); // Allow native caret placement & selection while editing
      }
    });
    ed.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      selectAndEditText(item.id);
    });
    ed.addEventListener('input', () => {
      const txt = ed.innerText.replace(/\u00a0/g, ' ');
      item.text = txt;
      state.dirty = true;
      // Keep item box width flexible for single-line text_edit
      if (item.type === 'text_edit') {
        item.w = Math.max(item.w, ed.scrollWidth / state.zoom + 4);
      }
      item.h = Math.max(12, ed.scrollHeight / state.zoom);
      emit('edit-text');
    });
    ed.addEventListener('paste', (e) => {
      e.preventDefault();
      const plain = (e.clipboardData || window.clipboardData).getData('text/plain');
      document.execCommand('insertText', false, plain);
    });
    ed.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      // Let global file/undo/search shortcuts bubble cleanly
      if (mod && ['s', 'o', 'f', 'p', 'h'].includes(e.key.toLowerCase())) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        finishActiveEditing();
        return;
      }
      // If user presses Delete/Backspace inside a completely empty added box, remove it cleanly
      if ((e.key === 'Delete' || e.key === 'Backspace') && item.type === 'text_add' && !(ed.innerText || '').trim()) {
        e.preventDefault();
        removeEdit(item.id);
        const sh = getPageElement(spec.planId);
        if (sh) renderPageOverlays(sh, spec);
        return;
      }
      e.stopPropagation(); // Don't trigger bare tool shortcut letters while typing!
    });

    el.appendChild(ed);
  } else if (item.type === 'whiteout') {
    el.style.background = item.mode === 'redact' ? '#111827' : (item.color || '#ffffff');
    el.style.border = item.mode === 'redact' ? '1.5px solid #b3261e' : '1px solid rgba(0,0,0,0.06)';
    if (item.mode === 'redact') {
      el.innerHTML = `<span style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#fca5a5;font-size:${Math.max(8, 9 * z)}px;font-weight:700;letter-spacing:0.08em;pointer-events:none;">REDACTED</span>`;
    }
  } else if (item.type === 'highlight') {
    el.classList.add('highlight-item');
    const isSolid = (item.opacity ?? 0.38) >= 0.94;
    if (item.points && item.points.length >= 2) {
      el.style.mixBlendMode = isSolid ? 'normal' : 'multiply';
      const svgNS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('viewBox', `${item.x} ${item.y} ${Math.max(1, item.w)} ${Math.max(1, item.h)}`);
      svg.style.cssText = 'width:100%;height:100%;overflow:visible;display:block;pointer-events:none;';
      const poly = document.createElementNS(svgNS, 'polyline');
      poly.setAttribute('fill', 'none');
      poly.setAttribute('stroke', item.color || '#ffe047');
      poly.setAttribute('stroke-width', String(item.strokeWidth || 14));
      poly.setAttribute('stroke-linecap', item.flatCap ? 'butt' : 'round');
      poly.setAttribute('stroke-linejoin', 'round');
      poly.setAttribute('points', item.points.map((p) => `${p[0]},${p[1]}`).join(' '));
      const hit = poly.cloneNode();
      hit.setAttribute('stroke', 'transparent');
      hit.setAttribute('stroke-width', String(Math.max(16, (item.strokeWidth || 14) + 6)));
      hit.style.pointerEvents = 'stroke';
      hit.style.cursor = 'move';
      svg.append(poly, hit);
      el.appendChild(svg);
      el.style.pointerEvents = 'none';
    } else {
      el.style.background = item.color || '#ffe047';
      el.style.borderRadius = '2px';
      el.style.mixBlendMode = isSolid ? 'normal' : 'multiply';
    }
  } else if (item.type === 'signature' || item.type === 'image') {
    const img = document.createElement('img');
    img.src = item.dataUrl;
    img.draggable = false;
    img.style.cssText = 'width:100%;height:100%;object-fit:fill;display:block;pointer-events:none;';
    el.appendChild(img);
  } else if (item.type === 'draw') {
    el.classList.add('draw-item');
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', `${item.x} ${item.y} ${Math.max(1, item.w)} ${Math.max(1, item.h)}`);
    svg.style.cssText = 'width:100%;height:100%;overflow:visible;pointer-events:none;display:block;';
    const poly = document.createElementNS(svgNS, 'polyline');
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', item.color || '#1a73e8');
    poly.setAttribute('stroke-width', String(item.strokeWidth || 2.5));
    poly.setAttribute('stroke-linecap', 'round');
    poly.setAttribute('stroke-linejoin', 'round');
    poly.setAttribute('points', (item.points || []).map((p) => `${p[0]},${p[1]}`).join(' '));
    // Generous invisible hit path so thin ink strokes are effortless to click, select, move, erase, or delete!
    const hit = poly.cloneNode();
    hit.setAttribute('stroke', 'transparent');
    hit.setAttribute('stroke-width', String(Math.max(14, (item.strokeWidth || 2.5) + 10)));
    hit.style.pointerEvents = 'stroke';
    hit.style.cursor = state.opts.drawEraser && state.tool === 'draw' ? 'pointer' : 'move';
    svg.append(poly, hit);
    el.appendChild(svg);
    el.style.pointerEvents = 'none';
  } else if (item.type === 'shape') {
    el.appendChild(buildShapeSvg(item));
  } else if (item.type === 'stamp') {
    el.appendChild(buildStampVisual(item, z));
  } else if (item.type === 'link') {
    el.classList.add('link-item');
    el.title = `Link → ${item.uri}`;
    const tag = document.createElement('div');
    tag.style.cssText = `position:absolute;bottom:100%;left:0;background:#0b57d0;color:#fff;font-size:10px;padding:1px 6px;border-radius:4px;white-space:nowrap;max-width:200px;overflow:hidden;text-overflow:ellipsis;pointer-events:none;opacity:0.9;`;
    tag.textContent = item.uri;
    el.appendChild(tag);
  }

  // Add handles & quickbar
  if (item.type !== 'draw') {
    const handles = (item.type === 'text_edit' || item.type === 'text_add') ? ['e', 'w'] : ['nw', 'ne', 'sw', 'se'];
    for (const h of handles) {
      const hd = document.createElement('div');
      hd.className = `handle ${h}`;
      hd.addEventListener('pointerdown', (e) => startResize(e, item, el, h, spec));
      el.appendChild(hd);
    }
    if (item.type === 'signature' || item.type === 'image') {
      const rot = document.createElement('div');
      rot.className = 'rotate-handle';
      rot.title = 'Drag to rotate';
      rot.addEventListener('pointerdown', (e) => startRotate(e, item, el));
      el.appendChild(rot);
    }
  }

  // Quickbar actions (auto-flip below when item is near top edge so it never clips)
  const qb = document.createElement('div');
  qb.className = 'item-quickbar' + (item.y * z < 44 ? ' flip-below' : '');
  const btnDup = document.createElement('button');
  btnDup.title = 'Duplicate';
  btnDup.innerHTML = ICON_DUP;
  btnDup.addEventListener('pointerdown', (e) => e.stopPropagation());
  btnDup.addEventListener('click', (e) => {
    e.stopPropagation();
    const copy = { ...JSON.parse(JSON.stringify(item)), id: uid(item.type), x: item.x + 12, y: item.y + 12 };
    if (copy.type === 'text_edit') {
      copy.type = 'text_add';
      delete copy.sourceId;
      delete copy.origBbox;
    }
    const added = addEdit(copy);
    const sh = getPageElement(spec.planId);
    if (sh) renderPageOverlays(sh, spec);
    selectItem(added.id);
  });
  const btnFront = document.createElement('button');
  btnFront.title = 'Bring to front';
  btnFront.innerHTML = ICON_FRONT;
  btnFront.addEventListener('pointerdown', (e) => e.stopPropagation());
  btnFront.addEventListener('click', (e) => {
    e.stopPropagation();
    updateEdit(item.id, { z: state.zCounter++ }, false);
    const sh = getPageElement(spec.planId);
    if (sh) renderPageOverlays(sh, spec);
  });
  const btnDel = document.createElement('button');
  btnDel.className = 'del';
  btnDel.title = item.type === 'text_edit' ? 'Revert to original PDF text' : 'Delete';
  btnDel.innerHTML = item.type === 'text_edit' ? ICON_REVERT : ICON_DEL;
  btnDel.addEventListener('pointerdown', (e) => e.stopPropagation());
  btnDel.addEventListener('click', (e) => {
    e.stopPropagation();
    removeEdit(item.id);
    const sh = getPageElement(spec.planId);
    if (sh) {
      populateTextHitboxes(sh, spec);
      renderPageOverlays(sh, spec);
    }
  });
  qb.append(btnDup, btnFront, btnDel);
  el.appendChild(qb);

  // Dragging (or single-click Eraser deletion for draw / highlight!)
  el.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.handle, .rotate-handle, .item-quickbar')) return;
    if (state.editingId === item.id) return;
    if (state.tool === 'draw' && state.opts.drawEraser && (item.type === 'draw' || item.type === 'highlight')) {
      e.stopPropagation();
      e.preventDefault();
      removeEdit(item.id);
      const sh = getPageElement(spec.planId);
      if (sh) renderPageOverlays(sh, spec);
      toast('Erased stroke', 'info', 900);
      return;
    }
    e.stopPropagation();
    if (e.shiftKey) {
      selectItem(item.id, true);
      return;
    }
    if (!state.selectedIds.has(item.id)) {
      selectItem(item.id, false);
    }

    // Group drag! If multiple items are selected, move ALL of them together!
    const sheetEl = getPageElement(spec.planId);
    const groupItems = getSelectedItems().filter((it) => it.planId === spec.planId);
    const isGroup = groupItems.length > 1;
    const movingIds = new Set(groupItems.map((it) => it.id));
    const groupSnapshots = groupItems.map((it) => ({
      item: it,
      el: sheetEl ? sheetEl.querySelector(`.overlay-item[data-id="${it.id}"]`) : null,
      origX: it.x,
      origY: it.y,
      origPts: it.points ? it.points.map((p) => [...p]) : null,
      origShapePts: (it.type === 'shape' && (it.shape === 'line' || it.shape === 'arrow'))
        ? { x1: it.x1, y1: it.y1, x2: it.x2, y2: it.y2 }
        : null,
    }));

    const startX = e.clientX;
    const startY = e.clientY;
    let minX0 = Infinity, minY0 = Infinity, maxX0 = -Infinity, maxY0 = -Infinity;
    for (const s of groupSnapshots) {
      const b = getItemBounds(s.item, s.el);
      minX0 = Math.min(minX0, b.left);
      minY0 = Math.min(minY0, b.top);
      maxX0 = Math.max(maxX0, b.right);
      maxY0 = Math.max(maxY0, b.bottom);
    }
    const snapCtx = collectSnapTargets(spec, sheetEl, isGroup ? null : item.id);
    if (isGroup) snapCtx.targets = snapCtx.targets.filter((t) => !t.id || !movingIds.has(t.id));
    let moved = false;

    const onMove = (ev) => {
      const dx = (ev.clientX - startX) / state.zoom;
      const dy = (ev.clientY - startY) / state.zoom;
      if (!moved && Math.hypot(dx, dy) < 2.5) return;
      if (!moved) {
        pushHistory();
        moved = true;
      }

      const rawX = minX0 + dx;
      const rawY = minY0 + dy;
      const doSnap = !ev.altKey;
      const snap = computeSnap({ x: rawX, y: rawY, w: maxX0 - minX0, h: maxY0 - minY0 }, snapCtx, { doSnap });
      const effDx = snap.x - minX0;
      const effDy = snap.y - minY0;

      for (const s of groupSnapshots) {
        s.item.x = s.origX + effDx;
        s.item.y = s.origY + effDy;
        if (s.origPts) s.item.points = s.origPts.map((p) => [p[0] + effDx, p[1] + effDy]);
        if (s.origShapePts) {
          s.item.x1 = s.origShapePts.x1 + effDx;
          s.item.y1 = s.origShapePts.y1 + effDy;
          s.item.x2 = s.origShapePts.x2 + effDx;
          s.item.y2 = s.origShapePts.y2 + effDy;
        }
        if (s.el) {
          s.el.style.left = `${s.item.x * state.zoom}px`;
          s.el.style.top = `${s.item.y * state.zoom}px`;
          if (s.item.type === 'text_edit' && s.item.origBbox) {
            const cov = s.el.querySelector('.overlay-text-cover');
            if (cov) {
              cov.style.left = `${(s.item.origBbox[0] - s.item.x) * state.zoom - 1.5}px`;
              cov.style.top = `${(s.item.origBbox[1] - s.item.y) * state.zoom - 1}px`;
            }
          }
        }
      }
      if (isGroup) updateGroupSelectionBox(sheetEl);
      renderGuides(sheetEl, snap.guides, snap.gaps);
      const lbl = snap.guides.map((g) => g.label).filter(Boolean).join(' + ');
      showNudgeCoords(snap.x, snap.y, isGroup ? `${groupItems.length} items${lbl ? ' · ' + lbl : ''}` : lbl);
      state.dirty = true;
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      clearGuides(sheetEl);
      if (moved) {
        qb.classList.toggle('flip-below', item.y * state.zoom < 44);
        emit('edits');
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // Double-click any text item in ANY mode to edit its text immediately
  if (item.type === 'text_edit' || item.type === 'text_add') {
    el.addEventListener('dblclick', (e) => {
      if (e.target.closest('.handle, .rotate-handle, .item-quickbar')) return;
      e.stopPropagation();
      selectAndEditText(item.id);
    });
  }

  return el;
}

export function applyTextStyleInPlace(item) {
  const el = document.querySelector(`.overlay-item[data-id="${item.id}"]`);
  if (!el) return false;
  const ed = el.querySelector('.overlay-text-editor');
  if (!ed) return false;
  const z = state.zoom;
  applyTextStyle(ed, item, z);
  if (item.type === 'text_add') {
    if (item.bgColor && item.bgColor !== 'transparent') {
      ed.style.background = item.bgColor;
      ed.style.padding = `${2 * z}px ${4 * z}px`;
      ed.style.borderRadius = `${2 * z}px`;
    } else {
      ed.style.background = 'transparent';
      ed.style.padding = '0';
    }
  } else if (item.type === 'text_edit') {
    const cov = el.querySelector('.overlay-text-cover');
    if (cov) {
      cov.style.display = item.bgMode === 'transparent' ? 'none' : 'block';
      cov.style.background = item.bgColor || '#ffffff';
    }
  }
  return true;
}

function applyTextStyle(ed, item, z) {
  const df = (state.docFonts || []).find((f) => f.id === item.fontId);
  const styleMismatch = df && (Boolean(df.bold) !== Boolean(item.bold) || Boolean(df.italic) !== Boolean(item.italic));
  if (styleMismatch) {
    // User toggled B/I away from the exact PDF face — switch to matching family weight in live preview
    ed.style.fontFamily = fontCss(df.fallbackFontId || 'sans', state.fonts, []);
    ed.style.fontWeight = item.bold ? '700' : '400';
    ed.style.fontStyle = item.italic ? 'italic' : 'normal';
  } else {
    ed.style.fontFamily = fontCss(item.fontId, state.fonts, state.docFonts);
    const useNativeBold = df && df.bold && item.bold;
    const useNativeItalic = df && df.italic && item.italic;
    ed.style.fontWeight = useNativeBold ? '400' : (item.bold ? '700' : '400');
    ed.style.fontStyle = useNativeItalic ? 'normal' : (item.italic ? 'italic' : 'normal');
  }
  ed.style.fontSize = `${(item.fontSize || 12) * z}px`;
  ed.style.color = item.color || '#1f1f1f';
  const deco = [];
  if (item.underline) deco.push('underline');
  if (item.strikethrough) deco.push('line-through');
  ed.style.textDecoration = deco.join(' ') || 'none';
  ed.style.textAlign = item.align || 'left';
  ed.style.lineHeight = String(item.lineHeight || 1.25);
}

function buildShapeSvg(item) {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${Math.max(1, item.w)} ${Math.max(1, item.h)}`);
  svg.style.cssText = 'width:100%;height:100%;overflow:visible;display:block;pointer-events:none;';
  const stroke = item.strokeColor === 'transparent' ? 'none' : (item.strokeColor || '#1a73e8');
  const fill = item.fillColor === 'transparent' ? 'none' : (item.fillColor || 'none');
  const sw = item.strokeWidth || 2;

  if (item.shape === 'rect') {
    const r = document.createElementNS(svgNS, 'rect');
    r.setAttribute('x', '0'); r.setAttribute('y', '0');
    r.setAttribute('width', String(item.w)); r.setAttribute('height', String(item.h));
    r.setAttribute('stroke', stroke); r.setAttribute('fill', fill); r.setAttribute('stroke-width', String(sw));
    svg.appendChild(r);
  } else if (item.shape === 'ellipse') {
    const c = document.createElementNS(svgNS, 'ellipse');
    c.setAttribute('cx', String(item.w / 2)); c.setAttribute('cy', String(item.h / 2));
    c.setAttribute('rx', String(item.w / 2)); c.setAttribute('ry', String(item.h / 2));
    c.setAttribute('stroke', stroke); c.setAttribute('fill', fill); c.setAttribute('stroke-width', String(sw));
    svg.appendChild(c);
  } else if (item.shape === 'line' || item.shape === 'arrow') {
    const x1 = (item.x1 ?? item.x) - item.x;
    const y1 = (item.y1 ?? item.y) - item.y;
    const x2 = (item.x2 ?? item.x + item.w) - item.x;
    const y2 = (item.y2 ?? item.y + item.h) - item.y;
    const ln = document.createElementNS(svgNS, 'line');
    ln.setAttribute('x1', String(x1)); ln.setAttribute('y1', String(y1));
    ln.setAttribute('x2', String(x2)); ln.setAttribute('y2', String(y2));
    ln.setAttribute('stroke', stroke === 'none' ? '#1a73e8' : stroke);
    ln.setAttribute('stroke-width', String(sw));
    ln.setAttribute('stroke-linecap', 'round');
    svg.appendChild(ln);
    if (item.shape === 'arrow') {
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const hlen = Math.max(8, sw * 4.2);
      const a1x = x2 - hlen * Math.cos(ang - 0.45);
      const a1y = y2 - hlen * Math.sin(ang - 0.45);
      const a2x = x2 - hlen * Math.cos(ang + 0.45);
      const a2y = y2 - hlen * Math.sin(ang + 0.45);
      const head = document.createElementNS(svgNS, 'polyline');
      head.setAttribute('points', `${a1x},${a1y} ${x2},${y2} ${a2x},${a2y}`);
      head.setAttribute('fill', 'none');
      head.setAttribute('stroke', stroke === 'none' ? '#1a73e8' : stroke);
      head.setAttribute('stroke-width', String(sw));
      head.setAttribute('stroke-linecap', 'round');
      head.setAttribute('stroke-linejoin', 'round');
      svg.appendChild(head);
    }
  }
  return svg;
}

function buildStampVisual(item, z) {
  const color = item.color || '#137333';
  const wrap = document.createElement('div');
  wrap.style.cssText = 'width:100%;height:100%;display:flex;align-items:center;justify-content:center;pointer-events:none;';
  if (item.stamp === 'check') {
    wrap.innerHTML = `<svg viewBox="0 0 24 24" style="width:100%;height:100%;stroke:${color};stroke-width:3.2;fill:none;"><polyline points="3.5 12.5 9.5 18.5 20.5 5.5"/></svg>`;
  } else if (item.stamp === 'cross') {
    wrap.innerHTML = `<svg viewBox="0 0 24 24" style="width:100%;height:100%;stroke:${color};stroke-width:3.2;fill:none;"><line x1="5" y1="5" x2="19" y2="19"/><line x1="19" y1="5" x2="5" y2="19"/></svg>`;
  } else if (item.stamp === 'dot') {
    wrap.innerHTML = `<svg viewBox="0 0 24 24" style="width:100%;height:100%;fill:${color};stroke:none;"><circle cx="12" cy="12" r="7"/></svg>`;
  } else if (item.stamp === 'checkbox_box') {
    wrap.style.cssText += `background:#fff;border:1.5px solid ${color};border-radius:2px;`;
    if (item.checked !== false) {
      wrap.innerHTML = `<svg viewBox="0 0 24 24" style="width:82%;height:82%;stroke:${color};stroke-width:3.2;fill:none;"><polyline points="4 12.5 10 18.5 20 6"/></svg>`;
    }
  } else if (item.stamp === 'badge') {
    wrap.style.cssText += `border:${2 * z}px solid ${color};border-radius:${5 * z}px;background:rgba(255,255,255,0.88);color:${color};font-weight:800;letter-spacing:0.06em;font-size:${Math.max(8, Math.min(item.h * 0.45, 16) * z)}px;`;
    wrap.textContent = (item.label || 'APPROVED').toUpperCase();
  }
  return wrap;
}

function startResize(e, item, el, handle, spec) {
  e.stopPropagation();
  e.preventDefault();
  pushHistory();
  const startX = e.clientX;
  const startY = e.clientY;
  const orig = { x: item.x, y: item.y, w: item.w, h: item.h };
  const lockAspect = (item.type === 'signature' || item.type === 'image') && !e.shiftKey;
  const aspect = item.aspectRatio || (orig.w / Math.max(1, orig.h));

  const onMove = (ev) => {
    const dx = (ev.clientX - startX) / state.zoom;
    const dy = (ev.clientY - startY) / state.zoom;
    let { x, y, w, h } = orig;

    if (handle.includes('e')) w = Math.max(14, orig.w + dx);
    if (handle.includes('s')) h = Math.max(12, orig.h + dy);
    if (handle.includes('w')) {
      const nw = Math.max(14, orig.w - dx);
      x = orig.x + (orig.w - nw);
      w = nw;
    }
    if (handle.includes('n')) {
      const nh = Math.max(12, orig.h - dy);
      y = orig.y + (orig.h - nh);
      h = nh;
    }
    if (lockAspect && handle.length === 2) {
      h = Math.max(12, w / aspect);
      if (handle.includes('n')) y = orig.y + (orig.h - h);
    }

    item.x = x; item.y = y; item.w = w; item.h = h;
    el.style.left = `${x * state.zoom}px`;
    el.style.top = `${y * state.zoom}px`;
    el.style.width = `${w * state.zoom}px`;
    if (item.type !== 'text_edit' && item.type !== 'text_add') {
      el.style.height = `${h * state.zoom}px`;
    }
    if (item.type === 'shape') {
      const oldSvg = el.querySelector('svg');
      if (oldSvg) oldSvg.replaceWith(buildShapeSvg(item));
    }
    state.dirty = true;
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    emit('edits');
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

function startRotate(e, item, el) {
  e.stopPropagation();
  e.preventDefault();
  pushHistory();
  const rect = el.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;

  const onMove = (ev) => {
    const deg = Math.atan2(ev.clientY - cy, ev.clientX - cx) * (180 / Math.PI) + 90;
    const snapped = ev.shiftKey ? Math.round(deg / 15) * 15 : Math.round(deg);
    item.rotation = snapped;
    el.style.transform = `rotate(${snapped}deg)`;
    state.dirty = true;
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    emit('edits');
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}
