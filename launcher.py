#!/usr/bin/env python3
"""
Clearpage Linux Desktop Launcher.
Starts the local PyMuPDF + Flask backend and opens a standalone desktop window
(Chrome app mode for maximum smoothness, GTK3/WebKit2 native fallback, or browser).
"""

from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))


def find_free_port(preferred: int = 47831) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", preferred))
            return preferred
        except OSError:
            pass
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for_server(url: str, timeout: float = 10.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=0.6) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.08)
    return False


def start_backend(port: int):
    from werkzeug.serving import make_server
    import app as clearpage_app

    server = make_server("127.0.0.1", port, clearpage_app.app, threaded=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server


def find_chrome() -> str | None:
    for path in (
        "/usr/bin/google-chrome-stable",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/usr/bin/brave-browser",
    ):
        if os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    for name in ("google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "brave-browser"):
        path = shutil.which(name)
        if path:
            return path
    return None


def launch_webkit_window(url: str, icon_path: Path) -> bool:
    """Native GTK3 + WebKit2 standalone Linux window fallback."""
    try:
        import gi
        gi.require_version("Gtk", "3.0")
        gi.require_version("WebKit2", "4.1")
        from gi.repository import Gtk, WebKit2, GdkPixbuf
    except Exception:
        try:
            import gi
            gi.require_version("Gtk", "3.0")
            gi.require_version("WebKit2", "4.0")
            from gi.repository import Gtk, WebKit2, GdkPixbuf
        except Exception:
            return False

    win = Gtk.Window(title="Clearpage — PDF Editor")
    win.set_default_size(1360, 880)
    win.set_position(Gtk.WindowPosition.CENTER)
    if icon_path.is_file():
        try:
            win.set_icon(GdkPixbuf.Pixbuf.new_from_file(str(icon_path)))
        except Exception:
            pass

    view = WebKit2.WebView()
    settings = view.get_settings()
    settings.set_enable_javascript(True)
    settings.set_enable_webgl(True)
    settings.set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.ALWAYS)

    # Support native Save dialog on PDF export downloads
    def on_download(web_ctx, download):
        def on_decide_dest(dl, suggested):
            dlg = Gtk.FileChooserDialog(
                title="Save PDF",
                parent=win,
                action=Gtk.FileChooserAction.SAVE,
            )
            dlg.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL, Gtk.STOCK_SAVE, Gtk.ResponseType.OK)
            dlg.set_do_overwrite_confirmation(True)
            dlg.set_current_name(suggested or "edited.pdf")
            dlg.set_current_folder(str(Path.home() / "Downloads"))
            resp = dlg.run()
            dest = dlg.get_filename() if resp == Gtk.ResponseType.OK else None
            dlg.destroy()
            if dest:
                dl.set_destination(f"file://{dest}")
                return True
            dl.cancel()
            return False
        download.connect("decide-destination", on_decide_dest)

    view.get_context().connect("download-started", on_download)
    view.load_uri(url)
    win.add(view)
    win.connect("destroy", Gtk.main_quit)
    win.show_all()
    Gtk.main()
    return True


def main():
    args = sys.argv[1:]
    browser_only = "--browser" in args
    native_gtk = "--gtk" in args
    pdf_arg = next((a for a in args if not a.startswith("-")), None)

    port = find_free_port(int(os.environ.get("CLEARPAGE_PORT", "47831")))
    server = start_backend(port)
    base_url = f"http://127.0.0.1:{port}"
    if not wait_for_server(f"{base_url}/api/health"):
        print("Clearpage backend failed to start.", file=sys.stderr)
        sys.exit(1)

    target_url = base_url
    if pdf_arg:
        abs_pdf = str(Path(pdf_arg).expanduser().resolve())
        if os.path.isfile(abs_pdf):
            target_url = f"{base_url}/?file={urllib.parse.quote(abs_pdf)}"

    icon_path = BASE_DIR / "assets" / "clearpage-256.png"
    print(f"Clearpage running at {target_url}")

    try:
        if browser_only:
            webbrowser.open(target_url)
            print("Press Ctrl+C to quit.")
            while True:
                time.sleep(1)

        if native_gtk:
            if launch_webkit_window(target_url, icon_path):
                return

        chrome = find_chrome()
        if chrome:
            profile_dir = Path.home() / ".config" / "clearpage" / "chrome-profile"
            profile_dir.mkdir(parents=True, exist_ok=True)
            cmd = [
                chrome,
                f"--app={target_url}",
                "--window-size=1380,890",
                f"--user-data-dir={profile_dir}",
                "--class=Clearpage",
                "--no-first-run",
                "--no-default-browser-check",
            ]
            proc = subprocess.Popen(cmd)
            proc.wait()
            return

        if launch_webkit_window(target_url, icon_path):
            return

        webbrowser.open(target_url)
        print("Press Ctrl+C to quit.")
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
