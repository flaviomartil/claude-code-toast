import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Keep the module's data directory (DATA_DIR) inside a throwaway HOME.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ccnotify-home-"));
process.env.HOME = home;
const N = await import("../src/notify.js");

const here = path.dirname(fileURLToPath(import.meta.url));
const NOTIFY = path.join(here, "..", "src", "notify.js");

function tmpDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ccnotify-${name}-`));
}

describe("formatElapsed", () => {
  test("uses seconds, minutes and hours", () => {
    assert.equal(N.formatElapsed(0), "0s");
    assert.equal(N.formatElapsed(42), "42s");
    assert.equal(N.formatElapsed(59), "59s");
    assert.equal(N.formatElapsed(60), "1m 00s");
    assert.equal(N.formatElapsed(185), "3m 05s");
    assert.equal(N.formatElapsed(3599), "59m 59s");
    assert.equal(N.formatElapsed(3600), "1h 00m");
    assert.equal(N.formatElapsed(3722), "1h 02m");
  });
});

describe("cleanMarkdown", () => {
  test("replaces fenced code blocks with [code]", () => {
    assert.equal(N.cleanMarkdown("Here:\n```js\nconst a = 1;\n```\nDone"), "Here: [code] Done");
  });

  test("an unclosed fence swallows the rest of the text", () => {
    assert.equal(N.cleanMarkdown("start ```js\nfoo()"), "start [code]");
  });

  test("keeps inline code content and drops the backticks", () => {
    assert.equal(N.cleanMarkdown("run `npm test` now"), "run npm test now");
  });

  test("turns links into their text and images into alt text", () => {
    assert.equal(N.cleanMarkdown("see [the docs](https://example.com/x) now"), "see the docs now");
    assert.equal(N.cleanMarkdown("![logo](a.png) ok"), "logo ok");
  });

  test("strips bold, italic, strong and strikethrough markers", () => {
    assert.equal(N.cleanMarkdown("**bold** and *em* and __strong__ and _soft_"), "bold and em and strong and soft");
    assert.equal(N.cleanMarkdown("~~old~~ new"), "old new");
  });

  test("removes heading, list and quote markers", () => {
    assert.equal(N.cleanMarkdown("## Title\n- one\n- two\n1. three\n> quoted"), "Title one two three quoted");
  });

  test("removes horizontal rules", () => {
    assert.equal(N.cleanMarkdown("before\n---\nafter"), "before after");
  });

  test("keeps snake_case identifiers and arithmetic intact", () => {
    assert.equal(N.cleanMarkdown("rename my_var_name in snake_case_text"), "rename my_var_name in snake_case_text");
    assert.equal(N.cleanMarkdown("2 * 3 * 4 = 24"), "2 * 3 * 4 = 24");
  });

  test("collapses whitespace", () => {
    assert.equal(N.cleanMarkdown("a\n\n  b\t c  "), "a b c");
  });
});

describe("truncate", () => {
  test("returns short text unchanged", () => {
    assert.equal(N.truncate("short", 10), "short");
  });

  test("cuts at a word boundary and appends an ellipsis", () => {
    const out = N.truncate("alpha beta gamma delta", 14);
    assert.equal(out, "alpha beta\u2026");
    assert.ok(out.length <= 14);
  });

  test("hard-cuts when there is no space close enough", () => {
    assert.equal(N.truncate("abcdefghijklmnopqrstuvwxyz", 10), "abcdefghi\u2026");
  });

  test("never returns more than max characters", () => {
    const out = N.truncate("word ".repeat(200), 300);
    assert.ok(out.length <= 300);
    assert.ok(out.endsWith("\u2026"));
  });

  test("max of zero gives an empty string", () => {
    assert.equal(N.truncate("anything", 0), "");
  });
});

describe("projectName", () => {
  test("uses the last path segment, ignoring trailing slashes", () => {
    assert.equal(N.projectName("/home/u/work/my-app/"), "my-app");
    assert.equal(N.projectName("/home/u/work/my-app"), "my-app");
  });

  test("handles Windows separators", () => {
    assert.equal(N.projectName("C:\\Users\\u\\proj\\"), "proj");
  });

  test("falls back to Claude", () => {
    assert.equal(N.projectName(""), "Claude");
    assert.equal(N.projectName("/"), "Claude");
    assert.equal(N.projectName(undefined), "Claude");
  });
});

describe("classifyNotification", () => {
  test("maps known notification types", () => {
    const cases = [
      ["permission_prompt", "permission", "NEEDS PERMISSION"],
      ["idle_prompt", "input", "WAITING FOR INPUT"],
      ["elicitation_dialog", "input", "NEEDS INPUT"],
      ["elicitation_url_dialog", "input", "NEEDS INPUT"],
      ["agent_needs_input", "input", "NEEDS INPUT"],
      ["agent_completed", "done", "AGENT DONE"],
      ["auth_storage_failure", "error", "AUTH ERROR"],
      ["auth_success", "info", "SIGNED IN"],
      ["quota_auto_resume_stale", "error", "QUOTA"],
      ["quota_auto_resume_disabled", "error", "QUOTA"],
      ["quota_auto_resume_fired", "info", "QUOTA"],
    ];
    for (const [type, kind, label] of cases) {
      assert.deepEqual(N.classifyNotification(type, ""), { kind, label }, type);
    }
  });

  test("unknown types use the title, or NOTIFICATION without one", () => {
    assert.deepEqual(N.classifyNotification("something_new", "heads up"), { kind: "info", label: "HEADS UP" });
    assert.deepEqual(N.classifyNotification("something_new", ""), { kind: "info", label: "NOTIFICATION" });
  });
});

