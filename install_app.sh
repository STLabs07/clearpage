#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# 1. Install app icons into standard freedesktop hicolor theme
mkdir -p "$HOME/.local/share/icons/hicolor/256x256/apps" "$HOME/.local/share/icons/hicolor/scalable/apps"
cp "$SCRIPT_DIR/assets/clearpage-256.png" "$HOME/.local/share/icons/hicolor/256x256/apps/clearpage.png"
cp "$SCRIPT_DIR/assets/clearpage.svg" "$HOME/.local/share/icons/hicolor/scalable/apps/clearpage.svg"
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

# 2. Install .desktop entry into PC Applications menu
mkdir -p "$HOME/.local/share/applications"
sed "s|^Exec=.*|Exec=\"$SCRIPT_DIR/launch.sh\" %f|" "$SCRIPT_DIR/clearpage.desktop" > "$HOME/.local/share/applications/clearpage.desktop"
update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true

# 3. Put a clickable app shortcut right on the Desktop
mkdir -p "$HOME/Desktop"
cp "$HOME/.local/share/applications/clearpage.desktop" "$HOME/Desktop/Clearpage.desktop"
chmod +x "$HOME/Desktop/Clearpage.desktop"
if command -v gio >/dev/null 2>&1; then
  gio set "$HOME/Desktop/Clearpage.desktop" metadata::trusted true 2>/dev/null || true
fi

# 4. Also symlink into ~/.local/bin/clearpage
mkdir -p "$HOME/.local/bin"
ln -sf "$SCRIPT_DIR/launch.sh" "$HOME/.local/bin/clearpage"

echo "Clearpage installed to PC Applications menu and Desktop!"
