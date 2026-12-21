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
    if (ids.join("|") !== liveIds.join("|")) {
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
}

async function loadTemplates(): Promise<void> {
  try {
    const data = await api<GraphicTemplate[] | { items?: GraphicTemplate[] }>("GET", "/api/v1/graphics/templates");
    templates = Array.isArray(data) ? data : (data?.items ?? []);
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not load graphics");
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
  if (!bindings && template?.fields?.length) {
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
      if (t?.fields?.length) {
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
        grid.append(wrap);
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
  for (const f of template.fields ?? []) {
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
  for (const f of template.fields ?? []) {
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
  save.textContent = "Save to library";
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
    toast("Saved to library");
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

// ---- Layout editor: position, size, font size, alignment and centring of each field box ----

async function openLayoutEditor(templateId: string): Promise<void> {
  let template: GraphicTemplate;
  try {
    template = await api<GraphicTemplate>("GET", `/api/v1/graphics/templates/${encodeURIComponent(templateId)}`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not open the template");
    return;
  }
  if (!fillOverlay) fillOverlay = buildFillOverlay();
  const card = document.getElementById("gfx-fill-card") as HTMLElement;
  card.replaceChildren();
  const title = document.createElement("span");
  title.className = "font-label-md text-label-md text-on-surface font-bold";
  title.textContent = `Layout: ${templateName(template, templateId)}`;
  card.append(title);

  const layers = (template.layers ?? []).filter((l) => l.type === "text" && l.binding);
  if (layers.length === 0) {
    const none = document.createElement("p");
    none.className = "gfx-hint";
    none.textContent = "This template has no fill-in text boxes to place.";
    card.append(none);
  }
  const frame = { width: template.width ?? 1920, height: template.height ?? 1080 };
  for (const layer of layers) {
    const box = document.createElement("fieldset");
    box.className = "flex flex-col gap-1 border border-outline-variant/30 rounded-lg p-2";
    box.dataset.layer = layer.id;
    const legend = document.createElement("legend");
    legend.className = "text-sm font-bold";
    legend.textContent = layer.binding ?? layer.id;
    box.append(legend);
    const style = layer.style ?? {};
    const grid = document.createElement("div");
    grid.className = "grid grid-cols-4 gap-2 text-xs";
    const num = (name: string, value: number, min: number, max: number) => {
      const label = document.createElement("label");
      label.className = "flex flex-col";
      label.textContent = name;
      const input = document.createElement("input");
      input.type = "number";
      input.min = String(min);
      input.max = String(max);
      input.step = "1";
      input.value = String(Math.round(value));
      input.dataset.field = name;
      input.className = "rounded border border-outline-variant/40 px-1 h-8 bg-surface text-on-surface";
      label.append(input);
      grid.append(label);
    };
    num("x", layer.x, 0, frame.width);
    num("y", layer.y, 0, frame.height);
    num("width", layer.width ?? frame.width - layer.x, 1, frame.width);
    num("height", layer.height ?? 100, 1, frame.height);
    num("font size", parseFloat(String(style["font-size"] ?? "48")) || 48, 8, 1000);
    const alignLabel = document.createElement("label");
    alignLabel.className = "flex flex-col";
    alignLabel.textContent = "align";
    const align = document.createElement("select");
    align.dataset.field = "align";
    align.className = "rounded border border-outline-variant/40 px-1 h-8 bg-surface text-on-surface";
    for (const a of ["left", "center", "right"]) {
      const opt = document.createElement("option");
      opt.value = a;
      opt.textContent = a;
      if (String(style["text-align"] ?? "left") === a) opt.selected = true;
      align.append(opt);
    }
    alignLabel.append(align);
    grid.append(alignLabel);
    const centreLabel = document.createElement("label");
    centreLabel.className = "flex items-center gap-1";
    const centre = document.createElement("input");
    centre.type = "checkbox";
    centre.dataset.field = "centre";
    centre.checked = style.display === "flex" && style["align-items"] === "center";
    centreLabel.append(centre, "centre vertically");
    grid.append(centreLabel);
    box.append(grid);
    card.append(box);
  }

  const status = document.createElement("p");
  status.className = "gfx-hint";
  card.append(status);
  const actions = document.createElement("div");
  actions.className = "flex gap-2 justify-end";
  const save = document.createElement("button");
  save.type = "button";
  save.className = "atem-btn atem-btn-text px-3";
  save.textContent = "Save layout";
  save.disabled = layers.length === 0;
  save.addEventListener("click", () => void saveLayout(template, status));
  const close = document.createElement("button");
  close.type = "button";
  close.className = "atem-btn atem-btn-text px-3";
  close.textContent = "Close";
  close.addEventListener("click", closeFillIn);
  actions.append(save, close);
  card.append(actions);
  fillOverlay.classList.remove("hidden");
  fillOverlay.classList.add("flex");
}

async function saveLayout(template: GraphicTemplate, status: HTMLElement): Promise<void> {
  const card = document.getElementById("gfx-fill-card") as HTMLElement;
  const edited = new Map<string, Record<string, string>>();
  for (const box of Array.from(card.querySelectorAll<HTMLElement>("[data-layer]"))) {
    const values: Record<string, string> = {};
    for (const el of Array.from(box.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-field]"))) {
      values[el.dataset.field ?? ""] = el.type === "checkbox" ? String((el as HTMLInputElement).checked) : el.value;
    }
    edited.set(box.dataset.layer ?? "", values);
  }
  const layers = (template.layers ?? []).map((layer) => {
    const v = edited.get(layer.id);
    if (!v) return layer;
    const style: Record<string, string | number> = { ...(layer.style ?? {}) };
    style["font-size"] = `${Number(v["font size"])}px`;
    style["text-align"] = v.align ?? "left";
    if (v.centre === "true") {
      style.display = "flex";
      style["align-items"] = "center";
    } else {
      delete style.display;
      delete style["align-items"];
    }
    return { ...layer, x: Number(v.x), y: Number(v.y), width: Number(v.width), height: Number(v.height), style };
  });
  try {
    await api("POST", "/api/v1/graphics/templates", { ...template, layers });
    toast("Layout saved");
    status.textContent = "Saved. Open a fill-in to see the new layout.";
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
  renderGraphicsTab();
}
