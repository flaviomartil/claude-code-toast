#!/usr/bin/env node
// claude-code-toast v2: Claude Code hook handler for WSL2 and macOS.
// Runs under Node >= 18 and Bun. Uses node: built-ins only.
// WSL2/Windows deliver toasts through PowerShell + toast.ps1; macOS uses the native notification center.
//
//   hook mode (default)   reads the hook JSON from stdin and queues a toast
//   --test [kind]         sends sample toasts (done | permission | input | all)
//   --status              prints config, runtime and daemon state
//   --stop                asks a running daemon to quit
//   --reset               forgets the cached runtime paths
//   --init-config         creates the default config if it is missing
//   --purge-windows       stops the daemon and removes %LOCALAPPDATA%\claude-code-toast (used by uninstall.sh)

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const RUNTIME_VERSION = 2;
export const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const IS_WIN = process.platform === "win32";
export const DATA_DIR = path.join(os.homedir(), ".claude", "ccnotify");
export const CONFIG_FILE = path.join(DATA_DIR, "config.json");
export const SESSIONS_DIR = path.join(DATA_DIR, "sessions");
export const RUNTIME_FILE = path.join(DATA_DIR, "runtime.json");
export const DEBUG_LOG = path.join(DATA_DIR, "debug.log");

const LEGACY_STATE_FILE = path.join(DATA_DIR, "state.json");
const WIN_POWERSHELL = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
const SESSION_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const HEARTBEAT_FRESH_MS = 15000;
const STARTING_WINDOW_MS = 30000;
const CONSUME_WAIT_MS = 1500;
const DEBUG_LOG_MAX_BYTES = 256 * 1024;
const ONESHOT_MAX_AGE_MS = 10 * 60 * 1000;
export const WIN_ROOT_NAME = "claude-code-toast";
const CLI_FLAGS = ["--test", "--status", "--stop", "--reset", "--init-config", "--purge-windows"];

export const DEFAULT_CONFIG = {
  duration: 6,
  position: "bottom-right",
  monitor: "primary",
  minElapsed: 5,
  theme: "claude",
  themeOverrides: {},
  opacity: 0.92,
  backdrop: "none",
  maxVisible: 4,
  maxBodyChars: 300,
  clickAction: "focus",
  focusProcesses: ["WindowsTerminal", "Code", "Cursor", "wezterm-gui", "alacritty", "mintty", "ConEmu64"],
  events: { stop: true, subagentStop: false, notification: true },
  notificationTypes: {
    ignore: ["idle_prompt", "auth_success", "elicitation_complete", "elicitation_response"],
    sticky: ["permission_prompt"],
  },
  ignoreProjects: [],
  daemon: { enabled: true, idleMinutes: 60 },
  sound: { enabled: true, file: null },
  debug: false,
};

// ---------------------------------------------------------------- small helpers

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonEmptyString = (v) => (typeof v === "string" && v.trim() !== "" ? v : "");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function debugEnabled(cfg) {
  return process.env.CCNOTIFY_DEBUG === "1" || cfg?.debug === true;
}

// Moves `file` to `file.1` (replacing an older `.1`) once it is larger than `maxBytes`. Keeps one generation.
export function rotateLog(file, maxBytes = DEBUG_LOG_MAX_BYTES) {
  try {
    if (fs.statSync(file).size <= maxBytes) return false;
    fs.renameSync(file, `${file}.1`);
    return true;
  } catch {
    return false;
  }
}

