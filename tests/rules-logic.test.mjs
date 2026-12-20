import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  actionsBanner,
  describeApiError,
  endOfDayIso,
  formatAgo,
  formatClock,
  formatDurationMs,
  formatLogEntries,
  isPaused,
  logPath,
  normalizeRulesList,
  PAUSE_PRESETS,
  pausePreset,
  replayTestRequest,
  ruleBadges,
  rulePath,
  stateLines,
  summarizeTest,
  toggleRequest
} from "../ui/src/rules-logic.ts";

const NOW = Date.parse("2026-12-20T10:00:00.000Z");
const local = (iso) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const baseRule = {
  id: "stream-down",
  name: "Stream down",
  enabled: true,
  mode: "dry",
  armed: false,
  tags: ["service"],
  state: {
    ruleId: "stream-down",
    name: "Stream down",
    mode: "dry",
    enabled: true,
    disabledUntil: null,
    condition: false,
    pendingSince: null,
    lastFiredAt: null,
    cooldownRemainingMs: 0,
    firedThisEpisode: false,
    tripped: false
  }
};

describe("normalizeRulesList", () => {
  it("reads the master switch and the rules as the gateway sends them", () => {
    const list = normalizeRulesList({ actionsEnabled: true, rules: [baseRule] });
    assert.equal(list.actionsEnabled, true);
    assert.equal(list.rules.length, 1);
    assert.equal(list.rules[0].id, "stream-down");
    assert.equal(list.rules[0].name, "Stream down");
    assert.equal(list.rules[0].mode, "dry");
    assert.deepEqual(list.rules[0].tags, ["service"]);
    assert.equal(list.rules[0].state.condition, false);
  });

  it("falls back to safe values for missing or odd fields", () => {
    const list = normalizeRulesList({
      rules: [{ id: "a", mode: "turbo", enabled: "yes", tags: ["x", 3], state: { condition: "maybe" } }, { name: "no id" }, null]
    });
    assert.equal(list.actionsEnabled, false, "the master switch defaults to off");
    assert.equal(list.rules.length, 1, "rows without an id are dropped");
    const [rule] = list.rules;
    assert.equal(rule.name, "a", "name falls back to the id");
    assert.equal(rule.mode, "dry", "unknown mode is dry");
    assert.equal(rule.enabled, false, "only a real true enables");
    assert.equal(rule.armed, false);
    assert.deepEqual(rule.tags, ["x"]);
    assert.equal(rule.state.condition, "unknown");
  });

  it("returns an empty list for a non-object answer", () => {
    assert.deepEqual(normalizeRulesList(null), { actionsEnabled: false, rules: [] });
    assert.deepEqual(normalizeRulesList("oops"), { actionsEnabled: false, rules: [] });
  });
});

describe("status badges", () => {
  it("shows a temporary disable with the local end time", () => {
    const until = "2026-12-20T12:30:00.000Z";
    const rule = { ...normalizeRulesList({ rules: [{ ...baseRule, state: { ...baseRule.state, disabledUntil: until } }] }).rules[0] };
    const badges = ruleBadges(rule, NOW);
    assert.equal(badges[0].key, "paused");
    assert.equal(badges[0].label, `Temporarily disabled until ${local(until)}`);
    assert.equal(isPaused(rule, NOW), true);
  });

  it("treats an expired temporary disable as not paused", () => {
    const rule = normalizeRulesList({
      rules: [{ ...baseRule, state: { ...baseRule.state, disabledUntil: "2026-12-20T09:00:00.000Z" } }]
    }).rules[0];
    assert.equal(isPaused(rule, NOW), false);
    assert.equal(ruleBadges(rule, NOW)[0].key, "dry");
  });

  it("shows Disabled for a rule off for good, and Live with Armed and Tripped", () => {
    const off = normalizeRulesList({ rules: [{ ...baseRule, enabled: false }] }).rules[0];
    assert.deepEqual(ruleBadges(off, NOW).map((b) => b.key), ["disabled", "dry"]);

    const live = normalizeRulesList({
      rules: [{ ...baseRule, mode: "live", armed: true, state: { ...baseRule.state, tripped: true } }]
    }).rules[0];
    assert.deepEqual(ruleBadges(live, NOW).map((b) => b.key), ["live", "armed", "tripped"]);
    assert.equal(ruleBadges(live, NOW).find((b) => b.key === "tripped").tone, "danger");
  });
});

