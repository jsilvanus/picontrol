// Graphics on the Video page: pick PiGraphics templates as buttons, show them on air
// either instantly or with the next cut. Talks to pigateway's /api/v1/graphics/* proxy
// (pigateway forwards to pigraphics). Which templates are buttons is kept in this browser.
import { resolveApiUrl } from "./config";
import { cutHappened, matchesLibraryDate, type LibraryRange, type MixerSnapshot } from "./graphics-logic";

export interface GraphicTemplate {
  id: string;
  name?: string;
  tags?: string[];
  createdAt?: string;
  updatedAt?: string;
  fields?: TemplateField[];
  width?: number;
  height?: number;
  background?: string;
  layers?: TemplateLayer[];
}

/** The parts of a PiGraphics layer the layout editor changes. Other fields are kept as they are. */
export interface TemplateLayer {
  id: string;
  type: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  binding?: string;
  src?: string;
  style?: Record<string, string | number>;
  [extra: string]: unknown;
}

/** One value a template takes at show time. `key` matches a layer binding in PiGraphics. */
export interface TemplateField {
  key: string;
  label?: string;
  kind?: string;
  placeholder?: string;
  required?: boolean;
}

interface LibraryEntry {
  id: string;
  label?: string;
  values: Record<string, string>;
  savedAt?: string;
}

