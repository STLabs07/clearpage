// Clearpage Smart Alignment Guides & Magnetic Snap Engine (Figma / Photoshop style)
// Computes crisp snap targets against other overlay items, original PDF text lines,
// and page centers/margins. Renders sharp magenta hairline guides + gap/snap ticks.

import { state } from './state.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const GUIDE_COLOR = '#f2296b';     // Crisp Figma-style magenta (pops against Google Blue & white)
const CENTER_COLOR = '#0b84fe';    // Distinct cyan-blue for exact page-center axis guides

let fadeTimer = null;

/** Measure actual PDF-space bounding box of an item (accounts for auto-height text boxes). */
export function getItemBounds(item, el = null) {
  const z = state.zoom || 1;
  let w = Number(item.w) || 0;
  let h = Number(item.h) || 0;
  if (el) {
    const rw = el.offsetWidth / z;
    const rh = el.offsetHeight / z;
    if (rw > 1) w = rw;
    if (rh > 1) h = rh;
  }
  const x = Number(item.x) || 0;
  const y = Number(item.y) || 0;
  return {
    x,
    y,
    w,
    h,
    left: x,
    right: x + w,
    cx: x + w / 2,
    top: y,
    bottom: y + h,
    cy: y + h / 2,
  };
}

/**
 * Collect all alignment target boxes on the page ONCE at drag start (or nudge).
 * Includes: other overlay items, original PDF text lines (un-edited), and page centers.
 */
export function collectSnapTargets(spec, sheet, excludeId) {
  const z = state.zoom || 1;
  const targets = [];

  // 1) Page center & subtle page edge guides
  targets.push({
    kind: 'page-center',
    left: spec.width / 2,
    cx: spec.width / 2,
    right: spec.width / 2,
    top: spec.height / 2,
    cy: spec.height / 2,
    bottom: spec.height / 2,
    isPageCenter: true,
    fullSpan: true,
  });

  // 2) All other overlay items on this page
  for (const other of state.edits) {
    if (other.planId !== spec.planId || other.id === excludeId) continue;
    const otherEl = sheet ? sheet.querySelector(`.overlay-item[data-id="${other.id}"]`) : null;
    const b = getItemBounds(other, otherEl);
    targets.push({ kind: 'item', id: other.id, ...b });
  }

  // 3) Original un-edited PDF text lines (so you can align dead-flush with PDF content!)
  const content = state.pageContentCache[spec.sourceIndex];
  if (content && (spec.rotationDelta || 0) % 360 === 0) {
    const editedIds = new Set(
      state.edits
        .filter((e) => e.planId === spec.planId && e.type === 'text_edit')
        .map((e) => e.sourceId)
    );
    for (const ln of content.lines || []) {
      if (editedIds.has(ln.id)) continue;
      const [x0, y0, x1, y1] = ln.bbox;
      targets.push({
        kind: 'pdf-line',
        id: ln.id,
        left: x0,
        right: x1,
        cx: (x0 + x1) / 2,
        top: y0,
        bottom: y1,
        cy: (y0 + y1) / 2,
        w: x1 - x0,
        h: y1 - y0,
      });
    }
  }

  // Convert a comfortable ~6 CSS px snap radius into PDF points
  const threshold = Math.max(2.5, Math.min(8, 6 / z));
  return { targets, threshold, pageW: spec.width, pageH: spec.height };
}

/**
 * Evaluate magnetic snapping for a candidate rectangle (x, y, w, h).
 * Returns { x, y, guides } where guides contains vertical & horizontal line segments.
 */
