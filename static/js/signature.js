// First-class Signature Editor Modal:
// Draw (smooth Bezier strokes), Type (calligraphy/executive styles),
// Upload (with transparent background cleanup & ink tinting), Saved Gallery.

import { api } from './api.js';
import { state, toast } from './state.js';
import { SIGNATURE_STYLES } from './fonts.js';
import { placeImageOnCurrentPage } from './editor.js';

const INK_COLORS = [
  { hex: '#111827', name: 'Black' },
  { hex: '#102a63', name: 'Navy Ink' },
  { hex: '#1a73e8', name: 'Google Blue' },
  { hex: '#b3261e', name: 'Crimson' },
];

export async function refreshSignatures() {
  try {
    const res = await api.listSignatures();
    state.signatures = res.signatures || [];
  } catch (_) {}
}

export function openSignatureModal() {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return;

  let activeTab = 'draw';
  let inkColor = '#102a63';
  let strokeWidth = 3.0;
  let strokes = [];
  let typedName = '';
  let typedStyleId = SIGNATURE_STYLES[0].id;
  let uploadedRawUrl = null;
  let uploadedCleanUrl = null;
  let uploadedSize = { w: 300, h: 100 };
  let cleanupThreshold = 205;
  let tintUploaded = true;
  let saveForReuse = true;

  modalRoot.hidden = false;
  modalRoot.innerHTML = `
    <div class="modal-card" id="sig-modal-card">
      <div class="modal-header">
        <div>
          <h2>Signature Editor</h2>
          <div class="modal-subtitle">Draw, type, or upload a signature — saved locally for instant reuse.</div>
        </div>
        <button class="icon-btn" id="sig-close" title="Close">
          <svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>

      <div class="modal-tabs">
        <button class="modal-tab active" data-tab="draw">
          <svg viewBox="0 0 24 24"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/></svg>
          Draw
        </button>
        <button class="modal-tab" data-tab="type">
          <svg viewBox="0 0 24 24"><polyline points="4 7 4 4 20 4 20 7"/><line x1="12" y1="4" x2="12" y2="20"/><line x1="9" y1="20" x2="15" y2="20"/></svg>
          Type
        </button>
        <button class="modal-tab" data-tab="upload">
          <svg viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
          Upload
        </button>
      </div>

      <div class="modal-body">
        <!-- Draw Pane -->
        <div id="sig-pane-draw">
          <div class="sig-pad-wrap">
            <canvas id="sig-canvas" class="sig-canvas"></canvas>
          </div>
          <div class="sig-controls">
            <div class="sig-swatches" id="sig-draw-colors"></div>
            <div style="display:flex;align-items:center;gap:8px;">
              <label style="font-size:12px;color:var(--text-muted);font-weight:600;">Pen</label>
              <input id="sig-width" type="range" min="1.5" max="6" step="0.5" value="3" class="ctx-range">
              <button class="tonal-btn sm" id="sig-undo" type="button">Undo</button>
              <button class="text-btn sm" id="sig-clear" type="button">Clear</button>
            </div>
          </div>
        </div>

        <!-- Type Pane -->
        <div id="sig-pane-type" hidden>
          <input id="sig-type-input" class="sig-type-input" type="text" placeholder="Type your full name or initials…" maxlength="48">
          <div class="sig-swatches" id="sig-type-colors" style="margin-bottom:14px;"></div>
          <div class="sig-style-grid" id="sig-style-grid"></div>
        </div>

        <!-- Upload Pane -->
        <div id="sig-pane-upload" hidden>
          <div id="sig-upload-box" class="sig-upload-box">
            <div style="font-weight:700;font-size:14.5px;margin-bottom:4px;">Drop or click to upload a signature image</div>
            <div style="font-size:12.5px;color:var(--text-muted);">PNG, JPG, or WebP — Clearpage automatically removes paper backgrounds</div>
          </div>
          <input id="sig-file-input" type="file" accept="image/*" hidden>
          <div id="sig-upload-preview" class="sig-upload-preview" hidden>
            <div class="sig-upload-checker"><img id="sig-upload-img" alt="Cleaned signature"></div>
            <div class="sig-controls" style="width:100%;">
              <div class="sig-swatches" id="sig-upload-colors"></div>
              <div style="display:flex;align-items:center;gap:10px;">
                <label style="font-size:12px;color:var(--text-muted);font-weight:600;">Cleanup</label>
                <input id="sig-threshold" type="range" min="130" max="245" value="205" class="ctx-range" style="width:110px;">
                <label style="font-size:12px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                  <input id="sig-tint-chk" type="checkbox" checked> Match ink
                </label>
                <button id="sig-reupload" class="text-btn sm" type="button">Change image</button>
              </div>
            </div>
          </div>
        </div>

        <!-- Saved Signatures Strip -->
        <div id="sig-saved-strip" class="sig-saved-strip" hidden>
          <div class="sig-saved-label">Saved signatures (click to place)</div>
          <div id="sig-saved-grid" class="sig-saved-grid"></div>
        </div>
      </div>

      <div class="modal-footer">
        <label style="display:inline-flex;align-items:center;gap:7px;font-size:13px;color:var(--text-secondary);cursor:pointer;">
          <input id="sig-save-reuse" type="checkbox" checked> Save to my signatures
        </label>
        <div class="modal-footer-right">
          <button class="text-btn" id="sig-cancel" type="button">Cancel</button>
          <button class="primary-btn" id="sig-apply" type="button">Use signature</button>
        </div>
      </div>
    </div>
  `;

  const closeModal = () => {
    modalRoot.hidden = true;
    modalRoot.innerHTML = '';
  };

  modalRoot.querySelector('#sig-close').onclick = closeModal;
  modalRoot.querySelector('#sig-cancel').onclick = closeModal;
  modalRoot.onclick = (e) => { if (e.target === modalRoot) closeModal(); };

  // Render color swatches in all 3 tabs
  const renderSwatches = (containerId) => {
    const box = modalRoot.querySelector(containerId);
    if (!box) return;
    box.innerHTML = '';
    INK_COLORS.forEach((c) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ctx-swatch' + (c.hex === inkColor ? ' active' : '');
      btn.style.background = c.hex;
      btn.title = c.name;
      btn.onclick = () => {
        inkColor = c.hex;
        renderSwatches('#sig-draw-colors');
        renderSwatches('#sig-type-colors');
        renderSwatches('#sig-upload-colors');
        redrawCanvas();
        renderTypeStyles();
        if (uploadedRawUrl) runCleanup();
      };
      box.appendChild(btn);
    });
  };
  renderSwatches('#sig-draw-colors');
  renderSwatches('#sig-type-colors');
  renderSwatches('#sig-upload-colors');

  // Tabs switching
  modalRoot.querySelectorAll('.modal-tab').forEach((tab) => {
    tab.onclick = () => {
      activeTab = tab.dataset.tab;
      modalRoot.querySelectorAll('.modal-tab').forEach((t) => t.classList.toggle('active', t === tab));
      modalRoot.querySelector('#sig-pane-draw').hidden = activeTab !== 'draw';
      modalRoot.querySelector('#sig-pane-type').hidden = activeTab !== 'type';
      modalRoot.querySelector('#sig-pane-upload').hidden = activeTab !== 'upload';
      if (activeTab === 'draw') resizeCanvas();
      if (activeTab === 'type') {
        renderTypeStyles();
        modalRoot.querySelector('#sig-type-input').focus();
      }
    };
  });

  // --- DRAW CANVAS (smooth quadratic Bezier ink) ---
  const canvas = modalRoot.querySelector('#sig-canvas');
  const ctx = canvas.getContext('2d');
  let drawing = false;
  let currentStroke = null;

  const resizeCanvas = () => {
    const wrap = canvas.parentElement;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = wrap.clientWidth || 520;
    const h = wrap.clientHeight || 210;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redrawCanvas();
  };

  const redrawCanvas = () => {
    const w = canvas.clientWidth || 520;
    const h = canvas.clientHeight || 210;
    ctx.clearRect(0, 0, w, h);
    for (const s of strokes) {
      drawSmoothStroke(ctx, s.points, inkColor, s.width);
    }
  };

  const getPt = (ev) => {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    drawing = true;
    const p = getPt(e);
    currentStroke = { width: strokeWidth, points: [p] };
    strokes.push(currentStroke);
    redrawCanvas();
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing || !currentStroke) return;
    currentStroke.points.push(getPt(e));
    redrawCanvas();
  });
  const endDraw = () => { drawing = false; currentStroke = null; };
  canvas.addEventListener('pointerup', endDraw);
  canvas.addEventListener('pointercancel', endDraw);

  modalRoot.querySelector('#sig-width').oninput = (e) => { strokeWidth = parseFloat(e.target.value); };
  modalRoot.querySelector('#sig-undo').onclick = () => { strokes.pop(); redrawCanvas(); };
  modalRoot.querySelector('#sig-clear').onclick = () => { strokes = []; redrawCanvas(); };

  setTimeout(resizeCanvas, 20);

  // --- TYPE TAB ---
  const typeInput = modalRoot.querySelector('#sig-type-input');
  const styleGrid = modalRoot.querySelector('#sig-style-grid');
  const renderTypeStyles = () => {
    const text = typeInput.value.trim() || 'Your Signature';
    styleGrid.innerHTML = '';
    SIGNATURE_STYLES.forEach((st) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'sig-style-card' + (st.id === typedStyleId ? ' active' : '');
      card.innerHTML = `
        <div class="sig-style-preview" style="font-family:${st.css};font-style:${st.style};font-weight:${st.weight};color:${inkColor};">${escapeHtml(text)}</div>
        <div class="sig-style-name">${st.name}</div>
      `;
      card.onclick = () => {
        typedStyleId = st.id;
        renderTypeStyles();
      };
      styleGrid.appendChild(card);
    });
  };
  typeInput.addEventListener('input', () => {
    typedName = typeInput.value;
    renderTypeStyles();
  });

  // --- UPLOAD TAB ---
  const uploadBox = modalRoot.querySelector('#sig-upload-box');
  const uploadFileInput = modalRoot.querySelector('#sig-file-input');
  const uploadPreview = modalRoot.querySelector('#sig-upload-preview');
  const uploadImg = modalRoot.querySelector('#sig-upload-img');

  const runCleanup = async () => {
    if (!uploadedRawUrl) return;
    try {
      const res = await api.cleanSignature({
        dataUrl: uploadedRawUrl,
        threshold: cleanupThreshold,
        inkColor: tintUploaded ? inkColor : '',
      });
      uploadedCleanUrl = res.dataUrl;
      uploadedSize = { w: res.width, h: res.height };
      uploadImg.src = uploadedCleanUrl;
      uploadBox.hidden = true;
      uploadPreview.hidden = false;
    } catch (err) {
      toast(err.message, 'error');
    }
  };

  uploadBox.onclick = () => uploadFileInput.click();
  modalRoot.querySelector('#sig-reupload').onclick = () => uploadFileInput.click();
  uploadFileInput.onchange = () => {
    const f = uploadFileInput.files && uploadFileInput.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      uploadedRawUrl = reader.result;
      runCleanup();
    };
    reader.readAsDataURL(f);
  };
  modalRoot.querySelector('#sig-threshold').oninput = (e) => {
    cleanupThreshold = parseInt(e.target.value, 10);
  };
  modalRoot.querySelector('#sig-threshold').onchange = () => runCleanup();
  modalRoot.querySelector('#sig-tint-chk').onchange = (e) => {
    tintUploaded = e.target.checked;
    runCleanup();
  };

  // --- SAVED SIGNATURES GALLERY ---
  const renderSaved = () => {
    const strip = modalRoot.querySelector('#sig-saved-strip');
    const grid = modalRoot.querySelector('#sig-saved-grid');
    if (!state.signatures.length) {
      strip.hidden = true;
      return;
    }
    strip.hidden = false;
    grid.innerHTML = '';
    state.signatures.forEach((sig) => {
      const chip = document.createElement('div');
      chip.className = 'sig-saved-chip';
      chip.title = 'Click to insert this signature';
      chip.innerHTML = `<img src="${sig.dataUrl}" alt="${escapeHtml(sig.label)}"><button type="button" class="sig-saved-del" title="Remove">×</button>`;
      chip.onclick = (e) => {
        if (e.target.closest('.sig-saved-del')) return;
        placeImageOnCurrentPage(sig.dataUrl, sig.width || 280, sig.height || 90, 'signature');
        closeModal();
      };
      chip.querySelector('.sig-saved-del').onclick = async (e) => {
        e.stopPropagation();
        try {
          const r = await api.deleteSignature(sig.id);
          state.signatures = r.signatures || [];
          renderSaved();
        } catch (_) {}
      };
      grid.appendChild(chip);
    });
  };
  renderSaved();

  // --- APPLY ---
  modalRoot.querySelector('#sig-save-reuse').onchange = (e) => { saveForReuse = e.target.checked; };
  modalRoot.querySelector('#sig-apply').onclick = async () => {
    let result = null;
    if (activeTab === 'draw') {
      if (!strokes.length) {
        toast('Draw your signature first', 'error');
        return;
      }
      result = exportCroppedStrokes(strokes, inkColor);
    } else if (activeTab === 'type') {
      const txt = (typedName || typeInput.value || '').trim();
      if (!txt) {
        toast('Type your name or initials first', 'error');
        return;
      }
      const st = SIGNATURE_STYLES.find((s) => s.id === typedStyleId) || SIGNATURE_STYLES[0];
      result = await exportTypedSignature(txt, st, inkColor);
    } else if (activeTab === 'upload') {
      if (!uploadedCleanUrl) {
        toast('Upload a signature image first', 'error');
        return;
      }
      result = { dataUrl: uploadedCleanUrl, width: uploadedSize.w, height: uploadedSize.h };
    }

    if (!result) return;
    if (saveForReuse) {
      try {
        const saved = await api.saveSignature({
          label: activeTab === 'type' ? (typedName || 'Signature') : 'Signature',
          kind: activeTab,
          dataUrl: result.dataUrl,
          width: result.width,
          height: result.height,
        });
        state.signatures = saved.signatures || state.signatures;
      } catch (_) {}
    }

    placeImageOnCurrentPage(result.dataUrl, result.width, result.height, 'signature');
    closeModal();
  };
}