/** An API error that keeps PiGraphics' body, so a full library can show its entries. */
class ApiError extends Error {
  data: unknown;
  status: number;
  constructor(message: string, status: number, data: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** Fill-in values queued for the next cut, per template. */
let pendingBindings: Record<string, Record<string, string>> = {};

export type GraphicsMode = "cut" | "instant";

const BUTTONS_KEY = "picontrol.graphics.buttons";
const MODE_KEY = "picontrol.graphics.mode";
const MIXER_POLL_MS = 500;

let mode: GraphicsMode = readMode();
let buttonIds: string[] = readButtons();
let templates: GraphicTemplate[] = [];
let pending: string[] = [];
/** Template ids currently on air in the overlay (the ones going into the ATEM). */
let liveIds: string[] = [];
const LIVE_POLL_MS = 2000;
let pendingBaseline: { program: number | null; transitionDone: boolean } | null = null;
let lastMixer: MixerSnapshot | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let toast: (message: string) => void = () => undefined;
let libraryDay = "";
let librarySearch = "";
let libraryRange: LibraryRange = "all";

function byId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function readMode(): GraphicsMode {
  try {
    return localStorage.getItem(MODE_KEY) === "instant" ? "instant" : "cut";
  } catch {
    return "cut";
  }
}

function readButtons(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(BUTTONS_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveButtons(): void {
  try {
    localStorage.setItem(BUTTONS_KEY, JSON.stringify(buttonIds));
  } catch {
    /* storage unavailable: selection lasts for this page view only */
  }
}

function templateName(t: GraphicTemplate | undefined, id: string): string {
  return t?.name?.trim() || id;
}

async function api<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "include" };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(resolveApiUrl(path), init);
  if (!res.ok) {
    let message = `PiGraphics answered ${res.status}`;
    let data: unknown;
    try {
      data = await res.json();
      const err = (data as { error?: { message?: string } | string }).error;
      if (typeof err === "string") message = err;
      else if (err?.message) message = err.message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(message, res.status, data);
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Reads which templates are on air, so the buttons can show red for live. Quiet on failure. */
async function refreshLive(): Promise<void> {
  try {
    const data = await api<ActiveGraphicLike[] | { items?: ActiveGraphicLike[] }>("GET", "/api/v1/graphics/active");
    const items = Array.isArray(data) ? data : (data?.items ?? []);
    const ids = items.map((g) => g.templateId ?? g.id).filter((x): x is string => typeof x === "string" && x.length > 0);
    const instances = items.map((g) => ({ instanceId: g.instanceId, templateId: g.templateId ?? g.id, bindings: g.bindings }));
    const changed = JSON.stringify(instances) !== JSON.stringify(liveInstances);
    liveInstances = instances;
    if (changed || ids.join("|") !== liveIds.join("|")) {
      liveIds = ids;
      renderGraphicsTab();
    }
  } catch {
    /* PiGraphics unreachable: keep the last known state */
  }
}

interface ActiveGraphicLike {
  templateId?: string;
  id?: string;
  instanceId?: string;
  bindings?: Record<string, string>;
}

async function loadTemplates(): Promise<void> {
  try {
    const data = await api<GraphicTemplate[] | { items?: GraphicTemplate[] }>("GET", "/api/v1/graphics/templates");
    templates = Array.isArray(data) ? data : (data?.items ?? []);
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not load graphics");
  }
  for (const id of buttonIds) {
    if (fieldsOf(templates.find((t) => t.id === id)).length) void refreshLibrary(id);
  }
  renderGraphicsTab();
  renderLibrary();
}

function showNow(templateId: string, bindings?: Record<string, string>): void {
  const body: { templateId: string; bindings?: Record<string, string> } = { templateId };
  if (bindings && Object.keys(bindings).length) body.bindings = bindings;
  api("POST", "/api/v1/graphics/active/show", body)
    .then(() => void refreshLive())
    .catch((error: unknown) => toast(error instanceof Error ? error.message : "Graphic failed"));
}

function fireGraphic(templateId: string, bindings?: Record<string, string>): void {
  const template = templates.find((t) => t.id === templateId);
  // A template with fields opens its form first, so the operator fills it in.
  if (!bindings && fieldsOf(template).length) {
    openFillIn(templateId);
    return;
  }
  if (mode === "instant") {
    showNow(templateId, bindings);
    toast(`On air: ${templateName(template, templateId)}`);
    return;
  }
  if (bindings) pendingBindings = { ...pendingBindings, [templateId]: bindings };
  if (!pending.includes(templateId)) pending = [...pending, templateId];
  if (!pendingBaseline) pendingBaseline = { program: lastMixer?.programInput ?? null, transitionDone: true };
  startMixerWatch();
  renderGraphicsTab();
  toast("Queued for the next cut");
}

function flushPending(): void {
  const ids = pending;
  pending = [];
  pendingBaseline = null;
  stopMixerWatch();
  for (const id of ids) {
    showNow(id, pendingBindings[id]);
  }
  pendingBindings = {};
  renderGraphicsTab();
  void refreshLive();
  if (ids.length) toast(`On air at cut: ${ids.length} graphic${ids.length > 1 ? "s" : ""}`);
}

function startMixerWatch(): void {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    if (document.hidden) return;
    try {
      const res = await fetch(resolveApiUrl("/api/v1/video-mixer"), { credentials: "include" });
      if (!res.ok) return;
      const state = (await res.json()) as MixerSnapshot;
      const previous = lastMixer;
      lastMixer = state;
      if (pendingBaseline && cutHappened(previous, state)) flushPending();
    } catch {
      /* ATEM poll failed: keep the queue and try again */
    }
  }, MIXER_POLL_MS);
}

function stopMixerWatch(): void {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

export function renderGraphicsTab(): void {
  const modeCut = byId("gfx-mode-cut");
  const modeInstant = byId("gfx-mode-instant");
  modeCut?.classList.toggle("gfx-mode-on", mode === "cut");
  modeInstant?.classList.toggle("gfx-mode-on", mode === "instant");
  modeCut?.setAttribute("aria-pressed", String(mode === "cut"));
  modeInstant?.setAttribute("aria-pressed", String(mode === "instant"));

  const grid = byId("gfx-buttons");
  if (grid) {
    grid.replaceChildren();
    for (const id of buttonIds) {
      const t = templates.find((x) => x.id === id);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "atem-btn atem-btn-text gfx-btn";
      // Red: live on air. Green: queued for the next cut.
      const isLive = liveIds.includes(id);
      const isQueued = !isLive && pending.includes(id);
      if (isLive) btn.classList.add("gfx-live");
      else if (isQueued) btn.classList.add("gfx-queued");
      btn.textContent = templateName(t, id);
      btn.title = `${id}${isLive ? " (live)" : isQueued ? " (waiting for cut)" : ""}`;
      btn.addEventListener("click", () => fireGraphic(id));
      if (t && fieldsOf(t).length) {
        // Small list button: opens the form with this template's saved fill-in sets.
        const wrap = document.createElement("span");
        wrap.className = "gfx-btn-wrap";
        const list = document.createElement("button");
        list.type = "button";
        list.className = "gfx-list-btn";
        list.textContent = "≡";
        list.title = "Saved fill-ins";
        list.setAttribute("aria-label", `Saved fill-ins for ${templateName(t, id)}`);
        list.addEventListener("click", (event) => {
          event.stopPropagation();
          openFillIn(id, { showLibrary: true });
        });
        wrap.append(btn, list);
        const group = document.createElement("div");
        group.className = "flex flex-col gap-1";
        group.style.gridColumn = "1 / -1";
        group.append(wrap, subItemRows(t));
        grid.append(group);
        continue;
      }
      grid.append(btn);
    }
  }

  const status = byId("gfx-status");
  if (status) {
    status.textContent = pending.length
      ? `Waiting for next cut: ${pending.map((id) => templateName(templates.find((t) => t.id === id), id)).join(", ")}`
      : mode === "cut"
        ? "Graphics go on air with the next cut"
        : "";
  }
  const clear = byId<HTMLButtonElement>("gfx-clear");
  if (clear) clear.disabled = false;
}

export function renderLibrary(): void {
  const list = byId("gfx-library-list");
  if (!list) return;
  const q = librarySearch.trim().toLowerCase();
  const rows = templates
    .filter((t) => matchesLibraryDate(t.updatedAt ?? t.createdAt, { day: libraryDay, range: libraryRange }))
    .filter((t) => !q || `${t.name ?? ""} ${t.id} ${(t.tags ?? []).join(" ")}`.toLowerCase().includes(q))
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));

  list.replaceChildren();
  if (rows.length === 0) {
    const empty = document.createElement("p");
    empty.className = "gfx-hint";
    empty.textContent = "No graphics match this filter.";
    list.append(empty);
  }
  for (const t of rows) {
    const label = document.createElement("label");
    label.className = "gfx-row";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = buttonIds.includes(t.id);
    box.addEventListener("change", () => {
      buttonIds = box.checked ? [...buttonIds, t.id] : buttonIds.filter((x) => x !== t.id);
      saveButtons();
      renderGraphicsTab();
    });
    const text = document.createElement("span");
    text.className = "gfx-row-text";
    const name = document.createElement("span");
    name.className = "gfx-row-name";
    name.textContent = templateName(t, t.id);
    const meta = document.createElement("span");
    meta.className = "gfx-row-meta";
    const when = t.updatedAt ? new Date(t.updatedAt).toLocaleString("fi-FI") : "";
    meta.textContent = [t.id, when].filter(Boolean).join(" · ");
    text.append(name, meta);
    label.append(box, text);
    const actions = document.createElement("span");
    actions.className = "gfx-row-actions";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "atem-btn atem-btn-text gfx-row-action";
    copy.textContent = "Duplicate";
    copy.addEventListener("click", (event) => {
      event.preventDefault();
      void duplicateTemplate(t.id);
    });
    const layout = document.createElement("button");
    layout.type = "button";
    layout.className = "atem-btn atem-btn-text gfx-row-action";
    layout.textContent = "Layout";
    layout.addEventListener("click", (event) => {
      event.preventDefault();
      void openLayoutEditor(t.id);
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "atem-btn atem-btn-text gfx-row-action";
    remove.textContent = "Remove";
    remove.addEventListener("click", (event) => {
      event.preventDefault();
      void removeTemplate(t.id);
    });
    actions.append(copy, layout, remove);
    label.append(actions);
    list.append(label);
  }

  for (const r of ["all", "today", "week", "month"] as const) {
    byId(`gfx-range-${r}`)?.classList.toggle("gfx-chip-on", libraryRange === r && !libraryDay);
  }
}

interface ActiveGraphic {
  instanceId?: string;
  templateId?: string;
  id?: string;
  name?: string;
}

/** Lists the graphics that are on air in the overlay (the ones going into the ATEM), and the queue waiting for a cut. */
async function loadActiveGraphics(): Promise<void> {
  const list = byId("gfx-atem-list");
  const queue = byId("gfx-atem-queue");
  if (!list) return;
  if (queue) {
    queue.textContent = pending.length
      ? `Waiting for next cut: ${pending.map((id) => templateName(templates.find((t) => t.id === id), id)).join(", ")}`
      : "Nothing is waiting for a cut.";
  }
  const hint = (text: string) => {
    const p = document.createElement("p");
    p.className = "gfx-hint";
    p.textContent = text;
    return p;
  };
  list.replaceChildren(hint("Loading…"));
  try {
    const data = await api<ActiveGraphic[] | { items?: ActiveGraphic[] }>("GET", "/api/v1/graphics/active");
    const items = Array.isArray(data) ? data : (data?.items ?? []);
    list.replaceChildren();
    if (items.length === 0) {
      list.append(hint("No graphics are on air."));
      return;
    }
    for (const g of items) {
      const templateId = g.templateId ?? g.id ?? "";
      const row = document.createElement("div");
      row.className = "gfx-row";
      const text = document.createElement("span");
      text.className = "gfx-row-text";
      const name = document.createElement("span");
      name.className = "gfx-row-name";
      name.textContent = g.name?.trim() || templateName(templates.find((t) => t.id === templateId), templateId || "Graphic");
      const meta = document.createElement("span");
      meta.className = "gfx-row-meta";
      meta.textContent = [templateId, g.instanceId].filter(Boolean).join(" · ");
      text.append(name, meta);
      row.append(text);
      list.append(row);
    }
  } catch (error) {
    list.replaceChildren(hint(error instanceof Error ? error.message : "Could not load graphics"));
  }
}

async function duplicateTemplate(id: string): Promise<void> {
  try {
    const copy = await api<GraphicTemplate>("POST", `/api/v1/graphics/templates/${encodeURIComponent(id)}/duplicate`);
    toast(`Copied: ${copy.name ?? copy.id}`);
    await loadTemplates();
  } catch (error) {
    toast(error instanceof Error ? error.message : "Copy failed");
  }
}

async function removeTemplate(id: string): Promise<void> {
  const name = templateName(templates.find((t) => t.id === id), id);
  if (!window.confirm(`Remove "${name}"? Its saved fill-ins go with it.`)) return;
  try {
    await api("DELETE", `/api/v1/graphics/templates/${encodeURIComponent(id)}`);
    buttonIds = buttonIds.filter((x) => x !== id);
    saveButtons();
    toast(`Removed: ${name}`);
    await loadTemplates();
  } catch (error) {
    toast(error instanceof Error ? error.message : "Remove failed");
  }
}

// ---- Fill-in form: one input per template field, saved sets (up to 10) and a replace picker when full ----

let fillOverlay: HTMLElement | null = null;
let fillTemplateId = "";

function fieldLabel(f: TemplateField): string {
  return f.label?.trim() || f.key;
}

function summarise(values: Record<string, string>): string {
  return Object.values(values).filter(Boolean).join(" · ") || "(empty)";
}

function buildFillOverlay(): HTMLElement {
  const overlay = document.createElement("div");
  overlay.className = "hidden fixed inset-0 z-50 items-center justify-center bg-black/40 p-4";
  overlay.id = "gfx-fill-overlay";
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) closeFillIn();
  });
  const card = document.createElement("div");
  card.className = "bg-surface rounded-xl shadow-xl border border-outline-variant/30 w-full max-w-lg max-h-[85vh] flex flex-col gap-space-xs p-space-sm overflow-auto";
  card.id = "gfx-fill-card";
  overlay.append(card);
  document.body.append(overlay);
  return overlay;
}

function closeFillIn(): void {
  if (!fillOverlay) return;
  fillOverlay.classList.add("hidden");
  fillOverlay.classList.remove("flex");
}

function readFillValues(template: GraphicTemplate): Record<string, string> {
  const values: Record<string, string> = {};
  for (const f of fieldsOf(template)) {
    const input = document.getElementById(`gfx-field-${f.key}`) as HTMLInputElement | HTMLTextAreaElement | null;
    values[f.key] = input?.value ?? "";
  }
  return values;
}

function setFillValues(values: Record<string, string>): void {
  for (const [key, value] of Object.entries(values)) {
    const input = document.getElementById(`gfx-field-${key}`) as HTMLInputElement | HTMLTextAreaElement | null;
    if (input) input.value = value;
  }
}

function openFillIn(templateId: string, options: { showLibrary?: boolean } = {}): void {
  const template = templates.find((t) => t.id === templateId);
  if (!template) {
    toast("Graphic not loaded yet");
    return;
  }
  fillTemplateId = templateId;
  if (!fillOverlay) fillOverlay = buildFillOverlay();
  const card = document.getElementById("gfx-fill-card") as HTMLElement;
  card.replaceChildren();

  const title = document.createElement("span");
  title.className = "font-label-md text-label-md text-on-surface font-bold";
  title.textContent = templateName(template, templateId);
  card.append(title);

  const form = document.createElement("form");
  form.className = "flex flex-col gap-space-xs";
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submitFillIn(template);
  });
  for (const f of fieldsOf(template)) {
    const row = document.createElement("label");
    row.className = "flex flex-col gap-1 text-sm";
    row.textContent = fieldLabel(f);
    const input = document.createElement(f.kind === "multiline" ? "textarea" : "input");
    input.id = `gfx-field-${f.key}`;
    input.className = "rounded-lg border border-outline-variant/40 px-2 h-9 text-sm bg-surface text-on-surface";
    if (input instanceof HTMLInputElement) input.type = "text";
    if (f.placeholder) input.placeholder = f.placeholder;
    if (f.required) input.required = true;
    row.append(input);
    form.append(row);
  }
  const labelRow = document.createElement("label");
  labelRow.className = "flex flex-col gap-1 text-sm";
  labelRow.textContent = "Name for this set (optional)";
  const labelInput = document.createElement("input");
  labelInput.id = "gfx-fill-label";
  labelInput.type = "text";
  labelInput.maxLength = 60;
  labelInput.className = "rounded-lg border border-outline-variant/40 px-2 h-9 text-sm bg-surface text-on-surface";
  labelRow.append(labelInput);
  form.append(labelRow);

  const actions = document.createElement("div");
  actions.className = "flex gap-2 justify-end";
  const save = document.createElement("button");
  save.type = "button";
  save.className = "atem-btn atem-btn-text px-3";
  save.textContent = "Save as sub-item (off)";
  save.title = "Creates the sub-item under the template, switched off. Show now puts it on screen.";
  save.addEventListener("click", () => void saveToLibrary(template));
  const show = document.createElement("button");
  show.type = "submit";
  show.className = "atem-btn atem-btn-text px-3";
  show.textContent = mode === "cut" ? "Queue for cut" : "Show now";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "atem-btn atem-btn-text px-3";
  close.textContent = "Close";
  close.addEventListener("click", closeFillIn);
  actions.append(save, show, close);
  form.append(actions);
  card.append(form);

  const libraryBox = document.createElement("div");
  libraryBox.id = "gfx-fill-library";
  libraryBox.className = "flex flex-col gap-1";
  card.append(libraryBox);

  fillOverlay.classList.remove("hidden");
  fillOverlay.classList.add("flex");
  void loadLibrary(template, libraryBox, options.showLibrary === true);
}