export function computeSnap(rect, snapCtx, { doSnap = true, exactTolerance = 0.6 } = {}) {
  const { targets, threshold, pageW, pageH } = snapCtx;
  const tol = doSnap ? threshold : exactTolerance;

  const moving = {
    left: rect.x,
    cx: rect.x + rect.w / 2,
    right: rect.x + rect.w,
    top: rect.y,
    cy: rect.y + rect.h / 2,
    bottom: rect.y + rect.h,
  };

  let bestX = null; // { delta, absDelta, pos, label, target, kind }
  let bestY = null;

  const xPairs = [
    ['left', 'left', 'L'],
    ['right', 'right', 'R'],
    ['cx', 'cx', 'Center'],
    ['left', 'right', 'Edge'],
    ['right', 'left', 'Edge'],
  ];
  const yPairs = [
    ['top', 'top', 'T'],
    ['bottom', 'bottom', 'B'],
    ['cy', 'cy', 'Middle'],
    ['top', 'bottom', 'Edge'],
    ['bottom', 'top', 'Edge'],
  ];

  for (const t of targets) {
    if (t.isPageCenter) {
      // Only snap center-to-center against page center (Figma style)
      const dx = t.cx - moving.cx;
      if (Math.abs(dx) <= tol && (!bestX || Math.abs(dx) < bestX.absDelta)) {
        bestX = { delta: dx, absDelta: Math.abs(dx), pos: t.cx, label: 'Center', isPageCenter: true, target: t };
      }
      const dy = t.cy - moving.cy;
      if (Math.abs(dy) <= tol && (!bestY || Math.abs(dy) < bestY.absDelta)) {
        bestY = { delta: dy, absDelta: Math.abs(dy), pos: t.cy, label: 'Middle', isPageCenter: true, target: t };
      }
      continue;
    }

    for (const [mKey, tKey, lbl] of xPairs) {
      const dx = t[tKey] - moving[mKey];
      const adx = Math.abs(dx);
      if (adx <= tol && (!bestX || adx < bestX.absDelta - 0.05 || (Math.abs(adx - bestX.absDelta) < 0.05 && t.kind === 'item'))) {
        bestX = { delta: dx, absDelta: adx, pos: t[tKey], label: lbl, isPageCenter: false, target: t };
      }
    }

    for (const [mKey, tKey, lbl] of yPairs) {
      const dy = t[tKey] - moving[mKey];
      const ady = Math.abs(dy);
      if (ady <= tol && (!bestY || ady < bestY.absDelta - 0.05 || (Math.abs(ady - bestY.absDelta) < 0.05 && t.kind === 'item'))) {
        bestY = { delta: dy, absDelta: ady, pos: t[tKey], label: lbl, isPageCenter: false, target: t };
      }
    }
  }

  const finalX = doSnap && bestX ? rect.x + bestX.delta : rect.x;
  const finalY = doSnap && bestY ? rect.y + bestY.delta : rect.y;
  const finalTop = finalY;
  const finalBottom = finalY + rect.h;
  const finalLeft = finalX;
  const finalRight = finalX + rect.w;

  const guides = [];

  if (bestX) {
    // Include ALL targets sitting on that exact same X coordinate (multi-object highlight, just like Figma!)
    if (bestX.isPageCenter) {
      guides.push({
        axis: 'v',
        pos: bestX.pos,
        from: 0,
        to: pageH,
        isPageCenter: true,
        ticks: [{ x: bestX.pos, y: finalTop }, { x: bestX.pos, y: finalBottom }],
        label: 'Page Center',
      });
    } else {
      let minY = finalTop;
      let maxY = finalBottom;
      const ticks = [];
      for (const t of targets) {
        if (t.isPageCenter) continue;
        if (
          Math.abs(t.left - bestX.pos) < 0.75 ||
          Math.abs(t.right - bestX.pos) < 0.75 ||
          Math.abs(t.cx - bestX.pos) < 0.75
        ) {
          minY = Math.min(minY, t.top);
          maxY = Math.max(maxY, t.bottom);
          ticks.push({ x: bestX.pos, y: t.top }, { x: bestX.pos, y: t.bottom });
        }
      }
      ticks.push({ x: bestX.pos, y: finalTop }, { x: bestX.pos, y: finalBottom });
      guides.push({
        axis: 'v',
        pos: bestX.pos,
        from: Math.max(0, minY - 6),
        to: Math.min(pageH, maxY + 6),
        isPageCenter: false,
        ticks,
        label: bestX.label,
      });
    }
  }

  if (bestY) {
    if (bestY.isPageCenter) {
      guides.push({
        axis: 'h',
        pos: bestY.pos,
        from: 0,
        to: pageW,
        isPageCenter: true,
        ticks: [{ x: finalLeft, y: bestY.pos }, { x: finalRight, y: bestY.pos }],
        label: 'Page Center',
      });
    } else {
      let minX = finalLeft;
      let maxX = finalRight;
      const ticks = [];
      for (const t of targets) {
        if (t.isPageCenter) continue;
        if (
          Math.abs(t.top - bestY.pos) < 0.75 ||
          Math.abs(t.bottom - bestY.pos) < 0.75 ||
          Math.abs(t.cy - bestY.pos) < 0.75
        ) {
          minX = Math.min(minX, t.left);
          maxX = Math.max(maxX, t.right);
          ticks.push({ x: t.left, y: bestY.pos }, { x: t.right, y: bestY.pos });
        }
      }
      ticks.push({ x: finalLeft, y: bestY.pos }, { x: finalRight, y: bestY.pos });
      guides.push({
        axis: 'h',
        pos: bestY.pos,
        from: Math.max(0, minX - 6),
        to: Math.min(pageW, maxX + 6),
        isPageCenter: false,
        ticks,
        label: bestY.label,
      });
    }
  }

  // Also compute clean horizontal/vertical distance badge to nearest aligned neighbor (Figma red gap indicator!)
  const gaps = computeGapIndicators(
    { left: finalLeft, right: finalRight, top: finalTop, bottom: finalBottom, cx: finalX + rect.w / 2, cy: finalY + rect.h / 2 },
    targets,
    bestX,
    bestY
  );

  return { x: finalX, y: finalY, guides, gaps, snappedX: !!bestX, snappedY: !!bestY };
}

