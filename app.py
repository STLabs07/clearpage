"""
Clearpage — Local Flask API Server & Static Host.
Fast, private, 100% offline PDF editor backend powered by PyMuPDF.
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
import time
from pathlib import Path
from typing import Any

from flask import Flask, Response, jsonify, request, send_file, send_from_directory
from PIL import Image, ImageOps

from pdf_engine import DocumentStore, FONT_CATALOG

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
def _resolve_config_dir() -> Path:
    env_dir = os.environ.get("CLEARPAGE_CONFIG_DIR")
    candidates = ([Path(env_dir)] if env_dir else []) + [Path.home() / ".config" / "clearpage", BASE_DIR / ".clearpage-data"]
    for cand in candidates:
        try:
            cand.mkdir(parents=True, exist_ok=True)
            return cand
        except OSError:
            continue
    return BASE_DIR


CONFIG_DIR = _resolve_config_dir()
SIGNATURES_FILE = CONFIG_DIR / "signatures.json"
RECENTS_FILE = CONFIG_DIR / "recents.json"

app = Flask(__name__, static_folder=str(STATIC_DIR), static_url_path="")
app.config["MAX_CONTENT_LENGTH"] = 200 * 1024 * 1024  # 200 MB max upload


@app.before_request
def _local_requests_only():
    """Block other websites from reaching this server (cross-origin calls, DNS rebinding)."""
    if request.host.rsplit(":", 1)[0] not in ("127.0.0.1", "localhost"):
        return jsonify({"error": "Forbidden host"}), 403
    origin = request.headers.get("Origin")
    if origin and origin != request.host_url.rstrip("/"):
        return jsonify({"error": "Forbidden origin"}), 403


store = DocumentStore(max_docs=16, max_render_cache=128)


# ---------------------------------------------------------------------------
# Local persistence helpers (signatures & recents)
# ---------------------------------------------------------------------------

def _load_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _save_json(path: Path, data: Any) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    tmp.replace(path)


def _record_recent(filename: str, page_count: int, source_path: str | None = None, size_bytes: int = 0) -> None:
    recents = _load_json(RECENTS_FILE, [])
    entry = {
        "filename": filename,
        "pageCount": page_count,
        "sourcePath": source_path,
        "sizeBytes": size_bytes,
        "openedAt": int(time.time()),
    }
    recents = [r for r in recents if not (r.get("filename") == filename and r.get("sourcePath") == source_path)]
    recents.insert(0, entry)
    _save_json(RECENTS_FILE, recents[:15])


def _safe_filename(name: str, fallback: str = "document.pdf") -> str:
    clean = re.sub(r'[\\/*?:"<>|]+', "_", (name or "").strip())
    if not clean:
        clean = fallback
    if not clean.lower().endswith(".pdf"):
        clean += ".pdf"
    return clean


# ---------------------------------------------------------------------------
# Static frontend & health
# ---------------------------------------------------------------------------

@app.route("/")
def index():
    return send_from_directory(str(STATIC_DIR), "index.html")


@app.route("/assets/<path:filename>")
def serve_assets(filename: str):
    return send_from_directory(str(BASE_DIR / "assets"), filename)


@app.route("/api/health")
def health():
    return jsonify({"ok": True, "app": "Clearpage", "fonts": FONT_CATALOG})


# Serve local cursive font for authentic offline typed signatures
@app.route("/api/fonts/chancery")
def font_chancery():
    path = "/usr/share/fonts/opentype/urw-base35/Z003-MediumItalic.otf"
    if os.path.isfile(path):
        return send_file(path, mimetype="font/otf", max_age=86400)
    return ("Not found", 404)


@app.route("/api/fonts/palatino-italic")
def font_palatino_italic():
    path = "/usr/share/fonts/opentype/urw-base35/P052-Italic.otf"
    if os.path.isfile(path):
        return send_file(path, mimetype="font/otf", max_age=86400)
    return ("Not found", 404)


# ---------------------------------------------------------------------------
# Document lifecycle
# ---------------------------------------------------------------------------

@app.route("/api/recents")
def get_recents():
    recents = _load_json(RECENTS_FILE, [])
    # Mark whether local file still exists
    out = []
    for r in recents:
        sp = r.get("sourcePath")
        out.append({**r, "exists": bool(sp and os.path.isfile(sp))})
    return jsonify({"recents": out})


@app.route("/api/docs/open", methods=["POST"])
def open_doc():
    if "file" not in request.files:
        return jsonify({"error": "No PDF file provided"}), 400
    f = request.files["file"]
    raw = f.read()
    if not raw or not raw.startswith(b"%PDF"):
        # Give PyMuPDF a chance (some PDFs have preamble bytes)
        if b"%PDF" not in raw[:1024]:
            return jsonify({"error": "The selected file does not appear to be a valid PDF."}), 400
    filename = f.filename or "document.pdf"
    try:
        md = store.load_bytes(raw, filename=filename)
        meta = store.get_metadata(md.doc_id)
        _record_recent(filename, meta["pageCount"], size_bytes=len(raw))
        return jsonify(meta)
    except Exception as exc:
        return jsonify({"error": f"Failed to open PDF: {exc}"}), 400


@app.route("/api/docs/open-path", methods=["POST"])
def open_doc_path():
    body = request.get_json(silent=True) or {}
    path = (body.get("path") or "").strip()
    if not path or not os.path.isfile(path):
        return jsonify({"error": "File not found on disk."}), 404
    try:
        raw = Path(path).read_bytes()
        filename = os.path.basename(path)
        md = store.load_bytes(raw, filename=filename, source_path=path)
        meta = store.get_metadata(md.doc_id)
        _record_recent(filename, meta["pageCount"], source_path=path, size_bytes=len(raw))
        return jsonify(meta)
    except Exception as exc:
        return jsonify({"error": f"Failed to open PDF: {exc}"}), 400


@app.route("/api/docs/blank", methods=["POST"])
def create_blank_doc():
    body = request.get_json(silent=True) or {}
    preset = body.get("preset", "letter")
    sizes = {
        "letter": (612, 792),
        "a4": (595.28, 841.89),
        "legal": (612, 1008),
        "landscape": (792, 612),
    }
    w, h = sizes.get(preset, (612, 792))
    pages = int(body.get("pages", 1))
    filename = _safe_filename(body.get("filename", "Untitled.pdf"), "Untitled.pdf")
    md = store.create_blank(width=w, height=h, pages=pages, filename=filename)
    return jsonify(store.get_metadata(md.doc_id))


@app.route("/api/docs/merge", methods=["POST"])
def merge_docs():
    files = request.files.getlist("files")
    if not files:
        return jsonify({"error": "No PDF files uploaded to merge."}), 400
    raws = [f.read() for f in files if f]
    filename = _safe_filename(request.form.get("filename", "Merged.pdf"), "Merged.pdf")
    try:
        md = store.merge_pdfs(raws, filename=filename)
        meta = store.get_metadata(md.doc_id)
        _record_recent(filename, meta["pageCount"])
        return jsonify(meta)
    except Exception as exc:
        return jsonify({"error": f"Failed to merge PDFs: {exc}"}), 400


@app.route("/api/docs/<doc_id>/append", methods=["POST"])
def append_pdf(doc_id: str):
    if "file" not in request.files:
        return jsonify({"error": "No PDF file provided"}), 400
    raw = request.files["file"].read()
    try:
        res = store.append_pdf_into(doc_id, raw)
        return jsonify(res)
    except Exception as exc:
        return jsonify({"error": f"Failed to append PDF: {exc}"}), 400


@app.route("/api/docs/<doc_id>/meta")
def doc_meta(doc_id: str):
    try:
        return jsonify(store.get_metadata(doc_id))
    except KeyError:
        return jsonify({"error": "Document session expired"}), 404


@app.route("/api/docs/<doc_id>/fonts/<font_id>")
def doc_font(doc_id: str, font_id: str):
    """Serve the exact embedded or system-matched font binary used in this PDF for @font-face."""
    try:
        md = store.get(doc_id)
        found = md.get_doc_font_binary(font_id)
        if not found:
            return ("Font not found", 404)
        data, mime = found
        return Response(
            data,
            mimetype=mime,
            headers={"Cache-Control": "public, max-age=3600"},
        )
    except KeyError:
        return jsonify({"error": "Document not found"}), 404


# ---------------------------------------------------------------------------
# Page rendering & text extraction
# ---------------------------------------------------------------------------

@app.route("/api/docs/<doc_id>/page/<int:page_index>/render")
def render_page(doc_id: str, page_index: int):
    try:
        zoom = float(request.args.get("zoom", 1.5))
        rot = int(request.args.get("rot", 0))
        png = store.render_page_png(doc_id, page_index, zoom=zoom, rotation_delta=rot)
        return Response(
            png,
            mimetype="image/png",
            headers={"Cache-Control": "public, max-age=600"},
        )
    except KeyError:
        return jsonify({"error": "Document not found"}), 404
    except IndexError:
        return jsonify({"error": "Page out of range"}), 404
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@app.route("/api/docs/<doc_id>/page/<int:page_index>/content")
def page_content(doc_id: str, page_index: int):
    try:
        return jsonify(store.extract_page_content(doc_id, page_index))
    except KeyError:
        return jsonify({"error": "Document not found"}), 404
    except IndexError:
        return jsonify({"error": "Page out of range"}), 404
    except Exception as exc:
        return jsonify({"error": str(exc)}), 500


@app.route("/api/docs/<doc_id>/search", methods=["POST"])
def search_doc(doc_id: str):
    body = request.get_json(silent=True) or {}
    q = (body.get("query") or "").strip()
    cs = bool(body.get("caseSensitive", False))
    try:
        hits = store.search_document(doc_id, q, case_sensitive=cs)
        return jsonify({"hits": hits, "count": len(hits)})
    except KeyError:
        return jsonify({"error": "Document not found"}), 404


# ---------------------------------------------------------------------------
# Export / Download / Save-in-place / Extract Split
# ---------------------------------------------------------------------------

@app.route("/api/docs/<doc_id>/export", methods=["POST"])
def export_doc(doc_id: str):
    body = request.get_json(silent=True) or {}
    page_plan = body.get("pagePlan")
    edits = body.get("edits") or []
    form_values = body.get("formValues") or {}
    flatten = bool(body.get("flattenForms", False))
    filename = _safe_filename(body.get("filename", "edited.pdf"))
    metadata = body.get("metadata")

    try:
        pdf_bytes = store.export_pdf(
            doc_id,
            page_plan=page_plan,
            edits=edits,
            form_values=form_values,
            flatten_forms=flatten,
            metadata=metadata,
        )
        return Response(
            pdf_bytes,
            mimetype="application/pdf",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Content-Length": str(len(pdf_bytes)),
            },
        )
    except KeyError:
        return jsonify({"error": "Document session expired"}), 404
    except Exception as exc:
        return jsonify({"error": f"Export failed: {exc}"}), 500


@app.route("/api/docs/<doc_id>/extract", methods=["POST"])
def extract_pages(doc_id: str):
    body = request.get_json(silent=True) or {}
    indices = body.get("pages") or []
    filename = _safe_filename(body.get("filename", "extracted.pdf"))
    try:
        pdf_bytes = store.extract_subset(doc_id, [int(i) for i in indices])
        return Response(
            pdf_bytes,
            mimetype="application/pdf",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Content-Length": str(len(pdf_bytes)),
            },
        )
    except Exception as exc:
        return jsonify({"error": f"Extract failed: {exc}"}), 500


# ---------------------------------------------------------------------------
# Signature library & photo signature cleanup
# ---------------------------------------------------------------------------

@app.route("/api/signatures", methods=["GET"])
def list_signatures():
    sigs = _load_json(SIGNATURES_FILE, [])
    return jsonify({"signatures": sigs})


@app.route("/api/signatures", methods=["POST"])
def save_signature():
    body = request.get_json(silent=True) or {}
    data_url = body.get("dataUrl") or ""
    label = (body.get("label") or "Signature").strip()[:60]
    kind = body.get("kind") or "draw"
    if not data_url.startswith("data:image/"):
        return jsonify({"error": "Invalid signature image"}), 400
    sigs = _load_json(SIGNATURES_FILE, [])
    entry = {
        "id": f"sig_{int(time.time() * 1000)}",
        "label": label,
        "kind": kind,
        "dataUrl": data_url,
        "width": body.get("width", 300),
        "height": body.get("height", 100),
        "createdAt": int(time.time()),
    }
    sigs.insert(0, entry)
    _save_json(SIGNATURES_FILE, sigs[:20])
    return jsonify({"signature": entry, "signatures": sigs[:20]})


@app.route("/api/signatures/<sig_id>", methods=["DELETE"])
def delete_signature(sig_id: str):
    sigs = _load_json(SIGNATURES_FILE, [])
    sigs = [s for s in sigs if s.get("id") != sig_id]
    _save_json(SIGNATURES_FILE, sigs)
    return jsonify({"ok": True, "signatures": sigs})


@app.route("/api/signatures/clean", methods=["POST"])
def clean_signature_image():
    """Remove white/paper background from an uploaded signature photo & optionally tint ink."""
    body = request.get_json(silent=True) or {}
    data_url = body.get("dataUrl") or ""
    threshold = max(100, min(250, int(body.get("threshold", 205))))
    ink_hex = (body.get("inkColor") or "").strip()

    if "," not in data_url:
        return jsonify({"error": "Invalid image data"}), 400
    try:
        raw = base64.b64decode(data_url.split(",", 1)[1])
        im = Image.open(io.BytesIO(raw)).convert("RGBA")
        # Lightly boost contrast on paper scans
        gray = ImageOps.grayscale(im)
        pixels = im.load()
        gpx = gray.load()
        w, h = im.size

        tint_rgb = None
        if ink_hex.startswith("#") and len(ink_hex) == 7:
            tint_rgb = (int(ink_hex[1:3], 16), int(ink_hex[3:5], 16), int(ink_hex[5:7], 16))

        for y in range(h):
            for x in range(w):
                r, g, b, a = pixels[x, y]
                lum = gpx[x, y]
                if lum >= threshold or a < 20:
                    pixels[x, y] = (255, 255, 255, 0)
                else:
                    # Smooth anti-aliased alpha ramp near threshold
                    soft = max(0.0, min(1.0, (threshold - lum) / 55.0))
                    new_a = int(round(soft * a))
                    if tint_rgb:
                        pixels[x, y] = (tint_rgb[0], tint_rgb[1], tint_rgb[2], new_a)
                    else:
                        pixels[x, y] = (r, g, b, new_a)

        # Auto-trim empty transparent border
        bbox = im.getbbox()
        if bbox:
            pad = 6
            crop = (max(0, bbox[0] - pad), max(0, bbox[1] - pad), min(w, bbox[2] + pad), min(h, bbox[3] + pad))
            im = im.crop(crop)

        buf = io.BytesIO()
        im.save(buf, format="PNG")
        out_b64 = base64.b64encode(buf.getvalue()).decode("ascii")
        return jsonify({
            "dataUrl": f"data:image/png;base64,{out_b64}",
            "width": im.width,
            "height": im.height,
        })
    except Exception as exc:
        return jsonify({"error": f"Image cleanup failed: {exc}"}), 400


if __name__ == "__main__":
    port = int(os.environ.get("CLEARPAGE_PORT", "47831"))
    app.run(host="127.0.0.1", port=port, debug=False, threaded=True)