function submitFillIn(template: GraphicTemplate): void {
  const values = readFillValues(template);
  closeFillIn();
  void saveSubItem(template.id, values);
  fireGraphic(template.id, values);
}

async function loadLibrary(template: GraphicTemplate, box: HTMLElement, expand: boolean): Promise<void> {
  try {
    const data = await api<{ max?: number; entries?: LibraryEntry[] }>("GET", `/api/v1/graphics/templates/${encodeURIComponent(template.id)}/library`);
    renderLibraryEntries(template, box, data.entries ?? [], data.max ?? 10, expand, null);
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not load saved fill-ins");
  }
}

function renderLibraryEntries(
  template: GraphicTemplate,
  box: HTMLElement,
  entries: LibraryEntry[],
  max: number,
  expand: boolean,
  replacing: boolean | null
): void {
  box.replaceChildren();
  const heading = document.createElement("span");
  heading.className = "gfx-hint";
  heading.textContent = replacing
    ? `The library is full (${max}). Pick one to replace.`
    : `Saved fill-ins (${entries.length} of ${max})`;
  box.append(heading);
  if (!expand && !replacing && entries.length === 0) return;
  for (const entry of entries) {
    const row = document.createElement("div");
    row.className = "flex items-center gap-2";
    const text = document.createElement("span");
    text.className = "gfx-row-text flex-1 text-sm";
    text.textContent = `${entry.label?.trim() || "Saved set"}: ${summarise(entry.values)}`;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "atem-btn atem-btn-text px-2";
    if (replacing) {
      button.textContent = "Replace";
      button.addEventListener("click", () => void saveToLibrary(template, entry.id));
    } else {
      button.textContent = "Use";
      button.addEventListener("click", () => {
        setFillValues(entry.values);
        toast(`Filled from ${entry.label?.trim() || "saved set"}`);
      });
    }
    row.append(text, button);
    box.append(row);
  }
  if (replacing) {
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "atem-btn atem-btn-text px-2 self-start";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => void loadLibrary(template, box, true));
    box.append(cancel);
  }
}

