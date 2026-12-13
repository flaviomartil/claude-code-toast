import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { hookCommand, isOurs } from "../scripts/hooks.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOKS = path.join(here, "..", "scripts", "hooks.mjs");
const EVENTS = ["UserPromptSubmit", "Stop", "SubagentStop", "Notification"];

// Paths with a space and a single quote, to exercise quoting.
const RUNTIME = "/opt/bun dir/it's/bun";
const NOTIFY = "/home/u/tools 'x'/claude-code-toast/src/notify.js";
const LEGACY_NOTIFY = "/old/path/claude-code-toast/src/notify.js";

function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccnotify hooks "));
  const settings = path.join(dir, "my dir", "it's", "settings.json");
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  return { dir, settings };
}

function hooksCli(action, settings, runtime = RUNTIME, notify = NOTIFY) {
  return spawnSync(process.execPath, [HOOKS, action, settings, runtime, notify], { encoding: "utf8" });
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function ourCommands(settings) {
  const out = [];
  for (const list of Object.values(settings.hooks ?? {})) {
    for (const entry of list) {
      for (const h of entry.hooks ?? []) {
        if (h.command && h.command.includes("claude-code-toast")) out.push(h.command);
      }
    }
  }
  return out;
}

const legacyEntry = (command) => ({ matcher: "", hooks: [{ type: "command", command }] });

describe("hooks.mjs install", () => {
  test("fresh install creates the file with one async hook per event", () => {
    const { settings } = workspace();
    const r = hooksCli("install", settings);
    assert.equal(r.status, 0, r.stderr);
    const data = readJson(settings);
    const command = `'/opt/bun dir/it'\\''s/bun' '/home/u/tools '\\''x'\\''/claude-code-toast/src/notify.js'`;
    assert.deepEqual(Object.keys(data.hooks).sort(), [...EVENTS].sort());
    for (const ev of EVENTS) {
      assert.deepEqual(data.hooks[ev], [{ matcher: "", hooks: [{ type: "command", command, async: true, timeout: 15 }] }], ev);
    }
    assert.ok(fs.readFileSync(settings, "utf8").endsWith("}\n"), "2-space JSON with trailing newline");
  });

  test("re-running install is idempotent: no duplicates, no backup, file unchanged", () => {
    const { settings } = workspace();
    hooksCli("install", settings);
    const first = fs.readFileSync(settings, "utf8");
    const r = hooksCli("install", settings);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(settings, "utf8"), first);
    assert.equal(fs.existsSync(`${settings}.ccnotify.bak`), false);
    assert.equal(ourCommands(readJson(settings)).length, EVENTS.length);
  });

  test("upgrades a legacy entry at another path and keeps a backup of the old file", () => {
    const { settings } = workspace();
    const legacy = {
      model: "opus",
      hooks: {
        Stop: [legacyEntry(`bun ${LEGACY_NOTIFY}`)],
        Notification: [legacyEntry(`bun ${LEGACY_NOTIFY}`)],
        UserPromptSubmit: [legacyEntry(`bun ${LEGACY_NOTIFY}`)],
      },
    };
    fs.writeFileSync(settings, JSON.stringify(legacy, null, 2));
    const r = hooksCli("install", settings);
    assert.equal(r.status, 0, r.stderr);

    const data = readJson(settings);
    assert.equal(data.model, "opus");
    assert.equal(ourCommands(data).some((c) => c.includes(LEGACY_NOTIFY)), false, "legacy command removed");
    assert.equal(data.hooks.Stop.length, 1);
    assert.equal(ourCommands(data).length, EVENTS.length);
    assert.deepEqual(readJson(`${settings}.ccnotify.bak`), legacy);
  });

  test("unrelated hooks and settings survive, including hooks sharing an entry with ours", () => {
    const { settings } = workspace();
    const original = {
      permissions: { allow: ["Bash(ls)"] },
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo guard" }] }],
        Stop: [{ matcher: "", hooks: [{ type: "command", command: "echo keep" }, { type: "command", command: `bun ${LEGACY_NOTIFY}` }] }],
      },
    };
    fs.writeFileSync(settings, JSON.stringify(original));
    const r = hooksCli("install", settings);
    assert.equal(r.status, 0, r.stderr);

    const data = readJson(settings);
    assert.deepEqual(data.permissions, original.permissions);
    assert.deepEqual(data.hooks.PreToolUse, original.hooks.PreToolUse);
    assert.deepEqual(data.hooks.Stop[0], { matcher: "", hooks: [{ type: "command", command: "echo keep" }] });
    assert.equal(data.hooks.Stop.length, 2);
  });

  test("the hook command survives a POSIX shell with spaces and quotes", () => {
    const { settings } = workspace();
    hooksCli("install", settings);
    const command = readJson(settings).hooks.Stop[0].hooks[0].command;
    const printed = execFileSync("/bin/sh", ["-c", `printf '%s\\n' ${command}`], { encoding: "utf8" });
    assert.deepEqual(printed.split("\n").slice(0, 2), [RUNTIME, NOTIFY]);
  });

  test("invalid JSON is reported, exits 1 and leaves the file alone", () => {
    const { settings } = workspace();
    const broken = '{ "hooks": ';
    fs.writeFileSync(settings, broken);
    const r = hooksCli("install", settings);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not valid JSON/);
    assert.equal(fs.readFileSync(settings, "utf8"), broken);
  });

  test("a non-array event value is refused rather than overwritten", () => {
    const { settings } = workspace();
    const original = { hooks: { Stop: { oops: true } } };
    fs.writeFileSync(settings, JSON.stringify(original));
    const r = hooksCli("install", settings);
    assert.equal(r.status, 1);
    assert.deepEqual(readJson(settings), original);
  });

  test("usage errors exit 2", () => {
    const r = spawnSync(process.execPath, [HOOKS, "install"], { encoding: "utf8" });
    assert.equal(r.status, 2);
  });
});

