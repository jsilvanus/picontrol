// Rules tab: event rules from pigateway (/api/v1/rules). Lists each rule with its state, enables and disables it,
// pauses it for a preset duration, runs a replay dry run, and shows the audit log (newest first, last 50).
// Rules are created and replaced from the editor (POST and PUT, LAN only on the gateway). This tab never deletes a rule.
// Every request uses relative paths, so the credentialed fetch installed for the UI listener base applies (see ui-access.ts).

import { copyHandoff } from "./ai-handoff";
import { bindBackdropDismiss } from "./dialog-dismiss";
import { escapeHtml } from "./dsp-logic";
import {
  actionsBanner,
  describeApiError,
  documentId,
  documentText,
  formatClock,
  formatLogEntries,
  isPaused,
  logPath,
  newRuleDocument,
  normalizeRulesList,
  parseRuleDocument,
  PAUSE_PRESETS,
  pausePreset,
  replayTestRequest,
  rulePath,
  ruleBadges,
  saveRequest,
  RULES_LOG_LIMIT,
  RULES_NOT_CONFIGURED_MESSAGE,
  RULES_POLL_MS,
  stateLines,
  summarizeTest,
  toggleRequest,
  type BadgeTone,
  type LogLine,
  type RuleView,
  type RulesListView,
  type TestSummary,
  validateRequest
} from "./rules-logic";

class RulesApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let containerEl: HTMLElement | null = null;
let confirmEl: HTMLDialogElement | null = null;
let editorEl: HTMLDialogElement | null = null;
let editorIsNew = false;
let editorBusy = false;
let editorMessage: { tone: "error" | "ok"; text: string } | null = null;
let pollTimer: number | undefined;
let isTabActive = false;
let refreshing = false;
let rulesOff = false;

let listView: RulesListView | null = null;
let listError: string | null = null;
let actionError: string | null = null;
let notice: string | null = null;
let busyRuleId: string | null = null;
let pauseOpenRuleId: string | null = null;
const testResults = new Map<string, { summary: TestSummary | null; error: string | null }>();

let lastHtml = "";
let logOpen = false;
let logFilter = "";
let logLines: LogLine[] = [];
let logError: string | null = null;

const TONE_CLASS: Record<BadgeTone, string> = {
  neutral: "bg-surface-container-highest text-on-surface-variant border-outline-variant/40",
  ok: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  warn: "bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40",
  danger: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
  info: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
};

export function initRulesTab(root: HTMLElement): void {
  containerEl = root;
  confirmEl = document.getElementById("rules-confirm-modal") as HTMLDialogElement | null;
  bindBackdropDismiss(confirmEl);
  editorEl = document.getElementById("rules-editor-modal") as HTMLDialogElement | null;
  editorEl?.addEventListener("click", onEditorClick);
  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  document.addEventListener("visibilitychange", () => syncPolling(true));
  render();
}

/** Called by main.ts on every tab switch. The panel polls only while it is the visible tab and the document is visible. */
export function setRulesTabActive(active: boolean): void {
  isTabActive = active;
  if (active) rulesOff = false;
  syncPolling(active);
}

function wanted(): boolean {
  return isTabActive && !document.hidden && !rulesOff;
}

function syncPolling(refreshNow: boolean): void {
  if (wanted()) {
    if (pollTimer === undefined) {
      pollTimer = window.setInterval(() => {
        if (wanted()) void refresh();
      }, RULES_POLL_MS);
    }
    if (refreshNow) void refresh();
    return;
  }
  if (pollTimer !== undefined) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

async function apiFetch<T>(path: string, method: "GET" | "POST" | "PUT" = "GET", body?: unknown): Promise<T> {
  const init: RequestInit = { method, cache: "no-store" };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  if (!res.ok) throw new RulesApiError(res.status, describeApiError(res.status, parsed));
  return parsed as T;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    const raw = await apiFetch<unknown>("/api/v1/rules");
    listView = normalizeRulesList(raw);
    listError = null;
    if (logOpen) await loadLog();
  } catch (err: unknown) {
    listError = messageOf(err);
    if (err instanceof RulesApiError && err.status === 503) {
      rulesOff = true;
      syncPolling(false);
    }
  } finally {
    refreshing = false;
  }
  render();
}

