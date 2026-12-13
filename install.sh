#!/usr/bin/env bash
# Installs claude-code-toast v2: runs the config and hook setup, then sends a test toast.
# Safe to re-run: it also upgrades hooks written by older versions.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NOTIFY_SCRIPT="$SCRIPT_DIR/src/notify.js"
HOOKS_SCRIPT="$SCRIPT_DIR/scripts/hooks.mjs"
SETTINGS_FILE="$HOME/.claude/settings.json"
WIN_POWERSHELL="/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"

# Prefers Bun, falls back to Node.js 18 or newer. Prints the absolute path of the runtime.
pick_runtime() {
  local bun_bin node_bin major
  if bun_bin="$(command -v bun 2>/dev/null)" && [ -n "$bun_bin" ]; then
    echo "$bun_bin"
    return 0
  fi
  if node_bin="$(command -v node 2>/dev/null)" && [ -n "$node_bin" ]; then
    major="$("$node_bin" -p 'process.versions.node.split(".")[0]')"
    if [ "$major" -ge 18 ]; then
      echo "$node_bin"
      return 0
    fi
    echo "  Error: Node.js $major found. claude-code-toast needs Node 18 or newer (or install Bun)." >&2
    return 1
  fi
  echo "  Error: neither bun nor node was found. Install Bun (https://bun.sh) or Node.js 18+." >&2
  return 1
}

RT="$(pick_runtime)" || exit 1

if grep -qi microsoft /proc/version 2>/dev/null || [ -n "${WSL_DISTRO_NAME:-}" ]; then
  IS_WSL=1
else
  IS_WSL=0
  echo "  Warning: this does not look like WSL2. Toasts are shown through Windows interop, which only WSL provides."
fi

if ! command -v powershell.exe >/dev/null 2>&1 && [ ! -x "$WIN_POWERSHELL" ]; then
  echo "  Error: powershell.exe not found. Run this inside WSL2 on Windows with Windows interop enabled."
  exit 1
fi

echo "  Runtime: $RT (WSL: $IS_WSL)"
"$RT" "$NOTIFY_SCRIPT" --init-config

mkdir -p "$(dirname "$SETTINGS_FILE")"
"$RT" "$HOOKS_SCRIPT" install "$SETTINGS_FILE" "$RT" "$NOTIFY_SCRIPT"

echo "  Sending a test toast..."
if "$RT" "$NOTIFY_SCRIPT" --test; then
  :
else
  echo "  Warning: the test toast failed. Run '$RT $NOTIFY_SCRIPT --status' to see why."
fi

echo ""
echo "  Restart Claude Code to activate."
echo ""
