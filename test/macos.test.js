import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Keep the module's data directory (DATA_DIR) inside a throwaway HOME, like notify.test.js does.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccnotify-home-"));
process.env.HOME = home;
const N = await import("../src/notify.js");

function tmpDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ccnotify-${name}-`));
}

describe("detectPlatform", () => {
  test("maps win32 to windows and darwin to macos", () => {
    assert.equal(N.detectPlatform({ platform: "win32" }), "windows");
    assert.equal(N.detectPlatform({ platform: "darwin" }), "macos");
  });

  test("linux with WSL_DISTRO_NAME set is wsl; an empty value is not", () => {
    assert.equal(N.detectPlatform({ platform: "linux", env: { WSL_DISTRO_NAME: "Ubuntu" } }), "wsl");
    assert.equal(N.detectPlatform({ platform: "linux", env: { WSL_DISTRO_NAME: "" }, readProcVersion: () => "Linux version 6.5.0" }), "linux");
  });

  test("linux with a Microsoft kernel in /proc/version is wsl", () => {
    const probe = () => "Linux version 5.15.90.1-microsoft-standard-WSL2 (gcc (GCC) 11.2.0)";
    assert.equal(N.detectPlatform({ platform: "linux", env: {}, readProcVersion: probe }), "wsl");
  });

  test("linux with a plain kernel, or an unreadable /proc/version, is linux", () => {
    assert.equal(N.detectPlatform({ platform: "linux", env: {}, readProcVersion: () => "Linux version 6.5.0-generic" }), "linux");
    assert.equal(
      N.detectPlatform({
        platform: "linux",
        env: {},
        readProcVersion: () => {
          throw new Error("no /proc");
        },
      }),
      "linux",
    );
  });

  test("other platforms are returned as-is", () => {
    assert.equal(N.detectPlatform({ platform: "freebsd" }), "freebsd");
  });

  test("with no arguments it detects the real environment", () => {
    const real = N.detectPlatform();
    assert.equal(typeof real, "string");
    if (process.platform === "darwin") assert.equal(real, "macos");
    else if (process.platform === "win32") assert.equal(real, "windows");
    else if (process.platform === "linux" && !process.env.WSL_DISTRO_NAME && !/microsoft/i.test(fs.readFileSync("/proc/version", "utf8"))) {
      assert.equal(real, "linux");
    }
  });
});

describe("isWindowsHost", () => {
  test("only windows and wsl deliver toasts through PowerShell", () => {
    assert.equal(N.isWindowsHost("windows"), true);
    assert.equal(N.isWindowsHost("wsl"), true);
    assert.equal(N.isWindowsHost("macos"), false);
    assert.equal(N.isWindowsHost("linux"), false);
  });

  test("without an argument it follows the detected platform", () => {
    const expected = process.platform === "win32" || Boolean(process.env.WSL_DISTRO_NAME);
    assert.equal(N.isWindowsHost(), expected);
  });
});

describe("appleScriptLiteral", () => {
  test("escapes quotes and backslashes, backslash first", () => {
    assert.equal(N.appleScriptLiteral('a"b'), 'a\\"b');
    assert.equal(N.appleScriptLiteral("a\\b"), "a\\\\b");
    assert.equal(N.appleScriptLiteral('a\\"b'), 'a\\\\\\"b');
    assert.equal(N.appleScriptLiteral("plain text"), "plain text");
  });

  test("turns newlines, tabs and control characters into spaces", () => {
    assert.equal(N.appleScriptLiteral("a\nb"), "a b");
    assert.equal(N.appleScriptLiteral("a\r\nb"), "a  b");
    assert.equal(N.appleScriptLiteral("a\tb"), "a b");
    assert.equal(N.appleScriptLiteral("a\x01b"), "a b");
  });

  test("handles null, undefined and non-strings", () => {
    assert.equal(N.appleScriptLiteral(null), "");
    assert.equal(N.appleScriptLiteral(undefined), "");
    assert.equal(N.appleScriptLiteral(42), "42");
  });
});

const PAYLOAD = {
  kind: "done",
  label: "DONE",
  title: "my-app",
  body: "All tests pass",
  timer: "1m 02s",
  timerSecs: 62,
  sticky: false,
  duration: 6,
  sound: { enabled: true, file: null },
  sessionId: "s1",
};

describe("macOsNotifyCommand", () => {
  test("osascript form builds one -e argument with title, subtitle and sound", () => {
    const { file, args } = N.macOsNotifyCommand(PAYLOAD, { notifier: false });
    assert.equal(file, "osascript");
    assert.equal(args.length, 2);
    assert.equal(args[0], "-e");
    assert.equal(args[1], 'display notification "All tests pass" with title "my-app" subtitle "DONE · 1m 02s" sound name "Glass"');
  });

  test("omits the sound when sound.enabled is false", () => {
    const { args } = N.macOsNotifyCommand({ ...PAYLOAD, sound: { enabled: false, file: null } }, { notifier: false });
    assert.ok(!args[1].includes("sound name"));
  });

  test("terminal-notifier form uses -title, -subtitle, -message and -sound", () => {
    const { file, args } = N.macOsNotifyCommand(PAYLOAD, { notifier: true });
    assert.equal(file, "terminal-notifier");
    assert.deepEqual(args, ["-title", "my-app", "-subtitle", "DONE · 1m 02s", "-message", "All tests pass", "-sound", "Glass"]);
  });

  test("hostile text cannot break out of the AppleScript literal or add arguments", () => {
    const evil = 'x" -e \'do shell script "rm -rf /"\' -- ';
    const { args } = N.macOsNotifyCommand({ ...PAYLOAD, body: evil }, { notifier: false });
    assert.equal(args.length, 2, "the whole script stays one argument");
    assert.equal((args[1].match(/display notification/g) || []).length, 1);
    assert.ok(args[1].includes('x\\" -e'));
    assert.ok(!args[1].includes('do shell script "rm'), "inner quotes are escaped");
  });

  test("an empty body falls back to Finished and empty subtitle parts are dropped", () => {
    const { args } = N.macOsNotifyCommand({ ...PAYLOAD, body: "", label: "", timer: "" }, { notifier: false });
    assert.equal(args[1], 'display notification "Finished" with title "my-app" subtitle "" sound name "Glass"');
  });
});

describe("macOsNotify", () => {
  function recorder() {
    const calls = [];
    const exec = (file, args, opts) => calls.push({ file, args, opts });
    return { calls, exec };
  }

  test("runs osascript when terminal-notifier is not on PATH and reports the renderer", () => {
    const { calls, exec } = recorder();
    const renderer = N.macOsNotify(PAYLOAD, { exec, commandExists: () => false });
    assert.equal(renderer, "osascript");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].file, "osascript");
    assert.equal(calls[0].args[0], "-e");
    assert.equal(calls[0].opts.timeout, 8000);
  });

  test("prefers terminal-notifier when it is on PATH and only probes for that binary", () => {
    const { calls, exec } = recorder();
    const seen = [];
    const renderer = N.macOsNotify(PAYLOAD, {
      exec,
      commandExists: (name) => {
        seen.push(name);
        return true;
      },
    });
    assert.equal(renderer, "terminal-notifier");
    assert.deepEqual(seen, ["terminal-notifier"]);
    assert.equal(calls[0].file, "terminal-notifier");
  });

  test("a failed render throws so the caller can log it", () => {
    const exec = () => {
      throw Object.assign(new Error("spawn osascript ENOENT"), { code: "ENOENT" });
    };
    assert.throws(() => N.macOsNotify(PAYLOAD, { exec, commandExists: () => false }), /ENOENT/);
  });
});

describe("deliverToast on macOS", () => {
  const toast = { kind: "done", label: "DONE", body: "Ship it", timer: "9s", timerSecs: 9, sticky: false };

  test("sends the built payload through the injected exec and returns the renderer", async () => {
    const calls = [];
    const mode = await N.deliverToast(toast, N.DEFAULT_CONFIG, "my-app", "s1", {
      platform: "macos",
      exec: (file, args) => calls.push({ file, args }),
      commandExists: () => false,
    });
    assert.equal(mode, "osascript");
    assert.equal(calls.length, 1);
    const script = calls[0].args[1];
    assert.ok(script.includes('"Ship it"'));
    assert.ok(script.includes('with title "my-app"'));
    assert.ok(script.includes('subtitle "DONE · 9s"'));
  });

  test("never touches the Windows runtime: no runtime.json, no queue, no PowerShell", async () => {
    const calls = [];
    await N.deliverToast(toast, N.DEFAULT_CONFIG, "p", "s1", {
      platform: "macos",
      exec: (file) => calls.push(file),
      commandExists: () => false,
    });
    assert.deepEqual(calls, ["osascript"]);
    assert.equal(fs.existsSync(path.join(home, ".claude", "ccnotify", "runtime.json")), false);
  });

  test("on a Windows host it keeps using the injected runtime and queue", async () => {
    const rootLocal = tmpDir("rt-mac-test");
    fs.mkdirSync(path.join(rootLocal, "queue"), { recursive: true });
    const rt = { rootLocal, rootWin: "C:\\Users\\test\\AppData\\Local\\claude-code-toast" };
    const spawns = [];
    const mode = await N.deliverToast(toast, N.DEFAULT_CONFIG, "p", "s1", {
      platform: "wsl",
      runtime: rt,
      spawn: (r, args) => spawns.push(args),
    });
    assert.equal(mode, "daemon-spawned");
    assert.equal(spawns.length, 1);
    const queued = fs.readdirSync(path.join(rootLocal, "queue")).filter((name) => name.endsWith(".json"));
    assert.equal(queued.length, 1);
  });
});

describe("handleHook on macOS", () => {
  function macOpts(calls) {
    return {
      platform: "macos",
      commandExists: () => false,
      exec: (file, args) => calls.push({ file, args }),
    };
  }

  test("Stop renders natively with the project name, label and cleaned message", async () => {
    const calls = [];
    const input = { hook_event_name: "Stop", cwd: "/work/my-app", session_id: "sess-1", last_assistant_message: "**ok** done" };
    const mode = await N.handleHook(input, N.DEFAULT_CONFIG, macOpts(calls));
    assert.equal(mode, "osascript");
    const script = calls[0].args[1];
    assert.ok(script.includes('display notification "ok done"'));
    assert.ok(script.includes('with title "my-app"'));
    assert.ok(script.includes('subtitle "DONE'));
  });

  test("UserPromptSubmit records the session start and sends nothing", async () => {
    const calls = [];
    const mode = await N.handleHook(
      { hook_event_name: "UserPromptSubmit", cwd: "/work/my-app", session_id: "sess-2" },
      N.DEFAULT_CONFIG,
      macOpts(calls),
    );
    assert.equal(mode, "session-start");
    assert.deepEqual(calls, []);
    assert.ok(fs.existsSync(path.join(home, ".claude", "ccnotify", "sessions", "sess-2.json")));
  });

  test("filters apply on macOS too: ignored projects and short tasks send nothing", async () => {
    const calls = [];
    const opts = macOpts(calls);
    const ignored = await N.handleHook(
      { hook_event_name: "Stop", cwd: "/work/scratch/app", session_id: "s", last_assistant_message: "x" },
      { ...N.DEFAULT_CONFIG, ignoreProjects: ["scratch"] },
      opts,
    );
    assert.equal(ignored, "ignored");
    N.saveSessionStart("sess-old", undefined, Date.now() - 3000);
    const short = await N.handleHook(
      { hook_event_name: "Stop", cwd: "/work/app", session_id: "sess-old", last_assistant_message: "x" },
      N.DEFAULT_CONFIG,
      opts,
    );
    assert.equal(short, "none", "a 3s task with minElapsed 5 sends nothing");
    assert.deepEqual(calls, []);
  });
});

describe("Windows-only CLI flags degrade gracefully on macOS", () => {
  const originalPlatform = process.platform;

  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
  });

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
  });

  function capture(which) {
    const lines = [];
    const original = console[which];
    console[which] = (...args) => lines.push(args.join(" "));
    return {
      lines,
      restore: () => {
        console[which] = original;
      },
    };
  }

  test("--stop is a no-op with a clear message and exit 0", async () => {
    const { lines, restore } = capture("log");
    let code;
    try {
      code = await N.main(["--stop"]);
    } finally {
      restore();
    }
    assert.equal(code, 0);
    assert.ok(lines.some((l) => l.includes("no daemon on macOS")));
  });

  test("--purge-windows removes nothing and exits 0", async () => {
    const { lines, restore } = capture("log");
    let code;
    try {
      code = await N.main(["--purge-windows"]);
    } finally {
      restore();
    }
    assert.equal(code, 0);
    assert.ok(lines.some((l) => l.includes("nothing to remove")));
  });

  test("--status reports the macOS renderer and never resolves a Windows runtime", async () => {
    const { lines, restore } = capture("log");
    let code;
    try {
      code = await N.main(["--status"]);
    } finally {
      restore();
    }
    assert.equal(code, 0);
    assert.ok(lines.some((l) => l.includes("renderer:") && l.includes("macOS")));
    assert.ok(!lines.some((l) => l.startsWith("runtime:")), "no Windows runtime is resolved");
  });

  test("--test reports the render failure instead of crashing", async () => {
    const out = capture("log");
    const err = capture("error");
    let code;
    try {
      code = await N.main(["--test"]);
    } finally {
      out.restore();
      err.restore();
    }
    if (N.commandExistsSync("osascript")) {
      assert.equal(code, 0, "on a real Mac the three sample toasts are sent");
    } else {
      assert.equal(code, 1);
      assert.ok(err.lines.some((l) => l.includes("claude-code-toast:")));
    }
  });
});
