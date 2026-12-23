// Reactive application state + Undo/Redo history stack

const listeners = new Set();

export const uid = (prefix = 'id') => `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-3)}`;

export const state = {
  docId: null,
  filename: 'Untitled.pdf',
  sourcePath: null,
  fonts: [],
  docFonts: [],        // Real fonts extracted/matched from THIS PDF!
  defaultDocFont: null, // Dominant body font { fontId, fontSize, color }
  toc: [],
  pagePlan: [],        // [{ planId, sourceIndex, sourceUid, width, height, baseRotation, rotationDelta, isBlank }]
  pageContentCache: {}, // sourceIndex -> extracted lines/spans/words/forms/links
  edits: [],           // All edit/annotation items
  formValues: {},      // Existing AcroForm values keyed by xref string
  undoStack: [],
  redoStack: [],
  zCounter: 1,

  tool: 'edit',        // edit | add_text | select | sign | whiteout | highlight | draw | shape | stamp | link
  editGranularity: 'line', // line | word
  keepToolActive: false, // when false, placing/drawing auto-switches to select mode!
  zoom: 1.0,
  currentPage: 0,
  sidebarOpen: true,
  selectedId: null,
  selectedIds: new Set(), // Supports Figma-style multi-select!
  editingId: null,
  dirty: false,
  signatures: [],

  // Active tool defaults
  opts: {
    textFont: 'sans',
    textSize: 13,
    textColor: '#1f1f1f',
    textBold: false,
    textItalic: false,
    textUnderline: false,
    textAlign: 'left',
    textBg: 'transparent',

    whiteoutMode: 'cover', // cover | redact
    whiteoutColor: '#ffffff',

    highlightColor: '#ffe047',
    highlightOpacity: 0.38,
    highlightMode: 'marker', // marker (stroke, Shift = straight!) | box
    highlightWidth: 14,
    highlightAutoSelect: false, // stay in Highlight mode so you can highlight multiple lines in a row!

    drawColor: '#1a73e8',
    drawWidth: 2.5,
    drawEraser: false,

    shapeKind: 'rect',     // rect | ellipse | line | arrow
    shapeStroke: '#1a73e8',
    shapeFill: 'transparent',
    shapeWidth: 2,

    stampKind: 'check',    // check | cross | dot | checkbox_box | badge
    stampColor: '#137333',
    stampLabel: 'APPROVED',
  },

  // Search state
  search: {
    open: false,
    query: '',
    hits: [],
    current: -1,
  },

  // One-shot click-to-place item (e.g., chosen signature)
  pendingPlacement: null,
};

export function emit(reason = 'change') {
  for (const fn of listeners) {
    try { fn(reason, state); } catch (err) { console.error('State listener error:', err); }
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function cloneSnapshot() {
  return {
    pagePlan: JSON.parse(JSON.stringify(state.pagePlan)),
    edits: JSON.parse(JSON.stringify(state.edits)),
    formValues: JSON.parse(JSON.stringify(state.formValues)),
  };
}

export function pushHistory() {
  state.undoStack.push(cloneSnapshot());
  if (state.undoStack.length > 60) state.undoStack.shift();
  state.redoStack = [];
  state.dirty = true;
}

export function undo() {
  if (!state.undoStack.length) return false;
  const prevLen = state.pagePlan.length;
  const prevPlanIds = state.pagePlan.map((p) => `${p.planId}:${p.rotationDelta || 0}`).join('|');
  state.redoStack.push(cloneSnapshot());
  const snap = state.undoStack.pop();
  state.pagePlan = snap.pagePlan;
  state.edits = snap.edits;
  state.formValues = snap.formValues;
  state.selectedId = null;
  state.selectedIds = new Set();
  state.editingId = null;
  state.dirty = state.undoStack.length > 0;
  const newPlanIds = state.pagePlan.map((p) => `${p.planId}:${p.rotationDelta || 0}`).join('|');
  // Fast zero-flash undo for drawing/text/annotation changes; full rebuild only if page plan changed!
  emit(prevLen !== state.pagePlan.length || prevPlanIds !== newPlanIds ? 'history' : 'history-edits');
  return true;
}

export function redo() {
  if (!state.redoStack.length) return false;
  const prevLen = state.pagePlan.length;
  const prevPlanIds = state.pagePlan.map((p) => `${p.planId}:${p.rotationDelta || 0}`).join('|');
  state.undoStack.push(cloneSnapshot());
  const snap = state.redoStack.pop();
  state.pagePlan = snap.pagePlan;
  state.edits = snap.edits;
  state.formValues = snap.formValues;
  state.selectedId = null;
  state.selectedIds = new Set();
  state.editingId = null;
  state.dirty = true;
  const newPlanIds = state.pagePlan.map((p) => `${p.planId}:${p.rotationDelta || 0}`).join('|');
  emit(prevLen !== state.pagePlan.length || prevPlanIds !== newPlanIds ? 'history' : 'history-edits');
  return true;
}

export function addEdit(item, skipHistory = false) {
  if (!skipHistory) pushHistory();
  const full = {
    id: item.id || uid(item.type || 'it'),
    z: state.zCounter++,
    ...item,
  };
  state.edits.push(full);
  emit('edits');
  return full;
}

export function updateEdit(id, patch, skipHistory = true) {
  const idx = state.edits.findIndex((e) => e.id === id);
  if (idx === -1) return null;
  if (!skipHistory) pushHistory();
  state.edits[idx] = { ...state.edits[idx], ...patch };
  state.dirty = true;
  emit('edit-patch');
  return state.edits[idx];
}

export function removeEdit(id) {
  const idx = state.edits.findIndex((e) => e.id === id);
  if (idx === -1) return;
  pushHistory();
  state.edits.splice(idx, 1);
  state.selectedIds.delete(id);
  if (state.selectedId === id) state.selectedId = state.selectedIds.size === 1 ? [...state.selectedIds][0] : null;
  if (state.editingId === id) state.editingId = null;
  emit('edits');
}

export function removeManyEdits(ids) {
  const set = ids instanceof Set ? ids : new Set(ids);
  if (!set.size) return 0;
  const before = state.edits.length;
  pushHistory();
  state.edits = state.edits.filter((e) => !set.has(e.id));
  const removed = before - state.edits.length;
  state.selectedIds.clear();
  state.selectedId = null;
  state.editingId = null;
  emit('edits');
  return removed;
}

export function getSelected() {
  if (state.selectedIds.size === 1) {
    const id = [...state.selectedIds][0];
    return state.edits.find((e) => e.id === id) || null;
  }
  if (!state.selectedId) return null;
  return state.edits.find((e) => e.id === state.selectedId) || null;
}

export function getSelectedItems() {
  if (state.selectedIds.size > 0) {
    return state.edits.filter((e) => state.selectedIds.has(e.id));
  }
  if (state.selectedId) {
    const one = state.edits.find((e) => e.id === state.selectedId);
    return one ? [one] : [];
  }
  return [];
}

export function syncSelectedId() {
  if (state.selectedIds.size === 1) state.selectedId = [...state.selectedIds][0];
  else state.selectedId = null;
}

export function effectivePageSize(pageSpec) {
  const rot = (pageSpec.rotationDelta || 0) % 360;
  if (rot === 90 || rot === 270) {
    return { width: pageSpec.height, height: pageSpec.width };
  }
  return { width: pageSpec.width, height: pageSpec.height };
}

export function toast(message, kind = 'info', duration = 2600) {
  const box = document.getElementById('toast-container');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    el.style.transition = 'opacity 0.2s, transform 0.2s';
    setTimeout(() => el.remove(), 220);
  }, duration);
}