describe("deepMerge", () => {
  test("merges objects recursively and replaces arrays and scalars", () => {
    const out = N.deepMerge({ a: { x: 1, y: 2 }, list: [1, 2], s: "keep" }, { a: { y: 3 }, list: [9] });
    assert.deepEqual(out, { a: { x: 1, y: 3 }, list: [9], s: "keep" });
  });

  test("null in the override replaces the base value", () => {
    assert.deepEqual(N.deepMerge({ file: "x" }, { file: null }), { file: null });
  });

  test("does not mutate its inputs or share arrays with them", () => {
    const base = { arr: [1] };
    const out = N.deepMerge(base, {});
    out.arr.push(2);
    assert.deepEqual(base, { arr: [1] });
  });
});

describe("config file handling", () => {
  test("a missing file is created with the defaults", () => {
    const file = path.join(tmpDir("cfg-missing"), "config.json");
    const { config, created, missing } = N.readConfig(file);
    assert.equal(missing, true);
    assert.equal(created, true);
    assert.deepEqual(config, N.DEFAULT_CONFIG);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), N.DEFAULT_CONFIG);
  });

  test("an invalid file is reported, defaults are used, and the file is left alone", () => {
    const dir = tmpDir("cfg-broken");
    const file = path.join(dir, "config.json");
    const broken = '{ "duration": 9, ';
    fs.writeFileSync(file, broken);
    // The parse error is logged next to the file, not into the debug log under the (possibly real) HOME.
    const { config, error } = N.readConfig(file, { debugFile: path.join(dir, "debug.log") });
    assert.ok(error);
    assert.match(fs.readFileSync(path.join(dir, "debug.log"), "utf8"), /config not loaded from/);
    assert.deepEqual(config, N.DEFAULT_CONFIG);
    assert.equal(fs.readFileSync(file, "utf8"), broken);
  });

  test("a top-level array is treated as invalid", () => {
    const dir = tmpDir("cfg-array");
    const file = path.join(dir, "config.json");
    fs.writeFileSync(file, "[1,2]");
    assert.ok(N.readConfig(file, { debugFile: path.join(dir, "debug.log") }).error);
    assert.equal(fs.readFileSync(file, "utf8"), "[1,2]");
  });

  test("a partial config is merged over the defaults", () => {
    const file = path.join(tmpDir("cfg-partial"), "config.json");
    fs.writeFileSync(file, JSON.stringify({ duration: 9, sound: { enabled: false } }));
    const config = N.loadConfig(file);
    assert.equal(config.duration, 9);
    assert.equal(config.position, "bottom-right");
    assert.deepEqual(config.sound, { enabled: false, file: null });
    assert.deepEqual(config.notificationTypes.sticky, ["permission_prompt"]);
  });
});

describe("config values of the wrong type", () => {
  const D = N.DEFAULT_CONFIG;

  test("null sections and scalars fall back to their defaults, with one warning each", () => {
    const { config, warnings } = N.normalizeConfig({
      sound: null,
      events: null,
      daemon: null,
      notificationTypes: null,
      themeOverrides: null,
      theme: null,
      duration: null,
      ignoreProjects: null,
      focusProcesses: null,
      monitor: null,
      debug: null,
    });
    assert.deepEqual(config, D);
    assert.ok(warnings.includes('"sound" must be an object, using default'));
    assert.ok(warnings.includes('"events" must be an object, using default'));
    assert.ok(warnings.includes('"daemon" must be an object, using default'));
    assert.ok(warnings.includes('"notificationTypes" must be an object, using default'));
    assert.ok(warnings.includes('"theme" must be a string, using default'));
    assert.equal(warnings.length, 11);
  });

  test("wrong types inside each section fall back key by key and keep the valid keys", () => {
    const { config, warnings } = N.normalizeConfig({
      sound: { enabled: "yes", file: 42 },
      events: { stop: "true", subagentStop: true, notification: 1 },
      daemon: { enabled: "no", idleMinutes: "30" },
      notificationTypes: { ignore: "idle_prompt", sticky: [1, 2] },
      duration: -1,
      opacity: "0.5",
      maxVisible: 0,
      maxBodyChars: Infinity,
      position: 7,
      focusProcesses: ["Code", 3],
    });
    assert.deepEqual(config.sound, D.sound);
    assert.deepEqual(config.events, { ...D.events, subagentStop: true });
    assert.deepEqual(config.daemon, D.daemon);
    assert.deepEqual(config.notificationTypes, D.notificationTypes);
    assert.equal(config.duration, D.duration);
    assert.equal(config.opacity, D.opacity);
    assert.equal(config.maxVisible, D.maxVisible);
    assert.equal(config.maxBodyChars, D.maxBodyChars);
    assert.equal(config.position, D.position);
    assert.deepEqual(config.focusProcesses, D.focusProcesses);
    assert.ok(warnings.includes('"sound.enabled" must be a boolean, using default'));
    assert.ok(warnings.includes('"sound.file" must be a string or null, using default'));
    assert.ok(warnings.includes('"daemon.idleMinutes" must be a number >= 0, using default'));
    assert.equal(warnings.length, 14);
  });

  test("valid values, sound.file null, a numeric monitor and unknown keys are kept without warnings", () => {
    const { config, warnings } = N.normalizeConfig({ monitor: 1, sound: { enabled: false, file: null }, extra: { a: 1 } });
    assert.deepEqual(warnings, []);
    assert.equal(config.monitor, 1);
    assert.deepEqual(config.sound, { enabled: false, file: null });
    assert.deepEqual(config.extra, { a: 1 });
  });

  test("readConfig reports the warnings of a file with wrong types", () => {
    const file = path.join(tmpDir("cfg-types"), "config.json");
    fs.writeFileSync(file, JSON.stringify({ sound: null, duration: 9 }));
    const { config, error, warnings } = N.readConfig(file);
    assert.equal(error, null);
    assert.equal(config.duration, 9);
    assert.deepEqual(config.sound, D.sound);
    assert.deepEqual(warnings, ['"sound" must be an object, using default']);
  });

  test("decideToast and buildPayload do not throw with null or wrongly typed sections", () => {
    const bad = [
      { sound: null, events: null, notificationTypes: null, daemon: null },
      { events: "all", notificationTypes: [], ignoreProjects: "x", sound: "loud", maxBodyChars: "10" },
      { events: { stop: null, notification: null }, notificationTypes: { ignore: null, sticky: null } },
      null,
      "nonsense",
    ];
    const inputs = [
      { hook_event_name: "Stop", cwd: "/x/app", last_assistant_message: "ok" },
      { hook_event_name: "SubagentStop", cwd: "/x/app", last_assistant_message: "ok" },
      { hook_event_name: "Notification", cwd: "/x/app", notification_type: "permission_prompt", message: "Allow?" },
    ];
    for (const cfg of bad) {
      for (const input of inputs) {
        const toast = N.decideToast(input, cfg, { elapsedSecs: 60 });
        if (toast) {
          const payload = N.buildPayload(toast, cfg, "app", "s");
          assert.equal(typeof payload.sound.enabled, "boolean");
          assert.ok(Number.isFinite(payload.duration));
        }
      }
    }
    const stop = N.decideToast(inputs[0], { sound: null, events: null }, { elapsedSecs: 60 });
    assert.equal(stop.kind, "done", "defaults apply: Stop is on");
  });
});

