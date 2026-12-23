// Lazy HiDPI PDF page renderer & text-hitbox layer builder

import { api } from './api.js';
import { state, effectivePageSize, emit, toast } from './state.js';

let intersectionObserver = null;
let scrollObserver = null;
const loadedPages = new Set();

export function clearRenderState() {
  loadedPages.clear();
  if (intersectionObserver) {
    intersectionObserver.disconnect();
    intersectionObserver = null;
  }
  if (scrollObserver) {
    scrollObserver.disconnect();
    scrollObserver = null;
  }
}

export function getPageElement(planId) {
  return document.querySelector(`.page-sheet[data-plan-id="${planId}"]`);
}

export function getPageSpec(planId) {
  return state.pagePlan.find((p) => p.planId === planId) || null;
}

export function buildPageStack(onBindPageLayers) {
  const container = document.getElementById('pages-container');
  if (!container) return;
  clearRenderState();
  container.innerHTML = '';

  const viewport = document.getElementById('viewport');
  updateContainerModeClass();

  state.pagePlan.forEach((spec, idx) => {
    const { width, height } = effectivePageSize(spec);
    const cssW = Math.round(width * state.zoom);
    const cssH = Math.round(height * state.zoom);

    const wrapper = document.createElement('div');
    wrapper.className = 'page-wrapper';
    wrapper.dataset.pageIndex = String(idx);
    wrapper.dataset.planId = spec.planId;

    const banner = document.createElement('div');
    banner.className = 'page-banner';
    banner.innerHTML = `<span>Page ${idx + 1} of ${state.pagePlan.length}</span><span>${Math.round(width)} × ${Math.round(height)} pt${spec.rotationDelta ? ` · Rotated ${spec.rotationDelta}°` : ''}</span>`;
    wrapper.appendChild(banner);

    const sheet = document.createElement('div');
    sheet.className = 'page-sheet';
    sheet.dataset.planId = spec.planId;
    sheet.dataset.pageIndex = String(idx);
    sheet.style.width = `${cssW}px`;
    sheet.style.height = `${cssH}px`;

    if (!spec.isBlank) {
      const loading = document.createElement('div');
      loading.className = 'page-loading';
      loading.textContent = `Loading page ${idx + 1}…`;
      sheet.appendChild(loading);
    }

    const searchLayer = document.createElement('div');
    searchLayer.className = 'page-layer search-layer';
    sheet.appendChild(searchLayer);

    const hitLayer = document.createElement('div');
    hitLayer.className = 'page-layer text-hit-layer';
    sheet.appendChild(hitLayer);

    const formLayer = document.createElement('div');
    formLayer.className = 'page-layer form-layer';
    sheet.appendChild(formLayer);

    const overlayLayer = document.createElement('div');
    overlayLayer.className = 'page-layer overlay-layer';
    sheet.appendChild(overlayLayer);

    const drawLayer = document.createElement('div');
    drawLayer.className = 'page-layer draw-layer';
    sheet.appendChild(drawLayer);

    const guidesLayer = document.createElement('div');
    guidesLayer.className = 'page-layer guides-layer';
    sheet.appendChild(guidesLayer);

    wrapper.appendChild(sheet);
    container.appendChild(wrapper);

    if (onBindPageLayers) onBindPageLayers(sheet, spec);
  });

  // Lazy HiDPI render observer
  intersectionObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          const sheet = entry.target;
          ensurePageRendered(sheet);
        }
      }
    },
    { root: viewport, rootMargin: '600px 0px' }
  );

  // Track visible page for page indicator
  scrollObserver = new IntersectionObserver(
    (entries) => {
      let best = null;
      for (const entry of entries) {
        if (entry.isIntersecting) {
          if (!best || entry.intersectionRatio > best.intersectionRatio) {
            best = entry;
          }
        }
      }
      if (best) {
        const idx = Number(best.target.dataset.pageIndex);
        if (!Number.isNaN(idx) && idx !== state.currentPage) {
          state.currentPage = idx;
          const inp = document.getElementById('page-jump-input');
          if (inp && document.activeElement !== inp) inp.value = String(idx + 1);
          document.querySelectorAll('.thumb-item').forEach((el) => {
            el.classList.toggle('active', Number(el.dataset.idx) === idx);
          });
        }
      }
    },
    { root: viewport, threshold: [0.25, 0.5, 0.75] }
  );

  container.querySelectorAll('.page-sheet').forEach((sheet) => {
    intersectionObserver.observe(sheet);
    scrollObserver.observe(sheet);
  });
}

