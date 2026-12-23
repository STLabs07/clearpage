"""
Clearpage PDF Engine — Powered by PyMuPDF (fitz) & Pillow.
Handles exact text extraction (line/word/span), background color sampling,
intelligent system font matching, fast cached HiDPI rendering,
true text redaction & replacement export, page manipulation, and merging.
"""

from __future__ import annotations

import base64
import hashlib
import io
import math
import os
import re
import subprocess
import threading
import time
import uuid
from collections import OrderedDict
from pathlib import Path
from typing import Any

import pymupdf as fitz  # PyMuPDF
from PIL import Image


# ---------------------------------------------------------------------------
# Font discovery & mapping
# ---------------------------------------------------------------------------

FONT_CATALOG: list[dict[str, Any]] = [
    {"id": "sans", "label": "Sans (Arial)", "css": "'Liberation Sans', Arial, Helvetica, sans-serif", "group": "Clean"},
    {"id": "arial", "label": "Arial", "css": "Arial, 'Liberation Sans', Helvetica, sans-serif", "group": "Clean"},
    {"id": "lato", "label": "Lato", "css": "Lato, 'Liberation Sans', sans-serif", "group": "Clean"},
    {"id": "ubuntu", "label": "Ubuntu", "css": "Ubuntu, 'Liberation Sans', sans-serif", "group": "Clean"},
    {"id": "trebuchet", "label": "Trebuchet MS", "css": "'Trebuchet MS', 'Liberation Sans', sans-serif", "group": "Clean"},
    {"id": "verdana", "label": "Verdana", "css": "Verdana, 'DejaVu Sans', sans-serif", "group": "Clean"},
    {"id": "dejavu_sans", "label": "DejaVu Sans", "css": "'DejaVu Sans', Arial, sans-serif", "group": "Clean"},
    {"id": "serif", "label": "Times Serif", "css": "'Times New Roman', 'Liberation Serif', Georgia, serif", "group": "Serif"},
    {"id": "georgia", "label": "Georgia", "css": "Georgia, 'Liberation Serif', serif", "group": "Serif"},
    {"id": "palatino", "label": "Palatino", "css": "'URW Palladio L', P052, 'Liberation Serif', Georgia, serif", "group": "Serif"},
    {"id": "mono", "label": "Courier Mono", "css": "'Courier New', 'Liberation Mono', monospace", "group": "Mono"},
    {"id": "dejavu_mono", "label": "DejaVu Mono", "css": "'DejaVu Sans Mono', 'Liberation Mono', monospace", "group": "Mono"},
    {"id": "script", "label": "Chancery Script", "css": "Z003, 'URW Chancery L', Georgia, serif", "group": "Script"},
]

# Candidate font files on Linux (prioritize clean ToUnicode CMap fonts first!)
# Note: Liberation Sans/Serif/Mono are metrically identical to Arial/Times/Courier.
FONT_FILE_MAP: dict[str, dict[str, list[str]]] = {
    "arial": {
        "r": ["/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"],
        "b": ["/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"],
        "i": ["/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf"],
        "bi": ["/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"],
    },
    "sans": {
        "r": ["/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"],
        "b": ["/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"],
        "i": ["/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf"],
        "bi": ["/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"],
    },
    "lato": {
        "r": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-R.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"],
        "b": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-B.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"],
        "i": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-RI.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf"],
        "bi": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-BI.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"],
    },
    "ubuntu": {
        "r": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-R.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"],
        "b": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-B.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"],
        "i": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-RI.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf"],
        "bi": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-BI.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"],
    },
    "trebuchet": {
        "r": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-R.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"],
        "b": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-B.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"],
        "i": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-RI.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf"],
        "bi": ["/usr/share/fonts/truetype/ubuntu/Ubuntu-BI.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"],
    },
    "verdana": {
        "r": ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"],
        "b": ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"],
        "i": ["/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf"],
        "bi": ["/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"],
    },
    "dejavu_sans": {
        "r": ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"],
        "b": ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"],
        "i": ["/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf"],
        "bi": ["/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf"],
    },
    "serif": {
        "r": ["/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf"],
        "b": ["/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf"],
        "i": ["/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf"],
        "bi": ["/usr/share/fonts/truetype/liberation/LiberationSerif-BoldItalic.ttf"],
    },
    "georgia": {
        "r": ["/usr/share/fonts/opentype/urw-base35/P052-Roman.otf", "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf"],
        "b": ["/usr/share/fonts/opentype/urw-base35/P052-Bold.otf", "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf"],
        "i": ["/usr/share/fonts/opentype/urw-base35/P052-Italic.otf", "/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf"],
        "bi": ["/usr/share/fonts/opentype/urw-base35/P052-BoldItalic.otf", "/usr/share/fonts/truetype/liberation/LiberationSerif-BoldItalic.ttf"],
    },
    "palatino": {
        "r": ["/usr/share/fonts/opentype/urw-base35/P052-Roman.otf", "/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf"],
        "b": ["/usr/share/fonts/opentype/urw-base35/P052-Bold.otf", "/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf"],
        "i": ["/usr/share/fonts/opentype/urw-base35/P052-Italic.otf", "/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf"],
        "bi": ["/usr/share/fonts/opentype/urw-base35/P052-BoldItalic.otf", "/usr/share/fonts/truetype/liberation/LiberationSerif-BoldItalic.ttf"],
    },
    "mono": {
        "r": ["/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf"],
        "b": ["/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf"],
        "i": ["/usr/share/fonts/truetype/liberation/LiberationMono-Italic.ttf"],
        "bi": ["/usr/share/fonts/truetype/liberation/LiberationMono-BoldItalic.ttf"],
    },
    "dejavu_mono": {
        "r": ["/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"],
        "b": ["/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"],
        "i": ["/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Oblique.ttf"],
        "bi": ["/usr/share/fonts/truetype/dejavu/DejaVuSansMono-BoldOblique.ttf"],
    },
    "script": {
        "r": ["/usr/share/fonts/opentype/urw-base35/Z003-MediumItalic.otf", "/usr/share/fonts/opentype/urw-base35/P052-Italic.otf"],
        "b": ["/usr/share/fonts/opentype/urw-base35/Z003-MediumItalic.otf", "/usr/share/fonts/opentype/urw-base35/P052-BoldItalic.otf"],
        "i": ["/usr/share/fonts/opentype/urw-base35/Z003-MediumItalic.otf", "/usr/share/fonts/opentype/urw-base35/P052-Italic.otf"],
        "bi": ["/usr/share/fonts/opentype/urw-base35/Z003-MediumItalic.otf", "/usr/share/fonts/opentype/urw-base35/P052-BoldItalic.otf"],
    },
}

_FONT_PATH_CACHE: dict[tuple[str, bool, bool], str | None] = {}
_BUILTIN_FALLBACK = {
    ("sans", False, False): "helv",
    ("sans", True, False): "hebo",
    ("sans", False, True): "heit",
    ("sans", True, True): "hebi",
    ("serif", False, False): "tiro",
    ("serif", True, False): "tibo",
    ("serif", False, True): "tiit",
    ("serif", True, True): "tibi",
    ("mono", False, False): "cour",
    ("mono", True, False): "cobo",
    ("mono", False, True): "coit",
    ("mono", True, True): "cobi",
}


def resolve_font_file(font_id: str, bold: bool = False, italic: bool = False) -> str | None:
    key = (font_id, bool(bold), bool(italic))
    if key in _FONT_PATH_CACHE:
        return _FONT_PATH_CACHE[key]
    style = "bi" if (bold and italic) else ("b" if bold else ("i" if italic else "r"))
    entry = FONT_FILE_MAP.get(font_id) or FONT_FILE_MAP["sans"]
    candidates = entry.get(style) or entry.get("r") or []
    found = None
    for path in candidates:
        if os.path.isfile(path):
            found = path
            break
    _FONT_PATH_CACHE[key] = found
    return found


# ---------------------------------------------------------------------------
# System font scanner (fc-list) for exact matching of any PDF font name
# ---------------------------------------------------------------------------

_SYSTEM_FONT_INDEX: dict[str, dict[str, str]] | None = None
_SYSTEM_FONT_LOCK = threading.Lock()


def _norm_font_key(name: str) -> str:
    """Normalize a font name/family into a comparable alphanumeric key."""
    s = re.sub(r"^[A-Z]{6}\+", "", name or "")
    s = re.sub(r"(?i)\b(regular|roman|book|normal|medium|semibold|demibold|demi|bold|black|heavy|light|thin|extralight|italic|oblique|slant|bolditalic|bd|it|mt|ps|std|pro|lt|rg)\b", " ", s)
    s = re.sub(r"[^a-z0-9]+", "", s.lower())
    return s


