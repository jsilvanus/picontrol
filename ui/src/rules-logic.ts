/**
 * Pure helpers for the Rules panel (no DOM access, so the node test runner can import this file).
 *
 * Contract: pigateway's event rules API (src/rules/rules-routes.ts, reached through the UI listener):
 * - GET  /api/v1/rules                      { actionsEnabled, rules: [{ id, name, enabled, mode, armed, tags, state }] }
 * - GET  /api/v1/rules/log?limit=&ruleId=&kind=   { entries: [{ at, ruleId, kind, detail }] }, newest first
 * - GET  /api/v1/rules/:id/state           runtime state (condition, pending, last fired, cooldown, tripped, disabledUntil)
 * - POST /api/v1/rules/:id/test            dry run; body { replay: true } (buffered events). Nothing runs or is saved.
 * - POST /api/v1/rules/:id/enable | /disable   body optional: {} | { for: "30m" } | { until: ISO } (disable only)
 * Rules are created and edited through the API and CLI only. This panel never calls create, replace, delete or validate.
 */

export const RULES_POLL_MS = 5000;
export const RULES_LOG_LIMIT = 50;
export const RULES_NOT_CONFIGURED_MESSAGE = "Rules are not enabled on this gateway";
export const RULES_FORBIDDEN_MESSAGE = "Not allowed";

export type RuleMode = "dry" | "live";
/** A condition value: true, false, or unknown while an input is missing or stale. */
export type RuleTri = boolean | "unknown";

/** The `state` object of a rule in the list (pigateway RuleRuntimeState). */
export interface RuleStateView {
  condition: RuleTri;
  /** Epoch ms when the `for` timer started, or null. */
  pendingSince: number | null;
  /** Epoch ms of the last firing, or null. */
  lastFiredAt: number | null;
  cooldownRemainingMs: number;
  tripped: boolean;
  /** ISO time when a temporary disable ends, or null. */
  disabledUntil: string | null;
}

export interface RuleView {
  id: string;
  name: string;
  /** Stored (persisted) enabled flag. A temporary disable leaves it true and sets state.disabledUntil. */
  enabled: boolean;
  mode: RuleMode;
  armed: boolean;
  tags: string[];
  state: RuleStateView | null;
}

export interface RulesListView {
  /** Master switch (PIGATEWAY_RULES_ACT). False: action and http steps are audited, never run. */
  actionsEnabled: boolean;
  rules: RuleView[];
}

export type BadgeTone = "neutral" | "ok" | "warn" | "danger" | "info";

export interface RuleBadge {
  key: "paused" | "disabled" | "dry" | "live" | "armed" | "tripped";
  label: string;
  tone: BadgeTone;
}

export interface PausePreset {
  id: "15m" | "30m" | "1h" | "2h" | "eod";
  label: string;
  /** Request body for a disable that ends by itself. */
  body: (now: Date) => { for: string } | { until: string };
}

export interface GateView {
  value: "open" | "master-off" | "not-live" | "not-armed" | "none" | "unknown";
  label: string;
  /** True when the step would run (no gate, or the gate is open). */
  runs: boolean;
}

export interface WouldRunLine {
  branch: "then" | "else";
  type: string;
  summary: string;
  at: string;
  gate: GateView;
}

export interface TestSummary {
  ruleId: string;
  input: "event" | "replay" | "unknown";
  mode: string;
  evaluated: number;
  /** Condition at the last step. */
  result: "true" | "false" | "unknown";
  wouldFire: boolean;
  suppressed: string | null;
  headline: string;
  /** One line per leaf, in evaluation order. */
  leaves: string[];
  wouldRun: WouldRunLine[];
  timelineSteps: number;
  nextCheckAt: string | null;
  truncated: boolean;
}

export interface LogLine {
  at: string;
  atMs: number;
  ruleId: string;
  kind: string;
  label: string;
  tone: BadgeTone;
  details: string[];
}

export interface RequestSpec {
  method: "GET" | "POST" | "PUT";
  path: string;
  body?: unknown;
}

