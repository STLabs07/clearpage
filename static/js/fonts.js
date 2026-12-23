// Font catalog & helpers (matches backend pdf_engine.py FONT_CATALOG)

export const DEFAULT_FONTS = [
  { id: 'sans', label: 'Sans (Arial)', css: "'Liberation Sans', Arial, Helvetica, sans-serif" },
  { id: 'arial', label: 'Arial', css: "Arial, 'Liberation Sans', Helvetica, sans-serif" },
  { id: 'lato', label: 'Lato', css: "Lato, 'Liberation Sans', sans-serif" },
  { id: 'ubuntu', label: 'Ubuntu', css: "Ubuntu, 'Liberation Sans', sans-serif" },
  { id: 'trebuchet', label: 'Trebuchet MS', css: "'Trebuchet MS', 'Liberation Sans', sans-serif" },
  { id: 'verdana', label: 'Verdana', css: "Verdana, 'DejaVu Sans', sans-serif" },
  { id: 'dejavu_sans', label: 'DejaVu Sans', css: "'DejaVu Sans', Arial, sans-serif" },
  { id: 'serif', label: 'Times Serif', css: "'Times New Roman', 'Liberation Serif', Georgia, serif" },
  { id: 'georgia', label: 'Georgia', css: "Georgia, 'Liberation Serif', serif" },
  { id: 'palatino', label: 'Palatino', css: "'URW Palladio L', P052, 'Liberation Serif', Georgia, serif" },
  { id: 'mono', label: 'Courier Mono', css: "'Courier New', 'Liberation Mono', monospace" },
  { id: 'dejavu_mono', label: 'DejaVu Mono', css: "'DejaVu Sans Mono', 'Liberation Mono', monospace" },
  { id: 'script', label: 'Chancery Script', css: "'ClearpageScript', Georgia, serif" },
];

export function fontCss(fontId, fontsList = DEFAULT_FONTS, docFonts = []) {
  if (docFonts && docFonts.length) {
    const df = docFonts.find((x) => x.id === fontId);
    if (df) return df.css;
  }
  const f = (fontsList || DEFAULT_FONTS).find((x) => x.id === fontId);
  return f ? f.css : DEFAULT_FONTS[0].css;
}

export function buildFontSelectHtml(selectedId, fontsList = DEFAULT_FONTS, docFonts = []) {
  let html = '';
  if (docFonts && docFonts.length) {
    html += `<optgroup label="From this PDF">`;
    for (const df of docFonts) {
      html += `<option value="${df.id}" ${selectedId === df.id ? 'selected' : ''}>${df.label}</option>`;
    }
    html += `</optgroup>`;
  }
  html += `<optgroup label="Standard fonts">`;
  for (const f of (fontsList && fontsList.length ? fontsList : DEFAULT_FONTS)) {
    html += `<option value="${f.id}" ${selectedId === f.id ? 'selected' : ''}>${f.label}</option>`;
  }
  html += `</optgroup>`;
  return html;
}

let _injectedStyleEl = null;

export async function loadDocumentFonts(docFonts = []) {
  if (!_injectedStyleEl) {
    _injectedStyleEl = document.createElement('style');
    _injectedStyleEl.id = 'clearpage-doc-fonts';
    document.head.appendChild(_injectedStyleEl);
  }
  if (!docFonts || !docFonts.length) {
    _injectedStyleEl.textContent = '';
    return;
  }
  const rules = docFonts.map((f) => {
    const fmt = f.url && f.ext === 'otf' ? 'opentype' : 'truetype';
    // We omit font-weight/style descriptors or match them so browser uses the exact face!
    return `@font-face { font-family: '${f.webFamily}'; src: url('${f.url}'); font-display: swap; }`;
  }).join('\n');
  _injectedStyleEl.textContent = rules;
  // Trigger preloading of the first 6 document fonts for instant zero-flash inline editing!
  try {
    await Promise.allSettled(docFonts.slice(0, 6).map((f) => document.fonts.load(`16px '${f.webFamily}'`)));
  } catch (_) {}
}

export const SIGNATURE_STYLES = [
  { id: 'chancery', name: 'Calligraphy', css: "'ClearpageScript', Georgia, serif", style: 'italic', weight: 400, size: 38 },
  { id: 'palatino', name: 'Executive', css: "'ClearpagePalatinoItalic', Georgia, serif", style: 'italic', weight: 500, size: 34 },
  { id: 'georgia', name: 'Classic Serif', css: "Georgia, 'Times New Roman', serif", style: 'italic', weight: 700, size: 32 },
  { id: 'elegant', name: 'Light Script', css: "Lato, 'Liberation Sans', sans-serif", style: 'italic', weight: 300, size: 34 },
];
