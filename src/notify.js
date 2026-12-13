#!/usr/bin/env node
// claude-code-toast v2: Claude Code hook handler for WSL2.
// Runs under Node >= 18 and Bun. Uses node: built-ins only.
//
//   hook mode (default)   reads the hook JSON from stdin and queues a toast
//   --test [kind]         sends sample toasts (done | permission | input | all)
//   --status              prints config, runtime and daemon state
//   --stop                asks a running daemon to quit
//   --reset               forgets the cached runtime paths
//   --init-config         creates the default config if it is missing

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
const CLI_FLAGS = ["--test", "--status", "--stop", "--reset", "--init-config"];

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

// Appends only when `enabled` is true (config.debug, CCNOTIFY_DEBUG=1, or a forced error).
export function debugLog(message, enabled = false) {
  if (!enabled) return;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(DEBUG_LOG, `${new Date().toISOString()} ${message}\n`);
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

function withDefaults(cfg) {
  return deepMerge(DEFAULT_CONFIG, isPlainObject(cfg) ? cfg : {});
}

// Reads the config. A missing file is created with defaults (unless createIfMissing is false).
// A file that fails to parse is never overwritten: defaults are used and the error is reported.
export function readConfig(file = CONFIG_FILE, { createIfMissing = true } = {}) {
  if (!fs.existsSync(file)) {
    let created = false;
    if (createIfMissing) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, { flag: "wx" });
        created = true;
      } catch {}
    }
    return { config: withDefaults({}), error: null, created, missing: true };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!isPlainObject(parsed)) throw new Error("top-level value must be a JSON object");
    return { config: withDefaults(parsed), error: null, created: false, missing: false };
  } catch (err) {
    const error = err.message;
    debugLog(`config not loaded from ${file}: ${error}`, true);
    return { config: withDefaults({}), error, created: false, missing: false };
  }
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

export function buildPayload(toast, rawCfg, project, sessionId) {
  const cfg = withDefaults(rawCfg);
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
    sound: { enabled: Boolean(cfg.sound.enabled), file: windowsSoundPath(cfg.sound.file) },
    sessionId: sanitizeSessionId(sessionId),
    createdAt: Date.now(),
  };
}

// ---------------------------------------------------------------- WSL / runtime