// Appends only when `enabled` is true (config.debug, CCNOTIFY_DEBUG=1, or a forced error).
export function debugLog(message, enabled = false, file = DEBUG_LOG) {
  if (!enabled) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    rotateLog(file);
    fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`);
  } catch {}
}

// ---------------------------------------------------------------- config

// Plain objects merge recursively; arrays and scalars in `override` replace the base value.
// Never mutates its arguments and never returns shared references into `base`.
export function deepMerge(base, override) {
  const out = {};
  const b0 = isPlainObject(base) ? base : {};
  const o0 = isPlainObject(override) ? override : {};
  for (const key of new Set([...Object.keys(b0), ...Object.keys(o0)])) {
    const b = b0[key];
    const o = o0[key];
    if (o === undefined) out[key] = cloneValue(b);
    else if (isPlainObject(b) && isPlainObject(o)) out[key] = deepMerge(b, o);
    else out[key] = cloneValue(o);
  }
  return out;
}

function cloneValue(v) {
  if (Array.isArray(v)) return v.map(cloneValue);
  if (isPlainObject(v)) return deepMerge(v, {});
  return v;
}

const isBool = (v) => typeof v === "boolean";
const isFiniteNumber = (v) => typeof v === "number" && Number.isFinite(v);
const isNonNegative = (v) => isFiniteNumber(v) && v >= 0;
const isString = (v) => typeof v === "string";
const isStringArray = (v) => Array.isArray(v) && v.every(isString);

// Expected type of each config key. A value that fails its check is replaced by the default and reported.
// Leaves are [check, description]; nested objects are sections.
const CONFIG_SCHEMA = {
  duration: [isNonNegative, "a number >= 0"],
  position: [isString, "a string"],
  monitor: [(v) => isString(v) || isFiniteNumber(v), "a string or a number"],
  minElapsed: [isNonNegative, "a number >= 0"],
  theme: [isString, "a string"],
  themeOverrides: [isPlainObject, "an object"],
  opacity: [isFiniteNumber, "a number"],
  backdrop: [isString, "a string"],
  maxVisible: [(v) => isFiniteNumber(v) && v >= 1, "a number >= 1"],
  maxBodyChars: [(v) => isFiniteNumber(v) && v >= 1, "a number >= 1"],
  clickAction: [isString, "a string"],
  focusProcesses: [isStringArray, "an array of strings"],
  events: {
    stop: [isBool, "a boolean"],
    subagentStop: [isBool, "a boolean"],
    notification: [isBool, "a boolean"],
  },
  notificationTypes: {
    ignore: [isStringArray, "an array of strings"],
    sticky: [isStringArray, "an array of strings"],
  },
  ignoreProjects: [isStringArray, "an array of strings"],
  daemon: {
    enabled: [isBool, "a boolean"],
    idleMinutes: [isNonNegative, "a number >= 0"],
  },
  sound: {
    enabled: [isBool, "a boolean"],
    file: [(v) => v === null || isString(v), "a string or null"],
  },
  debug: [isBool, "a boolean"],
};

function normalizeSection(user, schema, prefix, warnings) {
  const out = {};
  for (const key of Object.keys(user)) {
    const value = user[key];
    if (value === undefined) continue;
    const rule = schema[key];
    const name = `${prefix}${key}`;
    if (!rule) {
      out[key] = cloneValue(value); // unknown keys are kept as they are
    } else if (Array.isArray(rule)) {
      if (rule[0](value)) out[key] = cloneValue(value);
      else warnings.push(`"${name}" must be ${rule[1]}, using default`);
    } else if (!isPlainObject(value)) {
      warnings.push(`"${name}" must be an object, using default`);
    } else {
      out[key] = normalizeSection(value, rule, `${name}.`, warnings);
    }
  }
  return out;
}

// Merges a user config over the defaults. Values of the wrong type (null included) fall back to their default,
// and each one is described in `warnings`. Never throws.
export function normalizeConfig(cfg) {
  const warnings = [];
  const user = isPlainObject(cfg) ? normalizeSection(cfg, CONFIG_SCHEMA, "", warnings) : {};
  return { config: deepMerge(DEFAULT_CONFIG, user), warnings };
}

function withDefaults(cfg) {
  return normalizeConfig(cfg).config;
}

// Reads the config. A missing file is created with defaults (unless createIfMissing is false).
// A file that fails to parse is never overwritten: defaults are used and the error is reported (and logged to
// `debugFile`, the debug log by default).
export function readConfig(file = CONFIG_FILE, { createIfMissing = true, debugFile = DEBUG_LOG } = {}) {
  if (!fs.existsSync(file)) {
    let created = false;
    if (createIfMissing) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, { flag: "wx" });
        created = true;
      } catch {}
    }
    return { config: withDefaults({}), error: null, warnings: [], created, missing: true };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!isPlainObject(parsed)) throw new Error("top-level value must be a JSON object");
  } catch (err) {
    const error = err.message;
    debugLog(`config not loaded from ${file}: ${error}`, true, debugFile);
    return { config: withDefaults({}), error, warnings: [], created: false, missing: false };
  }
  const { config, warnings } = normalizeConfig(parsed);
  return { config, error: null, warnings, created: false, missing: false };
}

export function loadConfig(file = CONFIG_FILE) {
  return readConfig(file).config;
}

// ---------------------------------------------------------------- text helpers

export function formatElapsed(secs) {
  const n = Math.max(0, Math.round(Number(secs) || 0));
  if (n < 60) return `${n}s`;
  if (n < 3600) return `${Math.floor(n / 60)}m ${String(n % 60).padStart(2, "0")}s`;
  return `${Math.floor(n / 3600)}h ${String(Math.floor((n % 3600) / 60)).padStart(2, "0")}m`;
}

// Turns markdown from an assistant message into one line of plain text for a toast.
export function cleanMarkdown(input) {
  let t = String(input ?? "").replace(/\r\n?/g, "\n");
  t = t.replace(/```[\s\S]*?(?:```|$)/g, " [code] ");
  t = t
    .split("\n")
    .map((line) => {
      if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) return "";
      return line
        .replace(/^\s*(?:>\s?)+/, "")
        .replace(/^\s{0,3}#{1,6}\s+/, "")
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "");
    })
    .join("\n");
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  t = t.replace(/`([^`\n]+)`/g, "$1");
  t = t.replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "$1");
  t = t.replace(/(^|[^\w])__(?=\S)([^\n]*?\S)__(?!\w)/g, "$1$2");
  t = t.replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1$2");
  t = t.replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, "$1$2");
  t = t.replace(/~~(?=\S)([^\n]*?\S)~~/g, "$1");
  return t.replace(/\s+/g, " ").trim();
}

// Shortens to at most `max` characters (ellipsis included), preferring a word boundary.
export function truncate(text, max) {
  const s = String(text ?? "");
  if (!Number.isFinite(max) || max <= 0) return "";
  if (s.length <= max) return s;
  const limit = max - 1;
  let head = s.slice(0, limit);
  const space = head.lastIndexOf(" ");
  if (space > max * 0.6) head = head.slice(0, space);
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  return `${head.trimEnd()}\u2026`;
}

export function projectName(cwd) {
  const s = String(cwd ?? "").replace(/[\\/]+$/, "");
  const last = s.split(/[\\/]/).pop() || "";
  return last || "Claude";
}

export function classifyNotification(type, title) {
  switch (type) {
    case "permission_prompt":
      return { kind: "permission", label: "NEEDS PERMISSION" };
    case "idle_prompt":
      return { kind: "input", label: "WAITING FOR INPUT" };
    case "elicitation_dialog":
    case "elicitation_url_dialog":
    case "agent_needs_input":
      return { kind: "input", label: "NEEDS INPUT" };
    case "agent_completed":
      return { kind: "done", label: "AGENT DONE" };
    case "auth_storage_failure":
      return { kind: "error", label: "AUTH ERROR" };
    case "auth_success":
      return { kind: "info", label: "SIGNED IN" };
    case "quota_auto_resume_stale":
    case "quota_auto_resume_disabled":
      return { kind: "error", label: "QUOTA" };
    case "quota_auto_resume_fired":
      return { kind: "info", label: "QUOTA" };
    default:
      return { kind: "info", label: typeof title === "string" && title ? title.toUpperCase() : "NOTIFICATION" };
  }
}

// ---------------------------------------------------------------- sessions

export function sanitizeSessionId(id) {
  const s = String(id ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 128);
  return s || "unknown";
}

export function pruneSessions(dir = SESSIONS_DIR, now = Date.now()) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > SESSION_TTL_MS) {
        fs.unlinkSync(file);
        removed += 1;
      }
    } catch {}
  }
  return removed;
}