function computeGapIndicators(m, targets, bestX, bestY) {
  const gaps = [];
  if (bestX) {
    // Look for nearest neighbor vertically above/below overlapping horizontally
    let nearestAbove = null;
    let nearestBelow = null;
    for (const t of targets) {
      if (t.isPageCenter || t.kind !== 'item') continue;
      if (t.right < m.left || t.left > m.right) continue;
      if (t.bottom <= m.top) {
        const d = m.top - t.bottom;
        if (d > 2 && (!nearestAbove || d < nearestAbove.d)) nearestAbove = { d, y1: t.bottom, y2: m.top, x: Math.max(m.left, t.left) + Math.min(m.right - m.left, t.right - t.left) / 2 };
      } else if (t.top >= m.bottom) {
        const d = t.top - m.bottom;
        if (d > 2 && (!nearestBelow || d < nearestBelow.d)) nearestBelow = { d, y1: m.bottom, y2: t.top, x: Math.max(m.left, t.left) + Math.min(m.right - m.left, t.right - t.left) / 2 };
      }
    }
    if (nearestAbove) gaps.push({ axis: 'v', ...nearestAbove });
    if (nearestBelow) gaps.push({ axis: 'v', ...nearestBelow });
  }
  if (bestY) {
    let nearestLeft = null;
    let nearestRight = null;
    for (const t of targets) {
      if (t.isPageCenter || t.kind !== 'item') continue;
      if (t.bottom < m.top || t.top > m.bottom) continue;
      if (t.right <= m.left) {
        const d = m.left - t.right;
        if (d > 2 && (!nearestLeft || d < nearestLeft.d)) nearestLeft = { d, x1: t.right, x2: m.left, y: Math.max(m.top, t.top) + Math.min(m.bottom - m.top, t.bottom - t.top) / 2 };
      } else if (t.left >= m.right) {
        const d = t.left - m.right;
        if (d > 2 && (!nearestRight || d < nearestRight.d)) nearestRight = { d, x1: m.right, x2: t.left, y: Math.max(m.top, t.top) + Math.min(m.bottom - m.top, t.bottom - t.top) / 2 };
      }
    }
    if (nearestLeft) gaps.push({ axis: 'h', ...nearestLeft });
    if (nearestRight) gaps.push({ axis: 'h', ...nearestRight });
  }
  return gaps;
}

