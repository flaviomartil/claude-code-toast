import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Under Node the module's data directory (DATA_DIR) follows this throwaway HOME, like notify.test.js does. Bun caches
// os.homedir() at startup and ignores this assignment, so DATA_DIR may still be the HOME the run started with: no test
// below writes there. Session files go to explicit directories, and everything that needs the default HOME runs in a
// child process with its own HOME.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccnotify-home-"));
process.env.HOME = home;
const N = await import("../src/notify.js");

const here = path.dirname(fileURLToPath(import.meta.url));
const NOTIFY = path.join(here, "..", "src", "notify.js");
const IS_BUN = Boolean(process.versions.bun);

function tmpDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ccnotify-${name}-`));
}

// Same rule as the renderer: C0 control characters and DEL become spaces.
const sanitized = (s) => String(s).replace(/[\x00-\x1f\x7f]/g, " ");

// ---------------------------------------------------------------- child-process helpers

// A preload that makes the child process believe it runs on macOS. Node takes it with --require, Bun with --preload.
const preloadDir = tmpDir("preload");
const DARWIN_PRELOAD = path.join(preloadDir, "darwin.cjs");
fs.writeFileSync(DARWIN_PRELOAD, 'Object.defineProperty(process, "platform", { value: "darwin", configurable: true });\n');

function runNotify(args, { env, input, darwin = false } = {}) {
  const pre = darwin ? [IS_BUN ? "--preload" : "--require", DARWIN_PRELOAD] : [];
  return spawnSync(process.execPath, [...pre, NOTIFY, ...args], { env, input, encoding: "utf8", timeout: 30000 });
}

// A directory with fake osascript / terminal-notifier scripts that log their arguments (one line per call, fields
// separated by tabs) and exit with `exitCode`. Used as the whole PATH, so no real notification can be sent.
function fakeBin(names, exitCode = 0) {
  const dir = tmpDir("fakebin");
  const log = path.join(dir, "calls.log");
  for (const name of names) {
    const script = [
      "#!/bin/sh",
      `{ printf '%s' '${name}'; for a in "$@"; do printf '\\t%s' "$a"; done; printf '\\n'; } >> "$FAKE_LOG"`,
      `exit ${exitCode}`,
      "",
    ].join("\n");
    fs.writeFileSync(path.join(dir, name), script, { mode: 0o755 });
  }
  const calls = () => {
    try {
      return fs
        .readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => line.split("\t"));
    } catch {
      return [];
    }
  };
  return { dir, log, calls };
}

// terminal-notifier installed through Homebrew on this machine would be found by the fallback lookup.
const realTerminalNotifier = N.MACOS_FALLBACK_BIN_DIRS.some((dir) => fs.existsSync(path.join(dir, "terminal-notifier")));

// ---------------------------------------------------------------- platform detection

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

  test("without an argument it follows the detected platform (/proc/version included)", () => {
    const detected = N.detectPlatform();
    const expected = detected === "windows" || detected === "wsl";
    assert.equal(N.isWindowsHost(), expected);
  });
});

describe("isWsl", () => {
  test("delegates to detectPlatform: false on Windows and macOS, true for a WSL kernel", () => {
    const wslKernel = () => "Linux version 5.15.90.1-microsoft-standard-WSL2";
    assert.equal(N.isWsl({ platform: "win32", env: { WSL_DISTRO_NAME: "Ubuntu" }, readProcVersion: wslKernel }), false);
    assert.equal(N.isWsl({ platform: "darwin", env: {}, readProcVersion: wslKernel }), false);
    assert.equal(N.isWsl({ platform: "linux", env: {}, readProcVersion: wslKernel }), true);
    assert.equal(N.isWsl({ platform: "linux", env: {}, readProcVersion: () => "Linux version 6.5.0" }), false);
    assert.equal(N.isWsl({ platform: "linux", env: { WSL_DISTRO_NAME: "Ubuntu" }, readProcVersion: () => "" }), true);
  });

  test("a whitespace-only WSL_DISTRO_NAME still counts, as before; an empty one does not", () => {
    assert.equal(N.isWsl({ platform: "linux", env: { WSL_DISTRO_NAME: " " }, readProcVersion: () => "" }), true);
    assert.equal(N.isWsl({ platform: "linux", env: { WSL_DISTRO_NAME: "" }, readProcVersion: () => "" }), false);
  });

  test("without arguments it agrees with detectPlatform", () => {
    // A whitespace-only WSL_DISTRO_NAME is the one case where the two differ on purpose (see above).
    const name = process.env.WSL_DISTRO_NAME;
    if (!name || name.trim() !== "") assert.equal(N.isWsl(), N.detectPlatform() === "wsl");
  });
});

// ---------------------------------------------------------------- escaping

describe("appleScriptLiteral", () => {
  test("escapes quotes and backslashes, backslash first", () => {
    assert.equal(N.appleScriptLiteral('a"b'), 'a\\"b');
    assert.equal(N.appleScriptLiteral("a\\b"), "a\\\\b");
    assert.equal(N.appleScriptLiteral('a\\"b'), 'a\\\\\\"b');
    assert.equal(N.appleScriptLiteral("plain text"), "plain text");
  });

  test("turns newlines, tabs, NUL and control characters into spaces", () => {
    assert.equal(N.appleScriptLiteral("a\nb"), "a b");
    assert.equal(N.appleScriptLiteral("a\r\nb"), "a  b");
    assert.equal(N.appleScriptLiteral("a\tb"), "a b");
    assert.equal(N.appleScriptLiteral("a\x01b"), "a b");
    assert.equal(N.appleScriptLiteral("a\x00b\x7f"), "a b ");
  });

  test("handles null, undefined and non-strings", () => {
    assert.equal(N.appleScriptLiteral(null), "");
    assert.equal(N.appleScriptLiteral(undefined), "");
    assert.equal(N.appleScriptLiteral(42), "42");
  });
});

describe("terminalNotifierValue", () => {
  test("turns NUL and other control characters into spaces", () => {
    assert.equal(N.terminalNotifierValue("a\x00b"), "a b");
    assert.equal(N.terminalNotifierValue("a\nb\tc\x7f"), "a b c ");
  });

  test("prefixes a backslash to values starting with - \\ ( { < [ or \"", () => {
    for (const lead of ["-", "\\", "(", "{", "<", "[", '"']) {
      const value = `${lead}x y`;
      assert.equal(N.terminalNotifierValue(value), `\\${value}`, `leading ${JSON.stringify(lead)}`);
    }
    assert.equal(N.terminalNotifierValue("-remove ALL"), "\\-remove ALL");
    assert.equal(N.terminalNotifierValue('"quoted" text'), '\\"quoted" text');
  });

  test("also prefixes when those characters follow leading whitespace", () => {
    assert.equal(N.terminalNotifierValue(" [x]"), "\\ [x]");
    assert.equal(N.terminalNotifierValue("\t -x"), "\\  -x", "a tab becomes a space, then the dash still counts");
    assert.equal(N.terminalNotifierValue("  plain"), "  plain");
  });

  test("leaves other values alone, including those characters in the middle", () => {
    assert.equal(N.terminalNotifierValue("plain"), "plain");
    assert.equal(N.terminalNotifierValue("a-b (c) [d] {e} <f> \\g"), "a-b (c) [d] {e} <f> \\g");
    assert.equal(N.terminalNotifierValue(""), "");
    assert.equal(N.terminalNotifierValue(null), "");
    assert.equal(N.terminalNotifierValue("\x00x-y"), " x-y", "a sanitized leading control character is a space, not a dash");
  });

  test("terminal-notifier receives the escaped values for a leading quote or whitespace + bracket", () => {
    const payload = { ...PAYLOAD, title: '"hi"', body: " [list]" };
    const { file, args } = N.macOsNotifyCommand(payload, { notifier: true });
    assert.equal(file, "terminal-notifier");
    assert.equal(args[args.indexOf("-title") + 1], '\\"hi"');
    assert.equal(args[args.indexOf("-message") + 1], "\\ [list]");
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

// Reads one double-quoted AppleScript literal from `script` at `start` (the opening quote) and undoes the escaping.
// Throws when the literal is malformed. Returns the decoded text and the index just past the closing quote.
function readAppleScriptLiteral(script, start) {
  assert.equal(script[start], '"', `a literal starts at ${start}`);
  let out = "";
  for (let i = start + 1; i < script.length; i += 1) {
    const c = script[i];
    if (c === "\\") {
      const next = script[i + 1];
      assert.ok(next === "\\" || next === '"', `only \\\\ and \\" escapes are produced, got \\${next}`);
      out += next;
      i += 1;
    } else if (c === '"') {
      return { text: out, end: i + 1 };
    } else {
      out += c;
    }
  }
  throw new Error("unterminated AppleScript literal");
}