export function saveSessionStart(sessionId, dir = SESSIONS_DIR, now = Date.now()) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${sanitizeSessionId(sessionId)}.json`), JSON.stringify({ startedAt: now }));
    pruneSessions(dir, now);
  } catch {}
  try {
    fs.unlinkSync(LEGACY_STATE_FILE);
  } catch {}
}

// Seconds since the session's last UserPromptSubmit, or null when no start is known.
export function elapsedFor(sessionId, dir = SESSIONS_DIR, now = Date.now()) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, `${sanitizeSessionId(sessionId)}.json`), "utf8"));
    if (typeof data.startedAt !== "number") return null;
    return Math.max(0, Math.round((now - data.startedAt) / 1000));
  } catch {
    return null;
  }
}

// Fallback for when the hook input has no assistant text: scans the tail of the transcript.
export function lastAssistantFromTranscript(file) {
  if (!file) return "";
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      const bytes = fs.readSync(fd, buf, 0, buf.length, start);
      let text = buf.subarray(0, bytes).toString("utf8");
      if (start > 0) {
        const nl = text.indexOf("\n");
        text = nl >= 0 ? text.slice(nl + 1) : "";
      }
      const lines = text.split("\n");
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i].trim();
        if (!line) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        if (entry?.type !== "assistant" || !Array.isArray(entry.message?.content)) continue;
        const parts = entry.message.content
          .filter((b) => b && b.type === "text" && typeof b.text === "string")
          .map((b) => b.text);
        if (parts.length) return parts.join("\n");
      }
      return "";
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------- decisions

export function isIgnoredProject(cwd, project, ignoreProjects) {
  if (!Array.isArray(ignoreProjects)) return false;
  return ignoreProjects.some((p) => typeof p === "string" && p !== "" && (cwd.includes(p) || project.includes(p)));
}

// Pure: maps one hook input to the toast to show, or null when nothing should be shown.
// ctx: { elapsedSecs: number|null, transcriptText: string }
export function decideToast(input, rawCfg, ctx = {}) {
  const cfg = withDefaults(rawCfg);
  if (!isPlainObject(input)) return null;
  const cwd = typeof input.cwd === "string" ? input.cwd : "";
  const project = projectName(cwd);
  if (isIgnoredProject(cwd, project, cfg.ignoreProjects)) return null;

  const event = input.hook_event_name;
  if (event === "Stop" || event === "SubagentStop") {
    const isStop = event === "Stop";
    if (isStop ? !cfg.events.stop : !cfg.events.subagentStop) return null;
    const secs = isStop && Number.isFinite(ctx.elapsedSecs) ? ctx.elapsedSecs : null;
    if (secs !== null && cfg.minElapsed > 0 && secs < cfg.minElapsed) return null;
    const raw =
      nonEmptyString(input.last_assistant_message) ||
      nonEmptyString(input.assistant_message) ||
      nonEmptyString(ctx.transcriptText);
    return {
      kind: isStop ? "done" : "subagent",
      label: isStop ? "DONE" : "SUBAGENT DONE",
      body: truncate(cleanMarkdown(raw), cfg.maxBodyChars) || "Finished",
      timer: secs !== null ? formatElapsed(secs) : "",
      timerSecs: secs ?? -1,
      sticky: false,
    };
  }

  if (event === "Notification") {
    if (!cfg.events.notification) return null;
    const type = typeof input.notification_type === "string" ? input.notification_type : "";
    const ignore = Array.isArray(cfg.notificationTypes.ignore) ? cfg.notificationTypes.ignore : [];
    if (ignore.includes(type)) return null;
    const sticky = Array.isArray(cfg.notificationTypes.sticky) && cfg.notificationTypes.sticky.includes(type);
    const { kind, label } = classifyNotification(type, input.title);
    const raw = nonEmptyString(input.message) || nonEmptyString(input.notification_message);
    return {
      kind,
      label,
      body: truncate(cleanMarkdown(raw), cfg.maxBodyChars) || "Needs your attention",
      timer: "",
      timerSecs: -1,
      sticky,
    };
  }

  return null;
}

// Windows-side path for a sound file. Absolute WSL paths are converted; failures give null.
export function windowsSoundPath(file) {
  if (typeof file !== "string" || file === "") return null;
  if (IS_WIN || !file.startsWith("/")) return file;
  try {
    return wslPath("-w", file) || null;
  } catch {
    return null;
  }
}

// `platform` defaults to the detected one. sound.file is Windows-only: on macOS it is ignored (null) and wslpath is
// never run; everywhere else it is converted exactly as before.
export function buildPayload(toast, rawCfg, project, sessionId, { platform = detectPlatform() } = {}) {
  const cfg = withDefaults(rawCfg);
  const soundFile = platform === "macos" ? null : windowsSoundPath(cfg.sound.file);
  const sticky = Boolean(toast.sticky);
  return {
    kind: toast.kind,
    label: toast.label,
    title: project,
    body: toast.body,
    timer: toast.timer || "",
    timerSecs: Number.isFinite(toast.timerSecs) ? toast.timerSecs : -1,
    sticky,
    duration: sticky ? 0 : cfg.duration,
    theme: cfg.theme,
    themeOverrides: cfg.themeOverrides,
    position: cfg.position,
    monitor: String(cfg.monitor),
    opacity: cfg.opacity,
    backdrop: cfg.backdrop,
    maxVisible: cfg.maxVisible,
    clickAction: cfg.clickAction,
    focusProcesses: cfg.focusProcesses,
    focusHint: project,
    sound: { enabled: Boolean(cfg.sound.enabled), file: soundFile },
    sessionId: sanitizeSessionId(sessionId),
    createdAt: Date.now(),
  };
}

// ---------------------------------------------------------------- platform

function readProcVersion() {
  try {
    return fs.readFileSync("/proc/version", "utf8");
  } catch {
    return "";
  }
}

// Where this process runs: "windows", "wsl" (Linux under WSL2, the original target), "macos", "linux", or another
// process.platform value. platform, env and readProcVersion are injectable so the tests can cover every branch.
export function detectPlatform({ platform = process.platform, env = process.env, readProcVersion: probe = readProcVersion } = {}) {
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "macos";
  if (platform === "linux") {
    if (nonEmptyString(env.WSL_DISTRO_NAME)) return "wsl";
    try {
      return /microsoft/i.test(probe()) ? "wsl" : "linux";
    } catch {
      return "linux";
    }
  }
  return platform;
}

// True only where toasts are delivered through PowerShell and toast.ps1. macOS renders natively and plain Linux has
// no renderer at all.
export function isWindowsHost(platform = detectPlatform()) {
  return platform === "windows" || platform === "wsl";
}

// The one platform check shared by the CLI flags (--test, --status, --stop, --purge-windows): macOS takes its native
// branch; every other platform (Windows, WSL2 and plain Linux) keeps the original PowerShell code path unchanged.
function isMacOs(platform = detectPlatform()) {
  return platform === "macos";
}

// ---------------------------------------------------------------- macOS renderer

// macOS shows toasts through the system notification center. osascript 'display notification' is the default (no
// install needed); terminal-notifier (brew install terminal-notifier) is preferred when it is found on PATH or in the
// Homebrew bin directories. There is no daemon and no queue: each toast is one short-lived process. Duration,
// position, monitor, stickiness and click actions are decided by the system notification settings, not by this tool.

const MACOS_SOUND_NAME = "Glass";

// Homebrew's bin directories (Apple silicon, then Intel). Apps started from the Dock or Finder (VS Code, for example)
// often have neither in PATH, so terminal-notifier is also looked up there.
export const MACOS_FALLBACK_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];

// Control characters (NUL, newlines and tabs included) become spaces. Exec arguments cannot carry NUL at all, and
// a line break has no place in a one-line notification.
function stripControlChars(value) {
  return String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ");
}

// Escapes a value for the inside of a double-quoted AppleScript string literal: control characters become spaces,
// then backslash and quote are escaped (backslash first). The message text can never break out of the literal, and
// osascript always receives the script as a single -e argument. No shell is involved.
export function appleScriptLiteral(value) {
  return stripControlChars(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

// Makes a value safe as the argument of a terminal-notifier option: control characters become spaces, and a value
// that starts with '-', '\', '(', '{', '<', '[' or '"' (leading whitespace ignored, so a sanitized control character
// does not hide it) gets a leading backslash, so it is never read as an option or as a quoted, list or dictionary
// literal. terminal-notifier's README documents the backslash escape for a message that starts with '-' or '['; the
// other characters are covered defensively.
export function terminalNotifierValue(value) {
  const text = stripControlChars(value);
  return /^\s*[-\\({<["]/.test(text) ? `\\${text}` : text;
}

// The subtitle line carries the event label and the elapsed time, for example "DONE · 1m 02s".
function macOsSubtitle(payload) {
  return [payload.label, payload.timer].filter(Boolean).join(" · ");
}

// Builds the [file, args] pair that shows one toast; the payload is passed as exec arguments only, never through a
// shell, and never contains NUL or other control characters. `notifier` forces the renderer: false is osascript,
// true is terminal-notifier by name, a string is the absolute path of terminal-notifier, and null looks it up.
export function macOsNotifyCommand(payload, { notifier = null } = {}) {
  const found = notifier === null ? resolveCommandSync("terminal-notifier") : notifier;
  const title = stripControlChars(payload.title || "Claude");
  const subtitle = stripControlChars(macOsSubtitle(payload));
  const body = stripControlChars(payload.body || "Finished");
  if (found) {
    const args = [
      "-title",
      terminalNotifierValue(title),
      "-subtitle",
      terminalNotifierValue(subtitle),
      "-message",
      terminalNotifierValue(body),
    ];
    if (payload.sound && payload.sound.enabled) args.push("-sound", MACOS_SOUND_NAME);
    return { file: typeof found === "string" ? found : "terminal-notifier", args };
  }
  // A complete double-quoted AppleScript literal: the escaped content inside its delimiters.
  const quoted = (value) => `"${appleScriptLiteral(value)}"`;
  let script = `display notification ${quoted(body)} with title ${quoted(title)} subtitle ${quoted(subtitle)}`;
  if (payload.sound && payload.sound.enabled) script += ` sound name ${quoted(MACOS_SOUND_NAME)}`;
  return { file: "osascript", args: ["-e", script] };
}

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// A regular file (symlinks followed) with the execute permission; directories do not count.
function isExecutableFile(file) {
  try {
    return fs.statSync(file).isFile() && isExecutable(file);
  } catch {
    return false;
  }
}

// The absolute path a command name resolves to, or null. A bare name is looked up in PATH first, then in
// `fallbackDirs` (the Homebrew bin directories by default, which GUI-started apps often lack in PATH). Entries that
// are not absolute paths ('.', 'bin', an empty entry) are skipped, so the current directory is never searched, and
// only executable regular files are accepted.
export function resolveCommandSync(name, env = process.env, fallbackDirs = MACOS_FALLBACK_BIN_DIRS) {
  if (name.includes("/")) return isExecutableFile(name) ? name : null;
  const dirs = String((env && env.PATH) || "").split(path.delimiter);
  for (const dir of [...dirs, ...(fallbackDirs || [])]) {
    if (!dir || !path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    if (isExecutableFile(file)) return file;
  }
  return null;
}

// True when a command name resolves to an executable (see resolveCommandSync). Injected in the tests; --status also
// uses it to name the renderer that is active.
export function commandExistsSync(name, env = process.env, fallbackDirs = MACOS_FALLBACK_BIN_DIRS) {
  return resolveCommandSync(name, env, fallbackDirs) !== null;
}

// Shows one toast and returns the renderer used ("terminal-notifier" or "osascript"). `exec` has the signature of
// execFileSync. terminal-notifier is located with `resolveCommand` and run by its absolute path; a `commandExists`
// (name -> boolean) injected instead runs it by name. Both are injected by the tests. When terminal-notifier fails,
// the toast is retried once with osascript and "osascript" is returned; when osascript fails (as the only renderer or
// as the fallback), its error is thrown.
export function macOsNotify(payload, { exec = execFileSync, commandExists = null, resolveCommand = resolveCommandSync } = {}) {
  const notifier = commandExists ? Boolean(commandExists("terminal-notifier")) : resolveCommand("terminal-notifier") || false;
  const execOpts = { timeout: 8000, stdio: ["ignore", "ignore", "pipe"] };
  const run = (forced) => {
    const { file, args } = macOsNotifyCommand(payload, { notifier: forced });
    exec(file, args, execOpts);
  };
  if (!notifier) {
    run(false);
    return "osascript";
  }
  try {
    run(notifier);
    return "terminal-notifier";
  } catch {
    run(false);
    return "osascript";
  }
}

// ---------------------------------------------------------------- WSL / runtime

// Linux under WSL2, as decided by detectPlatform (false on Windows itself and on macOS). Unlike detectPlatform,
// WSL_DISTRO_NAME counts whenever it is set to a non-empty value, whitespace included, as it always did here.
export function isWsl({ platform = process.platform, env = process.env, readProcVersion: probe = readProcVersion } = {}) {
  const effectiveEnv = env && env.WSL_DISTRO_NAME ? { ...env, WSL_DISTRO_NAME: "set" } : env || {};
  return detectPlatform({ platform, env: effectiveEnv, readProcVersion: probe }) === "wsl";
}

function wslPath(flag, value) {
  const out = execFileSync("wslpath", [flag, value], {
    encoding: "utf8",
    timeout: 8000,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (!out) throw new Error(`wslpath ${flag} returned nothing for ${value}`);
  return out;
}

// Decodes what a Windows command printed for %LOCALAPPDATA% and returns the path, or null when the output is not a
// usable path. Accepts a string, or a Buffer in UTF-8 (with or without BOM) or UTF-16LE (with or without BOM, as
// printed by `cmd.exe /u`). The last non-empty line wins, so banners or warnings printed before it are skipped.
export function parseLocalAppDataOutput(output) {
  let text;
  if (Buffer.isBuffer(output)) text = decodeWindowsOutput(output);
  else if (typeof output === "string") text = output;
  else return null;
  const lines = text
    .replace(/^\uFEFF/, "")
    .replace(/\u0000/g, "")
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const value = lines[lines.length - 1] || "";
  // "%LOCALAPPDATA%" comes back verbatim when the variable is not set; U+FFFD means the text was mis-decoded.
  if (!value || value.includes("%") || value.includes("\uFFFD")) return null;
  // A drive path (C:\...) or a UNC path (\\server\share\...).
  if (!/^(?:[A-Za-z]:\\|\\\\[^\\])/.test(value)) return null;
  return value.length > 3 ? value.replace(/\\+$/, "") : value;
}

function decodeWindowsOutput(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString("utf8");
  // Without a BOM: UTF-16LE text that is mostly ASCII has a zero in most odd bytes, UTF-8 text never does.
  let pairs = 0;
  let zeros = 0;
  for (let i = 1; i < buf.length; i += 2) {
    pairs += 1;
    if (buf[i] === 0) zeros += 1;
  }
  if (pairs > 0 && zeros / pairs > 0.5) return buf.toString("utf16le");
  return buf.toString("utf8");
}

// Ways to read %LOCALAPPDATA% from WSL, tried in order. None of them depends on the OEM code page:
// wslvar (from wslu, when installed), PowerShell with UTF-8 output, and cmd.exe /u (UTF-16LE output).
export function localAppDataCommands(powershell = fs.existsSync(WIN_POWERSHELL) ? WIN_POWERSHELL : "powershell.exe") {
  return [
    ["wslvar", ["LOCALAPPDATA"]],
    [
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Environment]::GetFolderPath('LocalApplicationData')",
      ],
    ],
    ["cmd.exe", ["/d", "/u", "/c", "echo %LOCALAPPDATA%"]],
  ];
}

// `exec` has the signature of execFileSync and returns a Buffer (injected by the tests).
export function resolveLocalAppData({ exec = execFileSync, commands = null } = {}) {
  if (IS_WIN) {
    if (process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA;
    throw new Error("LOCALAPPDATA is not set");
  }
  const tried = [];
  for (const [file, args] of commands || localAppDataCommands()) {
    try {
      const out = exec(file, args, {
        cwd: fs.existsSync("/mnt/c") ? "/mnt/c" : undefined,
        timeout: 8000,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      });
      const value = parseLocalAppDataOutput(out);
      if (value) return value;
      tried.push(`${path.basename(file)}: unusable output`);
    } catch (err) {
      tried.push(`${path.basename(file)}: ${(err && err.code) || "failed"}`);
    }
  }
  throw new Error(`could not resolve %LOCALAPPDATA% (is this WSL2 with Windows interop enabled?) [${tried.join("; ")}]`);
}

// Locates the Windows-side toast root and the matching WSL paths. Cached in runtime.json.
// With create: false nothing is created on either side (used by --purge-windows).
export function resolveRuntime({ useCache = true, create = true } = {}) {
  const toastPs1 = path.join(SCRIPT_DIR, "toast.ps1");
  if (useCache) {
    const cached = readJson(RUNTIME_FILE);
    if (
      cached &&
      cached.version === RUNTIME_VERSION &&
      cached.toastPs1 === toastPs1 &&
      typeof cached.rootLocal === "string" &&
      fs.existsSync(cached.rootLocal)
    ) {
      return cached;
    }
  }
  const localAppData = resolveLocalAppData();
  const rootWin = `${localAppData}\\${WIN_ROOT_NAME}`;
  const rootLocal = IS_WIN ? rootWin : wslPath("-u", rootWin);
  const toastPs1Win = IS_WIN ? toastPs1 : wslPath("-w", toastPs1);
  const powershell = !IS_WIN && isWsl() && fs.existsSync(WIN_POWERSHELL) ? WIN_POWERSHELL : "powershell.exe";
  const runtime = {
    version: RUNTIME_VERSION,
    toastPs1,
    toastPs1Win,
    powershell,
    localAppData,
    rootWin,
    rootLocal,
    resolvedAt: new Date().toISOString(),
  };
  if (!create) return runtime;
  for (const dir of ["queue", "oneshot"]) fs.mkdirSync(path.join(rootLocal, dir), { recursive: true });
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(RUNTIME_FILE, `${JSON.stringify(runtime, null, 2)}\n`);
  } catch {}
  return runtime;
}

// ---------------------------------------------------------------- delivery

// The daemon handles queue files in name order, so names must sort in the order they were written:
// a dismiss written before a toast has to sort before it. The timestamp is zero-padded and a per-process
// counter breaks ties within one millisecond.
let nameCounter = 0;
function randomName() {
  nameCounter = (nameCounter + 1) % 1000000;
  return `${String(Date.now()).padStart(15, "0")}-${String(nameCounter).padStart(6, "0")}-${crypto.randomBytes(4).toString("hex")}`;
}

function heartbeatAgeMs(rt) {
  try {
    return Date.now() - fs.statSync(path.join(rt.rootLocal, "daemon.heartbeat")).mtimeMs;
  } catch {
    return null;
  }
}

export function isDaemonAlive(rt) {
  const age = heartbeatAgeMs(rt);
  return age !== null && age >= 0 && age < HEARTBEAT_FRESH_MS;
}

// toast.ps1 writes "starting <ticks>" before it compiles ToastHost.cs, and the daemon overwrites it with plain
// ticks once it runs. While the starting heartbeat is recent, hooks queue their toasts and spawn nothing.
export function isStartingHeartbeat(content, ageMs) {
  return typeof content === "string" && content.startsWith("starting") && ageMs >= 0 && ageMs < STARTING_WINDOW_MS;
}

export function daemonStarting(rt) {
  const age = heartbeatAgeMs(rt);
  if (age === null) return false;
  let content = null;
  try {
    content = fs.readFileSync(path.join(rt.rootLocal, "daemon.heartbeat"), "utf8");
  } catch {}
  return isStartingHeartbeat(content, age);
}

function daemonState(rt) {
  if (daemonStarting(rt)) return "starting";
  return isDaemonAlive(rt) ? "alive" : "not running";
}

function spawnPowerShell(rt, args) {
  const options = { detached: true, stdio: "ignore", windowsHide: true };
  if (!IS_WIN && fs.existsSync("/mnt/c")) options.cwd = "/mnt/c";
  const child = spawn(
    rt.powershell,
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-STA", "-File", rt.toastPs1Win, ...args],
    options,
  );
  child.on("error", () => {});
  child.unref();
}

function writeQueueMessage(rt, message) {
  const name = randomName();
  const queueDir = path.join(rt.rootLocal, "queue");
  const tmp = path.join(queueDir, `${name}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(message));
  fs.renameSync(tmp, path.join(queueDir, `${name}.json`));
  return name;
}