const RULE_ID_PATTERN = /^[a-z0-9-]{1,64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const finiteOrNull = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

const toTri = (value: unknown): RuleTri => (value === true ? true : value === false ? false : "unknown");

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** Local HH:MM for an ISO time. "--:--" when it does not parse. */
export function formatClock(iso: string | null | undefined): string {
  if (!iso) return "--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Short human duration: "45 s", "12 min", "3 h", "2 d". */
export function formatDurationMs(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}

/** "5 min ago" style text for an epoch ms, or "never" for null. */
export function formatAgo(epochMs: number | null, now: number): string {
  if (epochMs === null) return "never";
  const diff = now - epochMs;
  if (diff < 0) return "just now";
  return `${formatDurationMs(diff)} ago`;
}

/** Parses the GET /api/v1/rules answer. Unknown or malformed fields fall back to safe values (dry, not armed, not enabled). */
export function normalizeRulesList(raw: unknown): RulesListView {
  if (!isRecord(raw)) return { actionsEnabled: false, rules: [] };
  const list = Array.isArray(raw["rules"]) ? raw["rules"] : [];
  const rules: RuleView[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = item["id"];
    if (typeof id !== "string" || id === "") continue;
    const name = typeof item["name"] === "string" && item["name"] !== "" ? item["name"] : id;
    const tags = Array.isArray(item["tags"]) ? item["tags"].filter((t): t is string => typeof t === "string") : [];
    rules.push({
      id,
      name,
      enabled: item["enabled"] === true,
      mode: item["mode"] === "live" ? "live" : "dry",
      armed: item["armed"] === true,
      tags,
      state: normalizeState(item["state"]),
    });
  }
  return { actionsEnabled: raw["actionsEnabled"] === true, rules };
}

function normalizeState(raw: unknown): RuleStateView | null {
  if (!isRecord(raw)) return null;
  const disabledUntil = typeof raw["disabledUntil"] === "string" ? raw["disabledUntil"] : null;
  return {
    condition: toTri(raw["condition"]),
    pendingSince: finiteOrNull(raw["pendingSince"]),
    lastFiredAt: finiteOrNull(raw["lastFiredAt"]),
    cooldownRemainingMs: finiteOrNull(raw["cooldownRemainingMs"]) ?? 0,
    tripped: raw["tripped"] === true,
    disabledUntil,
  };
}

/** True when the rule is temporarily disabled at `now` (state.disabledUntil is still in the future). */
export function isPaused(rule: RuleView, now: number): boolean {
  const until = rule.state?.disabledUntil;
  if (!until) return false;
  const ms = Date.parse(until);
  return Number.isFinite(ms) && ms > now;
}

/**
 * Status badges, status first: "Temporarily disabled until HH:MM" (paused), or "Disabled" (off for good); then the mode
 * (Live or Dry), Armed when the rule is armed, and Tripped when the engine tripped it on the rate cap.
 */
export function ruleBadges(rule: RuleView, now: number): RuleBadge[] {
  const badges: RuleBadge[] = [];
  if (isPaused(rule, now)) {
    badges.push({ key: "paused", label: `Temporarily disabled until ${formatClock(rule.state?.disabledUntil)}`, tone: "warn" });
  } else if (!rule.enabled) {
    badges.push({ key: "disabled", label: "Disabled", tone: "neutral" });
  }
  badges.push(
    rule.mode === "live"
      ? { key: "live", label: "Live", tone: "ok" }
      : { key: "dry", label: "Dry", tone: "info" }
  );
  if (rule.armed) badges.push({ key: "armed", label: "Armed", tone: "warn" });
  if (rule.state?.tripped) badges.push({ key: "tripped", label: "Tripped", tone: "danger" });
  return badges;
}

/** Text lines for the state column: condition, pending, last fired, cooldown. */
export function stateLines(rule: RuleView, now: number): string[] {
  const state = rule.state;
  if (!state) return ["State not loaded"];
  const lines = [`Condition ${triText(state.condition)}`];
  if (state.pendingSince !== null) lines.push("Waiting for its for-timer");
  lines.push(`Last fired ${formatAgo(state.lastFiredAt, now)}`);
  if (state.cooldownRemainingMs > 0) lines.push(`Cooldown ${formatDurationMs(state.cooldownRemainingMs)}`);
  return lines;
}

export function triText(value: unknown): "true" | "false" | "unknown" {
  if (value === true || value === "true") return "true";
  if (value === false || value === "false") return "false";
  return "unknown";
}

/** The four presets for a temporary disable, then "until end of day" (next local midnight). */
export const PAUSE_PRESETS: readonly PausePreset[] = [
  { id: "15m", label: "15 min", body: () => ({ for: "15m" }) },
  { id: "30m", label: "30 min", body: () => ({ for: "30m" }) },
  { id: "1h", label: "1 hour", body: () => ({ for: "1h" }) },
  { id: "2h", label: "2 hours", body: () => ({ for: "2h" }) },
  { id: "eod", label: "Until end of day", body: (now) => ({ until: endOfDayIso(now) }) },
];

export function pausePreset(id: string): PausePreset | undefined {
  return PAUSE_PRESETS.find((preset) => preset.id === id);
}

/** ISO time of the next local midnight, which is the end of the current local day. */
export function endOfDayIso(now: Date): string {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0).toISOString();
}

export function isSafeRuleId(id: string): boolean {
  return RULE_ID_PATTERN.test(id);
}

/** Path of one rule's sub-route. Throws on an id the gateway would refuse, so no request leaves the page for it. */
export function rulePath(id: string, suffix = ""): string {
  if (!isSafeRuleId(id)) throw new Error(`invalid rule id "${id}"`);
  return `/api/v1/rules/${id}${suffix}`;
}

/**
 * Request for enabling or disabling one rule. Enable sends {} (it takes no timing). Disable sends {} for an open-ended
 * disable, or the preset's { for } / { until } for a temporary one. Always a JSON body, so the gateway never sees an
 * empty body with a JSON content type.
 */
export function toggleRequest(id: string, enabled: boolean, presetId?: string, now: Date = new Date()): RequestSpec {
  const action = enabled ? "enable" : "disable";
  if (enabled || presetId === undefined) return { method: "POST", path: rulePath(id, `/${action}`), body: {} };
  const preset = pausePreset(presetId);
  if (!preset) throw new Error(`unknown pause preset "${presetId}"`);
  return { method: "POST", path: rulePath(id, "/disable"), body: preset.body(now) };
}

/** Dry run of a saved rule against the buffered bus events (replay). Nothing runs and nothing is saved. */
export function replayTestRequest(id: string): RequestSpec {
  return { method: "POST", path: rulePath(id, "/test"), body: { replay: true } };
}

/** GET /api/v1/rules/log with the panel's limit and optional rule filter. */
export function logPath(limit: number = RULES_LOG_LIMIT, ruleId?: string): string {
  const params = new URLSearchParams();
  params.set("limit", String(Math.min(Math.max(1, Math.trunc(limit)), 500)));
  if (ruleId !== undefined && ruleId !== "") {
    if (!isSafeRuleId(ruleId)) throw new Error(`invalid rule id "${ruleId}"`);
    params.set("ruleId", ruleId);
  }
  return `/api/v1/rules/log?${params.toString()}`;
}

/**
 * Text for an error answer. 503 RULES_NOT_CONFIGURED: rules are off. 403: not allowed. Anything else uses the
 * gateway's error.message, or the status code when there is none.
 */
export function describeApiError(status: number, body: unknown): string {
  const error = isRecord(body) && isRecord(body["error"]) ? body["error"] : null;
  const code = error && typeof error["code"] === "string" ? error["code"] : "";
  const message = error && typeof error["message"] === "string" ? error["message"] : "";
  if (code === "RULES_NOT_CONFIGURED" || status === 503) return RULES_NOT_CONFIGURED_MESSAGE;
  if (status === 403) return RULES_FORBIDDEN_MESSAGE;
  return message || `Request failed (HTTP ${status})`;
}

/** The banner under the panel heading. */
export function actionsBanner(actionsEnabled: boolean): { tone: BadgeTone; text: string } {
  return actionsEnabled
    ? { tone: "ok", text: "Actions enabled: live rules run their actions." }
    : { tone: "warn", text: "Actions are OFF (master switch): action and http steps are audited only, never run." };
}

export const LOG_KIND_LABELS: Readonly<Record<string, { label: string; tone: BadgeTone }>> = {
  fired: { label: "Fired", tone: "ok" },
  recovered: { label: "Recovered", tone: "info" },
  suppressed: { label: "Suppressed", tone: "neutral" },
  action: { label: "Action", tone: "info" },
  blocked: { label: "Blocked", tone: "danger" },
  enabled: { label: "Enabled", tone: "ok" },
  disabled: { label: "Disabled", tone: "warn" },
  tripped: { label: "Tripped", tone: "danger" },
  saved: { label: "Saved", tone: "neutral" },
  deleted: { label: "Deleted", tone: "neutral" },
};

/** Detail keys worth showing, in order. Leaves and digests are left out (too long for a log line). */
const LOG_DETAIL_KEYS = ["actor", "reason", "trigger", "branch", "type", "status", "depth", "perMinute", "for", "until", "issues"] as const;

function detailText(key: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return `${key}: ${value}`;
  if (Array.isArray(value)) {
    const parts = value.filter((v): v is string => typeof v === "string");
    return parts.length > 0 ? `${key}: ${parts.join(", ")}` : `${key}: ${value.length}`;
  }
  return null;
}

/**
 * Log entries as display lines, newest first, at most `limit`. Entries without a time, rule id or kind are dropped.
 * Unknown kinds keep their name as the label.
 */
export function formatLogEntries(raw: unknown, limit: number = RULES_LOG_LIMIT): LogLine[] {
  const entries = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw["entries"]) ? raw["entries"] : [];
  const lines: LogLine[] = [];
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    const at = entry["at"];
    const ruleId = entry["ruleId"];
    const kind = entry["kind"];
    if (typeof at !== "string" || typeof ruleId !== "string" || typeof kind !== "string") continue;
    const known = hasOwn(LOG_KIND_LABELS, kind) ? LOG_KIND_LABELS[kind] : undefined;
    const detail = isRecord(entry["detail"]) ? entry["detail"] : {};
    const details: string[] = [];
    for (const key of LOG_DETAIL_KEYS) {
      const text = detailText(key, detail[key]);
      if (text !== null) details.push(text);
    }
    const atMs = Date.parse(at);
    lines.push({
      at,
      atMs: Number.isFinite(atMs) ? atMs : Number.NEGATIVE_INFINITY,
      ruleId,
      kind,
      label: known ? known.label : kind,
      tone: known ? known.tone : "neutral",
      details,
    });
  }
  lines.sort((a, b) => b.atMs - a.atMs);
  return lines.slice(0, Math.max(0, Math.trunc(limit)));
}

