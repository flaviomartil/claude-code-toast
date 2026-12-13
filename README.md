# claude-code-toast

Toast notifications for [Claude Code](https://docs.anthropic.com/en/docs/claude-code) on WSL2.

Get a toast when Claude finishes a task or needs you: project name, how long the task took, and the start of Claude's last message. Permission prompts stay on screen until you click them. Sticky toasts also clear by themselves when you send a new prompt in that session or Claude finishes its turn, so a prompt you already answered does not stay up.

![preview](assets/preview.png)

## Features

- **Useful content** — the toast shows the project name, the elapsed time for `Stop`, the cleaned-up text of Claude's last message (markdown removed, long text truncated), and a label that says what happened (`DONE`, `NEEDS PERMISSION`, `NEEDS INPUT`, ...).
- **Stacking** — several toasts stack per corner without overlapping, newest closest to the edge. A new toast slides in, and identical repeats reset the existing toast instead of adding another.
- **Resident daemon** — a hidden PowerShell process keeps the window ready, so toasts appear right away instead of waiting for a fresh PowerShell and a recompile. It exits on its own after an idle period and is started again by the next hook.
- **Per-event styles** — completions, permission prompts, questions and errors each get their own colour and icon. Permission prompts are sticky by default.
- **Hover to pause** — the countdown stops while the cursor is over a toast.
- **Mouse actions** — left click focuses your terminal (or dismisses, if you set `clickAction` to `dismiss`), right click dismisses, middle click dismisses all.
- **Multi-monitor** — show toasts on the primary monitor, the monitor under the cursor, or a monitor you pick by index.
- **DPI-aware** — sized per monitor, so a laptop screen and an external 4K screen both look right.
- **Translucent rendering** — per-pixel alpha with antialiased rounded corners, no black box around the window.
- **Experimental blur** — an optional DWM blur-behind backdrop (`backdrop: "blur"`). It depends on the Windows version and may not show behind every window.
- **Themes** — `claude`, `github`, `minimal`, `midnight` and `light`, with per-colour overrides.
- **Filters** — choose which notification types are ignored or sticky, which events are enabled, and which projects are skipped.
- **Runs on Bun or Node** — the hook works with either runtime (Node 18 or newer).

## Events

| Event | What it shows |
|---|---|
| `Stop` | `DONE` with the elapsed time and Claude's last message. Skipped when the task was shorter than `minElapsed`. |
| `SubagentStop` | `SUBAGENT DONE` with the subagent's last message. Off by default (`events.subagentStop`). |
| `Notification` | The notification text, labelled by type (`NEEDS PERMISSION`, `NEEDS INPUT`, `AUTH ERROR`, ...). `idle_prompt` is ignored by default, so it no longer duplicates the `Stop` toast. |
| `UserPromptSubmit` | Records when the task started, for the elapsed time. Shows nothing. |

## Requirements

- **WSL2** on Windows 10 or 11, with Windows interop enabled (the default)
- **Windows PowerShell 5.1** (`powershell.exe`, included with Windows)
- **[Bun](https://bun.sh)** or **Node.js 18 or newer**. The installer prefers Bun when both are present.

## Install

```bash
git clone https://github.com/flaviomartil/claude-code-toast.git
cd claude-code-toast
chmod +x install.sh
./install.sh
```

The installer:

1. Creates the default config at `~/.claude/ccnotify/config.json` if it does not exist yet
2. Adds the hooks to `~/.claude/settings.json` (a backup is kept at `settings.json.ccnotify.bak` when the file changes)
3. Sends a test toast

Restart Claude Code afterwards.

### Upgrading

Pull the new version and run `./install.sh` again. It replaces hooks written by older versions, including ones that point at an old clone location, and leaves your other hooks and settings alone. Your config is never overwritten.

### Uninstall

```bash
cd claude-code-toast
./uninstall.sh
```

This removes the hooks and stops the daemon. Your config stays at `~/.claude/ccnotify/config.json`.

## Test

```bash
npm test                              # unit tests, no Windows needed
node src/notify.js --test             # shows three sample toasts: done, permission, input
node src/notify.js --test permission  # one kind: done | permission | input | all
```

## Configuration

The config lives in `~/.claude/ccnotify/config.json`. Any key you leave out uses its default, and you can keep the file short:

```json
{
  "duration": 8,
  "position": "top-right",
  "theme": "github",
  "minElapsed": 10,
  "sound": { "enabled": true, "file": null }
}
```

If the file is not valid JSON, the defaults are used, the file is left untouched, and the error shows in `--status`.

| Option | Type | Default | Description |
|---|---|---|---|
| `duration` | number | `6` | Seconds before a toast dismisses itself. `0` keeps it until you click. |
| `position` | string | `"bottom-right"` | `bottom-right`, `bottom-left`, `bottom-center`, `top-right`, `top-left`, `top-center`. |
| `monitor` | string or number | `"primary"` | `"primary"`, `"cursor"` (the monitor under the mouse), or a 0-based monitor index such as `1`. |
| `minElapsed` | number | `5` | Skip the `Stop` toast for tasks shorter than this many seconds. `0` shows every one. |
| `theme` | string | `"claude"` | `claude`, `github`, `minimal`, `midnight`, `light`. |
| `themeOverrides` | object | `{}` | Replace individual colours with `#rrggbb` values. Keys: `accent`, `bg`, `text`, `timer`, `brand`. |
| `opacity` | number | `0.92` | Background opacity, from `0.3` to `1`. The text is not affected. |
| `backdrop` | string | `"none"` | `"none"` or `"blur"` (experimental, see Features). |
| `maxVisible` | number | `4` | Most toasts shown at once in one corner. The oldest non-sticky toast leaves first. |
| `maxBodyChars` | number | `300` | Longest message shown, in characters, ellipsis included. |
| `clickAction` | string | `"focus"` | Left click: `"focus"` brings the terminal forward, then dismisses. `"dismiss"` only dismisses. |
| `focusProcesses` | string[] | `["WindowsTerminal", "Code", "Cursor", "wezterm-gui", "alacritty", "mintty", "ConEmu64"]` | Process names that a left click may focus. The first window whose title contains the project name wins. |
| `events.stop` | boolean | `true` | Show toasts for `Stop`. |
| `events.subagentStop` | boolean | `false` | Show toasts for `SubagentStop`. |
| `events.notification` | boolean | `true` | Show toasts for `Notification`. |
| `notificationTypes.ignore` | string[] | `["idle_prompt", "auth_success", "elicitation_complete", "elicitation_response"]` | Notification types that never show a toast. |
| `notificationTypes.sticky` | string[] | `["permission_prompt"]` | Notification types that stay until clicked, or until the session moves on (a new prompt or the end of the turn). |
| `ignoreProjects` | string[] | `[]` | Skip every event whose working directory or project name contains one of these strings. |
| `daemon.enabled` | boolean | `true` | Use the resident daemon. `false` starts a PowerShell process for every toast. |
| `daemon.idleMinutes` | number | `60` | The daemon exits after this many minutes with no toasts. `0` never exits. |
| `sound.enabled` | boolean | `true` | Play a sound with each toast. Permission and error toasts use the Windows exclamation sound, the rest use the asterisk sound. |
| `sound.file` | string or null | `null` | Path to a `.wav` file to play instead. WSL paths such as `/home/you/ding.wav` are converted automatically. |
| `debug` | boolean | `false` | Write each decision and error to `~/.claude/ccnotify/debug.log`. `CCNOTIFY_DEBUG=1` does the same. Config parse errors are always logged there. |

## Themes

| Theme | Accent | Style |
|---|---|---|
| `claude` | Purple | Default, matches Claude's branding |
| `github` | Green | Dark, GitHub-like |
| `minimal` | Gray | Subtle, neutral |
| `midnight` | Blue | Deep dark, amber timer |
| `light` | Purple | Light background with dark text |

## Command line

| Command | What it does |
|---|---|
| `node src/notify.js --test [kind]` | Sends sample toasts. `kind` is `done`, `permission`, `input` or `all` (the default). |
| `node src/notify.js --status` | Prints the config path, config error (if any), cached runtime paths, heartbeat age and whether the daemon is running, starting or not running. |
| `node src/notify.js --stop` | Asks a running daemon to quit. |
| `node src/notify.js --reset` | Forgets the cached Windows paths. They are looked up again on the next run. |
| `node src/notify.js --init-config` | Creates the default config if it is missing. |

Replace `node` with `bun` if you use Bun.

## How it works

```
Claude Code hook (Stop, Notification, ...)
    │  JSON on stdin
    ▼
src/notify.js  (Bun or Node)
    ├── reads config.json and the hook input
    ├── decides whether to show a toast (filters, minElapsed, ignoreProjects)
    ├── cleans markdown, truncates, adds the elapsed time
    │
    ▼  writes a payload file into %LOCALAPPDATA%\claude-code-toast\queue
powershell.exe (WSL interop)
    │
    ▼
toast.ps1  ── compiles ToastHost.cs once (cached in ...\claude-code-toast\bin)
    │
    ▼
ToastHost.cs  (WinForms + GDI+)  ── resident daemon polls the queue every 150 ms
    ├── per-monitor DPI scaling, per-pixel alpha, antialiased rounded corners
    ├── stacking, fade in/out, hover pause, progress bar
    └── left click focuses the terminal, right/middle click dismisses
```

The daemon writes a heartbeat file every few seconds. A hook that finds a fresh heartbeat drops its payload and waits briefly for the daemon to pick it up. If the heartbeat is stale, or the payload is still there after about 1.5 seconds, the hook starts the daemon. Only one daemon runs at a time: a named mutex makes any extra copy exit at once. While a daemon is compiling its window code, its heartbeat says `starting`, and hooks queue their toasts for it instead of starting a second daemon.

## Troubleshooting

- **No toast appears.** Run `node src/notify.js --status`. It shows the resolved Windows paths and whether the daemon is alive. Then run `--test`. If it fails, look in `%LOCALAPPDATA%\claude-code-toast\error.log`, which holds errors from the Windows side.
- **Still nothing, or wrong paths after moving things.** Run `--reset`, then `--test`. This forces the runtime to look up the Windows paths again.
- **Log the decisions.** Set `"debug": true` in the config, or run with `CCNOTIFY_DEBUG=1`, then check `~/.claude/ccnotify/debug.log`.
- **Config error.** `--status` shows the parse error. The file is never overwritten, so fix it by hand or delete it and run `--init-config`.
- **The daemon is gone.** It exits after `daemon.idleMinutes` without toasts, and it can stop when the WSL terminal that started it closes. The next hook starts it again automatically. Use `--status` to check.
- **Windows 10 without Segoe UI Variable.** The toast uses Segoe UI instead. Nothing needs to be done.
- **Old hooks still firing.** Run `./install.sh` again. It replaces hooks from older versions.

## Files

- `src/notify.js` — hook handler and command line
- `src/ToastHost.cs` — the toast window, stacking and daemon (compiled on the Windows side)
- `src/toast.ps1` — bootstrap that compiles and runs `ToastHost.cs`
- `scripts/hooks.mjs` — adds and removes the hooks in `settings.json`
- `install.sh`, `uninstall.sh` — installer and uninstaller
- `test/` — unit tests for `notify.js` and `hooks.mjs`

## License

MIT