describe("log and leftover file cleanup", () => {
  test("debugLog rotates the log to .1 once it is over 256 KB, keeping one generation", () => {
    const file = path.join(tmpDir("debuglog"), "debug.log");
    fs.writeFileSync(file, "x".repeat(300 * 1024));
    fs.writeFileSync(`${file}.1`, "older generation");
    N.debugLog("fresh line", true, file);
    assert.equal(fs.statSync(`${file}.1`).size, 300 * 1024);
    assert.match(fs.readFileSync(file, "utf8"), /fresh line\n$/);
    assert.ok(fs.statSync(file).size < 1024);
  });

  test("a small log is appended to, and nothing is written when debug is off", () => {
    const file = path.join(tmpDir("debuglog-small"), "debug.log");
    N.debugLog("one", true, file);
    N.debugLog("two", true, file);
    N.debugLog("three", false, file);
    assert.equal(fs.readFileSync(file, "utf8").trim().split("\n").length, 2);
    assert.equal(fs.existsSync(`${file}.1`), false);
  });

  test("isPurgeableRoot accepts only <LOCALAPPDATA>\\claude-code-toast", () => {
    const good = {
      localAppData: "C:\\Users\\João\\AppData\\Local",
      rootWin: "C:\\Users\\João\\AppData\\Local\\claude-code-toast",
      rootLocal: "/mnt/c/Users/João/AppData/Local/claude-code-toast",
    };
    assert.equal(N.isPurgeableRoot(good), true);
    assert.equal(N.isPurgeableRoot(null), false);
    assert.equal(N.isPurgeableRoot({ ...good, rootLocal: "" }), false);
    assert.equal(N.isPurgeableRoot({ ...good, rootLocal: "/" }), false);
    assert.equal(N.isPurgeableRoot({ ...good, rootLocal: "/claude-code-toast" }), false);
    assert.equal(N.isPurgeableRoot({ ...good, rootLocal: "relative/claude-code-toast" }), false);
    assert.equal(N.isPurgeableRoot({ ...good, rootLocal: "/mnt/c/Users/João/AppData/Local" }), false);
    assert.equal(N.isPurgeableRoot({ ...good, rootLocal: "/mnt/c/Users/João/AppData/Local/claude-code-toast/.." }), false);
    assert.equal(N.isPurgeableRoot({ ...good, rootWin: "C:\\Users\\João\\AppData\\Local" }), false);
    assert.equal(N.isPurgeableRoot({ ...good, rootWin: "C:\\claude-code-toast" }), false);
    assert.equal(N.isPurgeableRoot({ ...good, localAppData: "" }), false);
  });
});