// Removes payload files in oneshot/ that PowerShell never picked up (it deletes each one as soon as it reads it).
export function pruneOneshot(rt, now = Date.now(), maxAgeMs = ONESHOT_MAX_AGE_MS) {
  const dir = path.join(rt.rootLocal, "oneshot");
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    try {
      if (now - fs.statSync(file).mtimeMs > maxAgeMs) {
        fs.unlinkSync(file);
        removed += 1;
      }
    } catch {}
  }
  return removed;
}

// -IdleMinutes is an [int] parameter in toast.ps1: anything else would make PowerShell fail before its error log.
function idleMinutesArg(value) {
  const n = Math.round(Number(value));
  return String(Number.isFinite(n) ? Math.min(Math.max(n, 0), 100000) : DEFAULT_CONFIG.daemon.idleMinutes);
}

// Returns "daemon", "daemon-starting", "daemon-spawned" or "oneshot" to describe how the toast was handed off.
// `spawn(rt, args)` starts toast.ps1 and `consumeWaitMs` bounds the wait for a live daemon (both injected by the tests).
export async function deliver(payload, rawCfg, rt, { spawn: spawnFn = spawnPowerShell, consumeWaitMs = CONSUME_WAIT_MS } = {}) {
  const cfg = withDefaults(rawCfg);
  if (cfg.daemon.enabled) {
    const name = writeQueueMessage(rt, payload);
    // The daemon that is still starting drains the queue once it is up, so no second one is spawned.
    if (daemonStarting(rt)) return "daemon-starting";
    if (isDaemonAlive(rt)) {
      // A fresh heartbeat usually means the daemon will take the file within ~150ms.
      // Clocks on WSL and Windows can drift, so the heartbeat alone is not trusted.
      const deadline = Date.now() + consumeWaitMs;
      while (Date.now() < deadline) {
        if (!fs.existsSync(path.join(rt.rootLocal, "queue", `${name}.json`))) return "daemon";
        await sleep(Math.min(100, consumeWaitMs));
      }
      if (!fs.existsSync(path.join(rt.rootLocal, "queue", `${name}.json`))) return "daemon";
    }
    spawnFn(rt, ["-Daemon", "-Root", rt.rootWin, "-IdleMinutes", idleMinutesArg(cfg.daemon.idleMinutes)]);
    return "daemon-spawned";
  }
  pruneOneshot(rt);
  const file = `${randomName()}.json`;
  fs.writeFileSync(path.join(rt.rootLocal, "oneshot", file), JSON.stringify(payload));
  spawnFn(rt, ["-PayloadFile", `${rt.rootWin}\\oneshot\\${file}`]);
  return "oneshot";
}

