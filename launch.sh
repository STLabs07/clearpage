#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")" && pwd)"
LOG_DIR="${HOME}/.config/clearpage"
mkdir -p "$LOG_DIR" 2>/dev/null || LOG_DIR="/tmp"
cd "$SCRIPT_DIR"
# First run: create the virtual environment
if ! .venv/bin/python -c "import flask, pymupdf, PIL" 2>/dev/null; then
  echo "Setting up Clearpage (first run only)..."
  python3 -m venv .venv
  .venv/bin/pip install --quiet -r requirements.txt
fi
exec "$SCRIPT_DIR/.venv/bin/python" "$SCRIPT_DIR/launcher.py" "$@" >>"$LOG_DIR/launcher.log" 2>&1