describe("sessions and transcripts", () => {
  test("sanitizeSessionId keeps only safe characters", () => {
    assert.equal(N.sanitizeSessionId("../../etc/passwd"), "etcpasswd");
    assert.equal(N.sanitizeSessionId("abc-123_X"), "abc-123_X");
    assert.equal(N.sanitizeSessionId(""), "unknown");
    assert.equal(N.sanitizeSessionId(undefined), "unknown");
  });

  test("elapsedFor measures from the saved start, and is null when unknown", () => {
    const dir = tmpDir("sessions");
    N.saveSessionStart("s1", dir, 1_000_000);
    assert.equal(N.elapsedFor("s1", dir, 1_042_000), 42);
    assert.equal(N.elapsedFor("s1", dir, 500_000), 0, "clock going backwards clamps to 0");
    assert.equal(N.elapsedFor("never-started", dir, 1_042_000), null);
  });

  test("pruneSessions removes files older than three days", () => {
    const dir = tmpDir("prune");
    const old = path.join(dir, "old.json");
    const fresh = path.join(dir, "fresh.json");
    fs.writeFileSync(old, "{}");
    fs.writeFileSync(fresh, "{}");
    const fourDaysAgo = (Date.now() - 4 * 24 * 60 * 60 * 1000) / 1000;
    fs.utimesSync(old, fourDaysAgo, fourDaysAgo);
    assert.equal(N.pruneSessions(dir), 1);
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(fresh), true);
  });

  test("lastAssistantFromTranscript skips entries without text and joins text blocks", () => {
    const file = path.join(tmpDir("transcript"), "t.jsonl");
    fs.writeFileSync(
      file,
      [
        JSON.stringify({ type: "user", message: { content: "hi" } }),
        JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "First answer" }] } }),
        JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "x" }] } }),
        JSON.stringify({ type: "user", message: { content: "next" } }),
      ].join("\n") + "\n",
    );
    assert.equal(N.lastAssistantFromTranscript(file), "First answer");

    fs.writeFileSync(
      file,
      JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "A" }, { type: "tool_use" }, { type: "text", text: "B" }] } }) + "\n",
    );
    assert.equal(N.lastAssistantFromTranscript(file), "A\nB");
  });

  test("lastAssistantFromTranscript finds the answer at the end of a file larger than its read window", () => {
    const file = path.join(tmpDir("transcript-big"), "big.jsonl");
    const filler = JSON.stringify({ type: "user", message: { content: "y".repeat(1000) } }) + "\n";
    const answer = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Tail answer" }] } }) + "\n";
    fs.writeFileSync(file, filler.repeat(400) + answer);
    assert.equal(N.lastAssistantFromTranscript(file), "Tail answer");
  });

  test("lastAssistantFromTranscript returns an empty string on failure", () => {
    assert.equal(N.lastAssistantFromTranscript(path.join(tmpDir("nope"), "missing.jsonl")), "");
    assert.equal(N.lastAssistantFromTranscript(undefined), "");
  });
});

describe("decideToast", () => {
  const cfg = N.DEFAULT_CONFIG;

  test("Stop uses last_assistant_message, cleaned and with the elapsed time", () => {
    const toast = N.decideToast(
      { hook_event_name: "Stop", cwd: "/x/app", last_assistant_message: "**Done** with `work`" },
      cfg,
      { elapsedSecs: 42 },
    );
    assert.deepEqual(toast, { kind: "done", label: "DONE", body: "Done with work", timer: "42s", timerSecs: 42, sticky: false });
  });

  test("Stop falls back to the transcript text when the input has none", () => {
    const toast = N.decideToast({ hook_event_name: "Stop", cwd: "/x/app" }, cfg, { elapsedSecs: 10, transcriptText: "From file" });
    assert.equal(toast.body, "From file");
  });

  test("Stop without a known start still shows, with no timer", () => {
    const toast = N.decideToast({ hook_event_name: "Stop", cwd: "/x/app", last_assistant_message: "ok" }, cfg, { elapsedSecs: null });
    assert.equal(toast.timer, "");
    assert.equal(toast.timerSecs, -1);
    assert.equal(toast.body, "ok");
  });

  test("Stop with no text at all says Finished", () => {
    const toast = N.decideToast({ hook_event_name: "Stop", cwd: "/x/app" }, cfg, { elapsedSecs: 9 });
    assert.equal(toast.body, "Finished");
  });

  test("Stop shorter than minElapsed is skipped; minElapsed 0 disables the check", () => {
    const input = { hook_event_name: "Stop", cwd: "/x/app", last_assistant_message: "ok" };
    assert.equal(N.decideToast(input, cfg, { elapsedSecs: 3 }), null);
    assert.ok(N.decideToast(input, cfg, { elapsedSecs: 5 }), "exactly minElapsed is shown");
    assert.ok(N.decideToast(input, { ...cfg, minElapsed: 0 }, { elapsedSecs: 1 }));
  });

  test("Stop can be turned off", () => {
    const input = { hook_event_name: "Stop", cwd: "/x/app", last_assistant_message: "ok" };
    assert.equal(N.decideToast(input, { ...cfg, events: { ...cfg.events, stop: false } }, { elapsedSecs: 60 }), null);
  });

  test("SubagentStop is off by default and never has a timer when on", () => {
    const input = { hook_event_name: "SubagentStop", cwd: "/x/app", last_assistant_message: "sub done" };
    assert.equal(N.decideToast(input, cfg, { elapsedSecs: 60 }), null);
    const on = { ...cfg, events: { ...cfg.events, subagentStop: true } };
    assert.deepEqual(N.decideToast(input, on, { elapsedSecs: 60 }), {
      kind: "subagent",
      label: "SUBAGENT DONE",
      body: "sub done",
      timer: "",
      timerSecs: -1,
      sticky: false,
    });
  });

  test("Notification uses message, and falls back to notification_message", () => {
    const toast = N.decideToast(
      { hook_event_name: "Notification", cwd: "/x/app", notification_type: "elicitation_dialog", message: "Pick one" },
      cfg,
    );
    assert.deepEqual(toast, { kind: "input", label: "NEEDS INPUT", body: "Pick one", timer: "", timerSecs: -1, sticky: false });

    const legacy = N.decideToast({ hook_event_name: "Notification", cwd: "/x/app", notification_message: "legacy" }, cfg);
    assert.equal(legacy.body, "legacy");
  });

  test("idle_prompt and auth_success are ignored by default", () => {
    assert.equal(N.decideToast({ hook_event_name: "Notification", notification_type: "idle_prompt", message: "x" }, cfg), null);
    assert.equal(N.decideToast({ hook_event_name: "Notification", notification_type: "auth_success", message: "x" }, cfg), null);
  });

  test("permission_prompt is sticky", () => {
    const toast = N.decideToast({ hook_event_name: "Notification", notification_type: "permission_prompt", message: "Allow Bash?" }, cfg);
    assert.equal(toast.kind, "permission");
    assert.equal(toast.sticky, true);
  });

  test("Notification can be turned off", () => {
    const input = { hook_event_name: "Notification", notification_type: "permission_prompt", message: "x" };
    assert.equal(N.decideToast(input, { ...cfg, events: { ...cfg.events, notification: false } }), null);
  });

  test("notification bodies are truncated to maxBodyChars", () => {
    const toast = N.decideToast(
      { hook_event_name: "Notification", notification_type: "elicitation_dialog", message: "word ".repeat(100) },
      { ...cfg, maxBodyChars: 20 },
    );
    assert.ok(toast.body.length <= 20);
    assert.ok(toast.body.endsWith("\u2026"));
  });

  test("ignoreProjects matches on cwd or project name, ignores empty entries", () => {
    const stop = { hook_event_name: "Stop", cwd: "/home/u/scratch-notes/app", last_assistant_message: "ok" };
    assert.equal(N.decideToast(stop, { ...cfg, ignoreProjects: ["scratch"] }, { elapsedSecs: 60 }), null);

    const byName = { hook_event_name: "Stop", cwd: "/a/b/Foo", last_assistant_message: "ok" };
    assert.equal(N.decideToast(byName, { ...cfg, ignoreProjects: ["Foo"] }, { elapsedSecs: 60 }), null);
    assert.ok(N.decideToast(byName, { ...cfg, ignoreProjects: [""] }, { elapsedSecs: 60 }));
  });

  test("UserPromptSubmit and unknown events never produce a toast", () => {
    assert.equal(N.decideToast({ hook_event_name: "UserPromptSubmit", prompt: "hi", cwd: "/x" }, cfg), null);
    assert.equal(N.decideToast({ hook_event_name: "PreToolUse", cwd: "/x" }, cfg), null);
    assert.equal(N.decideToast(null, cfg), null);
  });
});