describe("pause presets and request bodies", () => {
  it("offers 15m, 30m, 1h, 2h and until end of day, in that order", () => {
    assert.deepEqual(PAUSE_PRESETS.map((p) => p.id), ["15m", "30m", "1h", "2h", "eod"]);
    assert.equal(pausePreset("nope"), undefined);
    assert.equal(pausePreset("1h").label, "1 hour");
  });

  it("builds for-bodies for the timed presets", () => {
    assert.deepEqual(toggleRequest("stream-down", false, "30m"), {
      method: "POST",
      path: "/api/v1/rules/stream-down/disable",
      body: { for: "30m" }
    });
    assert.deepEqual(toggleRequest("stream-down", false, "2h").body, { for: "2h" });
  });

  it("builds an until-body for end of day, always in the future", () => {
    const now = new Date(2026, 11, 20, 15, 45, 0);
    const spec = toggleRequest("stream-down", false, "eod", now);
    assert.deepEqual(spec.body, { until: new Date(2026, 11, 21, 0, 0, 0, 0).toISOString() });
    assert.ok(Date.parse(spec.body.until) > now.getTime());
    assert.equal(endOfDayIso(now), spec.body.until);
  });

  it("sends {} for a plain disable and for an enable, never a bare empty body", () => {
    assert.deepEqual(toggleRequest("stream-down", false).body, {});
    assert.deepEqual(toggleRequest("stream-down", true), { method: "POST", path: "/api/v1/rules/stream-down/enable", body: {} });
  });

  it("refuses unknown presets and unsafe ids", () => {
    assert.throws(() => toggleRequest("stream-down", false, "7d"), /unknown pause preset/);
    assert.throws(() => rulePath("../etc"), /invalid rule id/);
    assert.throws(() => logPath(10, "Bad Id"), /invalid rule id/);
  });

  it("builds the replay test request and the log query", () => {
    assert.deepEqual(replayTestRequest("stream-down"), {
      method: "POST",
      path: "/api/v1/rules/stream-down/test",
      body: { replay: true }
    });
    assert.equal(logPath(), "/api/v1/rules/log?limit=50");
    assert.equal(logPath(20, "stream-down"), "/api/v1/rules/log?limit=20&ruleId=stream-down");
  });
});

describe("errors and banners", () => {
  it("explains a rules-off gateway and a forbidden call", () => {
    assert.equal(describeApiError(503, { error: { code: "RULES_NOT_CONFIGURED", message: "off" } }), "Rules are not enabled on this gateway");
    assert.equal(describeApiError(403, { error: { code: "FORBIDDEN", message: "needs rules:operate" } }), "Not allowed");
    assert.equal(describeApiError(409, { error: { code: "RULE_DISABLED", message: "off for good" } }), "off for good");
    assert.equal(describeApiError(500, null), "Request failed (HTTP 500)");
  });

  it("says plainly when the master switch is off", () => {
    assert.match(actionsBanner(false).text, /Actions are OFF \(master switch\)/);
    assert.equal(actionsBanner(false).tone, "warn");
    assert.match(actionsBanner(true).text, /Actions enabled/);
  });
});

describe("state and durations", () => {
  it("formats durations and ages", () => {
    assert.equal(formatDurationMs(45_000), "45 s");
    assert.equal(formatDurationMs(12 * 60_000), "12 min");
    assert.equal(formatDurationMs(3 * 3_600_000), "3 h");
    assert.equal(formatAgo(null, NOW), "never");
    assert.equal(formatAgo(NOW - 5 * 60_000, NOW), "5 min ago");
    assert.equal(formatClock("not a date"), "--:--");
  });

  it("lists condition, pending, last fired and cooldown", () => {
    const rule = normalizeRulesList({
      rules: [{ ...baseRule, state: { ...baseRule.state, condition: true, pendingSince: NOW, lastFiredAt: NOW - 60_000, cooldownRemainingMs: 30_000 } }]
    }).rules[0];
    assert.deepEqual(stateLines(rule, NOW), [
      "Condition true",
      "Waiting for its for-timer",
      "Last fired 1 min ago",
      "Cooldown 30 s"
    ]);
  });
});

