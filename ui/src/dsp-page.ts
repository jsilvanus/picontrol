/**
 * DSP page of the audio tab: searchable object -> group -> point tree from the effective catalog, live values
 * with unit and stale badge, watch toggles, "Read now" per object (sweep) and the drift summary.
 *
 * Live values come from the SSE stream the page already has (dsp_value, see sound-tab.ts). The SSE connection
 * does not keep meters on: the meter points are subscribed only while this page holds a meter lease (see
 * dsp-meter-lease.ts). The lease is held while the page is open and the document is visible. While the page is
 * closed the stream is ignored, so no meter is painted. The only polling is the sweep job status after
 * "Read now", until the job is done, and the lease renewal.
 *
 * Value edits never send anything themselves: they call the injected propose function, which is the mixer's
 * sendWrite (202 proposal -> confirm dialog, PA double confirmation unchanged).
 */

import { errorMessage } from "./sound-gate";
import { createMeterLeaseController, type MeterLeaseController } from "./dsp-meter-lease";
import {
  applyLiveValue,
  catalogPath,
  countPoints,
  formatDspValue,
  indexPoints,
  meterPercent,
  NO_RIGHTS,
  pointValuePath,
  renderDriftHtml,
  renderPointRowHtml,
  runningSweepId,
  sweepPath,
  sweepRunning,
  sweepText,
  watchPatchBody,
  watchTargetPath,
  escapeHtml,
  type CatalogObject,
  type CatalogPoint,
  type CatalogTree,
  type DriftReport,
  type DspRights,
  type DspValue,
  type SweepJob,
  type WatchBudget,
  type WatchField,
  type WatchPointResult
} from "./dsp-logic";

export interface DspApiResult<T> {
  ok: boolean;
  status: number;
  body: T | null;
  text: string;
}

export interface DspPageDeps {
  request: <T>(method: string, path: string, body?: unknown) => Promise<DspApiResult<T>>;
  /** Sends a write through the mixer's proposal flow (opens the confirm dialog on 202). */
  propose: (method: string, path: string, body: unknown, doneMessage: string) => Promise<void>;
  /** Fire-and-forget request that outlives the page (fetch keepalive), for releasing the meter lease on unload. */
  keepalive: (method: string, path: string) => void;
  toast: (message: string) => void;
}

const leaseSetTimer = (fn: () => void, ms: number): unknown => setTimeout(fn, ms);
const leaseClearTimer = (handle: unknown): void => clearTimeout(handle as ReturnType<typeof setTimeout>);

const SWEEP_POLL_MS = 600;
const SWEEP_MAX_POLLS = 400;
const SEARCH_DEBOUNCE_MS = 250;

interface PageState {
  deps: DspPageDeps | null;
  open: boolean;
  rights: DspRights;
  query: string;
  tree: CatalogTree | null;
  points: Map<string, CatalogPoint>;
  values: Map<string, DspValue>;
  budget: WatchBudget | null;
  drift: DriftReport | null;
  driftError: string;
  sweeps: Map<number, string>;
  expanded: Set<number>;
  treeError: string;
  loadSeq: number;
}

const state: PageState = {
  deps: null,
  open: false,
  rights: NO_RIGHTS,
  query: "",
  tree: null,
  points: new Map(),
  values: new Map(),
  budget: null,
  drift: null,
  driftError: "",
  sweeps: new Map(),
  expanded: new Set(),
  treeError: "",
  loadSeq: 0
};

let root: HTMLElement | null = null;
let boundRoot: HTMLElement | null = null;
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let lease: MeterLeaseController | null = null;

export function configureDspPage(deps: DspPageDeps): void {
  state.deps = deps;
  if (lease) return;
  lease = createMeterLeaseController({
    request: (method, path, body) => deps.request(method, path, body),
    keepalive: deps.keepalive,
    isVisible: () => document.visibilityState === "visible",
    setTimer: leaseSetTimer,
    clearTimer: leaseClearTimer
  });
  document.addEventListener("visibilitychange", () => lease?.visibilityChanged());
  // pagehide covers unload and bfcache; beforeunload is the fallback for browsers that skip it
  window.addEventListener("pagehide", () => lease?.pageHide());
  window.addEventListener("beforeunload", () => lease?.pageHide());
}

export function setDspRights(rights: DspRights): void {
  state.rights = rights;
  if (root) mountDspPage(root);
}

/**
 * Opening the page reads the tree, values, watch budget and drift once, and takes a meter lease (the lease is
 * only held while the document is visible too). Closing it stops sweep polling, releases the lease and makes
 * handleDspValue ignore the stream (so meters are not painted while the page is closed).
 */