// Hands one toast to the platform renderer and returns how it was delivered ("terminal-notifier", "osascript",
// "daemon", "daemon-starting", "daemon-spawned" or "oneshot"). On macOS the native notifier runs directly — no
// runtime paths, no queue, no daemon. On a Windows host the runtime is resolved and the toast goes through the
// PowerShell queue as before. opts ({ platform, exec, commandExists, resolveCommand, spawn, consumeWaitMs, runtime })
// is injectable. handleHook passes its own opts through, so they may also carry sessionsDir, which only handleHook
// reads (for the session start files) and is ignored here.
export async function deliverToast(toast, rawCfg, project, sessionId, opts = {}) {
  const platform = opts.platform ?? detectPlatform();
  const payload = buildPayload(toast, rawCfg, project, sessionId, { platform });
  if (isMacOs(platform)) return macOsNotify(payload, opts);
  const rt = opts.runtime ?? resolveRuntime();
  return deliver(payload, rawCfg, rt, opts);
}

// The runtime from runtime.json, without running anything or creating directories. Null when there is none.
export function cachedRuntime() {
  const cached = readJson(RUNTIME_FILE);
  if (!cached || cached.version !== RUNTIME_VERSION || cached.toastPs1 !== path.join(SCRIPT_DIR, "toast.ps1")) return null;
  if (typeof cached.rootLocal !== "string" || typeof cached.rootWin !== "string") return null;
  return cached;
}