describe("log formatting", () => {
  const entries = [
    { at: "2026-12-20T09:00:00.000Z", ruleId: "a", kind: "fired", detail: { trigger: "youtube", depth: 0, leaves: [{ field: "x" }] } },
    { at: "2026-12-20T10:00:00.000Z", ruleId: "b", kind: "suppressed", detail: { reason: "cooldown" } },
    { at: "2026-12-20T09:30:00.000Z", ruleId: "a", kind: "disabled", detail: { actor: "Ann", until: "2026-12-20T12:00:00.000Z", reason: "pause" } },
    { at: "2026-12-20T09:45:00.000Z", ruleId: "a", kind: "blocked", detail: { reason: "sound-or-dsp", issues: ["pisound write", "dsp write"] } },
    { at: "2026-12-20T09:50:00.000Z", ruleId: "a", kind: "mystery", detail: {} },
    { at: "not a time", ruleId: "a", kind: "fired", detail: {} },
    { ruleId: "a", kind: "fired" }
  ];

  it("sorts newest first and keeps the kind labels", () => {
    const lines = formatLogEntries({ entries });
    assert.deepEqual(lines.slice(0, 5).map((l) => l.kind), ["suppressed", "mystery", "blocked", "disabled", "fired"]);
    assert.deepEqual(lines.slice(0, 5).map((l) => l.label), ["Suppressed", "mystery", "Blocked", "Disabled", "Fired"]);
    assert.equal(lines[1].label, "mystery", "an unknown kind keeps its name");
    assert.equal(lines[1].tone, "neutral");
    assert.equal(lines[0].tone, "neutral");
    assert.equal(lines.at(-1).kind, "fired", "rows with no time sort last");
    assert.equal(lines.length, 6, "a row without a time is still listed; a row without an at field is dropped");
  });

  it("writes the useful detail keys, not the leaves", () => {
    const lines = formatLogEntries({ entries });
    const disabled = lines.find((l) => l.kind === "disabled");
    assert.deepEqual(disabled.details, ["actor: Ann", "reason: pause", "until: 2026-12-20T12:00:00.000Z"]);
    const blocked = lines.find((l) => l.kind === "blocked");
    assert.deepEqual(blocked.details, ["reason: sound-or-dsp", "issues: pisound write, dsp write"]);
    const fired = lines.find((l) => l.kind === "fired" && l.ruleId === "a" && l.atMs > 0);
    assert.deepEqual(fired.details, ["trigger: youtube", "depth: 0"]);
  });

  it("caps the list at the limit and accepts a bare array", () => {
    assert.equal(formatLogEntries(entries, 2).length, 2);
    assert.equal(formatLogEntries([]).length, 0);
    assert.equal(formatLogEntries("nope").length, 0);
  });
});

describe("dry-run summary", () => {
  const answer = {
    ruleId: "stream-down",
    mode: "dry",
    input: "replay",
    evaluated: 3,
    result: true,
    leaves: [
      { field: "youtube.state", op: "eq", expected: "live", actual: "live", result: true },
      { field: "last.pisound.x", op: "gt", expected: 3, actual: undefined, result: "unknown" }
    ],
    wouldFire: false,
    suppressed: "cooldown",
    wouldRun: [
      { branch: "then", type: "notify", summary: "notify ops", at: "2026-12-20T10:00:00.000Z" },
      { branch: "then", type: "action", summary: "run registry action", at: "2026-12-20T10:00:00.000Z", gate: "master-off" },
      { branch: "else", type: "http", summary: "POST target", at: "2026-12-20T10:01:00.000Z", gate: "open" }
    ],
    timeline: [{}, {}, {}],
    nextCheckAt: null,
    truncated: false
  };

  it("lists one trace line per leaf, with the missing value marked", () => {
    const s = summarizeTest(answer);
    assert.deepEqual(s.leaves, [
      'youtube.state eq "live" -> "live" = true',
      "last.pisound.x gt 3 -> missing = unknown"
    ]);
    assert.equal(s.input, "replay");
    assert.equal(s.timelineSteps, 3);
  });

  it("reports whether it would fire and why not", () => {
    const s = summarizeTest(answer);
    assert.equal(s.wouldFire, false);
    assert.equal(s.headline, "Would not fire (suppressed: cooldown)");
    assert.equal(summarizeTest({ ...answer, suppressed: undefined, result: "unknown" }).headline, "Would not fire (condition unknown)");
    assert.equal(summarizeTest({ ...answer, suppressed: undefined, result: false }).headline, "Would not fire (condition not met)");
    assert.equal(summarizeTest({ ...answer, wouldFire: true, suppressed: undefined }).headline, "Would fire");
  });

  it("marks each would-run item with its gate: no gate, master off, dry, or open", () => {
    const s = summarizeTest(answer);
    assert.deepEqual(s.wouldRun.map((w) => [w.branch, w.type, w.gate.value, w.gate.runs]), [
      ["then", "notify", "none", true],
      ["then", "action", "master-off", false],
      ["else", "http", "open", true]
    ]);
    assert.match(s.wouldRun[1].gate.label, /actions are OFF/);
    assert.equal(summarizeTest({ ...answer, wouldRun: [{ type: "action", gate: "not-live" }] }).wouldRun[0].gate.label, "Not run: rule is dry");
    assert.equal(summarizeTest({ ...answer, wouldRun: [{ type: "action", gate: "not-armed" }] }).wouldRun[0].gate.label, "Not run: rule is not armed");
  });

  it("treats an unknown gate as not run and rejects a non-object answer", () => {
    const s = summarizeTest({ ...answer, wouldRun: [{ type: "action", gate: "toString" }] });
    assert.equal(s.wouldRun[0].gate.value, "unknown");
    assert.equal(s.wouldRun[0].gate.runs, false);
    assert.equal(summarizeTest(null), null);
    assert.equal(summarizeTest({ wouldFire: true }), null);
  });
});