export function updateContainerModeClass() {
  const c = document.getElementById('pages-container');
  if (!c) return;
  const classes = Array.from(c.classList).filter((cl) => !cl.startsWith('mode-'));
  c.className = classes.join(' ');
  c.classList.add(`mode-${state.tool}`);
}

export async function ensurePageRendered(sheet, force = false) {
  const planId = sheet.dataset.planId;
  const spec = getPageSpec(planId);
  if (!spec || !state.docId) return;
  if (spec.isBlank) {
    loadedPages.add(planId);
    return;
  }

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  // Snap render zoom to 0.25 increments for instant cache reuse
  const targetZoom = Math.min(3.5, Math.max(0.5, Math.ceil(state.zoom * dpr * 4) / 4));
  const renderKey = `${planId}@${targetZoom}@${spec.rotationDelta || 0}`;

  if (!force && sheet.dataset.renderKey === renderKey) {
    return;
  }
  sheet.dataset.renderKey = renderKey;

  const url = api.pageRenderUrl(state.docId, spec.sourceIndex, targetZoom, spec.rotationDelta || 0);
  let img = sheet.querySelector('img.page-bg');
  if (!img) {
    img = document.createElement('img');
    img.className = 'page-bg';
    img.draggable = false;
    img.alt = '';
    sheet.insertBefore(img, sheet.firstChild);
  }

  const loader = sheet.querySelector('.page-loading');
  img.onload = () => {
    if (loader) loader.remove();
  };
  img.onerror = () => {
    if (loader) loader.textContent = 'Could not render page';
  };
  img.src = url;

  // Fetch exact text / forms / links once per source page (only if unrotated or after rotation)
  if (!state.pageContentCache[spec.sourceIndex]) {
    try {
      const content = await api.pageContent(state.docId, spec.sourceIndex);
      state.pageContentCache[spec.sourceIndex] = content;
      if (content.isScannedLikely && !sheet.querySelector('.scanned-chip')) {
        const chip = document.createElement('div');
        chip.className = 'scanned-chip';
        chip.textContent = 'Scanned page — use Add Text, Whiteout, or Sign directly on top';
        sheet.appendChild(chip);
      }
    } catch (err) {
      console.warn('Text extract failed:', err);
    }
  }

  populateTextHitboxes(sheet, spec);
  populateFormFields(sheet, spec);
  populateSearchHits(sheet, spec);
  loadedPages.add(planId);
}

export function populateTextHitboxes(sheet, spec) {
  const hitLayer = sheet.querySelector('.text-hit-layer');
  if (!hitLayer) return;
  hitLayer.innerHTML = '';

  const content = state.pageContentCache[spec.sourceIndex];
  if (!content) return;
  // Note: hitboxes align cleanly with base page rotation (delta === 0)
  if ((spec.rotationDelta || 0) % 360 !== 0) return;

  const items = state.editGranularity === 'word' ? (content.words || []) : (content.lines || []);
  const z = state.zoom;
  const editedIds = new Set(
    state.edits
      .filter((e) => e.planId === spec.planId && e.type === 'text_edit')
      .map((e) => e.sourceId)
  );

  const frag = document.createDocumentFragment();
  for (const it of items) {
    const [x0, y0, x1, y1] = it.bbox;
    const div = document.createElement('div');
    div.className = 'text-hitbox';
    if (editedIds.has(it.id)) div.classList.add('edited');
    div.style.left = `${x0 * z - 1}px`;
    div.style.top = `${y0 * z - 1}px`;
    div.style.width = `${Math.max(8, (x1 - x0) * z + 2)}px`;
    div.style.height = `${Math.max(8, (y1 - y0) * z + 2)}px`;
    div.dataset.itemId = it.id;
    div.dataset.granularity = state.editGranularity;
    div.title = 'Click to edit text';
    frag.appendChild(div);
  }
  hitLayer.appendChild(frag);
}

