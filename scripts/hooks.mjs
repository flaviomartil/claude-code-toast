#!/usr/bin/env node
// Adds or removes the claude-code-toast hooks in a Claude Code settings.json.
//
//   node hooks.mjs install   <settingsFile> <runtimeBin> <notifyScript>
//   node hooks.mjs uninstall <settingsFile> <runtimeBin> <notifyScript>
//
// Paths are passed as arguments and never interpolated into code. Other hooks and settings are kept as they are.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EVENTS = ["UserPromptSubmit", "Stop", "SubagentStop", "Notification"];

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// POSIX single-quote quoting: ' becomes '\''
export function shQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

export function hookCommand(runtimeBin, notifyScript) {
  return `${shQuote(runtimeBin)} ${shQuote(notifyScript)}`;
}

// 1.x wrote `<bun> <clone>/src/notify.js` unquoted; 2.x writes `'<runtime>' '<clone>/src/notify.js'`.
const V1_COMMAND = /^(\/\S*\/(?:bun|node))\s+(\/\S*\/src\/notify\.js)$/;
const V2_COMMAND = /^'(\/[^']*\/(?:bun|node))'\s+'(\/[^']*\/src\/notify\.js)'$/;

// True for hooks written by this project, including ones from older versions at other paths:
//   1. the command contains the current notify.js path, or
//   2. it contains "claude-code-toast" and "notify.js" (or notify.mjs), or
//   3. it is exactly the 1.x or 2.x command shape (a bun or node binary followed by <dir>/src/notify.js, nothing
//      else) and <dir>/src/toast.ps1 exists next to that notify.js, which marks a clone of this project.
// Anything else, such as a third-party src/notify.js without toast.ps1 next to it, is left alone.
export function isOurs(command, notifyScript, { exists = fs.existsSync } = {}) {
  if (typeof command !== "string") return false;
  if (notifyScript && (command.includes(notifyScript) || command.includes(shQuote(notifyScript)))) return true;
  if (command.includes("claude-code-toast") && /notify\.m?js/.test(command)) return true;
  const m = command.trim().match(V1_COMMAND) || command.trim().match(V2_COMMAND);
  if (!m) return false;
  try {
    return exists(path.join(path.dirname(m[2]), "toast.ps1"));
  } catch {
    return false;
  }
}

function assertHooksShape(settings) {
  if (settings.hooks === undefined) return;
  if (!isPlainObject(settings.hooks)) throw new Error('"hooks" must be a JSON object');
  for (const [event, list] of Object.entries(settings.hooks)) {
    if (!Array.isArray(list)) throw new Error(`"hooks.${event}" must be an array`);
  }
}

// Removes our hook entries from a copy of `settings`. Returns { settings, changed }.
export function removeOurs(settings, notifyScript) {
  const next = JSON.parse(JSON.stringify(settings));
  let changed = false;
  if (!isPlainObject(next.hooks)) return { settings: next, changed };

  for (const event of Object.keys(next.hooks)) {
    const list = next.hooks[event];
    let eventChanged = false;
    const kept = [];
    for (const entry of list) {
      if (!isPlainObject(entry) || !Array.isArray(entry.hooks)) {
        kept.push(entry);
        continue;
      }
      const remaining = entry.hooks.filter((h) => !(isPlainObject(h) && isOurs(h.command, notifyScript)));
      if (remaining.length === entry.hooks.length) {
        kept.push(entry);
        continue;
      }
      eventChanged = true;
      if (remaining.length > 0) kept.push({ ...entry, hooks: remaining });
    }
    if (!eventChanged) continue;
    changed = true;
    if (kept.length === 0) delete next.hooks[event];
    else next.hooks[event] = kept;
  }
  if (changed && Object.keys(next.hooks).length === 0) delete next.hooks;
  return { settings: next, changed };
}

export function installHooks(settings, runtimeBin, notifyScript) {
  const { settings: next } = removeOurs(settings, notifyScript);
  if (!isPlainObject(next.hooks)) next.hooks = {};
  const command = hookCommand(runtimeBin, notifyScript);
  for (const event of EVENTS) {
    const list = Array.isArray(next.hooks[event]) ? next.hooks[event] : [];
    list.push({ matcher: "", hooks: [{ type: "command", command, async: true, timeout: 15 }] });
    next.hooks[event] = list;
  }
  return next;
}

function readSettings(file) {
  if (!fs.existsSync(file)) return { exists: false, settings: {} };
  const raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`${file} is not valid JSON (${err.message}). Nothing was changed.`);
  }
  if (!isPlainObject(parsed)) throw new Error(`${file} must contain a JSON object. Nothing was changed.`);
  return { exists: true, settings: parsed };
}

// Writes atomically next to the real file: a symlinked settings.json (dotfiles) stays a symlink and its target is
// updated, and the permissions of an existing file are kept.
export function writeSettings(file, settings) {
  let target = file;
  try {
    target = fs.realpathSync(file);
  } catch {
    // Missing file, or a dangling symlink: write where the link points, or create the file.
    try {
      const link = fs.readlinkSync(file);
      target = path.resolve(path.dirname(file), link);
    } catch {}
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  let mode = null;
  try {
    mode = fs.statSync(target).mode & 0o7777;
  } catch {}
  const tmp = `${target}.ccnotify-${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, mode === null ? undefined : { mode });
    if (mode !== null) fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}

// Copies the current file (the symlink target, when it is one) to <settingsFile>.ccnotify.bak.
function backupSettings(file) {
  const bak = `${file}.ccnotify.bak`;
  fs.copyFileSync(file, bak);
  try {
    fs.chmodSync(bak, fs.statSync(file).mode & 0o7777);
  } catch {}
}

export function run(argv) {
  const [command, settingsFile, runtimeBin, notifyScript] = argv;
  if (!["install", "uninstall"].includes(command) || !settingsFile || !runtimeBin || !notifyScript) {
    console.error("usage: hooks.mjs install|uninstall <settingsFile> <runtimeBin> <notifyScript>");
    return 2;
  }

  let loaded;
  try {
    loaded = readSettings(settingsFile);
    assertHooksShape(loaded.settings);
  } catch (err) {
    console.error(`  Error: ${err.message}`);
    return 1;
  }
  const before = JSON.stringify(loaded.settings);

  if (command === "install") {
    const next = installHooks(loaded.settings, runtimeBin, notifyScript);
    const after = JSON.stringify(next);
    if (after === before && loaded.exists) {
      console.log(`  Hooks already configured in ${settingsFile}`);
      return 0;
    }
    try {
      if (loaded.exists) backupSettings(settingsFile);
      writeSettings(settingsFile, next);
    } catch (err) {
      console.error(`  Error: could not write ${settingsFile} (${err.message})`);
      return 1;
    }
    console.log(`  Hooks configured in ${settingsFile}: ${EVENTS.join(", ")}`);
    return 0;
  }

  if (!loaded.exists) {
    console.log("  No settings file found. Nothing to uninstall.");
    return 0;
  }
  const { settings: next, changed } = removeOurs(loaded.settings, notifyScript);
  if (!changed) {
    console.log("  No hooks found to remove.");
    return 0;
  }
  try {
    backupSettings(settingsFile);
    writeSettings(settingsFile, next);
  } catch (err) {
    console.error(`  Error: could not write ${settingsFile} (${err.message})`);
    return 1;
  }
  console.log(`  Hooks removed (backup at ${settingsFile}.ccnotify.bak).`);
  return 0;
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
  process.exitCode = run(process.argv.slice(2));
}