export function isWsl() {
  if (IS_WIN) return false;
  if (process.env.WSL_DISTRO_NAME) return true;
  try {
    return /microsoft/i.test(fs.readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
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

function resolveLocalAppData() {
  if (IS_WIN) {
    if (process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA;
    throw new Error("LOCALAPPDATA is not set");
  }
  let out;
  try {
    out = execFileSync("cmd.exe", ["/d", "/c", "echo %LOCALAPPDATA%"], {
      cwd: fs.existsSync("/mnt/c") ? "/mnt/c" : undefined,
      encoding: "utf8",
      timeout: 8000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw new Error("cmd.exe is not reachable (is this WSL2 with Windows interop enabled?)");
  }
  const lines = out.replace(/\r/g, "").split("\n").map((s) => s.trim()).filter(Boolean);
  const value = lines[lines.length - 1] || "";
  if (!value || value.includes("%")) throw new Error("could not resolve %LOCALAPPDATA% through cmd.exe");
  return value;
}

// Locates the Windows-side toast root and the matching WSL paths. Cached in runtime.json.
export function resolveRuntime({ useCache = true } = {}) {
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
  const rootWin = `${localAppData}\\claude-code-toast`;
  const rootLocal = IS_WIN ? rootWin : wslPath("-u", rootWin);
  const toastPs1Win = IS_WIN ? toastPs1 : wslPath("-w", toastPs1);
  const powershell = !IS_WIN && isWsl() && fs.existsSync(WIN_POWERSHELL) ? WIN_POWERSHELL : "powershell.exe";
  for (const dir of ["queue", "oneshot"]) fs.mkdirSync(path.join(rootLocal, dir), { recursive: true });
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

// Returns "daemon", "daemon-starting", "daemon-spawned" or "oneshot" to describe how the toast was handed off.
export async function deliver(payload, rawCfg, rt) {
  const cfg = withDefaults(rawCfg);
  if (cfg.daemon.enabled) {
    const name = writeQueueMessage(rt, payload);
    // The daemon that is still starting drains the queue once it is up, so no second one is spawned.
    if (daemonStarting(rt)) return "daemon-starting";
    if (isDaemonAlive(rt)) {
      // A fresh heartbeat usually means the daemon will take the file within ~150ms.
      // Clocks on WSL and Windows can drift, so the heartbeat alone is not trusted.
      const deadline = Date.now() + CONSUME_WAIT_MS;
      while (Date.now() < deadline) {
        if (!fs.existsSync(path.join(rt.rootLocal, "queue", `${name}.json`))) return "daemon";
        await sleep(100);
      }
    }
    spawnPowerShell(rt, ["-Daemon", "-Root", rt.rootWin, "-IdleMinutes", String(cfg.daemon.idleMinutes)]);
    return "daemon-spawned";
  }
  const file = `${randomName()}.json`;
  fs.writeFileSync(path.join(rt.rootLocal, "oneshot", file), JSON.stringify(payload));
  spawnPowerShell(rt, ["-PayloadFile", `${rt.rootWin}\\oneshot\\${file}`]);
  return "oneshot";
}

// Clears the sticky toasts of one session. It is sent only to a running daemon (it never starts one), it does not
// wait for the daemon to act on it, and it never throws.
export function dismissSession(sessionId, rawCfg, { runtime = () => resolveRuntime() } = {}) {
  try {
    const cfg = withDefaults(rawCfg);
    if (!cfg.daemon.enabled || !nonEmptyString(sessionId)) return false;
    const rt = runtime();
    if (!isDaemonAlive(rt)) return false;
    writeQueueMessage(rt, { cmd: "dismiss-session", sessionId: sanitizeSessionId(sessionId) });
    return true;
  } catch {
    return false;
  }
}

export async function handleHook(input, rawCfg = {}) {
  const cfg = withDefaults(rawCfg);
  const event = input.hook_event_name;
  const cwd = typeof input.cwd === "string" ? input.cwd : "";
  const project = projectName(cwd);
  const debug = debugEnabled(cfg);
  if (isIgnoredProject(cwd, project, cfg.ignoreProjects)) return "ignored";
  if (event === "UserPromptSubmit") {
    saveSessionStart(input.session_id);
    // A new prompt means the permission prompts of this session have been dealt with.
    dismissSession(input.session_id, cfg);
    return "session-start";
  }
  if (event !== "Stop" && event !== "SubagentStop" && event !== "Notification") return "skipped";
  // The turn is over. This runs before the Stop toast is decided, so it also happens when that toast is filtered out,
  // and the dismiss is queued before the toast so the daemon handles it first.
  if (event === "Stop") dismissSession(input.session_id, cfg);

  const elapsedSecs = event === "Stop" ? elapsedFor(input.session_id) : null;
  const needsTranscript =
    (event === "Stop" || event === "SubagentStop") &&
    !nonEmptyString(input.last_assistant_message) &&
    !nonEmptyString(input.assistant_message);
  const transcriptText = needsTranscript ? lastAssistantFromTranscript(input.transcript_path) : "";

  const toast = decideToast(input, cfg, { elapsedSecs, transcriptText });
  if (!toast) return "none";
  const rt = resolveRuntime();
  const mode = await deliver(buildPayload(toast, cfg, project, input.session_id), cfg, rt);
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
  const { error, missing } = readConfig(CONFIG_FILE, { createIfMissing: false });
  console.log(`config:    ${CONFIG_FILE}${missing ? " (missing, defaults in use)" : ""}`);
  if (error) console.log(`config error: ${error} (defaults in use, file left untouched)`);
  console.log(`debug log: ${DEBUG_LOG}`);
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