describe("writing settings.json", () => {
  test("a symlinked settings.json stays a symlink and its target is updated", () => {
    const { dir, settings } = workspace();
    const real = path.join(dir, "dotfiles", "claude-settings.json");
    fs.mkdirSync(path.dirname(real), { recursive: true });
    fs.writeFileSync(real, JSON.stringify({ theme: "dark" }));
    fs.symlinkSync(path.relative(path.dirname(settings), real), settings);

    assert.equal(hooksCli("install", settings).status, 0);
    assert.ok(fs.lstatSync(settings).isSymbolicLink(), "still a symlink after install");
    assert.equal(ourCommands(readJson(real)).length, EVENTS.length);
    assert.deepEqual(readJson(`${settings}.ccnotify.bak`), { theme: "dark" });

    assert.equal(hooksCli("uninstall", settings).status, 0);
    assert.ok(fs.lstatSync(settings).isSymbolicLink(), "still a symlink after uninstall");
    assert.deepEqual(readJson(real), { theme: "dark" });
    assert.deepEqual(fs.readdirSync(path.dirname(real)).sort(), ["claude-settings.json"], "no temp file left next to the target");
  });

  test("the permissions of the existing file are kept", { skip: process.platform === "win32" }, () => {
    const { settings } = workspace();
    fs.writeFileSync(settings, JSON.stringify({ theme: "dark" }));
    fs.chmodSync(settings, 0o600);
    assert.equal(hooksCli("install", settings).status, 0);
    assert.equal(fs.statSync(settings).mode & 0o777, 0o600);
    assert.equal(fs.statSync(`${settings}.ccnotify.bak`).mode & 0o777, 0o600);
    assert.equal(hooksCli("uninstall", settings).status, 0);
    assert.equal(fs.statSync(settings).mode & 0o777, 0o600);
  });
});

describe("isOurs", () => {
  test("recognises a 1.x hook from a renamed clone by its exact shape and the toast.ps1 next to it", () => {
    const clone = fs.mkdtempSync(path.join(os.tmpdir(), "renamed-clone-"));
    fs.mkdirSync(path.join(clone, "src"));
    fs.writeFileSync(path.join(clone, "src", "notify.js"), "");
    fs.writeFileSync(path.join(clone, "src", "toast.ps1"), "");
    const v1 = `/home/u/.bun/bin/bun ${clone}/src/notify.js`;
    assert.equal(isOurs(v1, NOTIFY), true);
    assert.equal(isOurs(`'/usr/bin/node' '${clone}/src/notify.js'`, NOTIFY), true, "2.x shape from another clone");

    const { settings } = workspace();
    fs.writeFileSync(settings, JSON.stringify({ hooks: { Stop: [legacyEntry(v1)] } }));
    hooksCli("install", settings);
    const commands = readJson(settings).hooks.Stop.map((e) => e.hooks[0].command);
    assert.equal(commands.length, 1, "the renamed 1.x hook was replaced, not duplicated");
  });

  test("leaves third-party hooks alone", () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "other-tool-"));
    fs.mkdirSync(path.join(other, "src"));
    fs.writeFileSync(path.join(other, "src", "notify.js"), "");
    // Same shape as a 1.x hook, but no toast.ps1 next to it.
    assert.equal(isOurs(`/usr/bin/bun ${other}/src/notify.js`, NOTIFY), false);
    // Extra arguments, other scripts, or other runtimes do not match.
    assert.equal(isOurs(`/usr/bin/bun ${other}/src/notify.js --flag`, NOTIFY), false);
    assert.equal(isOurs("/usr/bin/bun /opt/tool/src/notify.js", NOTIFY, { exists: () => false }), false);
    assert.equal(isOurs("python3 /opt/tool/src/notify.js", NOTIFY, { exists: () => true }), false);
    assert.equal(isOurs("echo notify.js", NOTIFY), false);
    assert.equal(isOurs("/usr/bin/bun /opt/tool/notify.js", NOTIFY, { exists: () => true }), false);
    assert.equal(isOurs(undefined, NOTIFY), false);
  });

  test("still recognises the current script and any claude-code-toast notify.js", () => {
    assert.equal(isOurs(hookCommand(RUNTIME, NOTIFY), NOTIFY), true);
    assert.equal(isOurs(`bun ${LEGACY_NOTIFY}`, NOTIFY), true);
  });
});