const GATE_TEXT: Record<GateView["value"], { label: string; runs: boolean }> = {
  open: { label: "Would run (master switch on, live, armed)", runs: true },
  "master-off": { label: "Not run: actions are OFF (master switch)", runs: false },
  "not-live": { label: "Not run: rule is dry", runs: false },
  "not-armed": { label: "Not run: rule is not armed", runs: false },
  none: { label: "No gate (runs as is)", runs: true },
  unknown: { label: "Not run: unknown gate", runs: false },
};

const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

function gateOf(value: unknown): GateView {
  if (value === undefined || value === null) return { value: "none", ...GATE_TEXT.none };
  if (typeof value !== "string" || !hasOwn(GATE_TEXT, value)) return { value: "unknown", ...GATE_TEXT.unknown };
  const known = value as GateView["value"];
  return { value: known, ...GATE_TEXT[known] };
}

function leafLine(leaf: Record<string, unknown>): string {
  const field = typeof leaf["field"] === "string" ? leaf["field"] : "?";
  const op = typeof leaf["op"] === "string" ? leaf["op"] : "?";
  const expected = leaf["expected"] === undefined ? "" : ` ${valueText(leaf["expected"])}`;
  const actual = leaf["actual"] === undefined ? "missing" : valueText(leaf["actual"]);
  return `${field} ${op}${expected} -> ${actual} = ${triText(leaf["result"])}`;
}

