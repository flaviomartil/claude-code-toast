# Changelog

## 2.0.0

A rewrite of the hook handler and the toast renderer. Re-run `./install.sh` after updating to replace the hooks from 1.x.

### Fixed

- The message is read from the fields Claude Code actually sends: `last_assistant_message` for `Stop` and `message` for `Notification`. Previously the message was often empty and the toast showed "Finished" or "Needs attention".
- Concurrent sessions no longer overwrite each other's timers. Start times are stored per session in `~/.claude/ccnotify/sessions/`.
- Paths containing spaces work: the hook no longer builds file paths from `import.meta.url`, and hook commands are quoted for the shell.
- A broken `config.json` is no longer overwritten with the defaults. The defaults are used for that run and the error shows in `--status`.
- `Stop` without a known start time is shown without a timer instead of being dropped.
- `idle_prompt` no longer produces a second toast next to the `Stop` toast (it is ignored by default).
- The installer no longer puts paths into generated JavaScript. Hook commands are written with POSIX quoting, and the installer keeps a backup of `settings.json` before changing it.
- Toasts no longer stack on top of each other.
- Toasts are sized and placed for the monitor they show on, and the renderer is DPI-aware.
- Markdown is cleaned up before it is shown, so raw `**`, backticks, links and headings no longer appear.
- The README no longer claims an acrylic effect that is not applied.
- `Segoe UI Variable` is optional: the renderer falls back to `Segoe UI` on Windows 10.
- Hooks no longer start a second daemon while the first one is still compiling. The toasts they queue are handled by the daemon that is starting, and `--status` reports `starting`.
- Sound plays only for toasts that were actually shown. A repeat of a toast already on screen resets its countdown without playing the sound again.
- DPI scaling follows the awareness the process actually has, so a host that is already DPI-aware (for example through a manifest) is scaled correctly.
- Leftover compiled DLLs in `%LOCALAPPDATA%\claude-code-toast\bin` (from interrupted or concurrent compiles, and from older versions of `ToastHost.cs`) are removed on the next run. A DLL that is still loaded is left alone.

### Added

- Resident daemon: toasts appear right away instead of starting a new PowerShell and recompiling for each one. It exits after `daemon.idleMinutes` without toasts.
- Stacking per corner with a maximum count (`maxVisible`), slide-in and fade-out animation, and identical repeats reset the existing toast.
- Hovering over a toast pauses its countdown.
- Mouse actions: left click focuses the terminal (or dismisses, with `clickAction: "dismiss"`), right click dismisses, middle click dismisses all.
- Multi-monitor support through `monitor`: `primary`, `cursor` or a monitor index.
- Per-pixel alpha rendering with antialiased rounded corners.
- Experimental blur-behind backdrop (`backdrop: "blur"`).
- `SubagentStop` support (off by default, `events.subagentStop`).
- Per-type notification filters (`notificationTypes.ignore`, `notificationTypes.sticky`) and a `light` theme with per-colour overrides (`themeOverrides`).
- Sticky permission toasts, and `duration: 0` for toasts that stay until clicked.
- Sticky toasts clear by themselves when the session sends a new prompt (`UserPromptSubmit`) or Claude finishes its turn (`Stop`). Each toast carries its session id, and the dismiss only touches toasts from that session.
- Notification labels for each type (`NEEDS PERMISSION`, `NEEDS INPUT`, `AUTH ERROR`, `QUOTA`, ...).
- Command line: `--test [kind]`, `--status`, `--stop`, `--reset`, `--init-config`.
- `debug` option and `CCNOTIFY_DEBUG=1` for a decision log in `~/.claude/ccnotify/debug.log`. Errors from the Windows side go to `%LOCALAPPDATA%\claude-code-toast\error.log`.
- Works with Node.js 18 or newer as well as Bun.
- Unit tests (`npm test`) for the hook logic and the settings merger.

### Changed

- The toast renderer is `src/ToastHost.cs`, compiled once and cached. `src/toast.ps1` is now a thin bootstrap.
- Hooks are installed for `UserPromptSubmit`, `Stop`, `SubagentStop` and `Notification`, as async command hooks with a 15 second timeout.
- The installer prefers Bun and falls back to Node.js 18 or newer.
- The config file gains new keys. Existing keys keep their names and defaults, and missing keys take the defaults.