export function setDspPageOpen(open: boolean): void {
  const wasOpen = state.open;
  state.open = open;
  lease?.setPageOpen(open);
  if (open && !wasOpen) void reloadAll();
}

/** Live value from the SSE stream (event dsp_value, shape DspValue). */
export function handleDspValue(message: unknown): void {
  if (!state.open) return;
  if (!applyLiveValue(state.values, message)) return;
  paintPoint((message as DspValue).key);
}

/** Builds the page into the given element. Called again by the audio tab after each re-render. */
export function mountDspPage(el: HTMLElement): void {
  root = el;
  el.innerHTML = `
    <div class="space-y-2.5">
      <div class="flex flex-wrap items-center gap-2">
        <input type="search" data-action="search" value="${escapeHtml(state.query)}" placeholder="Hae nimellä, slugilla tai aliaksella"
          class="flex-1 min-w-[12rem] rounded-lg bg-surface-container-high border border-outline-variant/40 px-3 py-1.5 text-[12px] text-on-surface">
        <span id="dsp-budget" class="font-mono text-[10px] text-on-surface-variant"></span>
        <button type="button" data-action="reload" class="px-2.5 py-1.5 rounded-lg bg-surface-container-high hover:bg-surface-container-highest text-on-surface text-[11px] font-bold uppercase">Päivitä</button>
      </div>
      <details open class="p-3 rounded-xl bg-surface-container-low border border-outline-variant/40">
        <summary class="cursor-pointer text-[12px] font-bold text-on-surface">Ajuri (drift)</summary>
        <div id="dsp-drift" class="mt-2"></div>
      </details>
      <p id="dsp-status" class="text-[11px] text-on-surface-variant"></p>
      <div id="dsp-tree" class="space-y-1.5"></div>
    </div>
  `;

  if (el !== boundRoot) {
    boundRoot = el;
    el.addEventListener("click", onClick);
    el.addEventListener("change", onChange);
    el.addEventListener("input", onInput);
    // toggle does not bubble, so the listener is on the capture phase
    el.addEventListener("toggle", onObjectToggle, true);
  }

  renderTree();
  renderStatus();
  renderBudget();
  renderDrift();
  paintAll();
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function reloadAll(): Promise<void> {
  await loadTree();
  await Promise.all([loadValues(), loadWatch(), loadDrift()]);
}

async function loadTree(): Promise<void> {
  if (!state.deps) return;
  const seq = ++state.loadSeq;
  const res = await state.deps.request<CatalogTree>("GET", catalogPath(state.query));
  if (seq !== state.loadSeq) return;
  if (!res.ok || !res.body) {
    state.treeError = errorMessage(res.status, res.body, res.text);
    renderTree();
    renderStatus();
    return;
  }
  state.treeError = "";
  state.tree = res.body;
  state.points = indexPoints(res.body.objects);
  renderTree();
  renderStatus();
  paintAll();
}

async function loadValues(): Promise<void> {
  if (!state.deps) return;
  const res = await state.deps.request<{ values?: DspValue[] }>("GET", "/api/v1/dsp/values");
  if (!res.ok || !res.body || !Array.isArray(res.body.values)) return;
  for (const v of res.body.values) applyLiveValue(state.values, v);
  paintAll();
}

async function loadWatch(): Promise<void> {
  if (!state.deps) return;
  const res = await state.deps.request<{ budget?: WatchBudget }>("GET", "/api/v1/dsp/watch");
  if (res.ok && res.body?.budget) {
    state.budget = res.body.budget;
    renderBudget();
  }
}

async function loadDrift(): Promise<void> {
  if (!state.deps) return;
  const res = await state.deps.request<DriftReport>("GET", "/api/v1/dsp/drift");
  if (res.ok && res.body) {
    state.drift = res.body;
    state.driftError = "";
  } else {
    state.driftError = errorMessage(res.status, res.body, res.text);
  }
  renderDrift();
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function readObject(address: number): Promise<void> {
  if (!state.deps || !state.rights.operate) return;
  const res = await state.deps.request<{ id?: string }>("POST", sweepPath(), { object: address });
  const running = runningSweepId(res.status, res.body);
  const id = res.ok && res.body?.id ? res.body.id : running;
  if (!id) {
    setSweepText(address, errorMessage(res.status, res.body, res.text));
    return;
  }
  setSweepText(address, "Luetaan…");
  await followSweep(id, address);
}

async function followSweep(id: string, address: number): Promise<void> {
  if (!state.deps) return;
  for (let i = 0; i < SWEEP_MAX_POLLS && state.open; i++) {
    await sleep(SWEEP_POLL_MS);
    const res = await state.deps.request<SweepJob>("GET", sweepPath(id));
    if (!res.ok || !res.body) {
      setSweepText(address, errorMessage(res.status, res.body, res.text));
      return;
    }
    setSweepText(address, sweepText(res.body));
    if (!sweepRunning(res.body)) {
      state.deps.toast(sweepText(res.body));
      await Promise.all([loadValues(), loadDrift()]);
      return;
    }
  }
}

async function proposeValue(key: string, value: number | boolean): Promise<void> {
  const point = state.points.get(key);
  if (!state.deps || !point || !state.rights.operate || !point.editable) return;
  await state.deps.propose(
    "POST",
    pointValuePath(key),
    { value },
    `${point.label}: ${formatDspValue(value, point.unit, point.kind)}`
  );
}

async function patchToggle(key: string, field: WatchField, value: boolean, input: HTMLInputElement): Promise<void> {
  if (!state.deps) return;
  const body = watchPatchBody(field, value, state.rights);
  if (!body) {
    input.checked = !value;
    return;
  }
  const res = await state.deps.request<WatchPointResult>("PATCH", watchTargetPath(key), body);
  if (!res.ok || !res.body) {
    input.checked = !value;
    state.deps.toast(`Asetus ei muuttunut: ${errorMessage(res.status, res.body, res.text)}`);
    return;
  }
  const point = state.points.get(key);
  if (point) {
    point.visible = res.body.effective.visible;
    point.subscribe = res.body.effective.subscribe;
    point.editable = res.body.effective.editable;
  }
  if (res.body.budget) {
    state.budget = res.body.budget;
    renderBudget();
  }
  replaceRow(key);
}

// ---------------------------------------------------------------------------
// Events (delegated on the page root)
// ---------------------------------------------------------------------------

function onClick(e: Event): void {
  const target = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-action]");
  if (!target) return;
  switch (target.dataset.action) {
    case "read":
      e.preventDefault();
      void readObject(Number(target.dataset.object));
      break;
    case "edit-bool": {
      const key = target.dataset.key ?? "";
      const current = state.values.get(key)?.value === true;
      void proposeValue(key, !current);
      break;
    }
    case "reload":
      void reloadAll();
      break;
    default:
      break;
  }
}

function onChange(e: Event): void {
  const target = e.target as HTMLInputElement | null;
  if (!target?.dataset.action) return;
  if (target.dataset.action === "toggle") {
    void patchToggle(target.dataset.key ?? "", target.dataset.field as WatchField, target.checked, target);
  } else if (target.dataset.action === "edit") {
    const value = Number(target.value);
    if (target.value === "" || !Number.isFinite(value)) {
      state.deps?.toast("Anna luku");
      return;
    }
    void proposeValue(target.dataset.key ?? "", value);
  }
}

function onInput(e: Event): void {
  const target = e.target as HTMLInputElement | null;
  if (target?.dataset.action !== "search") return;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = null;
    state.query = target.value;
    void loadTree();
  }, SEARCH_DEBOUNCE_MS);
}