// Clears the sticky toasts of one session. The dismiss is queued whether or not the heartbeat looks fresh: the WSL
// clock can lag behind Windows (after sleep, for example), so the heartbeat age is not reliable here. A daemon that
// starts later has no toasts of that session yet, so a dismiss it finds is a no-op, and it drops queue files older
// than 5 minutes. It never starts a daemon, never waits, and never throws. The default runtime is the cached one
// only: without it no toast was delivered yet, so there is nothing to clear, and nothing is run or created.
export function dismissSession(sessionId, rawCfg, { runtime = cachedRuntime } = {}) {
  try {
    const cfg = withDefaults(rawCfg);
    if (!cfg.daemon.enabled || !nonEmptyString(sessionId)) return false;
    const rt = runtime();
    if (!rt || !fs.existsSync(path.join(rt.rootLocal, "queue"))) return false;
    writeQueueMessage(rt, { cmd: "dismiss-session", sessionId: sanitizeSessionId(sessionId) });
    return true;
  } catch {
    return false;
  }
}

// opts is passed on to deliverToast (see there); opts.sessionsDir replaces SESSIONS_DIR for the session start files.
export async function handleHook(input, rawCfg = {}, opts = {}) {
  const sessionsDir = opts.sessionsDir ?? SESSIONS_DIR;
  // macOS has no daemon and no queue, so there are no sticky toasts to dismiss and no Windows runtime is read.
  const dismissable = !isMacOs(opts.platform ?? detectPlatform());
  const cfg = withDefaults(rawCfg);
  const event = input.hook_event_name;
  const cwd = typeof input.cwd === "string" ? input.cwd : "";
  const project = projectName(cwd);
  const debug = debugEnabled(cfg);
  if (isIgnoredProject(cwd, project, cfg.ignoreProjects)) return "ignored";
  if (event === "UserPromptSubmit") {
    saveSessionStart(input.session_id, sessionsDir);
    // A new prompt means the permission prompts of this session have been dealt with.
    if (dismissable) dismissSession(input.session_id, cfg);
    return "session-start";
  }
  if (event !== "Stop" && event !== "SubagentStop" && event !== "Notification") return "skipped";
  // The turn is over. This runs before the Stop toast is decided, so it also happens when that toast is filtered out,
  // and the dismiss is queued before the toast so the daemon handles it first.
  if (event === "Stop" && dismissable) dismissSession(input.session_id, cfg);

  const elapsedSecs = event === "Stop" ? elapsedFor(input.session_id, sessionsDir) : null;
  const needsTranscript =
    (event === "Stop" || event === "SubagentStop") &&
    !nonEmptyString(input.last_assistant_message) &&
    !nonEmptyString(input.assistant_message);
  // A subagent's own transcript, when Claude Code sends it; transcript_path is the main session's.
  const transcriptFile =
    event === "SubagentStop" && nonEmptyString(input.agent_transcript_path) ? input.agent_transcript_path : input.transcript_path;
  const transcriptText = needsTranscript ? lastAssistantFromTranscript(transcriptFile) : "";

  const toast = decideToast(input, cfg, { elapsedSecs, transcriptText });
  if (!toast) return "none";
  const mode = await deliverToast(toast, cfg, project, input.session_id, opts);
  debugLog(`${event} -> ${toast.kind} via ${mode}`, debug);
  return mode;
}