function drawSmoothStroke(ctx, pts, color, width) {
  if (!pts.length) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, width / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
  ctx.restore();
}

function exportCroppedStrokes(strokes, color) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const s of strokes) {
    for (const p of s.points) {
      const r = s.width + 4;
      if (p.x - r < minX) minX = p.x - r;
      if (p.y - r < minY) minY = p.y - r;
      if (p.x + r > maxX) maxX = p.x + r;
      if (p.y + r > maxY) maxY = p.y + r;
    }
  }
  const pad = 8;
  const w = Math.max(40, Math.ceil(maxX - minX + pad * 2));
  const h = Math.max(20, Math.ceil(maxY - minY + pad * 2));
  const scale = 3; // Crisp 3x resolution for PDF print sharpness
  const c = document.createElement('canvas');
  c.width = w * scale;
  c.height = h * scale;
  const ctx = c.getContext('2d');
  ctx.scale(scale, scale);
  ctx.translate(-minX + pad, -minY + pad);
  for (const s of strokes) {
    drawSmoothStroke(ctx, s.points, color, s.width);
  }
  return { dataUrl: c.toDataURL('image/png'), width: w, height: h };
}

async function exportTypedSignature(text, style, color) {
  try { await document.fonts.ready; } catch (_) {}
  const fontSize = 96;
  const tmp = document.createElement('canvas').getContext('2d');
  tmp.font = `${style.style} ${style.weight} ${fontSize}px ${style.css}`;
  const metrics = tmp.measureText(text);
  const w = Math.ceil(metrics.width + 54);
  const h = Math.ceil(fontSize * 1.48);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.font = `${style.style} ${style.weight} ${fontSize}px ${style.css}`;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 24, h * 0.52);
  return { dataUrl: c.toDataURL('image/png'), width: w / 2, height: h / 2 };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
