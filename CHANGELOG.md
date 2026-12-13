# Changelog

## Unreleased

### Added

- macOS support: the same hook handler now renders toasts through the macOS notification center — `terminal-notifier` when it is found on PATH or in the Homebrew directories (`/opt/homebrew/bin`, `/usr/local/bin`, which apps started from the Dock often lack in PATH; it is then run by its absolute path), otherwise the built-in `osascript 'display notification'`. Both renderers get the text as exec arguments only, with no shell involved, and control characters (NUL included) turned into spaces. For `osascript`, quotes and backslashes are escaped so the text can never break out of the AppleScript literal, and the script is always one `-e` argument. For `terminal-notifier`, a title, subtitle or message starting with `-`, `\`, `(`, `{`, `<`, `[` or `"` (after any leading whitespace) gets a leading backslash, so it is never read as an option or a literal; its README documents this escape for a message starting with `-` or `[`, and the other characters are escaped defensively. If `terminal-notifier` fails, the toast is retried once with `osascript`. Config, sessions, timers, filters and markdown cleanup behave the same as on WSL2.
- Explicit, injectable platform detection (`detectPlatform`: platform, env, `/proc/version` probe; `isWsl` now delegates to it) and `deliverToast`, which hands the toast to the platform renderer with the command execution and the command lookup injectable for the tests. `handleHook` accepts a `sessionsDir` option and `readConfig` a `debugFile` option, so the tests never write to the real HOME.
- `test/macos.test.js`: platform detection, AppleScript escaping, `terminal-notifier` vs. `osascript` selection and the graceful degradation of the Windows-only features, all with the platform and the command execution mocked — no Mac needed. `npm test` runs it together with the existing suites.

### Changed

- `install.sh` also works on macOS and stays bash 3.2 compatible (no GNU-only flags): it detects Darwin with `uname -s`, skips the `powershell.exe` check there and notes when the built-in `osascript` renderer will be used. `uninstall.sh` only had its comments and messages updated — on macOS `--stop` and `--purge-windows` are no-ops.
- The Windows-only CLI flags degrade gracefully on macOS: `--stop` prints "no daemon on macOS" and `--purge-windows` prints "nothing to remove", both with exit code 0; `--status` reports the active macOS renderer instead of resolving the Windows runtime; `--test` sends the samples through the native renderer. `--test`, `--status`, `--stop` and `--purge-windows` share one platform check: macOS takes the native branch, and WSL2, Windows and plain Linux keep the original behaviour unchanged.
- `sound.file` is not converted with `wslpath` on macOS, where it is ignored.

### macOS limitations

- `duration`, stickiness, `position`, `monitor`, `theme`, `themeOverrides`, `opacity`, `maxVisible`, `backdrop`, `clickAction`, `focusProcesses`, `daemon.*` and `sound.file` are Windows-only and ignored; notification style, time on screen and sounds follow System Settings. `sound.enabled` plays the built-in `Glass` sound.
- There is no daemon, no queue and no auto-clear of answered prompts: macOS keeps notifications in Notification Center until they are closed.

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
- Windows user names with accents (for example `C:\Users\João`) work. `%LOCALAPPDATA%` is read with `wslvar`, PowerShell with UTF-8 output, or `cmd.exe /u` (UTF-16LE), in that order, instead of `cmd.exe` output in the OEM code page, which turned the path into garbage and stopped every toast.
- A config value of the wrong type, `null` included (for example `"sound": null` or `"events": null`), no longer makes the hook fail silently. The default is used for that key and `--status` prints a `config warning` for each ignored key.
- Sticky toasts are dismissed even when the WSL clock lags behind Windows (common after the PC sleeps). The dismiss is always queued instead of only when the heartbeat looks fresh; only `--stop` still requires a running daemon. The dismiss uses the cached runtime and never runs a Windows command or creates directories.
- A daemon that starts while the previous one is exiting waits up to 3 seconds for the mutex instead of giving up, and a copy that does give up or fails no longer leaves the `starting` heartbeat behind. The heartbeat is only removed while no other daemon holds the mutex, so the running daemon's heartbeat is never deleted.
- Repeats of a toast are only merged when they come from the same session and have the same stickiness, so the `Stop` of one session no longer clears a permission toast of another session in the same project.
- The terminal focus on click no longer uses a process-name cache that lived as long as the daemon: PIDs are reused, so it could focus the wrong window, and it grew without limit. Names are now looked up for each click.
- The DLL cleanup no longer removes another process's freshly compiled `ToastHost-<hash>-<pid>.dll` before it is loaded. Per-process DLLs are removed only when older than 10 minutes; cached DLLs of older versions are still removed right away.
- The installer and uninstaller keep a symlinked `settings.json` (for example from a dotfiles repository) as a symlink and update its target, and keep the file's permissions. The uninstaller also writes `settings.json.ccnotify.bak` before changing the file.
- Hooks of 1.x and 2.x from a renamed clone are recognised by their exact command format when `toast.ps1` is still next to the `notify.js` they run, so upgrading no longer leaves a duplicate hook. Third-party hooks are not touched. The README describes the exact rules.
- `debug.log` is rotated to `debug.log.1` at 256 KB, and payload files left in `oneshot/` (when PowerShell failed to start) are removed after 10 minutes.
- `uninstall.sh` removes `%LOCALAPPDATA%\claude-code-toast` (new `--purge-windows` flag, which only removes that exact directory), `runtime.json`, `sessions/` and the debug logs, and keeps `config.json`. When `settings.json` is invalid it still stops the daemon, then exits with an error without removing anything.
- `daemon.idleMinutes` is passed to PowerShell as a whole number, so a fractional value no longer makes `toast.ps1` fail before it can log the error.
- `SubagentStop` without a message reads the subagent's own transcript (`agent_transcript_path`) when Claude Code sends it, instead of the main session's.
- Tests cover the delivery paths (daemon took the toast, daemon did not, no daemon, daemon starting, one-shot), the `%LOCALAPPDATA%` parser, config values of the wrong type, settings symlinks and permissions, and `uninstall.sh`. A timing assertion that could fail on a slow CI machine was made robust.

### Added

- Resident daemon: toasts appear right away instead of starting a new PowerShell and recompiling for each one. It exits after `daemon.idleMinutes` without toasts.
- Stacking per corner with a maximum count (`maxVisible`), slide-in and fade-out animation, and identical repeats from the same session reset the existing toast.
- Hovering over a toast pauses its countdown.
- Mouse actions: left click focuses the terminal (or dismisses, with `clickAction: "dismiss"`), right click dismisses, middle click dismisses all.
- Multi-monitor support through `monitor`: `primary`, `cursor` or a monitor index.
- Per-pixel alpha rendering with antialiased rounded corners.
- Experimental blur-behind backdrop (`backdrop: "blur"`). It does not follow the rounded corners: on Windows 10 it is rectangular, and some builds do not show it.
- `SubagentStop` support (off by default, `events.subagentStop`).
- Per-type notification filters (`notificationTypes.ignore`, `notificationTypes.sticky`) and a `light` theme with per-colour overrides (`themeOverrides`).
- Sticky permission toasts, and `duration: 0`, which makes every toast sticky: it stays until clicked, or until the session sends its next prompt or Claude finishes its turn.
- Sticky toasts clear by themselves when the session sends a new prompt (`UserPromptSubmit`) or Claude finishes its turn (`Stop`). Each toast carries its session id, and the dismiss only touches toasts from that session.
- Notification labels for each type (`NEEDS PERMISSION`, `NEEDS INPUT`, `AUTH ERROR`, `QUOTA`, ...).
- Command line: `--test [kind]`, `--status`, `--stop`, `--reset`, `--init-config`, `--purge-windows`.
- `debug` option and `CCNOTIFY_DEBUG=1` for a decision log in `~/.claude/ccnotify/debug.log`. Errors from the Windows side go to `%LOCALAPPDATA%\claude-code-toast\error.log`.
- Works with Node.js 18 or newer as well as Bun.
- Unit tests (`npm test`) for the hook logic and the settings merger.

### Changed

- The toast renderer is `src/ToastHost.cs`, compiled once and cached. `src/toast.ps1` is now a thin bootstrap.
- Hooks are installed for `UserPromptSubmit`, `Stop`, `SubagentStop` and `Notification`, as async command hooks with a 15 second timeout.
- The installer prefers Bun and falls back to Node.js 18 or newer.
- The config file gains new keys. Existing keys keep their names and defaults, and missing keys take the defaults.