def _get_system_font_index() -> dict[str, dict[str, str]]:
    """Index all installed TTF/OTF system fonts (including ~/.local/share/fonts)."""
    global _SYSTEM_FONT_INDEX
    if _SYSTEM_FONT_INDEX is not None:
        return _SYSTEM_FONT_INDEX
    with _SYSTEM_FONT_LOCK:
        if _SYSTEM_FONT_INDEX is not None:
            return _SYSTEM_FONT_INDEX
        index: dict[str, dict[str, str]] = {}
        try:
            proc = subprocess.run(
                ["fc-list", "--format=%{family}|%{style}|%{file}\n"],
                capture_output=True, text=True, timeout=5, check=False,
            )
            for line in proc.stdout.splitlines():
                parts = line.split("|", 2)
                if len(parts) != 3:
                    continue
                fams_raw, style_raw, fpath = parts
                fpath = fpath.strip()
                if not fpath.lower().endswith((".ttf", ".otf")):
                    continue
                if "variable" in fpath.lower() or "[" in os.path.basename(fpath):
                    # Skip variable fonts in favor of static TTF/OTF when possible
                    continue
                if not os.path.isfile(fpath):
                    continue
                sl = style_raw.lower()
                is_b = any(k in sl for k in ("bold", "black", "heavy", "demi", "semibold"))
                is_i = any(k in sl for k in ("italic", "oblique", "slant"))
                slot = "bi" if (is_b and is_i) else ("b" if is_b else ("i" if is_i else "r"))
                for fam in fams_raw.split(","):
                    fk = _norm_font_key(fam.strip())
                    if not fk:
                        continue
                    bucket = index.setdefault(fk, {})
                    # Prefer Liberation/DejaVu/Ubuntu/P052 if duplicate slot exists
                    existing = bucket.get(slot)
                    if not existing or ("msttcorefonts" in existing.lower() and "msttcorefonts" not in fpath.lower()):
                        bucket[slot] = fpath
        except Exception:
            pass
        _SYSTEM_FONT_INDEX = index
        return index


def match_system_font_by_name(raw_name: str, bold: bool = False, italic: bool = False) -> str | None:
    """Find the closest installed TTF/OTF on this Linux PC matching a PDF's exact font name."""
    clean = re.sub(r"^[A-Z]{6}\+", "", raw_name or "").strip()
    low = clean.lower()
    # Map standard PDF Base-14 aliases directly to clean metric-compatible system fonts
    base14_aliases = {
        "helvetica": "sans",
        "arial": "sans",
        "arialmt": "sans",
        "times": "serif",
        "timesroman": "serif",
        "timesnewroman": "serif",
        "courier": "mono",
        "couriernew": "mono",
    }
    nk = _norm_font_key(clean)
    if nk in base14_aliases:
        return resolve_font_file(base14_aliases[nk], bold, italic)
    # Try direct exact family lookup in fc-list index
    idx = _get_system_font_index()
    style_order = (
        ["bi", "b", "i", "r"] if (bold and italic)
        else ["b", "r", "bi", "i"] if bold
        else ["i", "r", "bi", "b"] if italic
        else ["r", "b", "i", "bi"]
    )
    if nk in idx:
        bucket = idx[nk]
        for s in style_order:
            if s in bucket:
                return bucket[s]
    # Also try stripping trailing digits or style suffixes joined without spaces (e.g. 'UbuntuRegular' / 'RobotoBold')
    stripped = re.sub(r"(regular|roman|book|normal|medium|semibold|demibold|bolditalic|bold|italic|oblique|light|thin|black|heavy|mt|ps|std|pro)+$", "", low)
    stripped_k = re.sub(r"[^a-z0-9]+", "", stripped)
    if stripped_k and stripped_k in idx:
        bucket = idx[stripped_k]
        for s in style_order:
            if s in bucket:
                return bucket[s]
    # Prefix match for compound names like 'NotoSansDisplay' -> 'NotoSans'
    if len(stripped_k) >= 4:
        for fk, bucket in idx.items():
            if fk == stripped_k or (len(fk) >= 5 and stripped_k.startswith(fk)):
                for s in style_order:
                    if s in bucket:
                        return bucket[s]
    return None


def _clean_display_font_name(raw_name: str) -> str:
    clean = re.sub(r"^[A-Z]{6}\+", "", raw_name or "").strip()
    clean = re.sub(r"[-_]+", " ", clean)
    clean = re.sub(r"\s+", " ", clean).strip()
    # Shorten trailing verbose descriptors
    clean = re.sub(r"(?i)\b(mt|ps|psmt|std|regular|roman)\b$", "", clean).strip()
    return clean or "PDF Font"


def _font_buffer_has_clean_latin(buf: bytes) -> bool:
    """Return True if an embedded PDF font buffer has real Unicode mappings (not stripped subset)."""
    if not buf or len(buf) < 256:
        return False
    try:
        fo = fitz.Font(fontbuffer=buf)
        # Verify common ASCII letters & space actually map to non-zero glyph IDs
        return all(fo.has_glyph(ord(ch)) > 0 for ch in (" ", "A", "E", "a", "e", "o", "0"))
    except Exception:
        return False


def _font_buffer_covers_text(buf: bytes, text: str) -> bool:
    """Check whether every non-control character in text has a glyph in the embedded font buffer."""
    if not buf:
        return False
    try:
        fo = fitz.Font(fontbuffer=buf)
        for ch in text:
            if ch in ("\n", "\r", "\t"):
                continue
            if fo.has_glyph(ord(ch)) <= 0:
                return False
        return True
    except Exception:
        return False


def classify_pdf_font(raw_name: str, flags: int = 0) -> dict[str, Any]:
    """Normalize a PDF font name (e.g. 'ABCDEF+Arial-BoldMT') into a Clearpage font entry."""
    clean = re.sub(r"^[A-Z]{6}\+", "", raw_name or "").strip()
    low = clean.lower()

    is_bold = bool(flags & (1 << 4)) or any(k in low for k in ("bold", "black", "heavy", "demi", "semibold", "-bd", "medi"))
    is_italic = bool(flags & (1 << 1)) or any(k in low for k in ("italic", "oblique", "-it", "slant"))
    is_mono = bool(flags & (1 << 3)) or any(k in low for k in ("mono", "courier", "consolas", "menlo", "inconsolata", "sourcecode", "cour"))
    is_serif = bool(flags & (1 << 2)) or any(k in low for k in ("times", "serif", "georgia", "garamond", "palatino", "bookman", "cambria", "baskerville", "minion", "p052", "c059", "roman"))

    if "lato" in low:
        fid = "lato"
    elif "georgia" in low:
        fid = "georgia"
    elif "palatino" in low or "p052" in low or "palladio" in low:
        fid = "palatino"
    elif "ubuntu" in low:
        fid = "ubuntu"
    elif "trebuchet" in low:
        fid = "trebuchet"
    elif "verdana" in low:
        fid = "verdana"
    elif "dejavusansmono" in low:
        fid = "dejavu_mono"
    elif "dejavusans" in low:
        fid = "dejavu_sans"
    elif "chancery" in low or "z003" in low or "script" in low or "brush" in low:
        fid = "script"
    elif is_mono:
        fid = "mono"
    elif is_serif:
        fid = "serif"
    elif "arial" in low or "helvetica" in low or "nimbus" in low:
        fid = "arial"
    else:
        fid = "sans"

    cat = next((c for c in FONT_CATALOG if c["id"] == fid), FONT_CATALOG[0])
    return {
        "fontId": fid,
        "fontName": clean or "Helvetica",
        "cssFamily": cat["css"],
        "bold": is_bold,
        "italic": is_italic,
    }


def int_color_to_hex(color_int: int) -> str:
    try:
        c = int(color_int)
        r = (c >> 16) & 255
        g = (c >> 8) & 255
        b = c & 255
        return f"#{r:02x}{g:02x}{b:02x}"
    except Exception:
        return "#1f1f1f"


def hex_to_rgb01(hex_color: str | None) -> tuple[float, float, float]:
    if not hex_color:
        return (0.0, 0.0, 0.0)
    h = hex_color.strip().lstrip("#")
    if len(h) == 3:
        h = "".join(ch * 2 for ch in h)
    if len(h) != 6:
        return (0.0, 0.0, 0.0)
    try:
        return (int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0)
    except ValueError:
        return (0.0, 0.0, 0.0)


def hex_to_rgb255(hex_color: str | None) -> tuple[int, int, int]:
    r, g, b = hex_to_rgb01(hex_color)
    return (int(round(r * 255)), int(round(g * 255)), int(round(b * 255)))


def _color_distance(c1: tuple[int, int, int], c2: tuple[int, int, int]) -> float:
    return math.sqrt((c1[0] - c2[0]) ** 2 + (c1[1] - c2[1]) ** 2 + (c1[2] - c2[2]) ** 2)