// Splits the osascript script back into its parts; fails unless it has exactly the expected shape.
function parseDisplayNotification(script) {
  const head = "display notification ";
  assert.ok(script.startsWith(head));
  const body = readAppleScriptLiteral(script, head.length);
  const t = " with title ";
  assert.equal(script.slice(body.end, body.end + t.length), t);
  const title = readAppleScriptLiteral(script, body.end + t.length);
  const s = " subtitle ";
  assert.equal(script.slice(title.end, title.end + s.length), s);
  const subtitle = readAppleScriptLiteral(script, title.end + s.length);
  const rest = script.slice(subtitle.end);
  assert.ok(rest === "" || rest === ' sound name "Glass"', `nothing else follows the literals, got ${JSON.stringify(rest)}`);
  return { body: body.text, title: title.text, subtitle: subtitle.text };
}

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

  test("an absolute terminal-notifier path is used as the file", () => {
    const { file, args } = N.macOsNotifyCommand(PAYLOAD, { notifier: "/opt/homebrew/bin/terminal-notifier" });
    assert.equal(file, "/opt/homebrew/bin/terminal-notifier");
    assert.equal(args[0], "-title");
  });

  test("hostile text cannot break out of the AppleScript literal or add arguments", () => {
    const evil = 'x" -e \'do shell script "rm -rf /"\' -- ';
    const { args } = N.macOsNotifyCommand({ ...PAYLOAD, body: evil }, { notifier: false });
    assert.equal(args.length, 2, "the whole script stays one argument");
    assert.equal((args[1].match(/display notification/g) || []).length, 1);
    assert.ok(args[1].includes('x\\" -e'));
    assert.ok(!args[1].includes('do shell script "rm'), "inner quotes are escaped");
    assert.equal(parseDisplayNotification(args[1]).body, evil);
  });

  test("AppleScript literals round-trip: unescaping gives back the sanitized text", () => {
    const samples = [
      'say "hi"',
      'ends with escaped quote \\"',
      "trailing backslash \\",
      "\\\\double\\\\",
      '\\" at the start',
      "line\u2028separator and paragraph\u2029separator",
      "next\u0085line",
      "emoji 🚀👩‍💻 and flags 🇧🇷",
      "smart quotes “double” ‘single’ «guillemets»",
      "multi\nline\r\nwith\ttabs\x00and NUL\x1b[31m and DEL\x7f",
      'x" & (do shell script "id") & "',
      "",
    ];
    for (const sample of samples) {
      for (const field of ["body", "title"]) {
        const payload = { ...PAYLOAD, [field]: sample };
        const { args } = N.macOsNotifyCommand(payload, { notifier: false });
        assert.equal(args.length, 2);
        const parsed = parseDisplayNotification(args[1]);
        const fallback = field === "body" ? "Finished" : "Claude";
        assert.equal(parsed[field], sanitized(sample || fallback), `${field}: ${JSON.stringify(sample)}`);
        assert.ok(!/[\x00-\x1f\x7f]/.test(args[1]), "no control characters reach osascript");
      }
      const viaLabel = parseDisplayNotification(N.macOsNotifyCommand({ ...PAYLOAD, label: sample, timer: "" }, { notifier: false }).args[1]);
      assert.equal(viaLabel.subtitle, sanitized(sample));
    }
  });

  test("NUL and control characters never reach either renderer", () => {
    const payload = { ...PAYLOAD, title: "t\x00itle", label: "LA\x00BEL", timer: "1\n2", body: "b\x00o\r\ndy" };
    for (const notifier of [false, true]) {
      const { args } = N.macOsNotifyCommand(payload, { notifier });
      for (const arg of args) assert.ok(!/[\x00-\x1f\x7f]/.test(arg), `${notifier}: ${JSON.stringify(arg)}`);
    }
    const tn = N.macOsNotifyCommand(payload, { notifier: true }).args;
    assert.deepEqual(tn.slice(0, 6), ["-title", "t itle", "-subtitle", "LA BEL · 1 2", "-message", "b o  dy"]);
  });

  test("terminal-notifier values that look like options or literals get a leading backslash", () => {
    for (const lead of ["-", "\\", "(", "{", "<", "["]) {
      const payload = { ...PAYLOAD, title: `${lead}title`, label: `${lead}LABEL`, timer: "", body: `${lead}remove ALL` };
      const { args } = N.macOsNotifyCommand(payload, { notifier: true });
      assert.deepEqual(args.slice(0, 6), [
        "-title",
        `\\${lead}title`,
        "-subtitle",
        `\\${lead}LABEL`,
        "-message",
        `\\${lead}remove ALL`,
      ]);
    }
  });

  test("osascript keeps leading dashes and brackets as plain text inside the literal", () => {
    for (const lead of ["-", "\\", "(", "{", "<", "["]) {
      const body = `${lead}remove ALL`;
      const { args } = N.macOsNotifyCommand({ ...PAYLOAD, body }, { notifier: false });
      assert.equal(args.length, 2);
      assert.equal(parseDisplayNotification(args[1]).body, body);
    }
  });

  test("an empty body falls back to Finished and empty subtitle parts are dropped", () => {
    const { args } = N.macOsNotifyCommand({ ...PAYLOAD, body: "", label: "", timer: "" }, { notifier: false });
    assert.equal(args[1], 'display notification "Finished" with title "my-app" subtitle "" sound name "Glass"');
  });
});

