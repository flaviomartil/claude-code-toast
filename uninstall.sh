#!/usr/bin/env bash
# Removes the claude-code-toast hooks from ~/.claude/settings.json, stops the toast daemon and removes the files
# the tool created: %LOCALAPPDATA%\claude-code-toast on the Windows side, and runtime.json, sessions/ and the
# debug logs in ~/.claude/ccnotify. Your config (~/.claude/ccnotify/config.json) is kept.
# On macOS there is no daemon and no Windows side: --stop and --purge-windows only print a message there.
# If settings.json cannot be read, the daemon is still stopped but nothing is removed, and the exit code is 1.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NOTIFY_SCRIPT="$SCRIPT_DIR/src/notify.js"
HOOKS_SCRIPT="$SCRIPT_DIR/scripts/hooks.mjs"
SETTINGS_FILE="$HOME/.claude/settings.json"
DATA_DIR="$HOME/.claude/ccnotify"

# Prefers Bun, falls back to Node.js. Prints the absolute path of the runtime.
pick_runtime() {
  local bun_bin node_bin
  if bun_bin="$(command -v bun 2>/dev/null)" && [ -n "$bun_bin" ]; then
    echo "$bun_bin"
    return 0
  fi
  if node_bin="$(command -v node 2>/dev/null)" && [ -n "$node_bin" ]; then
    echo "$node_bin"
    return 0
  fi
  echo "  Error: neither bun nor node was found." >&2
  return 1
}

RT="$(pick_runtime)" || exit 1

hooks_ok=1
if [ -f "$SETTINGS_FILE" ]; then
  # Run inside `if` so that set -e does not end the script before the daemon is stopped.
  if ! "$RT" "$HOOKS_SCRIPT" uninstall "$SETTINGS_FILE" "$RT" "$NOTIFY_SCRIPT"; then
    hooks_ok=0
  fi
else
  echo "  No settings file found. Nothing to remove."
fi

"$RT" "$NOTIFY_SCRIPT" --stop || true

if [ "$hooks_ok" -ne 1 ]; then
  echo "" >&2
  echo "  Error: could not update $SETTINGS_FILE (see the message above)." >&2
  echo "  The daemon (WSL2/Windows only) was asked to stop, but no hooks or files were removed." >&2
  echo "  Fix the file (a backup may exist at $SETTINGS_FILE.ccnotify.bak) and run ./uninstall.sh again." >&2
  echo "" >&2
  exit 1
fi

# Windows side: notify.js resolves %LOCALAPPDATA% and only removes a directory named exactly claude-code-toast in it.
# On macOS there is no Windows side: it prints "nothing to remove" and exits 0.
if ! "$RT" "$NOTIFY_SCRIPT" --purge-windows; then
  echo "  Warning: %LOCALAPPDATA%\\claude-code-toast was not fully removed. You can delete it by hand."
fi

# WSL/macOS side: only fixed names inside the data directory, never config.json.
if [ -n "${HOME:-}" ] && [ -d "$DATA_DIR" ]; then
  rm -f -- "$DATA_DIR/runtime.json" "$DATA_DIR/debug.log" "$DATA_DIR/debug.log.1" "$DATA_DIR/state.json"
  rm -rf -- "$DATA_DIR/sessions"
fi

echo ""
echo "  claude-code-toast uninstalled."
echo "  Config preserved at ~/.claude/ccnotify/config.json"
echo "  Restart Claude Code to apply."
echo ""