async function loadLog(): Promise<void> {
  try {
    const raw = await apiFetch<unknown>(logPath(RULES_LOG_LIMIT, logFilter || undefined));
    logLines = formatLogEntries(raw, RULES_LOG_LIMIT);
    logError = null;
  } catch (err: unknown) {
    logError = messageOf(err);
  }
}

function findRule(id: string): RuleView | undefined {
  return listView?.rules.find((rule) => rule.id === id);
}

/** Asks before a disable (plain or paused). Uses the page's <dialog>; resolves false on cancel, Escape or a missing dialog. */
function askConfirm(title: string, message: string, confirmLabel: string): Promise<boolean> {
  const dialog = confirmEl;
  if (!dialog || dialog.open) return Promise.resolve(false);
  const titleEl = dialog.querySelector<HTMLElement>("#rules-confirm-title");
  const messageEl = dialog.querySelector<HTMLElement>("#rules-confirm-message");
  const okEl = dialog.querySelector<HTMLButtonElement>("#rules-confirm-ok");
  if (titleEl) titleEl.textContent = title;
  if (messageEl) messageEl.textContent = message;
  if (okEl) okEl.textContent = confirmLabel;
  return new Promise((resolve) => {
    const onClose = () => resolve(dialog.returnValue === "confirm");
    dialog.addEventListener("close", onClose, { once: true });
    dialog.returnValue = "";
    dialog.showModal();
  });
}

async function toggleRule(id: string, enabled: boolean, presetId?: string): Promise<void> {
  const rule = findRule(id);
  if (!rule || busyRuleId !== null) return;
  if (!enabled) {
    const preset = presetId ? pausePreset(presetId) : undefined;
    let title = `Disable "${rule.name}"?`;
    let detail = "The rule stops evaluating and running actions until it is enabled again.";
    if (preset) {
      const body = preset.body(new Date());
      title = `Pause "${rule.name}" for ${preset.label.toLowerCase()}?`;
      detail = "until" in body
        ? `The rule stops evaluating and running actions until ${formatClock(body.until)}, then it is enabled again.`
        : `The rule stops evaluating and running actions for ${preset.label.toLowerCase()}, then it is enabled again.`;
    }
    const ok = await askConfirm(title, detail, preset ? "Pause" : "Disable");
    if (!ok) return;
  }
  busyRuleId = id;
  pauseOpenRuleId = null;
  render();
  try {
    const spec = toggleRequest(id, enabled, presetId);
    await apiFetch(spec.path, spec.method, spec.body);
    actionError = null;
    const preset = presetId ? pausePreset(presetId) : undefined;
    notice = enabled ? `Enabled "${rule.name}"` : preset ? `Paused "${rule.name}" for ${preset.label.toLowerCase()}` : `Disabled "${rule.name}"`;
  } catch (err: unknown) {
    actionError = messageOf(err);
    notice = null;
  } finally {
    busyRuleId = null;
  }
  await refresh();
}

async function runReplayTest(id: string): Promise<void> {
  if (busyRuleId !== null) return;
  busyRuleId = id;
  render();
  try {
    const spec = replayTestRequest(id);
    const raw = await apiFetch<unknown>(spec.path, spec.method, spec.body);
    const summary = summarizeTest(raw);
    testResults.set(id, summary ? { summary, error: null } : { summary: null, error: "The dry run answer was not in the expected form." });
    actionError = null;
  } catch (err: unknown) {
    testResults.set(id, { summary: null, error: messageOf(err) });
  } finally {
    busyRuleId = null;
  }
  render();
}

// ---- Rule editor (create and replace; the gateway answers 403 off the LAN or without the right) ----------------------

function editorArea(): HTMLTextAreaElement | null {
  return document.getElementById("rules-editor-text") as HTMLTextAreaElement | null;
}

function setEditorMessage(message: { tone: "error" | "ok"; text: string } | null): void {
  editorMessage = message;
  const el = document.getElementById("rules-editor-message");
  if (!el) return;
  el.textContent = message?.text ?? "";
  el.className = `text-xs break-words min-h-[1rem] ${message?.tone === "ok" ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"}`;
}