async function saveToLibrary(template: GraphicTemplate, replaceId?: string): Promise<void> {
  const values = readFillValues(template);
  const labelInput = document.getElementById("gfx-fill-label") as HTMLInputElement | null;
  const label = labelInput?.value.trim() || undefined;
  const box = document.getElementById("gfx-fill-library") as HTMLElement | null;
  try {
    await api("POST", `/api/v1/graphics/templates/${encodeURIComponent(template.id)}/library`, { label, values, replaceId });
    toast("Saved as sub-item (off)");
    // Make the new sub-item appear under the template at once, switched off until it is turned on.
    await refreshLibrary(template.id);
    if (box) void loadLibrary(template, box, true);
  } catch (error) {
    const data = error instanceof ApiError ? (error.data as { error?: { code?: string }; entries?: LibraryEntry[] }) : undefined;
    if (data?.error?.code === "LIBRARY_FULL" && box) {
      renderLibraryEntries(template, box, data.entries ?? [], 10, true, true);
      return;
    }
    toast(error instanceof Error ? error.message : "Save failed");
  }
}

// ---- Fields and saved sub-items: a fill-in shown from a template becomes a sub-item under it (template unchanged) ----

/** The template's fill-in fields; a template saved before fields existed gets them from its layer bindings. */
export function fieldsOf(t: GraphicTemplate | undefined): TemplateField[] {
  if (!t) return [];
  if (t.fields?.length) return t.fields;
  const seen = new Set<string>();
  const out: TemplateField[] = [];
  for (const layer of t.layers ?? []) {
    if (layer.binding && !seen.has(layer.binding)) {
      seen.add(layer.binding);
      out.push({ key: layer.binding, label: layer.binding });
    }
  }
  return out;
}