// ---------------------------------------------------------------- command lookup

describe("resolveCommandSync / commandExistsSync", () => {
  function binDir(name) {
    const dir = tmpDir("bin");
    fs.writeFileSync(path.join(dir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    return dir;
  }

  test("finds terminal-notifier in a fallback dir (Homebrew) when PATH lacks it", () => {
    const brew = binDir("terminal-notifier");
    const env = { PATH: "/nonexistent-ccnotify" };
    assert.equal(N.resolveCommandSync("terminal-notifier", env, [brew]), path.join(brew, "terminal-notifier"));
    assert.equal(N.commandExistsSync("terminal-notifier", env, [brew]), true);
    assert.equal(N.commandExistsSync("terminal-notifier", env, []), false);
    assert.equal(N.resolveCommandSync("terminal-notifier", env, []), null);
  });

  test("PATH wins over the fallback dirs and the result is absolute", () => {
    const onPath = binDir("terminal-notifier");
    const brew = binDir("terminal-notifier");
    assert.equal(N.resolveCommandSync("terminal-notifier", { PATH: onPath }, [brew]), path.join(onPath, "terminal-notifier"));
    assert.ok(path.isAbsolute(N.resolveCommandSync("terminal-notifier", { PATH: onPath }, [])));
  });

  test("the default fallback dirs are the Homebrew bin directories", () => {
    assert.deepEqual(N.MACOS_FALLBACK_BIN_DIRS, ["/opt/homebrew/bin", "/usr/local/bin"]);
  });

  test("a path with a slash is checked directly; a non-executable file does not count", () => {
    const dir = binDir("tool");
    assert.equal(N.resolveCommandSync(path.join(dir, "tool"), { PATH: "" }, []), path.join(dir, "tool"));
    fs.writeFileSync(path.join(dir, "plain"), "x", { mode: 0o644 });
    assert.equal(N.commandExistsSync("plain", { PATH: dir }, []), false);
  });

  test("relative PATH entries ('.', 'bin') are skipped, so the current directory is never searched", () => {
    const dir = binDir("terminal-notifier");
    const prevCwd = process.cwd();
    process.chdir(dir);
    try {
      fs.mkdirSync("bin");
      fs.writeFileSync(path.join("bin", "terminal-notifier"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      for (const PATH of [".", "bin", `.${path.delimiter}bin`, ""]) {
        assert.equal(N.resolveCommandSync("terminal-notifier", { PATH }, []), null, `PATH=${JSON.stringify(PATH)}`);
      }
      assert.equal(N.resolveCommandSync("terminal-notifier", { PATH: `.${path.delimiter}${dir}` }, []), path.join(dir, "terminal-notifier"));
    } finally {
      process.chdir(prevCwd);
    }
  });

  test("a directory named like the command does not count", () => {
    const dir = tmpDir("bin");
    fs.mkdirSync(path.join(dir, "terminal-notifier"), { mode: 0o755 });
    assert.equal(N.resolveCommandSync("terminal-notifier", { PATH: dir }, []), null);
    assert.equal(N.resolveCommandSync(path.join(dir, "terminal-notifier"), { PATH: "" }, []), null);
    const real = binDir("terminal-notifier");
    assert.equal(N.resolveCommandSync("terminal-notifier", { PATH: `${dir}${path.delimiter}${real}` }, []), path.join(real, "terminal-notifier"));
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

  test("runs terminal-notifier by the absolute path the lookup found (Homebrew outside PATH)", () => {
    const { calls, exec } = recorder();
    const renderer = N.macOsNotify(PAYLOAD, { exec, resolveCommand: () => "/opt/homebrew/bin/terminal-notifier" });
    assert.equal(renderer, "terminal-notifier");
    assert.equal(calls[0].file, "/opt/homebrew/bin/terminal-notifier");
  });

  test("falls back to osascript when the lookup finds nothing", () => {
    const { calls, exec } = recorder();
    assert.equal(N.macOsNotify(PAYLOAD, { exec, resolveCommand: () => null }), "osascript");
    assert.equal(calls[0].file, "osascript");
  });

  test("execFileSync never receives NUL or control characters, with either renderer", () => {
    const hostile = { ...PAYLOAD, title: "-t\x00", label: "[L\x00", body: "\x00-rm\n\x00" };
    for (const found of [false, true]) {
      const { calls, exec } = recorder();
      N.macOsNotify(hostile, { exec, commandExists: () => found });
      for (const arg of [calls[0].file, ...calls[0].args]) {
        assert.ok(!arg.includes("\0"), `NUL in ${JSON.stringify(arg)}`);
        assert.ok(!/[\x00-\x1f\x7f]/.test(arg), `control character in ${JSON.stringify(arg)}`);
      }
    }
  });

  test("a failed render throws so the caller can log it", () => {
    const exec = () => {
      throw Object.assign(new Error("spawn osascript ENOENT"), { code: "ENOENT" });
    };
    assert.throws(() => N.macOsNotify(PAYLOAD, { exec, commandExists: () => false }), /ENOENT/);
  });

  test("osascript as the only renderer is not retried when it fails", () => {
    const calls = [];
    const exec = (file) => {
      calls.push(file);
      throw new Error("osascript failed");
    };
    assert.throws(() => N.macOsNotify(PAYLOAD, { exec, commandExists: () => false }), /osascript failed/);
    assert.deepEqual(calls, ["osascript"]);
  });

  test("a failed terminal-notifier is retried once with osascript, which is reported", () => {
    const calls = [];
    const exec = (file, args, opts) => {
      calls.push({ file, args, opts });
      if (file !== "osascript") throw new Error("terminal-notifier crashed");
    };
    const renderer = N.macOsNotify(PAYLOAD, { exec, resolveCommand: () => "/opt/homebrew/bin/terminal-notifier" });
    assert.equal(renderer, "osascript");
    assert.deepEqual(calls.map((c) => c.file), ["/opt/homebrew/bin/terminal-notifier", "osascript"]);
    assert.equal(calls[1].args[0], "-e");
    assert.equal(calls[1].opts.timeout, 8000);
  });

  test("when terminal-notifier and the osascript fallback both fail, the osascript error is thrown", () => {
    const calls = [];
    const exec = (file) => {
      calls.push(file);
      throw new Error(`${file} failed`);
    };
    assert.throws(() => N.macOsNotify(PAYLOAD, { exec, commandExists: () => true }), { message: "osascript failed" });
    assert.deepEqual(calls, ["terminal-notifier", "osascript"]);
  });
});

// ---------------------------------------------------------------- payload and delivery

describe("buildPayload per platform", () => {
  const toast = { kind: "done", label: "DONE", body: "b", timer: "", timerSecs: -1, sticky: false };

  test("on macOS sound.file is ignored and no path conversion runs", () => {
    const cfg = { ...N.DEFAULT_CONFIG, sound: { enabled: true, file: "/Users/me/ding.wav" } };
    const payload = N.buildPayload(toast, cfg, "p", "s", { platform: "macos" });
    assert.equal(payload.sound.file, null);
    assert.equal(payload.sound.enabled, true);
  });

  test("on a Windows host the sound file is converted as before", () => {
    const cfg = { ...N.DEFAULT_CONFIG, sound: { enabled: true, file: "C:\\Sounds\\ding.wav" } };
    assert.equal(N.buildPayload(toast, cfg, "p", "s", { platform: "wsl" }).sound.file, "C:\\Sounds\\ding.wav");
    assert.equal(N.buildPayload(toast, cfg, "p", "s", { platform: "windows" }).sound.file, "C:\\Sounds\\ding.wav");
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
    const runtimeFileBefore = fs.existsSync(N.RUNTIME_FILE);
    const opts = {
      platform: "macos",
      exec: (file) => calls.push(file),
      commandExists: () => false,
      spawn: () => assert.fail("PowerShell must not be spawned on macOS"),
    };
    Object.defineProperty(opts, "runtime", {
      enumerable: true,
      get: () => assert.fail("the Windows runtime must not be resolved on macOS"),
    });
    await N.deliverToast({ ...toast, sticky: true }, N.DEFAULT_CONFIG, "p", "s1", opts);
    assert.deepEqual(calls, ["osascript"]);
    assert.equal(fs.existsSync(N.RUNTIME_FILE), runtimeFileBefore, "runtime.json is neither created nor removed");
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
  function macOpts(calls, sessionsDir = tmpDir("sessions")) {
    return {
      platform: "macos",
      sessionsDir,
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

  test("a message with NUL reaches exec without it", async () => {
    const calls = [];
    const input = { hook_event_name: "Stop", cwd: "/work/my-app", session_id: "sess-nul", last_assistant_message: "a\x00b" };
    await N.handleHook(input, N.DEFAULT_CONFIG, macOpts(calls));
    assert.ok(!calls[0].args.some((arg) => arg.includes("\0")));
    assert.equal(parseDisplayNotification(calls[0].args[1]).body, "a b");
  });

  test("UserPromptSubmit records the session start in sessionsDir and sends nothing", async () => {
    const calls = [];
    const dir = tmpDir("sessions");
    const mode = await N.handleHook(
      { hook_event_name: "UserPromptSubmit", cwd: "/work/my-app", session_id: "sess-2" },
      N.DEFAULT_CONFIG,
      macOpts(calls, dir),
    );
    assert.equal(mode, "session-start");
    assert.deepEqual(calls, []);
    assert.ok(fs.existsSync(path.join(dir, "sess-2.json")));
  });

  test("filters apply on macOS too: ignored projects and short tasks send nothing", async () => {
    const calls = [];
    const dir = tmpDir("sessions");
    const opts = macOpts(calls, dir);
    const ignored = await N.handleHook(
      { hook_event_name: "Stop", cwd: "/work/scratch/app", session_id: "s", last_assistant_message: "x" },
      { ...N.DEFAULT_CONFIG, ignoreProjects: ["scratch"] },
      opts,
    );
    assert.equal(ignored, "ignored");
    N.saveSessionStart("sess-old", dir, Date.now() - 3000);
    const short = await N.handleHook(
      { hook_event_name: "Stop", cwd: "/work/app", session_id: "sess-old", last_assistant_message: "x" },
      N.DEFAULT_CONFIG,
      opts,
    );
    assert.equal(short, "none", "a 3s task with minElapsed 5 sends nothing");
    assert.deepEqual(calls, []);
  });

  test("a long task shows its elapsed time from the session file in sessionsDir", async () => {
    const calls = [];
    const dir = tmpDir("sessions");
    N.saveSessionStart("sess-long", dir, Date.now() - 62_000);
    await N.handleHook(
      { hook_event_name: "Stop", cwd: "/work/app", session_id: "sess-long", last_assistant_message: "x" },
      N.DEFAULT_CONFIG,
      macOpts(calls, dir),
    );
    assert.match(parseDisplayNotification(calls[0].args[1]).subtitle, /^DONE · 1m 0[23]s$/);
  });
});

// The default HOME is only used in child processes, each with its own temporary HOME and a PATH that holds nothing
// but fake notifiers.
describe("hook mode on macOS (child process, temporary HOME)", () => {
  test("UserPromptSubmit then Stop: session file under HOME and one toast through the fake notifier", () => {
    const fakeHome = tmpDir("home-mac-hook");
    const bin = fakeBin(["terminal-notifier", "osascript"]);
    const env = { HOME: fakeHome, PATH: bin.dir, FAKE_LOG: bin.log };
    const sessionId = `mac-${Date.now()}`;
    const start = runNotify([], {
      env,
      darwin: true,
      input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: sessionId, cwd: "/w/app" }),
    });
    assert.equal(start.status, 0, start.stderr);
    assert.ok(fs.existsSync(path.join(fakeHome, ".claude", "ccnotify", "sessions", `${sessionId}.json`)));
    const stop = runNotify([], {
      env,
      darwin: true,
      input: JSON.stringify({ hook_event_name: "Stop", session_id: sessionId, cwd: "/w/app", last_assistant_message: "-rm \x00 all" }),
    });
    assert.equal(stop.status, 0, stop.stderr);
    // minElapsed 5: the task above took less, so nothing is shown.
    assert.deepEqual(bin.calls(), []);
    fs.writeFileSync(
      path.join(fakeHome, ".claude", "ccnotify", "sessions", `${sessionId}.json`),
      JSON.stringify({ startedAt: Date.now() - 60_000 }),
    );
    const late = runNotify([], {
      env,
      darwin: true,
      input: JSON.stringify({ hook_event_name: "Stop", session_id: sessionId, cwd: "/w/app", last_assistant_message: "-rm \x00 all" }),
    });
    assert.equal(late.status, 0, late.stderr);
    const calls = bin.calls();
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "terminal-notifier");
    const [, titleFlag, title, subtitleFlag, subtitle, messageFlag, message] = calls[0];
    assert.deepEqual([titleFlag, title, subtitleFlag, messageFlag], ["-title", "app", "-subtitle", "-message"]);
    assert.match(subtitle, /^DONE · 1m 0\ds$/);
    assert.equal(message, "\\-rm   all", "NUL became a space and the leading dash got a backslash");
    assert.equal(fs.existsSync(path.join(fakeHome, ".claude", "ccnotify", "runtime.json")), false);
  });
});

// ---------------------------------------------------------------- CLI flags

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

  // These three only read: no config is created and no runtime is resolved.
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
});

describe("--test on macOS (child process, fake notifiers, temporary HOME)", () => {
  test("sends the three samples through terminal-notifier found on PATH", () => {
    const fakeHome = tmpDir("home-mac-test");
    const bin = fakeBin(["terminal-notifier", "osascript"]);
    const r = runNotify(["--test"], { env: { HOME: fakeHome, PATH: bin.dir, FAKE_LOG: bin.log }, darwin: true });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /through macOS notifications/);
    assert.equal((r.stdout.match(/handed off \(terminal-notifier\)/g) || []).length, 3);
    const calls = bin.calls();
    assert.equal(calls.length, 3);
    assert.ok(calls.every((c) => c[0] === "terminal-notifier" && c[1] === "-title" && c[2] === "test-project"));
    assert.ok(fs.existsSync(path.join(fakeHome, ".claude", "ccnotify", "config.json")), "the config lands in the temporary HOME");
  });

  test("uses osascript when terminal-notifier is not found", { skip: realTerminalNotifier && "terminal-notifier is installed in a Homebrew dir" }, () => {
    const fakeHome = tmpDir("home-mac-test");
    const bin = fakeBin(["osascript"]);
    const r = runNotify(["--test", "done"], { env: { HOME: fakeHome, PATH: bin.dir, FAKE_LOG: bin.log }, darwin: true });
    assert.equal(r.status, 0, r.stderr);
    const calls = bin.calls();
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "osascript");
    assert.equal(calls[0][1], "-e");
    assert.match(calls[0][2], /^display notification "This is a test notification from claude-code-toast" with title "test-project"/);
  });

  test("reports the render failure with exit 1 instead of crashing", () => {
    const fakeHome = tmpDir("home-mac-test");
    const bin = fakeBin(["terminal-notifier", "osascript"], 1);
    const r = runNotify(["--test", "done"], { env: { HOME: fakeHome, PATH: bin.dir, FAKE_LOG: bin.log }, darwin: true });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /claude-code-toast:/);
    const calls = bin.calls();
    assert.deepEqual(calls.map((c) => c[0]), ["terminal-notifier", "osascript"], "terminal-notifier failed, then the one osascript fallback failed");
  });
});

describe("CLI flags on plain Linux keep the original behaviour", { skip: N.detectPlatform() !== "linux" && "needs plain Linux" }, () => {
  const env = { HOME: tmpDir("home-linux"), PATH: "" };

  test("--purge-windows tries the Windows runtime as before and removes nothing", () => {
    const r = runNotify(["--purge-windows"], { env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /nothing to remove on the Windows side \(/);
  });

  test("--stop tries the Windows runtime as before", () => {
    const r = runNotify(["--stop"], { env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /no daemon to stop \(/);
  });

  test("--status reports the Windows runtime as unavailable, not a macOS renderer", () => {
    const r = runNotify(["--status"], { env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /runtime:\s+unavailable/);
    assert.doesNotMatch(r.stdout, /renderer:/);
  });
});
