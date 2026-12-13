#!/usr/bin/env bash
# Removes the claude-code-toast hooks from ~/.claude/settings.json and stops the toast daemon.
# Your config (~/.claude/ccnotify/config.json) is kept.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NOTIFY_SCRIPT="$SCRIPT_DIR/src/notify.js"
HOOKS_SCRIPT="$SCRIPT_DIR/scripts/hooks.mjs"
SETTINGS_FILE="$HOME/.claude/settings.json"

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

if [ -f "$SETTINGS_FILE" ]; then
  "$RT" "$HOOKS_SCRIPT" uninstall "$SETTINGS_FILE" "$RT" "$NOTIFY_SCRIPT"
else
  echo "  No settings file found. Nothing to remove."
fi

"$RT" "$NOTIFY_SCRIPT" --stop || true

echo ""
echo "  claude-code-toast uninstalled."
echo "  Config preserved at ~/.claude/ccnotify/config.json"
echo "  Restart Claude Code to apply."
echo ""