/** Saved fill-ins per template, shown as sub-items. */
const libraryCache = new Map<string, LibraryEntry[]>();
/** Graphics on air with their bindings, so a sub-item can show whether it is in the active list. */
let liveInstances: { instanceId?: string; templateId?: string; bindings?: Record<string, string> }[] = [];

function sameValues(a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean {
  const ka = Object.keys(a ?? {}).sort();
  const kb = Object.keys(b ?? {}).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && (a?.[k] ?? "") === (b?.[k] ?? ""));
}

function liveInstanceOf(templateId: string, values: Record<string, string>) {
  return liveInstances.find((i) => i.templateId === templateId && sameValues(i.bindings, values));
}

async function refreshLibrary(templateId: string): Promise<void> {
  try {
    const data = await api<{ entries?: LibraryEntry[] }>("GET", `/api/v1/graphics/templates/${encodeURIComponent(templateId)}/library`);
    libraryCache.set(templateId, data.entries ?? []);
  } catch {
    /* keep what we had */
  }
  renderGraphicsTab();
}

/** Makes a sub-item from the values just shown, unless the same values are already saved. */
async function saveSubItem(templateId: string, values: Record<string, string>): Promise<void> {
  const entries = libraryCache.get(templateId) ?? [];
  if (entries.some((e) => sameValues(e.values, values))) return;
  if (entries.length >= 10) {
    toast("Saved fill-ins are full (10). Replace one in the library to keep this set.");
    return;
  }
  try {
    await api("POST", `/api/v1/graphics/templates/${encodeURIComponent(templateId)}/library`, { values });
    await refreshLibrary(templateId);
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not keep this fill-in");
  }
}

/** Switches a sub-item on (shows its values, or queues them for the next cut) or off (hides its graphic). */
function toggleSubItem(templateId: string, entry: LibraryEntry): void {
  const live = liveInstanceOf(templateId, entry.values);
  if (live?.instanceId) {
    api("POST", `/api/v1/graphics/active/hide/${encodeURIComponent(live.instanceId)}`)
      .then(() => void refreshLive())
      .catch((error: unknown) => toast(error instanceof Error ? error.message : "Could not switch off"));
    return;
  }
  fireGraphic(templateId, entry.values);
}

async function deleteSubItem(templateId: string, entryId: string): Promise<void> {
  try {
    await api("DELETE", `/api/v1/graphics/templates/${encodeURIComponent(templateId)}/library/${encodeURIComponent(entryId)}`);
    await refreshLibrary(templateId);
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not remove");
  }
}

/** The sub-item rows under a template: one per saved fill-in, each with an on/off switch. */
function subItemRows(template: GraphicTemplate): HTMLElement {
  const rows = document.createElement("div");
  rows.className = "gfx-subitems flex flex-col gap-1 pl-4";
  for (const entry of libraryCache.get(template.id) ?? []) {
    const on = Boolean(liveInstanceOf(template.id, entry.values));
    const row = document.createElement("div");
    row.className = "flex items-center gap-1";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = `atem-btn atem-btn-text gfx-sub-toggle ${on ? "gfx-live" : ""}`;
    toggle.setAttribute("aria-pressed", String(on));
    toggle.textContent = `${on ? "● " : "○ "}${entry.label?.trim() || summarise(entry.values)}`;
    toggle.title = on ? "On air: click to switch off" : "Click to switch on";
    toggle.addEventListener("click", () => toggleSubItem(template.id, entry));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "atem-btn atem-btn-text px-2";
    remove.textContent = "×";
    remove.title = "Remove this fill-in";
    remove.setAttribute("aria-label", "Remove this fill-in");
    remove.addEventListener("click", () => void deleteSubItem(template.id, entry.id));
    row.append(toggle, remove);
    rows.append(row);
  }
  return rows;
}

// ---- Layout editor: the template as a full-screen picture; boxes drag by mouse, numbers set them exactly ----

interface LayoutDraft {
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  align: string;
  centre: boolean;
  color?: string | undefined;
  binding: string;
}

let layoutOverlay: HTMLElement | null = null;
let layoutResize: (() => void) | null = null;

function closeLayout(): void {
  layoutOverlay?.remove();
  layoutOverlay = null;
  if (layoutResize) window.removeEventListener("resize", layoutResize);
  layoutResize = null;
}

/** A picture's address: embedded data (or a full web address) as it is, a PiGraphics path through the gateway. */
function imageUrl(src: string): string {
  return /^(data:|blob:|https?:)/i.test(src) ? src : resolveApiUrl(src);
}

/** A layer the layout view only shows (picture, shape, static text), in its PiGraphics style. */
function fixedLayerElement(layer: TemplateLayer): HTMLElement {
  const el = document.createElement(layer.type === "image" ? "img" : "div");
  el.style.position = "absolute";
  el.style.pointerEvents = "none";
  if (layer.type === "ellipse") el.style.borderRadius = "50%";
  if (layer.opacity != null) el.style.opacity = String(layer.opacity);
  if (layer.zIndex != null) el.style.zIndex = String(layer.zIndex);
  if (layer.rotation != null) {
    el.style.transform = `rotate(${Number(layer.rotation)}deg)`;
    el.style.transformOrigin = "center center";
  }
  if (el instanceof HTMLImageElement) {
    el.src = imageUrl(layer.src ?? "");
    el.alt = "";
    el.draggable = false;
  } else if (layer.type !== "rect" && layer.type !== "ellipse") {
    el.textContent = String(layer.text ?? "");
  }
  placeFixed(el, layer, 1);
  return el;
}