function valueText(value: unknown): string {
  if (value === undefined) return "missing";
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(valueText).join(", ")}]`;
  if (value === null) return "null";
  return String(value);
}

/** Summarises a dry-run answer (POST /rules/:id/test). Null when the answer does not have the expected shape. */
export function summarizeTest(raw: unknown): TestSummary | null {
  if (!isRecord(raw) || typeof raw["ruleId"] !== "string") return null;
  const wouldFire = raw["wouldFire"] === true;
  const suppressed = typeof raw["suppressed"] === "string" && raw["suppressed"] !== "" ? raw["suppressed"] : null;
  const result = triText(raw["result"]);
  const leaves = Array.isArray(raw["leaves"]) ? raw["leaves"].filter(isRecord).map(leafLine) : [];
  const wouldRun: WouldRunLine[] = [];
  if (Array.isArray(raw["wouldRun"])) {
    for (const item of raw["wouldRun"]) {
      if (!isRecord(item)) continue;
      wouldRun.push({
        branch: item["branch"] === "else" ? "else" : "then",
        type: typeof item["type"] === "string" ? item["type"] : "?",
        summary: typeof item["summary"] === "string" ? item["summary"] : "",
        at: typeof item["at"] === "string" ? item["at"] : "",
        gate: gateOf(item["gate"]),
      });
    }
  }
  let headline: string;
  if (wouldFire) headline = "Would fire";
  else if (suppressed !== null) headline = `Would not fire (suppressed: ${suppressed})`;
  else if (result === "unknown") headline = "Would not fire (condition unknown)";
  else headline = "Would not fire (condition not met)";
  return {
    ruleId: raw["ruleId"],
    input: raw["input"] === "event" ? "event" : raw["input"] === "replay" ? "replay" : "unknown",
    mode: typeof raw["mode"] === "string" ? raw["mode"] : "dry",
    evaluated: finiteOrNull(raw["evaluated"]) ?? 0,
    result,
    wouldFire,
    suppressed,
    headline,
    leaves,
    wouldRun,
    timelineSteps: Array.isArray(raw["timeline"]) ? raw["timeline"].length : 0,
    nextCheckAt: typeof raw["nextCheckAt"] === "string" ? raw["nextCheckAt"] : null,
    truncated: raw["truncated"] === true,
  };
}

/**
 * A new rule for the editor. It is valid as saved: dry, not armed, and its one action is `emit`, which only publishes
 * a bus event (no contact, no device). The author changes the trigger, the condition and the actions from here.
 */
export function newRuleDocument(id: string = "new-rule"): Record<string, unknown> {
  return {
    id,
    name: "New rule",
    enabled: true,
    mode: "dry",
    armed: false,
    tags: [],
    trigger: { events: ["youtube"] },
    when: { all: [{ field: "youtube.state", op: "eq", value: "offline" }], for: "20s" },
    then: [{ type: "emit", data: {} }],
    else: []
  };
}

/** The rule id a document carries, or null when it is not a string. */
export function documentId(doc: unknown): string | null {
  return isRecord(doc) && typeof doc["id"] === "string" ? doc["id"] : null;
}

/**
 * Parses the editor's text. Returns the parsed object, or an error to show above the editor. Only the JSON form and the
 * id are checked here; the gateway checks the rest (its answer comes back through describeApiError).
 */
export function parseRuleDocument(text: string): { ok: true; doc: Record<string, unknown> } | { ok: false; error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err: unknown) {
    return { ok: false, error: `Not valid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!isRecord(value)) return { ok: false, error: "The rule must be a JSON object." };
  const id = documentId(value);
  if (id === null) return { ok: false, error: "The rule needs an \"id\" string." };
  if (!isSafeRuleId(id)) return { ok: false, error: "The id must be 1 to 64 of a-z, 0-9 and -." };
  return { ok: true, doc: value };
}

/** Dry check of a document. Nothing is saved. */
export function validateRequest(doc: Record<string, unknown>): RequestSpec {
  return { method: "POST", path: "/api/v1/rules/validate", body: doc };
}

/** Save a new rule (POST, the gateway answers 409 when the id exists) or replace an existing one (PUT by id). */
export function saveRequest(doc: Record<string, unknown>, isNew: boolean): RequestSpec {
  const id = documentId(doc);
  if (id === null || !isSafeRuleId(id)) throw new Error("the rule needs a valid id");
  if (isNew) return { method: "POST", path: "/api/v1/rules", body: doc };
  return { method: "PUT", path: rulePath(id), body: doc };
}

/** The rule's own JSON for the editor: two-space indent, one trailing newline. */
export function documentText(doc: unknown): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}
