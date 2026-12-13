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
    const file = path.join(tmpDir("cfg-broken"), "config.json");
    const broken = '{ "duration": 9, ';
    fs.writeFileSync(file, broken);
    const { config, error } = N.readConfig(file);
    assert.ok(error);
    assert.deepEqual(config, N.DEFAULT_CONFIG);
    assert.equal(fs.readFileSync(file, "utf8"), broken);
  });

  test("a top-level array is treated as invalid", () => {
    const file = path.join(tmpDir("cfg-array"), "config.json");
    fs.writeFileSync(file, "[1,2]");
    assert.ok(N.readConfig(file).error);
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
    const started = Date.now();
    const mode = await N.deliver({ kind: "done", body: "x" }, N.DEFAULT_CONFIG, rt);
    assert.equal(mode, "daemon-starting");
    assert.ok(Date.now() - started < 1000, "must not wait for consumption");
    assert.deepEqual(queuedMessages(rt), [{ kind: "done", body: "x" }]);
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

  test("does nothing when no daemon is running, and does not spawn one", () => {
    const rt = fakeRuntime();
    assert.equal(N.dismissSession("sess-1", cfg, { runtime: () => rt }), false);
    assert.deepEqual(queuedMessages(rt), []);
  });

  test("does nothing when the heartbeat is stale", () => {
    const rt = fakeRuntime();
    writeHeartbeat(rt, String(Date.now()), 60000);
    assert.equal(N.dismissSession("sess-1", cfg, { runtime: () => rt }), false);
    assert.deepEqual(queuedMessages(rt), []);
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
});