// uninstall.sh talks to Windows through notify.js (--stop, --purge-windows), so it only runs where there is none.
function onWslOrWindows() {
  if (process.platform === "win32" || process.env.WSL_DISTRO_NAME || fs.existsSync("/mnt/c")) return true;
  try {
    return /microsoft/i.test(fs.readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
}

describe("uninstall.sh", { skip: onWslOrWindows() && "needs a host without Windows interop" }, () => {
  const UNINSTALL = path.join(here, "..", "uninstall.sh");

  function fakeHome(settingsText) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccnotify-uninstall-"));
    const data = path.join(home, ".claude", "ccnotify");
    fs.mkdirSync(path.join(data, "sessions"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", "settings.json"), settingsText);
    fs.writeFileSync(path.join(data, "config.json"), "{}");
    fs.writeFileSync(path.join(data, "runtime.json"), "{}");
    fs.writeFileSync(path.join(data, "sessions", "s.json"), "{}");
    return { home, data };
  }

  function runUninstall(home) {
    const env = { HOME: home, PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` };
    return spawnSync("bash", [UNINSTALL], { env, encoding: "utf8" });
  }

  test("an invalid settings.json aborts with exit 1 and removes nothing", () => {
    const { home, data } = fakeHome('{ "hooks": ');
    const r = runUninstall(home);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /not valid JSON/);
    assert.match(r.stderr, /no hooks or files were removed/);
    assert.equal(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"), '{ "hooks": ');
    assert.ok(fs.existsSync(path.join(data, "runtime.json")));
    assert.ok(fs.existsSync(path.join(data, "sessions", "s.json")));
  });

  test("removes the hooks, runtime.json and sessions/, and keeps config.json", () => {
    const { home, data } = fakeHome(JSON.stringify({ theme: "dark" }));
    const settings = path.join(home, ".claude", "settings.json");
    hooksCli("install", settings);
    const r = runUninstall(home);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(readJson(settings), { theme: "dark" });
    assert.equal(fs.existsSync(path.join(data, "runtime.json")), false);
    assert.equal(fs.existsSync(path.join(data, "sessions")), false);
    assert.ok(fs.existsSync(path.join(data, "config.json")));
  });
});

describe("hooks.mjs uninstall", () => {
  test("removes only our hooks and drops event arrays that become empty", () => {
    const { settings } = workspace();
    fs.writeFileSync(
      settings,
      JSON.stringify({
        theme: "dark",
        hooks: {
          PreToolUse: [{ matcher: "", hooks: [{ type: "command", command: "echo guard" }] }],
          Stop: [{ matcher: "", hooks: [{ type: "command", command: "echo keep" }] }],
        },
      }),
    );
    hooksCli("install", settings);
    const r = hooksCli("uninstall", settings);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Hooks removed/);

    const data = readJson(settings);
    assert.equal(data.theme, "dark");
    assert.deepEqual(data.hooks, {
      PreToolUse: [{ matcher: "", hooks: [{ type: "command", command: "echo guard" }] }],
      Stop: [{ matcher: "", hooks: [{ type: "command", command: "echo keep" }] }],
    });
  });

  test("removes the hooks key entirely when nothing else was in it", () => {
    const { settings } = workspace();
    fs.writeFileSync(settings, JSON.stringify({ theme: "dark" }));
    hooksCli("install", settings);
    hooksCli("uninstall", settings);
    assert.deepEqual(readJson(settings), { theme: "dark" });
  });

  test("removes legacy entries at other paths", () => {
    const { settings } = workspace();
    fs.writeFileSync(settings, JSON.stringify({ hooks: { Stop: [legacyEntry(`bun ${LEGACY_NOTIFY}`)] } }));
    hooksCli("uninstall", settings);
    assert.deepEqual(readJson(settings), {});
  });

  test("leaves the file byte-identical when there is nothing to remove", () => {
    const { settings } = workspace();
    const text = '{\n    "theme":   "dark"\n}';
    fs.writeFileSync(settings, text);
    const r = hooksCli("uninstall", settings);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /No hooks found to remove/);
    assert.equal(fs.readFileSync(settings, "utf8"), text);
  });

  test("keeps a backup of the file before removing the hooks", () => {
    const { settings } = workspace();
    fs.writeFileSync(settings, JSON.stringify({ theme: "dark" }));
    hooksCli("install", settings);
    const installed = fs.readFileSync(settings, "utf8");
    fs.rmSync(`${settings}.ccnotify.bak`);
    const r = hooksCli("uninstall", settings);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(`${settings}.ccnotify.bak`, "utf8"), installed);
    assert.deepEqual(readJson(settings), { theme: "dark" });
  });

  test("a missing settings file is not an error", () => {
    const { dir } = workspace();
    const r = hooksCli("uninstall", path.join(dir, "absent.json"));
    assert.equal(r.status, 0);
    assert.match(r.stdout, /Nothing to uninstall/);
  });
});