// ---------------------------------------------------------------- CLI

const SAMPLE_TOASTS = {
  done: {
    kind: "done",
    label: "DONE",
    body: "This is a test notification from claude-code-toast",
    timer: "42s",
    timerSecs: 42,
    sticky: false,
  },
  permission: {
    kind: "permission",
    label: "NEEDS PERMISSION",
    body: "Test permission prompt. Shown non-sticky here so it dismisses by itself.",
    timer: "",
    timerSecs: -1,
    sticky: false,
  },
  input: {
    kind: "input",
    label: "NEEDS INPUT",
    body: "Test input request. Claude is waiting for an answer.",
    timer: "",
    timerSecs: -1,
    sticky: false,
  },
};

async function runTest(which) {
  if (which !== "all" && !(which in SAMPLE_TOASTS)) {
    throw new Error(`unknown test kind "${which}" (use done, permission, input or all)`);
  }
  const kinds = which === "all" ? ["done", "permission", "input"] : [which];
  const { config } = readConfig(CONFIG_FILE, { createIfMissing: true });
  if (isMacOs()) {
    console.log("Sending test toast(s) through macOS notifications");
    for (let i = 0; i < kinds.length; i += 1) {
      const kind = kinds[i];
      const mode = await deliverToast(SAMPLE_TOASTS[kind], config, "test-project", "test", { platform: "macos" });
      console.log(`  ${kind}: handed off (${mode})`);
      if (i < kinds.length - 1) await sleep(300);
    }
    return 0;
  }
  const rt = resolveRuntime();
  console.log(`Sending ${kinds.length} test toast(s) via ${rt.powershell}`);
  for (let i = 0; i < kinds.length; i += 1) {
    const kind = kinds[i];
    const mode = await deliver(buildPayload(SAMPLE_TOASTS[kind], config, "test-project", "test"), config, rt);
    console.log(`  ${kind}: handed off (${mode})`);
    if (i < kinds.length - 1) await sleep(300);
  }
  return 0;
}