describe("buildPayload", () => {
  test("sticky toasts get duration 0, others get the configured duration", () => {
    const base = { kind: "done", label: "DONE", body: "b", timer: "1s", timerSecs: 1 };
    const cfg = { ...N.DEFAULT_CONFIG, duration: 8 };
    const sticky = N.buildPayload({ ...base, sticky: true }, cfg, "proj");
    const normal = N.buildPayload({ ...base, sticky: false }, cfg, "proj");
    assert.equal(sticky.duration, 0);
    assert.equal(normal.duration, 8);
    assert.equal(normal.title, "proj");
    assert.equal(normal.focusHint, "proj");
    assert.equal(normal.monitor, "primary");
    assert.equal(normal.sound.enabled, true);
  });

  test("a sound file that is already a Windows path is passed through", () => {
    const cfg = { ...N.DEFAULT_CONFIG, sound: { enabled: true, file: "C:\\Sounds\\ding.wav" } };
    const payload = N.buildPayload({ kind: "done", label: "DONE", body: "b", timer: "", timerSecs: -1, sticky: false }, cfg, "p");
    assert.equal(payload.sound.file, "C:\\Sounds\\ding.wav");
  });

  test("a WSL sound path that cannot be converted becomes null", () => {
    const file = N.windowsSoundPath("/nonexistent-dir/ding.wav");
    assert.ok(file === null || !file.startsWith("/"));
    assert.equal(N.windowsSoundPath(null), null);
  });
});

describe("session id in the payload", () => {
  test("buildPayload carries the sanitized session id", () => {
    const base = { kind: "permission", label: "NEEDS PERMISSION", body: "b", timer: "", timerSecs: -1, sticky: true };
    assert.equal(N.buildPayload(base, N.DEFAULT_CONFIG, "p", "abc-123_x").sessionId, "abc-123_x");
    assert.equal(N.buildPayload(base, N.DEFAULT_CONFIG, "p", "a/b c").sessionId, "abc");
    assert.equal(N.buildPayload(base, N.DEFAULT_CONFIG, "p").sessionId, "unknown");
  });
});

// A runtime whose queue and heartbeat live in a temp directory. Nothing is spawned: the PowerShell path does not exist.
function fakeRuntime() {
  const rootLocal = tmpDir("rt");
  fs.mkdirSync(path.join(rootLocal, "queue"), { recursive: true });
  return {
    rootLocal,
    rootWin: "C:\\Users\\test\\AppData\\Local\\claude-code-toast",
    toastPs1: "/nonexistent/toast.ps1",
    toastPs1Win: "C:\\nonexistent\\toast.ps1",
    powershell: "/nonexistent/powershell.exe",
    localAppData: "C:\\Users\\test\\AppData\\Local",
  };
}

function queuedMessages(rt) {
  return fs
    .readdirSync(path.join(rt.rootLocal, "queue"))
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(fs.readFileSync(path.join(rt.rootLocal, "queue", name), "utf8")));
}

function writeHeartbeat(rt, content, ageMs = 0) {
  const file = path.join(rt.rootLocal, "daemon.heartbeat");
  fs.writeFileSync(file, content);
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(file, when, when);
}