function setEditorBusy(busy: boolean): void {
  editorBusy = busy;
  editorEl?.querySelectorAll<HTMLButtonElement>("[data-rules-editor]").forEach((button) => {
    button.disabled = busy;
  });
}

/** Opens the editor on a new rule (a template) or on a saved rule's JSON, read through GET /api/v1/rules/:id. */
async function openEditor(isNew: boolean, id?: string): Promise<void> {
  const dialog = editorEl;
  const area = editorArea();
  if (!dialog || !area || editorBusy) return;
  editorIsNew = isNew;
  const titleEl = document.getElementById("rules-editor-title");
  if (isNew) {
    area.value = documentText(newRuleDocument());
    if (titleEl) titleEl.textContent = "New rule";
  } else {
    if (id === undefined) return;
    try {
      const raw = await apiFetch<unknown>(rulePath(id));
      area.value = documentText(raw);
    } catch (err: unknown) {
      actionError = messageOf(err);
      render();
      return;
    }
    if (titleEl) titleEl.textContent = `Edit "${id}"`;
  }
  setEditorMessage(null);
  if (!dialog.open) dialog.showModal();
}

function currentDocument(): ReturnType<typeof parseRuleDocument> {
  return parseRuleDocument(editorArea()?.value ?? "");
}

/** Dry check through POST /api/v1/rules/validate. Nothing is saved. */
async function editorValidate(): Promise<void> {
  const parsed = currentDocument();
  if (!parsed.ok) {
    setEditorMessage({ tone: "error", text: parsed.error });
    return;
  }
  setEditorBusy(true);
  try {
    const spec = validateRequest(parsed.doc);
    await apiFetch(spec.path, spec.method, spec.body);
    setEditorMessage({ tone: "ok", text: "Valid. Nothing is saved yet." });
  } catch (err: unknown) {
    setEditorMessage({ tone: "error", text: messageOf(err) });
  } finally {
    setEditorBusy(false);
  }
}

/** Saves through POST (new) or PUT (replace). The gateway checks the rules, the LAN and the live or armed rights. */
async function editorSave(): Promise<void> {
  const parsed = currentDocument();
  if (!parsed.ok) {
    setEditorMessage({ tone: "error", text: parsed.error });
    return;
  }
  const id = documentId(parsed.doc) ?? "";
  setEditorBusy(true);
  let saved = false;
  try {
    const spec = saveRequest(parsed.doc, editorIsNew);
    await apiFetch(spec.path, spec.method, spec.body);
    saved = true;
  } catch (err: unknown) {
    setEditorMessage({ tone: "error", text: messageOf(err) });
  } finally {
    setEditorBusy(false);
  }
  if (saved) {
    actionError = null;
    notice = `Saved "${id}" (${parsed.doc["mode"] === "live" ? "live" : "dry"}, ${parsed.doc["enabled"] === false ? "disabled" : "enabled"}).`;
    editorIsNew = false;
    editorEl?.close();
  }
  await refresh();
}

function onEditorClick(event: Event): void {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-rules-editor]");
  if (!target || editorBusy) return;
  switch (target.dataset.rulesEditor) {
    case "validate":
      void editorValidate();
      break;
    case "save":
      void editorSave();
      break;
    case "cancel":
      editorEl?.close();
      break;
    case "copy-ai":
      void editorCopyForAi();
      break;
  }
}

/** Copies the rules handoff (schema, live catalog, venue, examples) for an AI tool. The editor's text is not changed. */
async function editorCopyForAi(): Promise<void> {
  setEditorBusy(true);
  try {
    setEditorMessage(await copyHandoff("rules"));
  } finally {
    setEditorBusy(false);
  }
}

function onClick(event: Event): void {
  const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-rules-action]");
  if (!target || !containerEl?.contains(target)) return;
  const action = target.dataset.rulesAction;
  const id = target.dataset.ruleId ?? "";
  switch (action) {
    case "enable":
      void toggleRule(id, true);
      break;
    case "disable":
      void toggleRule(id, false);
      break;
    case "new-rule":
      void openEditor(true);
      break;
    case "edit-rule":
      void openEditor(false, id);
      break;
    case "pause-menu":
      pauseOpenRuleId = pauseOpenRuleId === id ? null : id;
      render();
      break;
    case "pause":
      void toggleRule(id, false, target.dataset.preset);
      break;
    case "test":
      void runReplayTest(id);
      break;
    case "test-hide":
      testResults.delete(id);
      render();
      break;
    case "log-toggle":
      logOpen = !logOpen;
      if (logOpen) {
        void loadLog().then(render);
      }
      render();
      break;
    case "dismiss-error":
      actionError = null;
      render();
      break;
    case "dismiss-notice":
      notice = null;
      render();
      break;
    default:
      break;
  }
}