function runStatus() {
  const { error, warnings, missing } = readConfig(CONFIG_FILE, { createIfMissing: false });
  console.log(`config:    ${CONFIG_FILE}${missing ? " (missing, defaults in use)" : ""}`);
  if (error) console.log(`config error: ${error} (defaults in use, file left untouched)`);
  for (const warning of warnings) console.log(`config warning: ${warning}`);
  console.log(`debug log: ${DEBUG_LOG}`);
  if (isMacOs()) {
    const renderer = commandExistsSync("terminal-notifier") ? "terminal-notifier" : "osascript";
    console.log(`renderer:  macOS notifications via ${renderer} (no daemon; duration, position and stickiness follow System Settings)`);
    return 0;
  }
  let rt = null;
  try {
    rt = resolveRuntime();
    console.log(`runtime:   ${JSON.stringify(rt)}`);
  } catch (err) {
    console.log(`runtime:   unavailable (${err.message})`);
  }
  if (!rt) {
    console.log("daemon:    unknown (runtime not resolved)");
    return 0;
  }
  const age = heartbeatAgeMs(rt);
  console.log(`heartbeat: ${age === null ? "none" : `${Math.round(age / 1000)}s ago`}`);
  console.log(`daemon:    ${daemonState(rt)}`);
  return 0;
}

function runStop() {
  if (isMacOs()) {
    console.log("claude-code-toast: no daemon on macOS, nothing to stop");
    return 0;
  }
  let rt;
  try {
    rt = resolveRuntime();
  } catch (err) {
    console.log(`claude-code-toast: no daemon to stop (${err.message})`);
    return 0;
  }
  // A quit message written while no daemon is running would stop the next daemon too, so only send it to a live one.
  if (!isDaemonAlive(rt)) {
    console.log("claude-code-toast: no running daemon");
    return 0;
  }
  writeQueueMessage(rt, { cmd: "quit" });
  console.log("claude-code-toast: asked the daemon to quit");
  return 0;
}

// True only for a toast root that is exactly <LOCALAPPDATA>\claude-code-toast on both sides. Guards --purge-windows
// against removing an empty, generic or unexpected path.
export function isPurgeableRoot(rt) {
  if (!rt || typeof rt.rootWin !== "string" || typeof rt.rootLocal !== "string") return false;
  if (typeof rt.localAppData !== "string" || !/^(?:[A-Za-z]:\\|\\\\[^\\])/.test(rt.localAppData)) return false;
  if (rt.rootWin !== `${rt.localAppData}\\${WIN_ROOT_NAME}`) return false;
  if (!rt.rootWin.endsWith(`\\${WIN_ROOT_NAME}`)) return false;
  const local = IS_WIN ? path.win32.normalize(rt.rootLocal) : path.posix.normalize(rt.rootLocal);
  if (!path.isAbsolute(local)) return false;
  const parent = path.dirname(local);
  if (path.basename(local) !== WIN_ROOT_NAME || parent === local || path.dirname(parent) === parent) return false;
  return true;
}

// Removes %LOCALAPPDATA%\claude-code-toast (queue, compiled DLLs, logs). Stops a running daemon first and gives it a
// few seconds to exit so its files are no longer in use.
async function runPurgeWindows() {
  if (isMacOs()) {
    console.log("claude-code-toast: no Windows side on macOS, nothing to remove");
    return 0;
  }
  let rt;
  try {
    rt = resolveRuntime({ create: false });
  } catch (err) {
    console.log(`claude-code-toast: nothing to remove on the Windows side (${err.message})`);
    return 0;
  }
  if (!isPurgeableRoot(rt)) {
    console.error(`claude-code-toast: refusing to remove unexpected path ${JSON.stringify(rt.rootLocal)}`);
    return 1;
  }
  if (!fs.existsSync(rt.rootLocal)) {
    console.log(`claude-code-toast: ${rt.rootWin} does not exist`);
    return 0;
  }
  try {
    if (fs.lstatSync(rt.rootLocal).isSymbolicLink()) {
      console.error(`claude-code-toast: refusing to remove ${rt.rootLocal}: it is a symbolic link`);
      return 1;
    }
  } catch {}
  if (isDaemonAlive(rt) && !daemonStarting(rt)) {
    try {
      writeQueueMessage(rt, { cmd: "quit" });
    } catch {}
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && heartbeatAgeMs(rt) !== null) await sleep(250);
  try {
    fs.rmSync(rt.rootLocal, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
  } catch (err) {
    console.error(`claude-code-toast: could not fully remove ${rt.rootWin} (${err.code || err.message}). Remove it by hand.`);
    return 1;
  }
  console.log(`claude-code-toast: removed ${rt.rootWin}`);
  return 0;
}

function runReset() {
  try {
    fs.unlinkSync(RUNTIME_FILE);
  } catch {}
  console.log(`removed cached runtime: ${RUNTIME_FILE}`);
  return 0;
}

function runInitConfig() {
  const { created, missing } = readConfig(CONFIG_FILE, { createIfMissing: true });
  if (created) {
    console.log(`created default config: ${CONFIG_FILE}`);
    return 0;
  }
  if (missing) {
    console.log(`could not create config: ${CONFIG_FILE}`);
    return 1;
  }
  console.log(`config already present: ${CONFIG_FILE}`);
  return 0;
}

async function runHook() {
  const raw = await readStdin();
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }
  if (!isPlainObject(input)) return;
  const { config } = readConfig(CONFIG_FILE, { createIfMissing: true });
  try {
    await handleHook(input, config);
  } catch (err) {
    debugLog(`hook failed: ${err.stack || err}`, debugEnabled(config));
  }
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Returns the process exit code. Hook mode always returns 0 so a failure never blocks Claude Code.
export async function main(argv = []) {
  const flag = CLI_FLAGS.find((f) => argv.includes(f));
  try {
    if (flag === "--test") {
      const i = argv.indexOf(flag);
      const value = argv[i + 1];
      return await runTest(value && !value.startsWith("--") ? value : "all");
    }
    if (flag === "--status") return runStatus();
    if (flag === "--stop") return runStop();
    if (flag === "--reset") return runReset();
    if (flag === "--init-config") return runInitConfig();
    if (flag === "--purge-windows") return await runPurgeWindows();
    await runHook();
    return 0;
  } catch (err) {
    if (flag) {
      console.error(`claude-code-toast: ${err.message}`);
      return 1;
    }
    debugLog(`unexpected error: ${err.stack || err}`, true);
    return 0;
  }
}

function isMainModule() {
  try {
    if (!process.argv[1]) return false;
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.exitCode = 0;
    },
  );
}