describe("starting daemon", () => {
  test("isStartingHeartbeat needs the starting marker and an age from 0 up to 30 seconds", () => {
    assert.equal(N.isStartingHeartbeat("starting 638000000000000000", 0), true);
    assert.equal(N.isStartingHeartbeat("starting 638000000000000000", 29999), true);
    assert.equal(N.isStartingHeartbeat("starting 638000000000000000", 30000), false);
    assert.equal(N.isStartingHeartbeat("starting 638000000000000000", -1), false);
    assert.equal(N.isStartingHeartbeat("638000000000000000", 1000), false);
    assert.equal(N.isStartingHeartbeat(null, 1000), false);
  });

  test("deliver queues the toast and returns without waiting or spawning while the daemon starts", async () => {
    const rt = fakeRuntime();
    writeHeartbeat(rt, `starting ${Date.now()}`);
    const spawns = [];
    const started = Date.now();
    // With a one-minute consume wait, waiting at all would take far longer than the 20 s bound below,
    // so the bound is generous for a slow CI machine and still catches a wait.
    const mode = await N.deliver({ kind: "done", body: "x" }, N.DEFAULT_CONFIG, rt, {
      spawn: (r, args) => spawns.push(args),
      consumeWaitMs: 60000,
    });
    assert.equal(mode, "daemon-starting");
    assert.ok(Date.now() - started < 20000, "must not wait for consumption");
    assert.deepEqual(spawns, []);
    assert.deepEqual(queuedMessages(rt), [{ kind: "done", body: "x" }]);
  });
});

describe("deliver", () => {
  const payload = { kind: "done", body: "x" };

  function recorder() {
    const calls = [];
    const spawn = (rt, args) => calls.push(args);
    return { calls, spawn };
  }

  test("a live daemon that takes the file: handed to the daemon, nothing spawned", async () => {
    const rt = fakeRuntime();
    writeHeartbeat(rt, String(Date.now()));
    const { calls, spawn } = recorder();
    // Plays the daemon: takes every queued file shortly after it is written.
    const timer = setInterval(() => {
      for (const name of fs.readdirSync(path.join(rt.rootLocal, "queue"))) {
        fs.rmSync(path.join(rt.rootLocal, "queue", name), { force: true });
      }
    }, 20);
    try {
      const mode = await N.deliver(payload, N.DEFAULT_CONFIG, rt, { spawn, consumeWaitMs: 30000 });
      assert.equal(mode, "daemon");
      assert.deepEqual(calls, []);
    } finally {
      clearInterval(timer);
    }
  });

  test("a live heartbeat whose daemon does not take the file: a daemon is spawned", async () => {
    const rt = fakeRuntime();
    writeHeartbeat(rt, String(Date.now()));
    const { calls, spawn } = recorder();
    const mode = await N.deliver(payload, N.DEFAULT_CONFIG, rt, { spawn, consumeWaitMs: 150 });
    assert.equal(mode, "daemon-spawned");
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], ["-Daemon", "-Root", rt.rootWin, "-IdleMinutes", "60"]);
    assert.deepEqual(queuedMessages(rt), [payload], "the toast stays queued for the new daemon");
  });

  test("no daemon (no heartbeat, or a stale one): a daemon is spawned right away", async () => {
    for (const age of [null, 60000]) {
      const rt = fakeRuntime();
      if (age !== null) writeHeartbeat(rt, String(Date.now()), age);
      const { calls, spawn } = recorder();
      const started = Date.now();
      const mode = await N.deliver(payload, N.DEFAULT_CONFIG, rt, { spawn, consumeWaitMs: 60000 });
      assert.equal(mode, "daemon-spawned");
      assert.ok(Date.now() - started < 20000, "does not wait for a daemon that is not there");
      assert.equal(calls.length, 1);
      assert.deepEqual(queuedMessages(rt), [payload]);
    }
  });

  test("a stale starting heartbeat no longer holds the toast back", async () => {
    const rt = fakeRuntime();
    writeHeartbeat(rt, `starting ${Date.now()}`, 45000);
    const { calls, spawn } = recorder();
    assert.equal(await N.deliver(payload, N.DEFAULT_CONFIG, rt, { spawn, consumeWaitMs: 100 }), "daemon-spawned");
    assert.equal(calls.length, 1);
  });

  test("idleMinutes is passed to PowerShell as a whole number", async () => {
    const rt = fakeRuntime();
    const { calls, spawn } = recorder();
    await N.deliver(payload, { daemon: { enabled: true, idleMinutes: 12.6 } }, rt, { spawn });
    assert.equal(calls[0][4], "13");
  });

  test("oneshot mode writes the payload file and spawns PowerShell for it", async () => {
    const rt = fakeRuntime();
    fs.mkdirSync(path.join(rt.rootLocal, "oneshot"));
    const { calls, spawn } = recorder();
    const cfg = { daemon: { enabled: false, idleMinutes: 60 } };
    const mode = await N.deliver(payload, cfg, rt, { spawn });
    assert.equal(mode, "oneshot");
    const files = fs.readdirSync(path.join(rt.rootLocal, "oneshot"));
    assert.equal(files.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(rt.rootLocal, "oneshot", files[0]), "utf8")), payload);
    assert.deepEqual(calls, [["-PayloadFile", `${rt.rootWin}\\oneshot\\${files[0]}`]]);
    assert.deepEqual(queuedMessages(rt), [], "nothing goes to the daemon queue");
  });

  test("oneshot mode removes payload files left behind for more than a few minutes", async () => {
    const rt = fakeRuntime();
    const dir = path.join(rt.rootLocal, "oneshot");
    fs.mkdirSync(dir);
    const old = path.join(dir, "old.json");
    const recent = path.join(dir, "recent.json");
    fs.writeFileSync(old, "{}");
    fs.writeFileSync(recent, "{}");
    const longAgo = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(old, longAgo, longAgo);
    await N.deliver(payload, { daemon: { enabled: false } }, rt, { spawn: () => {} });
    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(recent), true);
  });
});