function onChange(event: Event): void {
  const target = event.target as HTMLElement | null;
  if (target?.id !== "rules-log-filter") return;
  logFilter = (target as HTMLSelectElement).value;
  void loadLog().then(render);
}

function badgeHtml(label: string, tone: BadgeTone): string {
  return `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold border ${TONE_CLASS[tone]}">${escapeHtml(label)}</span>`;
}

function buttonClass(kind: "primary" | "neutral" | "danger"): string {
  const base = "px-3 py-1.5 rounded-lg text-xs font-semibold transition-all disabled:opacity-50 disabled:cursor-not-allowed";
  if (kind === "primary") return `${base} bg-primary text-on-primary hover:opacity-90`;
  if (kind === "danger") return `${base} bg-rose-600 text-white hover:bg-rose-500`;
  return `${base} bg-surface-container hover:bg-surface-container-high border border-outline-variant/40 text-on-surface`;
}

function testHtml(id: string): string {
  const result = testResults.get(id);
  if (!result) return "";
  const body = result.error !== null
    ? `<p class="text-xs text-rose-700 dark:text-rose-300">${escapeHtml(result.error)}</p>`
    : renderSummary(result.summary as TestSummary);
  return `
    <div class="mt-2 p-3 rounded-xl bg-surface-container border border-outline-variant/30 space-y-2" data-test-for="${escapeHtml(id)}">
      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] font-bold uppercase text-on-surface-variant">Dry run (replay): nothing ran, nothing saved</span>
        <button type="button" data-rules-action="test-hide" data-rule-id="${escapeHtml(id)}" class="text-[11px] px-2 py-0.5 rounded hover:bg-surface-container-high text-on-surface-variant">Hide</button>
      </div>
      ${body}
    </div>`;
}

function renderSummary(s: TestSummary): string {
  const leaves = s.leaves.length > 0
    ? `<ul class="font-mono text-[11px] text-on-surface-variant space-y-0.5 break-all">${s.leaves.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`
    : `<p class="text-[11px] text-on-surface-variant">No condition leaves were evaluated.</p>`;
  const runs = s.wouldRun.length > 0
    ? `<ul class="space-y-1">${s.wouldRun
        .map((w) => `<li class="text-[11px] text-on-surface"><span class="font-bold">${escapeHtml(w.branch)}</span> · ${escapeHtml(w.type)}: ${escapeHtml(w.summary)}
            <span class="block ${w.gate.runs ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}">${escapeHtml(w.gate.label)}</span></li>`)
        .join("")}</ul>`
    : `<p class="text-[11px] text-on-surface-variant">No actions would run.</p>`;
  const notes = [
    s.truncated ? "Replay stopped early (too many steps)." : "",
    s.nextCheckAt ? `Next pending for/cooldown check at ${formatClock(s.nextCheckAt)}.` : "",
  ].filter(Boolean).map((n) => `<p class="text-[11px] text-on-surface-variant">${escapeHtml(n)}</p>`).join("");
  return `
    <p class="text-sm font-bold ${s.wouldFire ? "text-emerald-700 dark:text-emerald-300" : "text-on-surface"}">${escapeHtml(s.headline)}</p>
    <p class="text-[11px] text-on-surface-variant">Condition ${escapeHtml(s.result)} · ${s.evaluated} step${s.evaluated === 1 ? "" : "s"} evaluated · ${s.timelineSteps} in timeline</p>
    ${leaves}
    <p class="text-[11px] font-bold uppercase text-on-surface-variant pt-1">Would run</p>
    ${runs}
    ${notes}`;
}

