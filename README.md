# Clearpage

A fast, smooth, 100% local **Linux PDF Editor** with a clean Google-style interface and real Sejda-style inline editing — powered by **PyMuPDF** and **Flask**.

![Clearpage editing an invoice](docs/screenshot.png)

## Install

Needs Linux and Python 3.10+ (`sudo apt install python3-venv` on Ubuntu / Mint).

```bash
git clone https://github.com/STLabs07/clearpage.git
cd clearpage
./launch.sh                      # first run sets up its own virtual environment
./launch.sh /path/to/document.pdf
./install_app.sh                 # optional: app menu entry, Desktop icon, `clearpage` command
```

It opens in a Chrome/Chromium app window when one is installed, and otherwise in a GTK/WebKit window or your browser.

Flags:
- `./launch.sh --gtk` — force native GTK3 + WebKit2 desktop window
- `./launch.sh --browser` — open in your default browser tab

## What You Can Do

- **Edit any existing PDF text (Line or Word)** — Click any line or toggle **Word** mode to edit individual words directly in place. Automatically matches the PDF's font, size, color, bold/italic, and samples the background color behind the text. On export, Clearpage surgically removes the old glyphs with PyMuPDF redaction (preserving table borders, shading, and images) and inserts crisp vector replacement text.
- **Add / Paste Text Anywhere** — Click anywhere to add new text boxes, paste plain text, style font/size/color/bold/italic/underline/alignment/background.
- **Signature Editor** — Draw smooth Bezier signatures, type in 4 calligraphy/executive styles, or upload a photo of your signature with automatic background removal & ink tinting. Saved locally at `~/.config/clearpage/signatures.json`.
- **Whiteout & True Redaction** — Cover areas cleanly or permanently redact underlying text and image pixels.
- **Highlight, Draw, Shapes, Images & Clickable Links** — Full annotation toolkit with smooth drag, resize, rotate, opacity, and z-order controls.
- **Forms & Stamps** — Fill existing PDF AcroForm fields, or drop checkmarks, X marks, checkboxes, radio dots, dates, and `APPROVED` stamp badges.
- **Page Manager** — Drag-and-drop reorder, rotate, duplicate, insert blank pages, delete, merge multiple PDFs, or extract selected pages into a new PDF.
- **Find & Replace All** — Search across the entire PDF and replace matches as undoable live edits.

## Shortcuts

| Action | Shortcut |
| --- | --- |
| Edit existing text | `E` |
| Add text | `T` |
| Select / move | `V` |
| Signature editor | `S` |
| Whiteout / redact | `W` |
| Highlight | `H` |
| Freehand draw | `D` |
| Find / Replace | `Ctrl+F` / `Ctrl+H` |
| Open PDF | `Ctrl+O` |
| Export PDF | `Ctrl+S` |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Y` |
| Zoom in / out / Fit | `Ctrl++` / `Ctrl+-` / `Ctrl+0` |
| Toggle sidebar | `Ctrl+\` |

## Privacy

Everything runs on your machine. The server listens on `127.0.0.1` only and rejects requests from other websites. Signatures and recent files are stored in `~/.config/clearpage/`.

## License

[AGPL-3.0](LICENSE), matching [PyMuPDF](https://github.com/pymupdf/PyMuPDF), which Clearpage is built on.