export function populateFormFields(sheet, spec) {
  const formLayer = sheet.querySelector('.form-layer');
  if (!formLayer) return;
  formLayer.innerHTML = '';
  const content = state.pageContentCache[spec.sourceIndex];
  if (!content || !content.forms || !content.forms.length) return;
  if ((spec.rotationDelta || 0) % 360 !== 0) return;

  const z = state.zoom;
  for (const f of content.forms) {
    const [x0, y0, x1, y1] = f.bbox;
    const xrefKey = String(f.xref);
    const val = xrefKey in state.formValues ? state.formValues[xrefKey] : f.value;

    if (f.type === 'CheckBox') {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'pdf-form-input';
      cb.checked = val === true || val === 'Yes' || val === 'On' || val === '1';
      cb.style.left = `${x0 * z}px`;
      cb.style.top = `${y0 * z}px`;
      cb.style.width = `${(x1 - x0) * z}px`;
      cb.style.height = `${(y1 - y0) * z}px`;
      cb.addEventListener('change', () => {
        state.formValues[xrefKey] = cb.checked;
        state.dirty = true;
        emit('form');
      });
      formLayer.appendChild(cb);
    } else {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'pdf-form-input';
      inp.value = val || '';
      inp.placeholder = f.name || '';
      inp.style.left = `${x0 * z}px`;
      inp.style.top = `${y0 * z}px`;
      inp.style.width = `${(x1 - x0) * z}px`;
      inp.style.height = `${(y1 - y0) * z}px`;
      inp.style.fontSize = `${Math.max(10, Math.min(16, (y1 - y0) * z * 0.65))}px`;
      inp.addEventListener('input', () => {
        state.formValues[xrefKey] = inp.value;
        state.dirty = true;
        emit('form');
      });
      formLayer.appendChild(inp);
    }
  }
}

export function populateSearchHits(sheet, spec) {
  const layer = sheet.querySelector('.search-layer');
  if (!layer) return;
  layer.innerHTML = '';
  if (!state.search.hits.length) return;
  const z = state.zoom;
  state.search.hits.forEach((h, globalIdx) => {
    if (h.pageIndex !== spec.sourceIndex) return;
    const [x0, y0, x1, y1] = h.bbox;
    const el = document.createElement('div');
    el.className = 'search-hit' + (globalIdx === state.search.current ? ' current' : '');
    el.style.left = `${x0 * z - 1}px`;
    el.style.top = `${y0 * z - 1}px`;
    el.style.width = `${(x1 - x0) * z + 2}px`;
    el.style.height = `${(y1 - y0) * z + 2}px`;
    layer.appendChild(el);
  });
}

export function refreshAllSearchHighlights() {
  document.querySelectorAll('.page-sheet').forEach((sheet) => {
    const spec = getPageSpec(sheet.dataset.planId);
    if (spec) populateSearchHits(sheet, spec);
  });
}

export function rescaleAllPages(onOverlayRefresh) {
  document.querySelectorAll('.page-sheet').forEach((sheet) => {
    const spec = getPageSpec(sheet.dataset.planId);
    if (!spec) return;
    const { width, height } = effectivePageSize(spec);
    sheet.style.width = `${Math.round(width * state.zoom)}px`;
    sheet.style.height = `${Math.round(height * state.zoom)}px`;
    populateTextHitboxes(sheet, spec);
    populateFormFields(sheet, spec);
    populateSearchHits(sheet, spec);
    if (onOverlayRefresh) onOverlayRefresh(sheet, spec);
    if (loadedPages.has(spec.planId)) {
      ensurePageRendered(sheet);
    }
  });
}

export function scrollToPage(index) {
  const wrapper = document.querySelector(`.page-wrapper[data-page-index="${index}"]`);
  if (wrapper) {
    wrapper.scrollIntoView({ behavior: 'smooth', block: 'start' });
    state.currentPage = index;
    const inp = document.getElementById('page-jump-input');
    if (inp) inp.value = String(index + 1);
  }
}

export function computeFitWidthZoom() {
  const viewport = document.getElementById('viewport');
  if (!viewport || !state.pagePlan.length) return 1.0;
  const spec = state.pagePlan[state.currentPage] || state.pagePlan[0];
  const { width } = effectivePageSize(spec);
  const avail = Math.max(320, viewport.clientWidth - 76);
  return Math.max(0.4, Math.min(2.6, Math.round((avail / width) * 100) / 100));
}