function ruleCardHtml(rule: RuleView, now: number): string {
  const id = escapeHtml(rule.id);
  const busy = busyRuleId === rule.id;
  const paused = isPaused(rule, now);
  const disabledAll = busyRuleId !== null;
  const actions: string[] = [];
  if (!rule.enabled) {
    actions.push(`<button type="button" data-rules-action="enable" data-rule-id="${id}" class="${buttonClass("primary")}" ${disabledAll ? "disabled" : ""}>Enable</button>`);
  } else {
    if (paused) {
      actions.push(`<button type="button" data-rules-action="enable" data-rule-id="${id}" class="${buttonClass("primary")}" ${disabledAll ? "disabled" : ""}>Resume now</button>`);
    } else {
      actions.push(`<button type="button" data-rules-action="pause-menu" data-rule-id="${id}" aria-expanded="${pauseOpenRuleId === rule.id}" class="${buttonClass("neutral")}" ${disabledAll ? "disabled" : ""}>Pause for…</button>`);
    }
    actions.push(`<button type="button" data-rules-action="disable" data-rule-id="${id}" class="${buttonClass("danger")}" ${disabledAll ? "disabled" : ""}>Disable</button>`);
  }
  actions.push(`<button type="button" data-rules-action="edit-rule" data-rule-id="${id}" class="${buttonClass("neutral")}" ${busy ? "disabled" : ""}>Edit</button>`);
  actions.push(`<button type="button" data-rules-action="test" data-rule-id="${id}" class="${buttonClass("neutral")}" ${disabledAll ? "disabled" : ""}>${busy ? "Testing…" : "Test (replay)"}</button>`);

  const pauseMenu = pauseOpenRuleId === rule.id && !paused
    ? `<div class="flex flex-wrap gap-2 p-2 rounded-xl bg-surface-container border border-outline-variant/30" role="group" aria-label="Pause duration">
        ${PAUSE_PRESETS.map((p) => `<button type="button" data-rules-action="pause" data-rule-id="${id}" data-preset="${p.id}" class="${buttonClass("neutral")}">${escapeHtml(p.label)}</button>`).join("")}
      </div>`
    : "";

  return `
    <article class="p-4 rounded-2xl bg-surface-container-low border border-outline-variant/40 shadow-sm space-y-3 min-w-0" data-rule-id="${id}">
      <div class="flex flex-wrap items-start justify-between gap-2">
        <div class="min-w-0">
          <h3 class="font-bold text-on-surface break-words">${escapeHtml(rule.name)}</h3>
          <p class="font-mono text-[11px] text-on-surface-variant break-all">${id}${rule.tags.length ? ` · ${escapeHtml(rule.tags.join(", "))}` : ""}</p>
        </div>
        <div class="flex flex-wrap gap-1">${ruleBadges(rule, now).map((b) => badgeHtml(b.label, b.tone)).join("")}</div>
      </div>
      <ul class="text-xs text-on-surface-variant space-y-0.5">${stateLines(rule, now).map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>
      <div class="flex flex-wrap gap-2">${actions.join("")}</div>
      ${pauseMenu}
      ${testHtml(rule.id)}
    </article>`;
}

function logHtml(): string {
  const rules = listView?.rules ?? [];
  const options = [`<option value="">All rules</option>`]
    .concat(rules.map((r) => `<option value="${escapeHtml(r.id)}" ${logFilter === r.id ? "selected" : ""}>${escapeHtml(r.name)}</option>`))
    .join("");
  const rows = logLines.length === 0
    ? `<p class="text-xs text-on-surface-variant">No audit entries yet.</p>`
    : `<ol class="space-y-1.5">${logLines
        .map((line) => {
          const when = Number.isFinite(line.atMs) ? new Date(line.atMs).toLocaleString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", day: "numeric", month: "short" }) : line.at;
          return `<li class="p-2 rounded-lg bg-surface-container border border-outline-variant/20 text-xs flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
            <span class="font-mono text-[11px] text-on-surface-variant">${escapeHtml(when)}</span>
            ${badgeHtml(line.label, line.tone)}
            <span class="font-mono text-[11px] text-on-surface break-all">${escapeHtml(line.ruleId)}</span>
            ${line.details.length ? `<span class="text-[11px] text-on-surface-variant break-words min-w-0">${escapeHtml(line.details.join(" · "))}</span>` : ""}
          </li>`;
        })
        .join("")}</ol>`;
  return `
    <section class="p-4 rounded-2xl bg-surface-container-low border border-outline-variant/40 space-y-3" aria-label="Rule audit log">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <button type="button" data-rules-action="log-toggle" aria-expanded="${logOpen}" class="${buttonClass("neutral")}">${logOpen ? "Hide audit log" : "Show audit log"}</button>
        ${logOpen ? `<label class="text-xs text-on-surface-variant flex items-center gap-2">Rule
          <select id="rules-log-filter" class="rounded-lg bg-surface-container-high border border-outline-variant/40 px-2 py-1 text-xs text-on-surface">${options}</select>
        </label>` : ""}
      </div>
      ${logOpen ? `${logError ? `<p class="text-xs text-rose-700 dark:text-rose-300">${escapeHtml(logError)}</p>` : ""}
        <div class="max-h-96 overflow-y-auto pr-1">${rows}</div>
        <p class="text-[11px] text-on-surface-variant">Last ${RULES_LOG_LIMIT}, newest first.</p>` : ""}
    </section>`;
}