/** Positions a fixed layer at a scale: box, and every pixel value in its style. */
function placeFixed(el: HTMLElement, layer: TemplateLayer, scale: number): void {
  el.style.left = `${(Number(layer.x) || 0) * scale}px`;
  el.style.top = `${(Number(layer.y) || 0) * scale}px`;
  if (layer.width != null) el.style.width = `${Number(layer.width) * scale}px`;
  if (layer.height != null) el.style.height = `${Number(layer.height) * scale}px`;
  for (const [k, v] of Object.entries(layer.style ?? {})) {
    if (!/^[a-zA-Z-]+$/.test(k) || k === "position" || v === undefined) continue;
    const px = /^(-?\d+(?:\.\d+)?)px$/.exec(String(v));
    el.style.setProperty(k, px ? `${Number(px[1]) * scale}px` : String(v));
  }
}

async function openLayoutEditor(templateId: string): Promise<void> {
  let template: GraphicTemplate;
  try {
    template = await api<GraphicTemplate>("GET", `/api/v1/graphics/templates/${encodeURIComponent(templateId)}`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not open the template");
    return;
  }
  const textLayers = (template.layers ?? []).filter((l) => l.type === "text" && l.binding);
  if (textLayers.length === 0) {
    toast("This template has no fill-in boxes to place");
    return;
  }
  closeLayout();
  const frame = { w: template.width ?? 1920, h: template.height ?? 1080 };
  const drafts = new Map<string, LayoutDraft>();
  for (const layer of textLayers) {
    const style = layer.style ?? {};
    drafts.set(layer.id, {
      x: layer.x,
      y: layer.y,
      width: layer.width ?? Math.max(20, frame.w - layer.x),
      height: layer.height ?? 100,
      fontSize: parseFloat(String(style["font-size"] ?? "48")) || 48,
      align: String(style["text-align"] ?? "left"),
      centre: style.display === "flex" && style["align-items"] === "center",
      color: typeof style.color === "string" ? style.color : undefined,
      binding: layer.binding ?? layer.id,
    });
  }
  // Everything that is not a fill-in box: pictures, shapes and static text, in stacking order.
  const boxIds = new Set(textLayers.map((l) => l.id));
  const fixed = (template.layers ?? [])
    .filter((l) => l.visible !== false && !boxIds.has(l.id))
    .sort((a, b) => (Number(a.zIndex) || 0) - (Number(b.zIndex) || 0));

  const overlay = document.createElement("div");
  overlay.id = "gfx-layout-overlay";
  overlay.className = "fixed inset-0 z-[60] bg-black/85 flex flex-col gap-2 p-3 text-white";
  layoutOverlay = overlay;

  const header = document.createElement("div");
  header.className = "flex items-center justify-between gap-2";
  const title = document.createElement("span");
  title.className = "font-bold text-sm";
  title.textContent = `Layout: ${templateName(template, templateId)}`;
  const status = document.createElement("span");
  status.className = "text-xs opacity-80";
  const save = document.createElement("button");
  save.type = "button";
  save.className = "atem-btn atem-btn-text px-3";
  save.textContent = "Save layout";
  save.addEventListener("click", () => void saveDrafts(template, drafts, status));
  const close = document.createElement("button");
  close.type = "button";
  close.className = "atem-btn atem-btn-text px-3";
  close.textContent = "Close";
  close.addEventListener("click", closeLayout);
  // View only: these two controls never change the template or what is on air.
  const pictureToggle = document.createElement("label");
  pictureToggle.className = "flex items-center gap-1 text-xs";
  const pictureBox = document.createElement("input");
  pictureBox.type = "checkbox";
  pictureBox.checked = true;
  pictureToggle.append(pictureBox, "Show graphic");
  const zoomOut = document.createElement("button");
  zoomOut.type = "button";
  zoomOut.className = "atem-btn atem-btn-text px-2";
  zoomOut.textContent = "−";
  zoomOut.setAttribute("aria-label", "Zoom out");
  const zoomLabel = document.createElement("span");
  zoomLabel.className = "text-xs tabular-nums w-10 text-center";
  const zoomIn = document.createElement("button");
  zoomIn.type = "button";
  zoomIn.className = "atem-btn atem-btn-text px-2";
  zoomIn.textContent = "+";
  zoomIn.setAttribute("aria-label", "Zoom in");
  const zoomFit = document.createElement("button");
  zoomFit.type = "button";
  zoomFit.className = "atem-btn atem-btn-text px-2";
  zoomFit.textContent = "Fit";
  header.append(title, pictureToggle, zoomOut, zoomLabel, zoomIn, zoomFit, status, save, close);
  overlay.append(header);

  // Stage: the template at a scale that fits the screen, zoomed by buttons, Ctrl+wheel or pinch.
  // Boxes drag in template units at any zoom; empty space pans when zoomed in.
  const stageWrap = document.createElement("div");
  stageWrap.className = "flex-1 min-h-0 overflow-auto flex";
  stageWrap.style.touchAction = "none";
  const stage = document.createElement("div");
  stage.className = "relative bg-neutral-800 select-none m-auto";
  if (template.background) stage.style.background = template.background;
  const layerWrap = document.createElement("div");
  layerWrap.className = "absolute inset-0";
  const fixedEls = fixed.map((layer) => ({ el: fixedLayerElement(layer), layer }));
  for (const { el } of fixedEls) layerWrap.append(el);
  stage.append(layerWrap);
  stageWrap.append(stage);
  overlay.append(stageWrap);
  pictureBox.addEventListener("change", () => {
    layerWrap.style.display = pictureBox.checked ? "" : "none";
  });

  let fitScale = 1;
  let zoom = 1;
  let scale = 1;
  const fitNow = (): number => Math.min((window.innerWidth - 24) / frame.w, (window.innerHeight * 0.58) / frame.h);
  const setZoom = (z: number): void => {
    zoom = Math.min(4, Math.max(0.25, z));
    applyScale();
  };
  zoomOut.addEventListener("click", () => setZoom(zoom / 1.25));
  zoomIn.addEventListener("click", () => setZoom(zoom * 1.25));
  zoomFit.addEventListener("click", () => setZoom(1));
  stageWrap.addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    setZoom(zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
  }, { passive: false });

  // Two-finger pinch zooms; one finger on empty space pans. Pointers on a box are left to the box.
  const pointers = new Map<number, { x: number; y: number }>();
  let pinchStart = 0;
  let pinchZoom = 1;
  stageWrap.addEventListener("pointerdown", (event) => {
    if ((event.target as Element).closest?.(".gfx-box")) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
      pinchZoom = zoom;
    }
  });
  stageWrap.addEventListener("pointermove", (event) => {
    const p = pointers.get(event.pointerId);
    if (!p) return;
    const prev = { x: p.x, y: p.y };
    p.x = event.clientX;
    p.y = event.clientY;
    if (pointers.size === 1) {
      stageWrap.scrollLeft -= event.clientX - prev.x;
      stageWrap.scrollTop -= event.clientY - prev.y;
    } else if (pointers.size >= 2 && pinchStart > 0) {
      const [a, b] = [...pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      setZoom(pinchZoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinchStart));
    }
  });
  const release = (event: PointerEvent): void => {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinchStart = 0;
  };
  stageWrap.addEventListener("pointerup", release);
  stageWrap.addEventListener("pointercancel", release);

  const boxes = new Map<string, HTMLElement>();
  const inputs = new Map<string, Record<string, HTMLInputElement | HTMLSelectElement>>();

  const applyScale = (): void => {
    scale = fitScale * zoom;
    stage.style.width = `${Math.round(frame.w * scale)}px`;
    stage.style.height = `${Math.round(frame.h * scale)}px`;
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    for (const { el, layer } of fixedEls) placeFixed(el, layer, scale);
    for (const id of drafts.keys()) paint(id);
  };

  const paint = (id: string): void => {
    const d = drafts.get(id);
    const box = boxes.get(id);
    if (!d || !box) return;
    box.style.left = `${d.x * scale}px`;
    box.style.top = `${d.y * scale}px`;
    box.style.width = `${d.width * scale}px`;
    box.style.height = `${d.height * scale}px`;
    const text = box.querySelector<HTMLElement>(".gfx-box-text");
    if (text) {
      text.style.fontSize = `${Math.max(4, d.fontSize * scale)}px`;
      text.style.textAlign = d.align;
      text.style.display = d.centre ? "flex" : "block";
      text.style.alignItems = d.centre ? "center" : "";
      text.style.justifyContent = d.align === "center" ? "center" : d.align === "right" ? "flex-end" : "flex-start";
    }
    const i = inputs.get(id);
    if (i) {
      (i.x as HTMLInputElement).value = String(Math.round(d.x));
      (i.y as HTMLInputElement).value = String(Math.round(d.y));
      (i.width as HTMLInputElement).value = String(Math.round(d.width));
      (i.height as HTMLInputElement).value = String(Math.round(d.height));
    }
  };

  for (const [id, d] of drafts) {
    const box = document.createElement("div");
    box.className = "gfx-box absolute border-2 border-dashed border-sky-300 bg-sky-300/10 cursor-move overflow-hidden";
    box.style.zIndex = "1000"; // boxes stay on top of pictures and shapes so they can be placed
    const text = document.createElement("div");
    text.className = "gfx-box-text w-full h-full leading-tight whitespace-pre-wrap";
    text.style.color = d.color ?? "#ffffff";
    text.style.fontWeight = "700";
    text.style.fontFamily = "Aptos, 'Segoe UI', Roboto, Arial, sans-serif";
    text.textContent = `{${d.binding}}`;
    const badge = document.createElement("span");
    badge.className = "absolute left-0 top-0 bg-sky-500 text-white text-[10px] px-1";
    badge.textContent = d.binding;
    const handle = document.createElement("div");
    handle.className = "absolute right-0 bottom-0 w-3 h-3 bg-sky-300 cursor-nwse-resize";
    box.append(text, badge, handle);
    stage.append(box);
    boxes.set(id, box);

    box.addEventListener("pointerdown", (event) => {
      const isHandle = event.target === handle;
      const start = { px: event.clientX, py: event.clientY, x: d.x, y: d.y, w: d.width, h: d.height };
      box.setPointerCapture(event.pointerId);
      const move = (e: PointerEvent): void => {
        const dx = (e.clientX - start.px) / scale;
        const dy = (e.clientY - start.py) / scale;
        if (isHandle) {
          d.width = Math.round(Math.min(Math.max(8, start.w + dx), frame.w - d.x));
          d.height = Math.round(Math.min(Math.max(8, start.h + dy), frame.h - d.y));
        } else {
          d.x = Math.round(Math.min(Math.max(0, start.x + dx), frame.w - d.width));
          d.y = Math.round(Math.min(Math.max(0, start.y + dy), frame.h - d.height));
        }
        paint(id);
      };
      const up = (): void => {
        box.removeEventListener("pointermove", move);
        box.removeEventListener("pointerup", up);
        box.removeEventListener("pointercancel", up);
        status.textContent = "Not saved yet";
      };
      box.addEventListener("pointermove", move);
      box.addEventListener("pointerup", up);
      box.addEventListener("pointercancel", up);
      event.preventDefault();
    });
  }

  // Numbers panel: exact values for every box, the same drafts the drag edits.
  const panel = document.createElement("div");
  panel.className = "grid gap-2 max-h-[30vh] overflow-y-auto";
  panel.style.gridTemplateColumns = "repeat(auto-fill, minmax(260px, 1fr))";
  for (const [id, d] of drafts) {
    const fs = document.createElement("fieldset");
    fs.className = "border border-white/30 rounded-lg p-2 grid grid-cols-4 gap-1 text-xs";
    const legend = document.createElement("legend");
    legend.className = "px-1";
    legend.textContent = d.binding;
    fs.append(legend);
    const rec: Record<string, HTMLInputElement | HTMLSelectElement> = {};
    const numField = (name: string, key: keyof LayoutDraft, min: number, max: number, step: number) => {
      const label = document.createElement("label");
      label.className = "flex flex-col";
      label.textContent = name;
      const input = document.createElement("input");
      input.type = "number";
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
      input.value = String(Math.round(Number(d[key])));
      input.className = "rounded px-1 h-7 bg-neutral-900 text-white border border-white/30";
      input.addEventListener("input", () => {
        const v = Number(input.value);
        if (!Number.isFinite(v)) return;
        (d as unknown as Record<string, number>)[key] = v;
        paint(id);
        status.textContent = "Not saved yet";
      });
      label.append(input);
      fs.append(label);
      rec[name] = input;
    };
    numField("x", "x", 0, frame.w, 1);
    numField("y", "y", 0, frame.h, 1);
    numField("width", "width", 8, frame.w, 1);
    numField("height", "height", 8, frame.h, 1);
    numField("font size", "fontSize", 8, 1000, 1);
    const alignLabel = document.createElement("label");
    alignLabel.className = "flex flex-col";
    alignLabel.textContent = "align";
    const align = document.createElement("select");
    align.className = "rounded px-1 h-7 bg-neutral-900 text-white border border-white/30";
    for (const a of ["left", "center", "right"]) {
      const opt = document.createElement("option");
      opt.value = a;
      opt.textContent = a;
      if (d.align === a) opt.selected = true;
      align.append(opt);
    }
    align.addEventListener("change", () => {
      d.align = align.value;
      paint(id);
      status.textContent = "Not saved yet";
    });
    alignLabel.append(align);
    fs.append(alignLabel);
    rec.align = align;
    const centreLabel = document.createElement("label");
    centreLabel.className = "flex items-end gap-1 col-span-2";
    const centre = document.createElement("input");
    centre.type = "checkbox";
    centre.checked = d.centre;
    centre.addEventListener("change", () => {
      d.centre = centre.checked;
      paint(id);
      status.textContent = "Not saved yet";
    });
    centreLabel.append(centre, "centre vertically");
    fs.append(centreLabel);
    inputs.set(id, rec);
    panel.append(fs);
  }
  overlay.append(panel);
  document.body.append(overlay);
  fitScale = fitNow();
  applyScale();
  status.textContent = "Drag a box, or type numbers";

  // Keep the stage in step with the window size; unsaved edits stay.
  const onResize = (): void => {
    fitScale = fitNow();
    applyScale();
  };
  layoutResize = onResize;
  window.addEventListener("resize", onResize);
}