function onObjectToggle(e: Event): void {
  const details = e.target as HTMLDetailsElement | null;
  if (!details || details.tagName !== "DETAILS" || !details.dataset.object) return;
  const address = Number(details.dataset.object);
  if (details.open) {
    state.expanded.add(address);
    const body = details.querySelector<HTMLElement>(`[data-object-body="${address}"]`);
    const obj = state.tree?.objects.find((o) => o.address === address);
    if (body && obj && body.innerHTML === "") body.innerHTML = objectBodyHtml(obj);
  } else {
    state.expanded.delete(address);
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function renderTree(): void {
  const el = root?.querySelector<HTMLElement>("#dsp-tree");
  if (!el) return;
  if (state.treeError) {
    el.innerHTML = `<p class="text-[12px] text-on-surface-variant">Luettelo ei ole saatavilla: ${escapeHtml(state.treeError)}</p>`;
    return;
  }
  if (!state.tree) {
    el.innerHTML = `<p class="text-[12px] text-on-surface-variant">Ladataan DSP-luetteloa…</p>`;
    return;
  }
  if (state.tree.objects.length === 0) {
    el.innerHTML = `<p class="text-[12px] text-on-surface-variant">Ei pisteitä${state.query ? " hakuehdolla" : ""}.</p>`;
    return;
  }
  el.innerHTML = state.tree.objects.map(objectHtml).join("");
}

function objectHtml(obj: CatalogObject): string {
  const open = Boolean(state.query.trim()) || state.expanded.has(obj.address);
  const count = countPoints([obj]);
  const sweep = state.sweeps.get(obj.address) ?? "";
  return `<details data-object="${obj.address}" ${open ? "open" : ""} class="rounded-xl bg-surface-container-low border border-outline-variant/30">` +
    `<summary class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 cursor-pointer">` +
      `<span class="min-w-0"><span class="text-[13px] font-bold text-on-surface">${escapeHtml(obj.label)}</span> ` +
      `<span class="font-mono text-[10px] text-on-surface-variant">${escapeHtml(obj.name)} · ${obj.address} · ${count} pistettä</span></span>` +
      `<span class="flex items-center gap-2">` +
        `<span data-sweep-for="${obj.address}" class="text-[10px] text-on-surface-variant">${escapeHtml(sweep)}</span>` +
        (state.rights.operate
          ? `<button type="button" data-action="read" data-object="${obj.address}" class="px-2.5 py-1 rounded-lg bg-surface-container-high hover:bg-surface-container-highest text-on-surface text-[11px] font-bold uppercase">Lue nyt</button>`
          : "") +
      `</span>` +
    `</summary>` +
    `<div data-object-body="${obj.address}" class="px-3 pb-3 space-y-2">${open ? objectBodyHtml(obj) : ""}</div>` +
  `</details>`;
}

function objectBodyHtml(obj: CatalogObject): string {
  return obj.groups.map((g) => {
    const name = g.name || "Ilman ryhmää";
    const channel = g.channelName ? ` · ${escapeHtml(g.channelName)}` : "";
    return `<div class="space-y-1">` +
      `<div class="px-1 text-[11px] font-bold uppercase tracking-wide text-on-surface-variant">${escapeHtml(name)}${channel} <span class="font-mono font-normal">(${g.points.length})</span></div>` +
      g.points.map((p) => renderPointRowHtml(p, state.values.get(p.key), state.rights)).join("") +
    `</div>`;
  }).join("");
}

function renderStatus(): void {
  const el = root?.querySelector<HTMLElement>("#dsp-status");
  if (!el || !state.tree) return;
  const source = state.tree.source === "generated" ? "generoitu luettelo" : "sisäänrakennettu luettelo";
  const warnings = state.tree.warnings.length ? ` · ${state.tree.warnings.map(escapeHtml).join("; ")}` : "";
  el.innerHTML = `${state.tree.count} pistettä · ${escapeHtml(source)}${warnings}`;
}

function renderBudget(): void {
  const el = root?.querySelector<HTMLElement>("#dsp-budget");
  if (!el) return;
  el.textContent = state.budget ? `Tilauksia ${state.budget.used}/${state.budget.max}` : "";
}

function renderDrift(): void {
  const el = root?.querySelector<HTMLElement>("#dsp-drift");
  if (!el) return;
  el.innerHTML = state.driftError
    ? `<p class="text-[11px] text-on-surface-variant">Ajuria ei saatu: ${escapeHtml(state.driftError)}</p>`
    : renderDriftHtml(state.drift);
}

function setSweepText(address: number, text: string): void {
  state.sweeps.set(address, text);
  root?.querySelectorAll<HTMLElement>(`[data-sweep-for="${address}"]`).forEach((el) => {
    el.textContent = text;
  });
}

/** Replaces one row (after a toggle changed what the row shows). */
function replaceRow(key: string): void {
  const point = state.points.get(key);
  const row = root?.querySelector<HTMLElement>(`[data-point-row="${key}"]`);
  if (!point || !row) return;
  row.outerHTML = renderPointRowHtml(point, state.values.get(key), state.rights);
}

/** Updates the value text, stale badge and meter bar of one point in place (no re-render, so inputs keep focus). */
function paintPoint(key: string): void {
  if (!root) return;
  const point = state.points.get(key);
  const value = state.values.get(key);
  if (point?.kind === "mute") {
    replaceRow(key);
    return;
  }
  root.querySelectorAll<HTMLElement>(`[data-value-for="${key}"]`).forEach((el) => {
    el.textContent = formatDspValue(value?.value ?? null, point?.unit, point?.kind ?? "");
  });
  root.querySelectorAll<HTMLElement>(`[data-stale-for="${key}"]`).forEach((el) => {
    el.classList.toggle("hidden", value?.stale !== true);
  });
  root.querySelectorAll<HTMLElement>(`[data-meter-for="${key}"]`).forEach((el) => {
    el.style.width = `${meterPercent(typeof value?.value === "number" ? value.value : null)}%`;
  });
}

function paintAll(): void {
  if (!root) return;
  const keys = new Set<string>();
  root.querySelectorAll<HTMLElement>("[data-value-for]").forEach((el) => {
    if (el.dataset.valueFor) keys.add(el.dataset.valueFor);
  });
  keys.forEach((key) => paintPoint(key));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