function render(): void {
  if (!containerEl) return;
  const now = Date.now();
  const banner = listView ? actionsBanner(listView.actionsEnabled) : null;
  const rules = listView?.rules ?? [];
  const errorText = listError ?? null;

  const errorBlock = errorText
    ? `<div class="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-sm flex items-start justify-between gap-2">
        <span class="break-words">${escapeHtml(errorText)}</span>
      </div>`
    : "";
  const actionBlock = actionError
    ? `<div class="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-sm flex items-start justify-between gap-2">
        <span class="break-words">${escapeHtml(actionError)}</span>
        <button type="button" data-rules-action="dismiss-error" class="px-1 hover:bg-rose-500/20 rounded shrink-0" aria-label="Dismiss">✕</button>
      </div>`
    : "";
  const noticeBlock = notice
    ? `<div class="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-sm flex items-start justify-between gap-2">
        <span class="break-words">${escapeHtml(notice)}</span>
        <button type="button" data-rules-action="dismiss-notice" class="px-1 hover:bg-emerald-500/20 rounded shrink-0" aria-label="Dismiss">✕</button>
      </div>`
    : "";

  const bannerBlock = banner
    ? `<p class="text-sm font-semibold ${banner.tone === "ok" ? "text-emerald-700 dark:text-emerald-300" : "text-amber-700 dark:text-amber-300"}" data-actions-enabled="${listView?.actionsEnabled === true}">${escapeHtml(banner.text)}</p>`
    : "";

  const listBlock = rulesOff
    ? `<p class="text-sm text-on-surface-variant">${escapeHtml(RULES_NOT_CONFIGURED_MESSAGE)}</p>`
    : listView === null
      ? `<p class="text-sm text-on-surface-variant">Loading rules…</p>`
      : rules.length === 0
        ? `<p class="text-sm text-on-surface-variant">No rules are loaded yet. Use New rule to add one.</p>`
        : `<div class="grid grid-cols-1 lg:grid-cols-2 gap-3">${rules.map((r) => ruleCardHtml(r, now)).join("")}</div>`;

  const html = `
    <div class="space-y-space-md max-w-7xl mx-auto">
      ${errorBlock}
      ${actionBlock}
      ${noticeBlock}

      <div class="p-4 rounded-2xl bg-surface-container-low border border-outline-variant/40 shadow-sm space-y-2">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
            <span class="material-symbols-outlined text-2xl">rule</span>
          </div>
          <div class="min-w-0 flex-1">
            <h2 class="text-base font-bold text-on-surface">Event rules</h2>
            <p class="text-xs text-on-surface-variant">Check state, pause, enable or disable, dry-run and edit a rule. New rules start dry.</p>
          </div>
          <button type="button" data-rules-action="new-rule" class="${buttonClass("primary")} flex-shrink-0">New rule</button>
        </div>
        ${bannerBlock}
      </div>

      ${listBlock}
      ${logHtml()}
    </div>`;
  // A poll that changes nothing leaves the DOM alone, so an open select or the pause menu is not closed every 5 s.
  if (html === lastHtml) return;
  lastHtml = html;
  containerEl.innerHTML = html;
}