async function saveDrafts(template: GraphicTemplate, drafts: Map<string, LayoutDraft>, status: HTMLElement): Promise<void> {
  const layers = (template.layers ?? []).map((layer) => {
    const d = drafts.get(layer.id);
    if (!d) return layer;
    const style: Record<string, string | number> = { ...(layer.style ?? {}) };
    style["font-size"] = `${d.fontSize}px`;
    style["text-align"] = d.align;
    if (d.centre) {
      style.display = "flex";
      style["align-items"] = "center";
    } else {
      delete style.display;
      delete style["align-items"];
    }
    return { ...layer, x: d.x, y: d.y, width: d.width, height: d.height, style };
  });
  try {
    await api("POST", "/api/v1/graphics/templates", { ...template, layers });
    toast("Layout saved");
    status.textContent = "Saved";
    await loadTemplates();
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Save failed";
  }
}

export function initGraphicsTab(showToast: (message: string) => void): void {
  toast = showToast;
  setInterval(() => {
    if (!document.hidden) void refreshLive();
  }, LIVE_POLL_MS);
  window.gfxOpenAtem = () => {
    const overlay = byId("gfx-atem-overlay");
    overlay?.classList.remove("hidden");
    overlay?.classList.add("flex");
    void loadActiveGraphics();
  };
  window.gfxCloseAtem = () => {
    const overlay = byId("gfx-atem-overlay");
    overlay?.classList.add("hidden");
    overlay?.classList.remove("flex");
  };
  window.gfxSetMode = (next) => {
    mode = next;
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      /* ignore */
    }
    renderGraphicsTab();
  };
  window.gfxFire = (id) => fireGraphic(id);
  window.gfxClear = async () => {
    pending = [];
    pendingBaseline = null;
    stopMixerWatch();
    try {
      await api("POST", "/api/v1/graphics/active/clear");
      liveIds = [];
      toast("Graphics cleared");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Clear failed");
    }
    renderGraphicsTab();
  };
  window.gfxOpenLibrary = () => {
    const overlay = byId("gfx-library-overlay");
    overlay?.classList.remove("hidden");
    overlay?.classList.add("flex");
    void loadTemplates();
  };
  window.gfxCloseLibrary = () => {
    const overlay = byId("gfx-library-overlay");
    overlay?.classList.add("hidden");
    overlay?.classList.remove("flex");
  };
  window.gfxSetRange = (range) => {
    libraryRange = range;
    libraryDay = "";
    const input = byId<HTMLInputElement>("gfx-library-day");
    if (input) input.value = "";
    renderLibrary();
  };
  window.gfxSetDay = (value) => {
    libraryDay = value;
    renderLibrary();
  };
  window.gfxSetSearch = (value) => {
    librarySearch = value;
    renderLibrary();
  };
  void loadTemplates();
}