def _sample_bg_color(img: Image.Image, bbox: list[float], fg_hex: str, scale: float) -> str:
    """Sample the median border pixel color just outside a text bbox to match tinted backgrounds."""
    w, h = img.size
    x0 = int(bbox[0] * scale)
    y0 = int(bbox[1] * scale)
    x1 = int(math.ceil(bbox[2] * scale))
    y1 = int(math.ceil(bbox[3] * scale))
    pad = max(2, int(round(2.5 * scale)))
    fg = hex_to_rgb255(fg_hex)

    pixels: list[tuple[int, int, int]] = []
    # Sample top and bottom strips
    for y in (max(0, y0 - pad), min(h - 1, y1 + pad)):
        step = max(1, (x1 - x0) // 16)
        for x in range(max(0, x0), min(w, x1 + 1), step):
            p = img.getpixel((x, y))
            pixels.append((p[0], p[1], p[2]))
    # Sample left and right strips
    for x in (max(0, x0 - pad), min(w - 1, x1 + pad)):
        step = max(1, (y1 - y0) // 8)
        for y in range(max(0, y0), min(h, y1 + 1), step):
            p = img.getpixel((x, y))
            pixels.append((p[0], p[1], p[2]))

    if not pixels:
        return "#ffffff"

    # Prefer pixels distinct from foreground text color
    bg_candidates = [p for p in pixels if _color_distance(p, fg) > 40]
    pool = bg_candidates if len(bg_candidates) >= max(3, len(pixels) // 4) else pixels

    # Quantize slightly to find dominant mode (handles anti-aliasing nicely)
    buckets: dict[tuple[int, int, int], list[tuple[int, int, int]]] = {}
    for p in pool:
        key = (p[0] // 8, p[1] // 8, p[2] // 8)
        buckets.setdefault(key, []).append(p)
    best = max(buckets.values(), key=len)
    avg_r = sum(p[0] for p in best) // len(best)
    avg_g = sum(p[1] for p in best) // len(best)
    avg_b = sum(p[2] for p in best) // len(best)

    # Snap near-white cleanly to pure white
    if avg_r >= 249 and avg_g >= 249 and avg_b >= 249:
        return "#ffffff"
    return f"#{avg_r:02x}{avg_g:02x}{avg_b:02x}"


# ---------------------------------------------------------------------------
# Document Store with LRU Render Cache
# ---------------------------------------------------------------------------

class ManagedDocument:
    def __init__(self, doc_id: str, filename: str, raw_bytes: bytes, source_path: str | None = None):
        self.doc_id = doc_id
        self.filename = filename
        self.source_path = source_path
        self.lock = threading.RLock()
        self.doc: fitz.Document = fitz.open(stream=raw_bytes, filetype="pdf")
        self.raw_bytes = raw_bytes
        self.created_at = time.time()
        self.updated_at = time.time()
        self.page_uids: list[str] = [uuid.uuid4().hex[:10] for _ in range(len(self.doc))]
        self.text_cache: dict[int, dict[str, Any]] = {}
        self.form_cache: dict[int, list[dict[str, Any]]] = {}
        # Extracted / matched fonts from THIS PDF for pixel-accurate editing & Add Text matching
        self.doc_fonts: dict[str, dict[str, Any]] = {}
        self.raw_font_to_id: dict[str, str] = {}
        self.default_doc_font: dict[str, Any] = {"fontId": "sans", "fontSize": 12, "color": "#1f1f1f"}
        self._index_document_fonts()

    def _index_document_fonts(self):
        """Extract usable embedded PDF fonts or map exact system font files for every font in this PDF."""
        seen_xrefs: set[int] = set()
        seen_keys: dict[str, str] = {}
        raw_fonts_found: list[tuple[int, str, str, bytes]] = []

        for pi in range(min(len(self.doc), 40)):
            try:
                for f in self.doc[pi].get_fonts(full=True) or []:
                    xref = int(f[0])
                    if xref in seen_xrefs:
                        continue
                    seen_xrefs.add(xref)
                    base_name = f[3] or f[4] or ""
                    try:
                        ex_base, ext, ftype, buf = self.doc.extract_font(xref)
                    except Exception:
                        ex_base, ext, ftype, buf = base_name, "", "", b""
                    raw_fonts_found.append((xref, ex_base or base_name, (ext or "").lower(), buf or b""))
            except Exception:
                continue

        # Sort so embedded complete fonts appear first, keeping the list clean & deduplicated
        counter = 0
        for xref, raw_name, ext, buf in raw_fonts_found:
            clean = re.sub(r"^[A-Z]{6}\+", "", raw_name or "").strip()
            if not clean:
                continue
            low = clean.lower()
            is_bold = any(k in low for k in ("bold", "black", "heavy", "demi", "semibold", "-bd"))
            is_italic = any(k in low for k in ("italic", "oblique", "-it", "slant"))
            dedup_key = f"{_norm_font_key(clean)}_{'b' if is_bold else ''}{'i' if is_italic else ''}"
            if dedup_key in seen_keys:
                self.raw_font_to_id[clean] = seen_keys[dedup_key]
                self.raw_font_to_id[raw_name] = seen_keys[dedup_key]
                continue

            finfo = classify_pdf_font(clean, 0)
            source = "fallback"
            font_bytes: bytes | None = None
            font_path: str | None = None
            mime = "font/ttf"
            font_ext = "ttf"

            # 1) Try using the ACTUAL embedded font binary ONLY if it is NOT a subsetted font
            # (subsetted PDF fonts carry a 'ABCDEF+' prefix and often have blank/missing glyph outlines!)
            is_subset = bool(re.match(r"^[A-Z]{6}\+", raw_name or ""))
            if (not is_subset) and ext in ("ttf", "otf") and len(buf) >= 35000 and _font_buffer_has_clean_latin(buf):
                source = "embedded"
                font_bytes = buf
                font_ext = ext
                mime = "font/otf" if ext == "otf" else "font/ttf"
            else:
                # 2) Otherwise match exact family name to a real font file installed on this Linux PC
                matched_path = match_system_font_by_name(clean, is_bold, is_italic)
                if matched_path and os.path.isfile(matched_path):
                    source = "system"
                    font_path = matched_path
                    font_ext = "otf" if matched_path.lower().endswith(".otf") else "ttf"
                    mime = "font/otf" if font_ext == "otf" else "font/ttf"
                else:
                    # 3) Final fallback to metric-compatible Liberation/DejaVu system font
                    fb_path = resolve_font_file(finfo["fontId"], is_bold, is_italic)
                    if fb_path and os.path.isfile(fb_path):
                        source = "matched"
                        font_path = fb_path
                        font_ext = "otf" if fb_path.lower().endswith(".otf") else "ttf"
                        mime = "font/otf" if font_ext == "otf" else "font/ttf"

            if not font_bytes and not font_path:
                continue

            fid = f"pdf_{counter}"
            counter += 1
            seen_keys[dedup_key] = fid
            self.raw_font_to_id[clean] = fid
            self.raw_font_to_id[raw_name] = fid
            # Also map without spaces/hyphens for flexible span name matching
            self.raw_font_to_id[f"{_norm_font_key(clean)}_{'b' if is_bold else ''}{'i' if is_italic else ''}"] = fid

            display = _clean_display_font_name(clean)
            if is_bold and "bold" not in display.lower():
                display += " Bold"
            if is_italic and "italic" not in display.lower():
                display += " Italic"

            self.doc_fonts[fid] = {
                "id": fid,
                "xref": xref,
                "label": f"{display} (PDF)",
                "rawName": clean,
                "family": finfo["fontId"],
                "fallbackFontId": finfo["fontId"],
                "cssFamily": f"'cp_{self.doc_id}_{fid}', {finfo['cssFamily']}",
                "webFamily": f"cp_{self.doc_id}_{fid}",
                "bold": is_bold,
                "italic": is_italic,
                "source": source,
                "mime": mime,
                "ext": font_ext,
                "fontBytes": font_bytes,
                "fontPath": font_path,
                "url": f"/api/docs/{self.doc_id}/fonts/{fid}",
            }

        # Detect the document's dominant body font (by character count on first 3 pages)
        style_scores: dict[tuple[str, float, str], int] = {}
        for pi in range(min(len(self.doc), 3)):
            try:
                raw = self.doc[pi].get_text("dict")
                for block in raw.get("blocks", []):
                    if block.get("type") != 0:
                        continue
                    for line in block.get("lines", []):
                        for sp in line.get("spans", []):
                            txt = (sp.get("text") or "").strip()
                            if len(txt) < 2:
                                continue
                            fsize = round(float(sp.get("size", 12.0)), 1)
                            if fsize < 6 or fsize > 26:
                                continue  # Ignore giant titles / microscopic footnotes
                            fid = self.lookup_doc_font_id(sp.get("font", ""), sp.get("flags", 0))
                            if not fid:
                                fid = classify_pdf_font(sp.get("font", ""), sp.get("flags", 0))["fontId"]
                            col = int_color_to_hex(sp.get("color", 0))
                            key = (fid, fsize, col)
                            style_scores[key] = style_scores.get(key, 0) + len(txt)
            except Exception:
                continue

        if style_scores:
            (best_fid, best_size, best_col), _ = max(style_scores.items(), key=lambda kv: kv[1])
            self.default_doc_font = {"fontId": best_fid, "fontSize": best_size, "color": best_col}
        elif self.doc_fonts:
            first_fid = next(iter(self.doc_fonts))
            self.default_doc_font = {"fontId": first_fid, "fontSize": 12, "color": "#1f1f1f"}

    def lookup_doc_font_id(self, raw_span_font: str, flags: int = 0) -> str | None:
        if not raw_span_font:
            return None
        clean = re.sub(r"^[A-Z]{6}\+", "", raw_span_font).strip()
        if raw_span_font in self.raw_font_to_id:
            return self.raw_font_to_id[raw_span_font]
        if clean in self.raw_font_to_id:
            return self.raw_font_to_id[clean]
        is_bold = bool(flags & (1 << 4)) or any(k in clean.lower() for k in ("bold", "black", "heavy", "demi", "semibold", "-bd"))
        is_italic = bool(flags & (1 << 1)) or any(k in clean.lower() for k in ("italic", "oblique", "-it", "slant"))
        nk = f"{_norm_font_key(clean)}_{'b' if is_bold else ''}{'i' if is_italic else ''}"
        if nk in self.raw_font_to_id:
            return self.raw_font_to_id[nk]
        # Base family fallback
        base_k = _norm_font_key(clean)
        for fk, fid in self.raw_font_to_id.items():
            if _norm_font_key(fk) == base_k:
                return fid
        return None

    def public_doc_fonts(self) -> list[dict[str, Any]]:
        out = []
        for f in self.doc_fonts.values():
            out.append({
                "id": f["id"],
                "label": f["label"],
                "rawName": f["rawName"],
                "webFamily": f["webFamily"],
                "css": f["cssFamily"],
                "bold": f["bold"],
                "italic": f["italic"],
                "source": f["source"],
                "url": f["url"],
                "fallbackFontId": f["fallbackFontId"],
            })
        return out

    def get_doc_font_binary(self, font_id: str) -> tuple[bytes, str] | None:
        entry = self.doc_fonts.get(font_id)
        if not entry:
            return None
        if entry.get("fontBytes"):
            return (entry["fontBytes"], entry["mime"])
        if entry.get("fontPath") and os.path.isfile(entry["fontPath"]):
            return (Path(entry["fontPath"]).read_bytes(), entry["mime"])
        return None

    def close(self):
        with self.lock:
            try:
                self.doc.close()
            except Exception:
                pass


class DocumentStore:
    def __init__(self, max_docs: int = 12, max_render_cache: int = 96):
        self.docs: OrderedDict[str, ManagedDocument] = OrderedDict()
        self.render_cache: OrderedDict[tuple[str, int, int, int], bytes] = OrderedDict()
        self.max_docs = max_docs
        self.max_render_cache = max_render_cache
        self.lock = threading.RLock()

    def create_blank(self, width: float = 612, height: float = 792, pages: int = 1, filename: str = "Untitled.pdf") -> ManagedDocument:
        d = fitz.open()
        for _ in range(max(1, min(pages, 50))):
            d.new_page(width=width, height=height)
        buf = d.tobytes(garbage=1, deflate=True)
        d.close()
        return self.load_bytes(buf, filename=filename)

    def load_bytes(self, raw_bytes: bytes, filename: str = "document.pdf", source_path: str | None = None) -> ManagedDocument:
        doc_id = uuid.uuid4().hex[:12]
        managed = ManagedDocument(doc_id, filename, raw_bytes, source_path)
        with self.lock:
            while len(self.docs) >= self.max_docs:
                old_id, old_doc = self.docs.popitem(last=False)
                self._evict_render_cache(old_id)
                old_doc.close()
            self.docs[doc_id] = managed
        return managed

    def get(self, doc_id: str) -> ManagedDocument:
        with self.lock:
            if doc_id not in self.docs:
                raise KeyError(f"Document {doc_id} not found")
            self.docs.move_to_end(doc_id)
            return self.docs[doc_id]

    def _evict_render_cache(self, doc_id: str):
        keys = [k for k in self.render_cache if k[0] == doc_id]
        for k in keys:
            self.render_cache.pop(k, None)

    def _cache_get(self, key: tuple[str, int, int, int]) -> bytes | None:
        with self.lock:
            val = self.render_cache.get(key)
            if val is not None:
                self.render_cache.move_to_end(key)
            return val

    def _cache_put(self, key: tuple[str, int, int, int], data: bytes):
        with self.lock:
            while len(self.render_cache) >= self.max_render_cache:
                self.render_cache.popitem(last=False)
            self.render_cache[key] = data

    def get_metadata(self, doc_id: str) -> dict[str, Any]:
        md = self.get(doc_id)
        with md.lock:
            pages = []
            for i in range(len(md.doc)):
                p = md.doc[i]
                r = p.rect
                pages.append({
                    "index": i,
                    "uid": md.page_uids[i],
                    "width": round(r.width, 2),
                    "height": round(r.height, 2),
                    "rotation": p.rotation,
                })
            # Extract bookmarks/outline safely
            toc = []
            try:
                for item in md.doc.get_toc(simple=True):
                    if len(item) >= 3:
                        toc.append({"level": item[0], "title": item[1], "page": max(0, item[2] - 1)})
            except Exception:
                pass
            meta = md.doc.metadata or {}
            return {
                "docId": md.doc_id,
                "filename": md.filename,
                "sourcePath": md.source_path,
                "pageCount": len(pages),
                "pages": pages,
                "toc": toc,
                "title": meta.get("title") or "",
                "author": meta.get("author") or "",
                "isEncrypted": md.doc.is_encrypted,
                "fonts": FONT_CATALOG,
                "docFonts": md.public_doc_fonts(),
                "defaultDocFont": md.default_doc_font,
            }

    def render_page_png(self, doc_id: str, page_index: int, zoom: float = 1.5, rotation_delta: int = 0) -> bytes:
        md = self.get(doc_id)
        zoom = max(0.15, min(zoom, 4.0))
        zoom_key = int(round(zoom * 100))
        rot_key = rotation_delta % 360
        cache_key = (doc_id, page_index, zoom_key, rot_key)
        cached = self._cache_get(cache_key)
        if cached is not None:
            return cached
        with md.lock:
            if page_index < 0 or page_index >= len(md.doc):
                raise IndexError("Page index out of range")
            page = md.doc[page_index]
            mat = fitz.Matrix(zoom, zoom)
            if rot_key:
                mat = mat.prerotate(rot_key)
            pix = page.get_pixmap(matrix=mat, alpha=False)
            data = pix.tobytes("png")
        self._cache_put(cache_key, data)
        return data

    def extract_page_content(self, doc_id: str, page_index: int) -> dict[str, Any]:
        """Extract editable text lines, spans, words, sampled bg colors, and existing AcroForm fields."""
        md = self.get(doc_id)
        with md.lock:
            if page_index in md.text_cache:
                return md.text_cache[page_index]
            if page_index < 0 or page_index >= len(md.doc):
                raise IndexError("Page index out of range")

            page = md.doc[page_index]
            rect = page.rect
            sample_scale = 1.0
            sample_pix = page.get_pixmap(matrix=fitz.Matrix(sample_scale, sample_scale), alpha=False)
            sample_img = Image.frombytes("RGB", [sample_pix.width, sample_pix.height], sample_pix.samples)

            flags = fitz.TEXT_PRESERVE_WHITESPACE | fitz.TEXT_PRESERVE_LIGATURES
            raw = page.get_text("dict", flags=flags)
            raw_words = page.get_text("words") or []

            lines_out: list[dict[str, Any]] = []
            spans_out: list[dict[str, Any]] = []
            line_counter = 0
            span_counter = 0

            for block in raw.get("blocks", []):
                if block.get("type") != 0:
                    continue
                for line in block.get("lines", []):
                    l_dir = line.get("dir", (1.0, 0.0))
                    # Compute rotation angle in degrees
                    angle = round(math.degrees(math.atan2(l_dir[1], l_dir[0])), 2)
                    line_spans = []
                    line_text_parts = []
                    for sp in line.get("spans", []):
                        txt = sp.get("text", "")
                        if not txt or not txt.strip():
                            if line_spans and txt:
                                line_text_parts.append(txt)
                            continue
                        sbbox = [round(v, 2) for v in sp["bbox"]]
                        if sbbox[2] - sbbox[0] < 0.5 or sbbox[3] - sbbox[1] < 0.5:
                            continue
                        origin = [round(v, 2) for v in sp.get("origin", (sbbox[0], sbbox[3] - 1))]
                        finfo = classify_pdf_font(sp.get("font", ""), sp.get("flags", 0))
                        doc_fid = md.lookup_doc_font_id(sp.get("font", ""), sp.get("flags", 0))
                        doc_font_entry = md.doc_fonts.get(doc_fid) if doc_fid else None
                        color_hex = int_color_to_hex(sp.get("color", 0))
                        bg_hex = _sample_bg_color(sample_img, sbbox, color_hex, sample_scale)
                        fsize = round(float(sp.get("size", 11.0)), 2)

                        span_id = f"p{page_index}_s{span_counter}"
                        span_counter += 1
                        span_obj = {
                            "id": span_id,
                            "lineId": f"p{page_index}_l{line_counter}",
                            "text": txt,
                            "bbox": sbbox,
                            "origin": origin,
                            "fontSize": fsize,
                            "color": color_hex,
                            "bgColor": bg_hex,
                            "fontId": doc_fid if doc_font_entry else finfo["fontId"],
                            "fallbackFontId": finfo["fontId"],
                            "fontName": finfo["fontName"],
                            "fontSource": doc_font_entry["source"] if doc_font_entry else "fallback",
                            "cssFamily": doc_font_entry["cssFamily"] if doc_font_entry else finfo["cssFamily"],
                            "bold": finfo["bold"],
                            "italic": finfo["italic"],
                            "angle": angle,
                        }
                        line_spans.append(span_obj)
                        spans_out.append(span_obj)
                        line_text_parts.append(txt)

                    if not line_spans:
                        continue

                    # Combine into a full line object for seamless Sejda-style line editing
                    lx0 = min(s["bbox"][0] for s in line_spans)
                    ly0 = min(s["bbox"][1] for s in line_spans)
                    lx1 = max(s["bbox"][2] for s in line_spans)
                    ly1 = max(s["bbox"][3] for s in line_spans)
                    primary = max(line_spans, key=lambda s: len(s["text"].strip()))
                    full_text = "".join(line_text_parts)
                    # Also handle slight horizontal gap between separate spans cleanly
                    rebuilt = []
                    prev_s = None
                    for s in line_spans:
                        if prev_s is not None:
                            gap = s["bbox"][0] - prev_s["bbox"][2]
                            if gap > max(1.5, primary["fontSize"] * 0.18) and not prev_s["text"].endswith(" ") and not s["text"].startswith(" "):
                                rebuilt.append(" ")
                        rebuilt.append(s["text"])
                        prev_s = s
                    clean_line_text = "".join(rebuilt)
                    line_bg = _sample_bg_color(sample_img, [lx0, ly0, lx1, ly1], primary["color"], sample_scale)

                    lines_out.append({
                        "id": f"p{page_index}_l{line_counter}",
                        "text": clean_line_text,
                        "bbox": [round(lx0, 2), round(ly0, 2), round(lx1, 2), round(ly1, 2)],
                        "origin": primary["origin"],
                        "fontSize": primary["fontSize"],
                        "color": primary["color"],
                        "bgColor": line_bg,
                        "fontId": primary["fontId"],
                        "fontName": primary["fontName"],
                        "cssFamily": primary["cssFamily"],
                        "bold": primary["bold"],
                        "italic": primary["italic"],
                        "angle": angle,
                        "spans": [s["id"] for s in line_spans],
                        "spanCount": len(line_spans),
                    })
                    line_counter += 1

            # Extract clickable words aligned with their nearest span style
            words_out: list[dict[str, Any]] = []
            for wi, w in enumerate(raw_words):
                wx0, wy0, wx1, wy1, wtxt = w[0], w[1], w[2], w[3], w[4]
                if not wtxt or not wtxt.strip():
                    continue
                wcx = (wx0 + wx1) / 2
                wcy = (wy0 + wy1) / 2
                match = None
                for sp in spans_out:
                    b = sp["bbox"]
                    if b[0] - 1 <= wcx <= b[2] + 1 and b[1] - 1 <= wcy <= b[3] + 1:
                        match = sp
                        break
                if match is None:
                    # Fallback nearest vertical overlap
                    for sp in spans_out:
                        b = sp["bbox"]
                        if b[1] - 2 <= wcy <= b[3] + 2:
                            match = sp
                            break
                if match is None:
                    continue
                words_out.append({
                    "id": f"p{page_index}_w{wi}",
                    "text": wtxt,
                    "bbox": [round(wx0, 2), round(wy0, 2), round(wx1, 2), round(wy1, 2)],
                    "origin": [round(wx0, 2), round(match["origin"][1], 2)],
                    "fontSize": match["fontSize"],
                    "color": match["color"],
                    "bgColor": match["bgColor"],
                    "fontId": match["fontId"],
                    "fontName": match["fontName"],
                    "cssFamily": match["cssFamily"],
                    "bold": match["bold"],
                    "italic": match["italic"],
                    "angle": match["angle"],
                })

            # Extract existing AcroForm widgets
            forms_out: list[dict[str, Any]] = []
            try:
                for widget in page.widgets() or []:
                    wrect = widget.rect
                    ftype = widget.field_type_string or "Text"
                    forms_out.append({
                        "id": f"p{page_index}_f_{widget.xref}",
                        "xref": widget.xref,
                        "name": widget.field_name or "",
                        "type": ftype,
                        "value": widget.field_value or "",
                        "bbox": [round(wrect.x0, 2), round(wrect.y0, 2), round(wrect.x1, 2), round(wrect.y1, 2)],
                        "choices": list(widget.choice_values) if widget.choice_values else [],
                    })
            except Exception:
                pass

            # Extract existing links
            links_out: list[dict[str, Any]] = []
            try:
                for lk in page.get_links() or []:
                    if lk.get("uri") and lk.get("from"):
                        lr = lk["from"]
                        links_out.append({
                            "bbox": [round(lr.x0, 2), round(lr.y0, 2), round(lr.x1, 2), round(lr.y1, 2)],
                            "uri": lk["uri"],
                        })
            except Exception:
                pass

            # Check whether page has raster images (helps detect scanned PDFs)
            image_count = 0
            try:
                image_count = len(page.get_images(full=False))
            except Exception:
                pass

            result = {
                "pageIndex": page_index,
                "width": round(rect.width, 2),
                "height": round(rect.height, 2),
                "rotation": page.rotation,
                "isScannedLikely": len(lines_out) == 0 and image_count > 0,
                "lines": lines_out,
                "spans": spans_out,
                "words": words_out,
                "forms": forms_out,
                "links": links_out,
            }
            md.text_cache[page_index] = result
            return result

    def search_document(self, doc_id: str, query: str, case_sensitive: bool = False) -> list[dict[str, Any]]:
        """Fast full-document text search returning exact bbox hits per page."""
        q = query or ""
        if not q:
            return []
        md = self.get(doc_id)
        results = []
        flags = 0 if case_sensitive else 1  # PyMuPDF handles case-insensitive search by default
        with md.lock:
            for pi in range(len(md.doc)):
                page = md.doc[pi]
                rects = page.search_for(q)
                if not rects:
                    continue
                for ri, r in enumerate(rects):
                    # Filter case sensitivity explicitly when requested
                    snippet = page.get_text("text", clip=r + (-18, -2, 18, 2)).replace("\n", " ").strip()
                    if case_sensitive:
                        exact = page.get_text("text", clip=r + (-1, -1, 1, 1)).strip()
                        if q not in exact and q not in snippet:
                            continue
                    results.append({
                        "pageIndex": pi,
                        "hitIndex": ri,
                        "bbox": [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)],
                        "snippet": snippet,
                    })
        return results

    def export_pdf(
        self,
        doc_id: str,
        page_plan: list[dict[str, Any]] | None,
        edits: list[dict[str, Any]] | None,
        form_values: dict[str, Any] | None = None,
        flatten_forms: bool = False,
        metadata: dict[str, str] | None = None,
    ) -> bytes:
        """
        Build a clean, real, spec-compliant exported PDF with:
        - Page reordering, rotation, duplication, blank insertion, deletion
        - True redaction & replacement of edited existing text (zero double-text!)
        - True redaction or cover whiteout
        - Vector added text, highlights, freehand ink, shapes, links, checkboxes
        - Crisp high-res transparent signatures & images (with rotation & opacity)
        - Updated AcroForm fields
        """
        md = self.get(doc_id)
        with md.lock:
            src = fitz.open(stream=md.raw_bytes, filetype="pdf")
            out = fitz.open()

            # Map original uid -> source index
            uid_to_idx = {uid: i for i, uid in enumerate(md.page_uids)}

            # Default plan preserves all pages as-is
            if not page_plan:
                page_plan = [
                    {"planId": f"orig_{i}", "sourceIndex": i, "sourceUid": md.page_uids[i], "rotationDelta": 0, "isBlank": False}
                    for i in range(len(src))
                ]

            plan_id_to_out_idx: dict[str, int] = {}
            orig_idx_to_out_indices: dict[int, list[int]] = {}

            for out_idx, spec in enumerate(page_plan):
                plan_id = spec.get("planId") or f"p_{out_idx}"
                plan_id_to_out_idx[plan_id] = out_idx
                rot_delta = int(spec.get("rotationDelta", 0)) % 360

                if spec.get("isBlank"):
                    w = float(spec.get("width", 612))
                    h = float(spec.get("height", 792))
                    np = out.new_page(width=w, height=h)
                    if rot_delta:
                        np.set_rotation(rot_delta)
                else:
                    src_idx = spec.get("sourceIndex")
                    if spec.get("sourceUid") in uid_to_idx:
                        src_idx = uid_to_idx[spec["sourceUid"]]
                    if src_idx is None or src_idx < 0 or src_idx >= len(src):
                        continue
                    out.insert_pdf(src, from_page=src_idx, to_page=src_idx)
                    np = out[-1]
                    if rot_delta:
                        np.set_rotation((np.rotation + rot_delta) % 360)
                    orig_idx_to_out_indices.setdefault(src_idx, []).append(out_idx)

            if len(out) == 0:
                out.new_page(width=612, height=792)

            # Group edits by output page index
            edits_by_page: dict[int, list[dict[str, Any]]] = {}
            for item in (edits or []):
                target_out = None
                if item.get("planId") in plan_id_to_out_idx:
                    target_out = plan_id_to_out_idx[item["planId"]]
                elif isinstance(item.get("pageIndex"), int):
                    pi = item["pageIndex"]
                    if pi in orig_idx_to_out_indices:
                        target_out = orig_idx_to_out_indices[pi][0]
                    elif 0 <= pi < len(out):
                        target_out = pi
                if target_out is not None and 0 <= target_out < len(out):
                    edits_by_page.setdefault(target_out, []).append(item)

            # Apply edits page by page
            for out_idx, page_edits in edits_by_page.items():
                page = out[out_idx]
                self._apply_page_edits(page, page_edits, md)

            # Apply existing AcroForm field updates
            if form_values:
                for page in out:
                    try:
                        for widget in page.widgets() or []:
                            key_name = widget.field_name or ""
                            key_xref = str(widget.xref)
                            val = None
                            if key_xref in form_values:
                                val = form_values[key_xref]
                            elif key_name in form_values:
                                val = form_values[key_name]
                            if val is not None:
                                if widget.field_type == fitz.PDF_WIDGET_TYPE_CHECKBOX:
                                    widget.field_value = bool(val)
                                else:
                                    widget.field_value = str(val)
                                widget.update()
                    except Exception:
                        pass

            if flatten_forms:
                try:
                    out.bake()
                except Exception:
                    pass

            if metadata:
                cur_meta = out.metadata or {}
                cur_meta.update({k: v for k, v in metadata.items() if v is not None})
                out.set_metadata(cur_meta)

            out_bytes = out.tobytes(garbage=4, deflate=True, clean=True)
            out.close()
            src.close()
            return out_bytes

    def _get_font_for_page(self, page: fitz.Page, font_id: str, bold: bool, italic: bool, cache: dict, md: ManagedDocument | None = None, text: str = "") -> str:
        # 1) If user selected/kept a font extracted from THIS PDF (e.g., "pdf_0"):
        if md and font_id and font_id.startswith("pdf_") and font_id in md.doc_fonts:
            entry = md.doc_fonts[font_id]
            # If user toggled Bold/Italic differently from the original face, check system style match first
            if bool(bold) == bool(entry["bold"]) and bool(italic) == bool(entry["italic"]):
                # Use EXACT embedded font buffer ONLY if every glyph in `text` exists in it
                if entry.get("fontBytes") and _font_buffer_covers_text(entry["fontBytes"], text):
                    ck = ("emb", font_id)
                    if ck in cache:
                        return cache[ck]
                    safe_name = f"cp_{font_id}"
                    try:
                        page.insert_font(fontname=safe_name, fontbuffer=entry["fontBytes"])
                        cache[ck] = safe_name
                        return safe_name
                    except Exception:
                        pass
                # Otherwise use the exact matched system font file (full Unicode coverage!)
                if entry.get("fontPath") and os.path.isfile(entry["fontPath"]):
                    ck = ("sys", entry["fontPath"])
                    if ck in cache:
                        return cache[ck]
                    safe_name = f"cp_{font_id}_sys"
                    try:
                        page.insert_font(fontname=safe_name, fontfile=entry["fontPath"])
                        cache[ck] = safe_name
                        return safe_name
                    except Exception:
                        pass
            else:
                # Try matching the bold/italic sibling of the SAME PDF font family on Linux!
                sib_path = match_system_font_by_name(entry["rawName"], bold, italic)
                if sib_path and os.path.isfile(sib_path):
                    ck = ("sib", sib_path)
                    if ck in cache:
                        return cache[ck]
                    safe_name = f"cp_{font_id}_{'b' if bold else ''}{'i' if italic else ''}"
                    try:
                        page.insert_font(fontname=safe_name, fontfile=sib_path)
                        cache[ck] = safe_name
                        return safe_name
                    except Exception:
                        pass
            # Fallback to the classified base family if subset font was missing a glyph
            font_id = entry.get("fallbackFontId") or "sans"

        key = (font_id or "sans", bool(bold), bool(italic))
        if key in cache:
            return cache[key]
        fpath = resolve_font_file(*key)
        if fpath:
            safe_name = f"cp_{key[0]}_{'b' if key[1] else ''}{'i' if key[2] else ''}"
            try:
                page.insert_font(fontname=safe_name, fontfile=fpath)
                cache[key] = safe_name
                return safe_name
            except Exception:
                pass
        # Fallback to PDF Base-14 built-in fonts
        base_group = "mono" if "mono" in key[0] else ("serif" if key[0] in ("serif", "georgia", "palatino", "script") else "sans")
        builtin = _BUILTIN_FALLBACK.get((base_group, key[1], key[2]), "helv")
        cache[key] = builtin
        return builtin

    def _apply_page_edits(self, page: fitz.Page, edits: list[dict[str, Any]], md: ManagedDocument | None = None):
        font_cache: dict[tuple[str, bool, bool], str] = {}

        # Phase 1a: True surgical redaction for edited existing text (preserves images & table borders!)
        text_edits = [e for e in edits if e.get("type") == "text_edit"]
        redacts = [e for e in edits if e.get("type") == "whiteout" and e.get("mode", "cover") == "redact"]

        if text_edits:
            did_te = False
            for te in text_edits:
                ob = te.get("origBbox")
                if ob and len(ob) == 4:
                    h = max(1.0, ob[3] - ob[1])
                    v_pad = min(0.8, h * 0.08)
                    rect = fitz.Rect(ob[0] - 0.5, ob[1] + v_pad, ob[2] + 0.5, ob[3] - v_pad)
                    page.add_redact_annot(rect, fill=None)
                    did_te = True
            if did_te:
                page.apply_redactions(
                    images=fitz.PDF_REDACT_IMAGE_NONE,
                    graphics=fitz.PDF_REDACT_LINE_ART_NONE,
                    text=fitz.PDF_REDACT_TEXT_REMOVE,
                )

        # Phase 1b: True permanent redaction for redact-mode whiteouts (wipes text, pixels & covered art)
        if redacts:
            for rd in redacts:
                r = fitz.Rect(rd["x"], rd["y"], rd["x"] + rd["w"], rd["y"] + rd["h"])
                fill_rgb = hex_to_rgb01(rd.get("color", "#000000"))
                page.add_redact_annot(r, fill=fill_rgb)
            page.apply_redactions(
                images=fitz.PDF_REDACT_IMAGE_PIXELS,
                graphics=fitz.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED,
                text=fitz.PDF_REDACT_TEXT_REMOVE,
            )

        # Phase 2: Cover patches for whiteouts (cover mode) & solid background behind edited text
        for e in edits:
            if e.get("type") == "whiteout" and e.get("mode", "cover") != "redact":
                r = fitz.Rect(e["x"], e["y"], e["x"] + e["w"], e["y"] + e["h"])
                fill_rgb = hex_to_rgb01(e.get("color", "#ffffff"))
                border_rgb = hex_to_rgb01(e["borderColor"]) if e.get("borderColor") else None
                page.draw_rect(r, color=border_rgb, fill=fill_rgb, width=float(e.get("borderWidth", 0)), fill_opacity=float(e.get("opacity", 1.0)))

        for te in text_edits:
            if te.get("bgMode", "auto") != "transparent" and te.get("bgColor"):
                ob = te.get("origBbox")
                if ob and len(ob) == 4:
                    pad_x = 1.0
                    pad_y = 0.5
                    rect = fitz.Rect(ob[0] - pad_x, ob[1] - pad_y, ob[2] + pad_x, ob[3] + pad_y)
                    # Only paint patch if background is NOT white or user explicitly set a solid color
                    bg_rgb = hex_to_rgb01(te["bgColor"])
                    if te.get("bgMode") == "solid" or te.get("bgColor").lower() != "#ffffff":
                        page.draw_rect(rect, color=None, fill=bg_rgb, width=0)

        # Phase 3: Render edited text replacements & all other layered elements in z-order
        for e in sorted(edits, key=lambda it: it.get("z", 0)):
            etype = e.get("type")
            if etype == "highlight":
                self._draw_highlight(page, e)
            elif etype == "shape":
                self._draw_shape(page, e)
            elif etype == "draw":
                self._draw_freehand(page, e)
            elif etype in ("image", "signature"):
                self._draw_image(page, e)
            elif etype in ("text_edit", "text_add"):
                self._draw_text_item(page, e, font_cache, md)
            elif etype == "stamp":
                self._draw_stamp(page, e, font_cache)
            elif etype == "link":
                self._draw_link(page, e)

    def _draw_text_item(self, page: fitz.Page, e: dict[str, Any], font_cache: dict, md: ManagedDocument | None = None):
        text = e.get("text", "")
        if not text:
            return
        font_id = e.get("fontId", "sans")
        bold = bool(e.get("bold", False))
        italic = bool(e.get("italic", False))
        font_name = self._get_font_for_page(page, font_id, bold, italic, font_cache, md=md, text=text)
        font_size = max(4.0, float(e.get("fontSize", 12)))
        color = hex_to_rgb01(e.get("color", "#1f1f1f"))
        opacity = max(0.05, min(1.0, float(e.get("opacity", 1.0))))
        line_height = max(0.8, float(e.get("lineHeight", 1.25)))
        align_str = e.get("align", "left")
        align_map = {"left": 0, "center": 1, "right": 2, "justify": 3}
        align = align_map.get(align_str, 0)
        underline = bool(e.get("underline", False))
        strike = bool(e.get("strikethrough", False))
        angle = float(e.get("angle", 0.0))

        # Optional background fill on text_add
        x = float(e.get("x", 0))
        y = float(e.get("y", 0))
        w = float(e.get("w", 0))
        h = float(e.get("h", 0))

        if e.get("type") == "text_add" and e.get("bgColor") and e.get("bgColor") != "transparent":
            bg = hex_to_rgb01(e["bgColor"])
            rect_bg = fitz.Rect(x - 2, y - 1, x + max(w, 20) + 2, y + max(h, font_size * line_height) + 1)
            border_c = hex_to_rgb01(e["borderColor"]) if e.get("borderColor") else None
            page.draw_rect(rect_bg, color=border_c, fill=bg, width=float(e.get("borderWidth", 0)))

        lines = text.split("\n")
        # For single-line text_edit without rotation/wrap, use exact baseline origin for sub-pixel accuracy!
        if e.get("type") == "text_edit" and len(lines) == 1 and abs(angle) < 1.0 and align == 0 and e.get("origin"):
            # Remove old origin-relative offset ambiguity for clean line positioning
            ox = float(e.get("x", e["origin"][0]))
            base_ox, base_oy = float(e["origin"][0]), float(e["origin"][1])
            orig_y = float(e.get("origBbox", [0, e.get("y", 0)])[1])
            oy = base_oy + (float(e.get("y", orig_y)) - orig_y)
            if abs(oy - base_oy) < 0.05:
                oy = base_oy
            page.insert_text(
                fitz.Point(ox, oy),
                text,
                fontname=font_name,
                fontsize=font_size,
                color=color,
                fill_opacity=opacity,
            )
            if underline or strike:
                try:
                    tlen = None
                    if md and font_id in md.doc_fonts:
                        de = md.doc_fonts[font_id]
                        if de.get("fontBytes") and _font_buffer_covers_text(de["fontBytes"], text):
                            tlen = fitz.Font(fontbuffer=de["fontBytes"]).text_length(text, fontsize=font_size)
                        elif de.get("fontPath") and os.path.isfile(de["fontPath"]):
                            tlen = fitz.Font(fontfile=de["fontPath"]).text_length(text, fontsize=font_size)
                    if tlen is None:
                        fpath = resolve_font_file(font_id, bold, italic)
                        if fpath:
                            tlen = fitz.Font(fontfile=fpath).text_length(text, fontsize=font_size)
                        else:
                            tlen = fitz.get_text_length(text, fontname=font_name, fontsize=font_size)
                except Exception:
                    tlen = len(text) * font_size * 0.52
                if underline:
                    page.draw_line(fitz.Point(ox, oy + font_size * 0.14), fitz.Point(ox + tlen, oy + font_size * 0.14), color=color, width=max(0.6, font_size * 0.06))
                if strike:
                    page.draw_line(fitz.Point(ox, oy - font_size * 0.28), fitz.Point(ox + tlen, oy - font_size * 0.28), color=color, width=max(0.6, font_size * 0.06))
            return

        # Rotated text support
        if abs(angle) >= 1.0 and len(lines) == 1:
            ox = float(e.get("origin", [x, y + font_size * 0.82])[0])
            oy = float(e.get("origin", [x, y + font_size * 0.82])[1])
            page.insert_text(
                fitz.Point(ox, oy),
                text,
                fontname=font_name,
                fontsize=font_size,
                color=color,
                fill_opacity=opacity,
                morph=(fitz.Point(ox, oy), fitz.Matrix(angle)),
            )
            return

        # Multi-line / aligned / text_add rendering
        box_w = max(w, font_size * 2, 120)
        est_h = max(h, len(lines) * font_size * line_height + font_size * 1.2)
        rect = fitz.Rect(x, y, x + box_w, y + est_h)
        # Render line by line if underline/strikethrough requested or insert_textbox fails to fit
        if underline or strike:
            fobj = None
            if md and font_id in md.doc_fonts:
                de = md.doc_fonts[font_id]
                if de.get("fontBytes") and _font_buffer_covers_text(de["fontBytes"], text):
                    fobj = fitz.Font(fontbuffer=de["fontBytes"])
                elif de.get("fontPath") and os.path.isfile(de["fontPath"]):
                    fobj = fitz.Font(fontfile=de["fontPath"])
            if fobj is None:
                fpath = resolve_font_file(font_id, bold, italic)
                fobj = fitz.Font(fontfile=fpath) if fpath else fitz.Font("helv")
            cur_y = y + font_size * 0.92
            for ln in lines:
                tlen = fobj.text_length(ln, fontsize=font_size) if ln else 0
                lx = x
                if align == 1:
                    lx = x + max(0, (box_w - tlen) / 2)
                elif align == 2:
                    lx = x + max(0, box_w - tlen)
                page.insert_text(fitz.Point(lx, cur_y), ln, fontname=font_name, fontsize=font_size, color=color, fill_opacity=opacity)
                if underline and tlen > 0:
                    page.draw_line(fitz.Point(lx, cur_y + font_size * 0.14), fitz.Point(lx + tlen, cur_y + font_size * 0.14), color=color, width=max(0.6, font_size * 0.06))
                if strike and tlen > 0:
                    page.draw_line(fitz.Point(lx, cur_y - font_size * 0.28), fitz.Point(lx + tlen, cur_y - font_size * 0.28), color=color, width=max(0.6, font_size * 0.06))
                cur_y += font_size * line_height
        else:
            rc = page.insert_textbox(
                rect,
                text,
                fontname=font_name,
                fontsize=font_size,
                color=color,
                align=align,
                lineheight=line_height,
                fill_opacity=opacity,
            )
            if rc < 0:
                # Overflow fallback: expand box generously downward so no text is ever dropped
                rect2 = fitz.Rect(x, y, max(x + box_w, page.rect.width - 12), page.rect.height - 6)
                page.insert_textbox(
                    rect2,
                    text,
                    fontname=font_name,
                    fontsize=font_size,
                    color=color,
                    align=align,
                    lineheight=line_height,
                    fill_opacity=opacity,
                )

    def _draw_highlight(self, page: fitz.Page, e: dict[str, Any]):
        color = hex_to_rgb01(e.get("color", "#ffe564"))
        opacity = max(0.08, min(1.0, float(e.get("opacity", 0.36))))
        pts = e.get("points")
        if pts and len(pts) >= 2:
            # Smooth straight or freehand highlighter marker stroke
            sw = max(4.0, float(e.get("strokeWidth", 14.0)))
            shape = page.new_shape()
            fpts = [fitz.Point(float(p[0]), float(p[1])) for p in pts]
            shape.draw_polyline(fpts)
            cap = 0 if e.get("flatCap", True) else 1  # Flat chisel cap matches real highlighter markers!
            shape.finish(color=color, width=sw, lineCap=cap, lineJoin=1, stroke_opacity=opacity, closePath=False)
            shape.commit(overlay=True)
            return
        r = fitz.Rect(e["x"], e["y"], e["x"] + e["w"], e["y"] + e["h"])
        page.draw_rect(r, color=None, fill=color, width=0, fill_opacity=opacity, overlay=True)

    def _draw_shape(self, page: fitz.Page, e: dict[str, Any]):
        kind = e.get("shape", "rect")
        x, y, w, h = float(e["x"]), float(e["y"]), float(e["w"]), float(e["h"])
        stroke = hex_to_rgb01(e.get("strokeColor", "#1a73e8")) if e.get("strokeColor") != "transparent" else None
        fill = hex_to_rgb01(e["fillColor"]) if e.get("fillColor") and e.get("fillColor") != "transparent" else None
        sw = max(0.5, float(e.get("strokeWidth", 2.0)))
        opacity = max(0.05, min(1.0, float(e.get("opacity", 1.0))))
        r = fitz.Rect(x, y, x + w, y + h)

        if kind == "rect":
            page.draw_rect(r, color=stroke, fill=fill, width=sw if stroke else 0, stroke_opacity=opacity, fill_opacity=opacity, radius=min(0.18, float(e.get("radius", 0))))
        elif kind == "ellipse":
            page.draw_oval(r, color=stroke, fill=fill, width=sw if stroke else 0, stroke_opacity=opacity, fill_opacity=opacity)
        elif kind == "line":
            p1 = fitz.Point(e.get("x1", x), e.get("y1", y))
            p2 = fitz.Point(e.get("x2", x + w), e.get("y2", y + h))
            page.draw_line(p1, p2, color=stroke or (0, 0, 0), width=sw, stroke_opacity=opacity)
        elif kind == "arrow":
            p1 = fitz.Point(e.get("x1", x), e.get("y1", y))
            p2 = fitz.Point(e.get("x2", x + w), e.get("y2", y + h))
            col = stroke or (0, 0, 0)
            page.draw_line(p1, p2, color=col, width=sw, stroke_opacity=opacity)
            ang = math.atan2(p2.y - p1.y, p2.x - p1.x)
            hlen = max(8.0, sw * 4.2)
            a1 = fitz.Point(p2.x - hlen * math.cos(ang - 0.45), p2.y - hlen * math.sin(ang - 0.45))
            a2 = fitz.Point(p2.x - hlen * math.cos(ang + 0.45), p2.y - hlen * math.sin(ang + 0.45))
            shape = page.new_shape()
            shape.draw_polyline([a1, p2, a2])
            shape.finish(color=col, width=sw, lineCap=1, lineJoin=1, stroke_opacity=opacity, closePath=False)
            shape.commit()

    def _draw_freehand(self, page: fitz.Page, e: dict[str, Any]):
        pts = e.get("points") or []
        if len(pts) < 2:
            return
        color = hex_to_rgb01(e.get("color", "#1a73e8"))
        sw = max(0.5, float(e.get("strokeWidth", 2.5)))
        opacity = max(0.05, min(1.0, float(e.get("opacity", 1.0))))
        shape = page.new_shape()
        fpts = [fitz.Point(float(p[0]), float(p[1])) for p in pts]
        shape.draw_polyline(fpts)
        shape.finish(color=color, width=sw, lineCap=1, lineJoin=1, stroke_opacity=opacity, closePath=False)
        shape.commit()

    def _draw_image(self, page: fitz.Page, e: dict[str, Any]):
        data_url = e.get("dataUrl") or ""
        if not data_url:
            return
        if "," in data_url:
            b64 = data_url.split(",", 1)[1]
        else:
            b64 = data_url
        img_bytes = base64.b64decode(b64)
        opacity = max(0.05, min(1.0, float(e.get("opacity", 1.0))))
        rotation = float(e.get("rotation", 0.0)) % 360

        x, y, w, h = float(e["x"]), float(e["y"]), float(e["w"]), float(e["h"])
        cx, cy = x + w / 2, y + h / 2

        if opacity < 0.999 or abs(rotation) > 0.1:
            im = Image.open(io.BytesIO(img_bytes)).convert("RGBA")
            if opacity < 0.999:
                alpha = im.split()[3]
                alpha = alpha.point(lambda a: int(a * opacity))
                im.putalpha(alpha)
            if abs(rotation) > 0.1:
                im = im.rotate(-rotation, resample=Image.Resampling.BICUBIC, expand=True)
                # Keep visual box centered properly after rotation expansion
                rad = math.radians(rotation)
                nw = abs(w * math.cos(rad)) + abs(h * math.sin(rad))
                nh = abs(w * math.sin(rad)) + abs(h * math.cos(rad))
                x, y, w, h = cx - nw / 2, cy - nh / 2, nw, nh
            buf = io.BytesIO()
            im.save(buf, format="PNG")
            img_bytes = buf.getvalue()

        rect = fitz.Rect(x, y, x + max(1.0, w), y + max(1.0, h))
        page.insert_image(rect, stream=img_bytes, keep_proportion=False, overlay=True)

    def _draw_stamp(self, page: fitz.Page, e: dict[str, Any], font_cache: dict):
        kind = e.get("stamp", "check")
        x, y, w, h = float(e["x"]), float(e["y"]), float(e["w"]), float(e["h"])
        color = hex_to_rgb01(e.get("color", "#137333"))
        sw = max(1.5, min(w, h) * 0.14)
        shape = page.new_shape()
        if kind == "check":
            shape.draw_polyline([
                fitz.Point(x + w * 0.15, y + h * 0.52),
                fitz.Point(x + w * 0.40, y + h * 0.80),
                fitz.Point(x + w * 0.86, y + h * 0.22),
            ])
            shape.finish(color=color, width=sw, lineCap=1, lineJoin=1, closePath=False)
            shape.commit()
        elif kind == "cross":
            shape.draw_line(fitz.Point(x + w * 0.2, y + h * 0.2), fitz.Point(x + w * 0.8, y + h * 0.8))
            shape.draw_line(fitz.Point(x + w * 0.8, y + h * 0.2), fitz.Point(x + w * 0.2, y + h * 0.8))
            shape.finish(color=color, width=sw, lineCap=1, lineJoin=1, closePath=False)
            shape.commit()
        elif kind == "dot":
            r = fitz.Rect(x + w * 0.2, y + h * 0.2, x + w * 0.8, y + h * 0.8)
            page.draw_oval(r, color=None, fill=color)
        elif kind == "checkbox_box":
            r = fitz.Rect(x, y, x + w, y + h)
            page.draw_rect(r, color=color, fill=(1, 1, 1), width=1.4)
            if e.get("checked", True):
                shape.draw_polyline([
                    fitz.Point(x + w * 0.18, y + h * 0.52),
                    fitz.Point(x + w * 0.42, y + h * 0.78),
                    fitz.Point(x + w * 0.84, y + h * 0.24),
                ])
                shape.finish(color=color, width=max(1.4, min(w, h) * 0.13), lineCap=1, lineJoin=1, closePath=False)
                shape.commit()
        elif kind == "badge":
            # Crisp approved/draft/confidential style stamp badge
            r = fitz.Rect(x, y, x + w, y + h)
            page.draw_rect(r, color=color, fill=(1, 1, 1), fill_opacity=0.88, width=2.2, radius=0.14)
            fn = self._get_font_for_page(page, "sans", True, False, font_cache)
            label = str(e.get("label", "APPROVED")).upper()
            fsize = max(8.0, min(h * 0.48, (w * 0.84) / max(1, len(label) * 0.62)))
            page.insert_textbox(fitz.Rect(x + 4, y + (h - fsize * 1.25) / 2, x + w - 4, y + h - 2), label, fontname=fn, fontsize=fsize, color=color, align=1)

    def _draw_link(self, page: fitz.Page, e: dict[str, Any]):
        r = fitz.Rect(e["x"], e["y"], e["x"] + e["w"], e["y"] + e["h"])
        uri = (e.get("uri") or "").strip()
        if not uri:
            return
        if not re.match(r"^(https?://|mailto:|tel:)", uri, re.I):
            if "@" in uri:
                uri = "mailto:" + uri
            else:
                uri = "https://" + uri
        page.insert_link({"kind": fitz.LINK_URI, "from": r, "uri": uri})
        if e.get("showUnderline", False):
            page.draw_line(fitz.Point(r.x0, r.y1), fitz.Point(r.x1, r.y1), color=hex_to_rgb01("#1a73e8"), width=0.8)

    def extract_subset(self, doc_id: str, page_indices: list[int]) -> bytes:
        md = self.get(doc_id)
        with md.lock:
            out = fitz.open()
            for pi in page_indices:
                if 0 <= pi < len(md.doc):
                    out.insert_pdf(md.doc, from_page=pi, to_page=pi)
            if len(out) == 0:
                out.new_page(width=612, height=792)
            data = out.tobytes(garbage=4, deflate=True)
            out.close()
            return data

    def merge_pdfs(self, pdf_bytes_list: list[bytes], filename: str = "Merged.pdf") -> ManagedDocument:
        out = fitz.open()
        for raw in pdf_bytes_list:
            part = fitz.open(stream=raw, filetype="pdf")
            out.insert_pdf(part)
            part.close()
        if len(out) == 0:
            out.new_page(width=612, height=792)
        merged = out.tobytes(garbage=4, deflate=True)
        out.close()
        return self.load_bytes(merged, filename=filename)

    def append_pdf_into(self, doc_id: str, extra_pdf_bytes: bytes) -> dict[str, Any]:
        """Append another PDF's pages into an already open document and return new page entries."""
        md = self.get(doc_id)
        with md.lock:
            extra = fitz.open(stream=extra_pdf_bytes, filetype="pdf")
            start_idx = len(md.doc)
            md.doc.insert_pdf(extra)
            new_uids = []
            new_pages = []
            for i in range(start_idx, len(md.doc)):
                uid = uuid.uuid4().hex[:10]
                md.page_uids.append(uid)
                new_uids.append(uid)
                r = md.doc[i].rect
                new_pages.append({
                    "index": i,
                    "uid": uid,
                    "width": round(r.width, 2),
                    "height": round(r.height, 2),
                    "rotation": md.doc[i].rotation,
                })
            extra.close()
            # Keep raw_bytes in sync for export
            md.raw_bytes = md.doc.tobytes(garbage=1, deflate=True)
            md.updated_at = time.time()
            return {"addedPages": new_pages, "pageCount": len(md.doc)}
