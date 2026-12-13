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

// True for hooks written by this project, including ones from older versions at other paths.
export function isOurs(command, notifyScript) {
  if (typeof command !== "string") return false;
  if (notifyScript && (command.includes(notifyScript) || command.includes(shQuote(notifyScript)))) return true;
  return command.includes("claude-code-toast") && /notify\.m?js/.test(command);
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

function writeSettings(file, settings) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.ccnotify-${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`);
  fs.renameSync(tmp, file);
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
    if (loaded.exists) fs.copyFileSync(settingsFile, `${settingsFile}.ccnotify.bak`);
    writeSettings(settingsFile, next);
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
  writeSettings(settingsFile, next);
  console.log("  Hooks removed.");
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