describe("reading %LOCALAPPDATA%", () => {
  const utf16 = (s, bom = false) => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(s, "utf16le")]);

  test("plain UTF-8 output, with CRLF", () => {
    assert.equal(N.parseLocalAppDataOutput(Buffer.from("C:\\Users\\test\\AppData\\Local\r\n")), "C:\\Users\\test\\AppData\\Local");
    assert.equal(N.parseLocalAppDataOutput("C:\\Users\\test\\AppData\\Local\n"), "C:\\Users\\test\\AppData\\Local");
  });

  test("an accented user name in UTF-8, with and without a BOM", () => {
    const value = "C:\\Users\\João\\AppData\\Local";
    assert.equal(N.parseLocalAppDataOutput(Buffer.from(`${value}\r\n`, "utf8")), value);
    assert.equal(N.parseLocalAppDataOutput(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${value}\r\n`)])), value);
  });

  test("an accented user name in UTF-16LE (cmd.exe /u), with and without a BOM", () => {
    const value = "C:\\Users\\João\\AppData\\Local";
    assert.equal(N.parseLocalAppDataOutput(utf16(`${value}\r\n`, true)), value);
    assert.equal(N.parseLocalAppDataOutput(utf16(`${value}\r\n`)), value);
    assert.equal(N.parseLocalAppDataOutput(utf16("C:\\Users\\Zoë Ångström\\AppData\\Local\r\n", true)), "C:\\Users\\Zoë Ångström\\AppData\\Local");
  });

  test("takes the last non-empty line, so warnings printed before it are skipped", () => {
    const out = "'\\\\wsl.localhost\\Ubuntu\\home'\r\nCMD.EXE was started with the above path as the current directory.\r\n\r\nC:\\Users\\João\\AppData\\Local\r\n\r\n";
    assert.equal(N.parseLocalAppDataOutput(Buffer.from(out)), "C:\\Users\\João\\AppData\\Local");
    assert.equal(N.parseLocalAppDataOutput(utf16(out, true)), "C:\\Users\\João\\AppData\\Local");
  });

  test("an unresolved variable, mis-decoded text, or something that is not a path gives null", () => {
    assert.equal(N.parseLocalAppDataOutput("%LOCALAPPDATA%\r\n"), null);
    assert.equal(N.parseLocalAppDataOutput(utf16("%LOCALAPPDATA%\r\n", true)), null);
    // CP850 bytes for "João" read as UTF-8: the 0xC6 byte becomes U+FFFD.
    assert.equal(N.parseLocalAppDataOutput(Buffer.from([...Buffer.from("C:\\Users\\Jo"), 0xc6, ...Buffer.from("o\\AppData\\Local\r\n")])), null);
    assert.equal(N.parseLocalAppDataOutput(""), null);
    assert.equal(N.parseLocalAppDataOutput("\r\n\r\n"), null);
    assert.equal(N.parseLocalAppDataOutput("ECHO is on."), null);
    assert.equal(N.parseLocalAppDataOutput(null), null);
    assert.equal(N.parseLocalAppDataOutput(undefined), null);
  });

  test("a trailing backslash is dropped and UNC paths are accepted", () => {
    assert.equal(N.parseLocalAppDataOutput("C:\\Users\\a\\AppData\\Local\\\r\n"), "C:\\Users\\a\\AppData\\Local");
    assert.equal(N.parseLocalAppDataOutput("\\\\server\\home\\a\\Local\r\n"), "\\\\server\\home\\a\\Local");
  });

  test("tries wslvar, then PowerShell, then cmd.exe /u, and uses the first usable answer", () => {
    const commands = N.localAppDataCommands("powershell.exe");
    assert.deepEqual(commands.map(([file]) => file), ["wslvar", "powershell.exe", "cmd.exe"]);
    assert.ok(commands[1][1].join(" ").includes("[Text.Encoding]::UTF8"));
    assert.deepEqual(commands[2][1].slice(0, 3), ["/d", "/u", "/c"]);

    const seen = [];
    const exec = (file) => {
      seen.push(file);
      if (file === "wslvar") throw Object.assign(new Error("not found"), { code: "ENOENT" });
      if (file === "powershell.exe") return Buffer.from("\r\n"); // unusable
      return utf16("C:\\Users\\João\\AppData\\Local\r\n");
    };
    assert.equal(N.resolveLocalAppData({ exec, commands }), "C:\\Users\\João\\AppData\\Local");
    assert.deepEqual(seen, ["wslvar", "powershell.exe", "cmd.exe"]);

    const first = [];
    const fast = (file) => {
      first.push(file);
      return Buffer.from("C:\\Users\\João\\AppData\\Local\n");
    };
    assert.equal(N.resolveLocalAppData({ exec: fast, commands }), "C:\\Users\\João\\AppData\\Local");
    assert.deepEqual(first, ["wslvar"]);
  });

  test("throws a clear error when no command gives a usable answer", () => {
    const exec = () => {
      throw Object.assign(new Error("nope"), { code: "ENOENT" });
    };
    assert.throws(() => N.resolveLocalAppData({ exec, commands: N.localAppDataCommands("powershell.exe") }), /could not resolve %LOCALAPPDATA%/);
  });
});

describe("clearing sticky toasts of a session", () => {
  const cfg = N.DEFAULT_CONFIG;
  const disabled = { ...N.DEFAULT_CONFIG, daemon: { enabled: false, idleMinutes: 60 } };

  test("queues a dismiss for the session when the daemon is alive", () => {
    const rt = fakeRuntime();
    writeHeartbeat(rt, String(Date.now()));
    assert.equal(N.dismissSession("sess-1", cfg, { runtime: () => rt }), true);
    assert.deepEqual(queuedMessages(rt), [{ cmd: "dismiss-session", sessionId: "sess-1" }]);
  });

  test("queues the dismiss even when no heartbeat is found (it never spawns a daemon)", () => {
    const rt = fakeRuntime();
    assert.equal(N.dismissSession("sess-1", cfg, { runtime: () => rt }), true);
    assert.deepEqual(queuedMessages(rt), [{ cmd: "dismiss-session", sessionId: "sess-1" }]);
  });

  test("queues the dismiss when the heartbeat looks stale, as it does when the WSL clock lags behind", () => {
    const rt = fakeRuntime();
    writeHeartbeat(rt, String(Date.now()), 60000);
    assert.equal(N.dismissSession("sess-1", cfg, { runtime: () => rt }), true);
    assert.deepEqual(queuedMessages(rt), [{ cmd: "dismiss-session", sessionId: "sess-1" }]);
  });

  test("a heartbeat from the future (WSL clock behind Windows) still gets the dismiss", () => {
    const rt = fakeRuntime();
    writeHeartbeat(rt, String(Date.now()), -60000);
    assert.equal(N.isDaemonAlive(rt), false, "the age check alone would reject it");
    assert.equal(N.dismissSession("sess-1", cfg, { runtime: () => rt }), true);
    assert.equal(queuedMessages(rt).length, 1);
  });

  test("without a runtime, or without its queue directory, does nothing and creates nothing", () => {
    assert.equal(N.dismissSession("sess-1", cfg, { runtime: () => null }), false);
    const rt = fakeRuntime();
    fs.rmSync(path.join(rt.rootLocal, "queue"), { recursive: true });
    assert.equal(N.dismissSession("sess-1", cfg, { runtime: () => rt }), false);
    assert.equal(fs.existsSync(path.join(rt.rootLocal, "queue")), false);
  });

  test("does nothing when the daemon is disabled or the session id is empty", () => {
    const rt = fakeRuntime();
    writeHeartbeat(rt, String(Date.now()));
    assert.equal(N.dismissSession("sess-1", disabled, { runtime: () => rt }), false);
    assert.equal(N.dismissSession("", cfg, { runtime: () => rt }), false);
    assert.equal(N.dismissSession(undefined, cfg, { runtime: () => rt }), false);
    assert.deepEqual(queuedMessages(rt), []);
  });

  test("never throws when the runtime cannot be resolved", () => {
    const broken = () => {
      throw new Error("cmd.exe is not reachable");
    };
    assert.equal(N.dismissSession("sess-1", cfg, { runtime: broken }), false);
  });

  test("a dismiss written before a toast is queued before it", async () => {
    const rt = fakeRuntime();
    writeHeartbeat(rt, `starting ${Date.now()}`);
    N.dismissSession("sess-1", cfg, { runtime: () => rt });
    await N.deliver({ kind: "done", body: "after the dismiss" }, cfg, rt);
    const order = queuedMessages(rt).map((m) => m.cmd || m.kind);
    assert.deepEqual(order, ["dismiss-session", "done"]);
  });
});

describe("command line (no Windows host needed)", () => {
  // PATH is empty so cmd.exe and powershell.exe cannot be found: nothing is sent anywhere.
  const env = { HOME: home, PATH: "" };

  test("hook mode exits 0 on invalid JSON", () => {
    const r = spawnSync(process.execPath, [NOTIFY], { input: "not json", env });
    assert.equal(r.status, 0);
  });

  test("hook mode exits 0 and records the session start for UserPromptSubmit", () => {
    const sessionId = `cli-${Date.now()}`;
    const r = spawnSync(process.execPath, [NOTIFY], {
      input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: sessionId, cwd: "/x/app" }),
      env,
    });
    assert.equal(r.status, 0);
    assert.ok(fs.existsSync(path.join(home, ".claude", "ccnotify", "sessions", `${sessionId}.json`)));
  });

  test("--status does not crash when the Windows side is unreachable", () => {
    const r = spawnSync(process.execPath, [NOTIFY, "--status"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /config:/);
    assert.match(r.stdout, /runtime:\s+unavailable/);
  });

  test("--test reports the failure and exits 1 when the Windows side is unreachable", () => {
    const r = spawnSync(process.execPath, [NOTIFY, "--test"], { env, encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /claude-code-toast:/);
  });

  test("--test rejects an unknown kind", () => {
    const r = spawnSync(process.execPath, [NOTIFY, "--test", "bogus"], { env, encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /unknown test kind/);
  });

  test("--stop without a reachable runtime exits 0", () => {
    const r = spawnSync(process.execPath, [NOTIFY, "--stop"], { env, encoding: "utf8" });
    assert.equal(r.status, 0);
  });

  test("--status lists config values that were ignored", () => {
    const otherHome = tmpDir("home-warn");
    fs.mkdirSync(path.join(otherHome, ".claude", "ccnotify"), { recursive: true });
    fs.writeFileSync(path.join(otherHome, ".claude", "ccnotify", "config.json"), JSON.stringify({ sound: null, events: { stop: "yes" } }));
    const r = spawnSync(process.execPath, [NOTIFY, "--status"], { env: { HOME: otherHome, PATH: "" }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /config warning: "sound" must be an object, using default/);
    assert.match(r.stdout, /config warning: "events\.stop" must be a boolean, using default/);
  });

  test("--purge-windows without a reachable runtime removes nothing and exits 0", () => {
    const r = spawnSync(process.execPath, [NOTIFY, "--purge-windows"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /nothing to remove/);
  });
});
