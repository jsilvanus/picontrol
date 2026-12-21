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
}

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

async function api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "include" };
  if (body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(resolveApiUrl(path), init);
  if (!res.ok) {
    let message = `PiGraphics answered ${res.status}`;
    try {
      const data = (await res.json()) as { error?: { message?: string } | string };
      const err = data.error;
      if (typeof err === "string") message = err;
      else if (err?.message) message = err.message;
    } catch {
      /* not JSON */
    }
    throw new Error(message);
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

function showNow(templateId: string): void {
  api("POST", "/api/v1/graphics/active/show", { templateId })
    .then(() => void refreshLive())
    .catch((error: unknown) => toast(error instanceof Error ? error.message : "Graphic failed"));
}

function fireGraphic(templateId: string): void {
  if (mode === "instant") {
    showNow(templateId);
    toast(`On air: ${templateName(templates.find((t) => t.id === templateId), templateId)}`);
    return;
  }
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
  for (const id of ids) showNow(id);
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