/** Render crisp Figma/Photoshop hairline SVG guides + anchor × ticks + distance badges. */
export function renderGuides(sheet, guides = [], gaps = [], autoClearMs = 0) {
  if (!sheet) return;
  const layer = sheet.querySelector('.guides-layer');
  if (!layer) return;

  if (fadeTimer) {
    clearTimeout(fadeTimer);
    fadeTimer = null;
  }

  if (!guides.length && !gaps.length) {
    layer.innerHTML = '';
    return;
  }

  const z = state.zoom || 1;
  const w = sheet.clientWidth;
  const h = sheet.clientHeight;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;';

  const addLine = (x1, y1, x2, y2, stroke, dashed = false) => {
    const ln = document.createElementNS(SVG_NS, 'line');
    ln.setAttribute('x1', String(Math.round(x1) + 0.5));
    ln.setAttribute('y1', String(Math.round(y1) + 0.5));
    ln.setAttribute('x2', String(Math.round(x2) + 0.5));
    ln.setAttribute('y2', String(Math.round(y2) + 0.5));
    ln.setAttribute('stroke', stroke);
    ln.setAttribute('stroke-width', '1');
    if (dashed) ln.setAttribute('stroke-dasharray', '4 3');
    svg.appendChild(ln);
  };

  const addCross = (cx, cy, stroke) => {
    const s = 3;
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', `M${cx - s},${cy - s} L${cx + s},${cy + s} M${cx + s},${cy - s} L${cx - s},${cy + s}`);
    p.setAttribute('stroke', stroke);
    p.setAttribute('stroke-width', '1.1');
    p.setAttribute('stroke-linecap', 'round');
    svg.appendChild(p);
  };

  for (const g of guides) {
    const col = g.isPageCenter ? CENTER_COLOR : GUIDE_COLOR;
    if (g.axis === 'v') {
      const px = g.pos * z;
      addLine(px, g.from * z, px, g.to * z, col, g.isPageCenter);
      for (const tk of (g.ticks || []).slice(0, 12)) {
        addCross(px, tk.y * z, col);
      }
    } else {
      const py = g.pos * z;
      addLine(g.from * z, py, g.to * z, py, col, g.isPageCenter);
      for (const tk of (g.ticks || []).slice(0, 12)) {
        addCross(tk.x * z, py, col);
      }
    }
  }

  layer.innerHTML = '';
  layer.appendChild(svg);

  // Subtle gap measurement pills (Figma spacing badges!)
  for (const gap of gaps) {
    const badge = document.createElement('div');
    badge.className = 'guide-badge';
    badge.textContent = `${Math.round(gap.d)}`;
    if (gap.axis === 'v') {
      addLine(gap.x * z, gap.y1 * z, gap.x * z, gap.y2 * z, GUIDE_COLOR, false);
      badge.style.left = `${gap.x * z + 6}px`;
      badge.style.top = `${((gap.y1 + gap.y2) / 2) * z}px`;
      badge.style.transform = 'translateY(-50%)';
    } else {
      addLine(gap.x1 * z, gap.y * z, gap.x2 * z, gap.y * z, GUIDE_COLOR, false);
      badge.style.left = `${((gap.x1 + gap.x2) / 2) * z}px`;
      badge.style.top = `${gap.y * z - 16}px`;
      badge.style.transform = 'translateX(-50%)';
    }
    layer.appendChild(badge);
  }

  if (autoClearMs > 0) {
    fadeTimer = setTimeout(() => {
      layer.innerHTML = '';
      fadeTimer = null;
    }, autoClearMs);
  }
}

/** Clear alignment guides on a sheet or every sheet in the document. */
export function clearGuides(sheet = null) {
  if (fadeTimer) {
    clearTimeout(fadeTimer);
    fadeTimer = null;
  }
  if (sheet) {
    const l = sheet.querySelector('.guides-layer');
    if (l) l.innerHTML = '';
  } else {
    document.querySelectorAll('.guides-layer').forEach((l) => { l.innerHTML = ''; });
  }
}
