// Venue map dialog (Rules tab). Shows the PiSpace top-down plan with the cameras' view cones and the
// tracked people, and lets the operator draw detection areas (lectern, speakers, candle lighter).
// Areas are saved through pigateway (/api/v1/spatial/...), which holds the PiSpace edit key; the browser
// never sees it. Rules refer to the areas by id.
import { refreshDetectSettings } from "./detect";
import { escapeHtml } from "./dsp-logic";

const SPACE = "/api/v1/spatial";
const SVG_NS = "http://www.w3.org/2000/svg";

interface Pt { x: number; y: number }
interface Area { id: string; name: string; polygon: Pt[]; purpose?: string; color?: string }
interface Frame { minX: number; minY: number; scale: number }

let areas: Area[] = [];
let draft: Pt[] = [];
let frame: Frame | null = null;
let statusText = "";

function dialog(): HTMLDialogElement | null {
  return document.getElementById("venue-map-modal") as HTMLDialogElement | null;
}

function stage(): HTMLElement | null {
  return document.getElementById("venue-map-stage");
}

/** While the dialog is open, the plan is re-read this often: venue edits and live people/cones show up. */
const REFRESH_MS = 3000;
let refreshTimer: number | undefined;

export function initVenueMap(): void {
  const open = document.getElementById("venue-map-open");
  open?.addEventListener("click", () => void openVenueMap());
  // The camera cards' Map buttons open the same dialog. Viewing only: nothing is drawn or started from here.
  for (const id of ["cam-venue-btn-1", "cam-venue-btn-2"]) {
    document.getElementById(id)?.addEventListener("click", (event) => {
      event.stopPropagation();
      void openVenueMap();
    });
  }
  initCameraHoldToMap(["cam-card-1", "cam-card-2"]);
  dialog()?.addEventListener("click", onDialogClick);
  dialog()?.addEventListener("close", stopRefresh);
}

/** How long a press must last to count as a hold on a camera card. */
const HOLD_MS = 600;

/**
 * Press and hold on a camera card opens the venue map, the same dialog as the Map button. A short press does what it
 * does today. A hold never also fires the click that follows its release: the click is swallowed in the capture phase,
 * so the buttons on the card (RTMP, Show, Motion, Map) and the card's own tap do not act. Works for mouse and touch;
 * the phone's long-press menu is suppressed on the card.
 */
function initCameraHoldToMap(cardIds: string[]): void {
  for (const id of cardIds) {
    const card = document.getElementById(id);
    if (!card) continue;
    card.style.userSelect = "none";
    card.style.setProperty("-webkit-touch-callout", "none");
    let timer: number | undefined;
    let held = false;
    const cancel = (): void => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
    };
    card.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      held = false;
      cancel();
      timer = window.setTimeout(() => {
        timer = undefined;
        held = true;
        void openVenueMap();
      }, HOLD_MS);
    });
    // Not pointerleave: the card redraws its feed while it is on screen, which can fire a leave under a still finger.
    for (const type of ["pointerup", "pointercancel"]) {
      card.addEventListener(type, cancel);
    }
    card.addEventListener("contextmenu", (event) => event.preventDefault());
    card.addEventListener(
      "click",
      (event) => {
        if (!held) return;
        held = false;
        event.stopPropagation();
        event.preventDefault();
      },
      true
    );
  }
}

function startRefresh(): void {
  stopRefresh();
  refreshTimer = window.setInterval(() => {
    // Not while an area is being drawn: the plan waits and catches up on the next tick after it is finished.
    if (dialog()?.open && draft.length === 0) void loadMap();
  }, REFRESH_MS);
}

function stopRefresh(): void {
  if (refreshTimer !== undefined) window.clearInterval(refreshTimer);
  refreshTimer = undefined;
}

export async function openVenueMap(): Promise<void> {
  const d = dialog();
  if (!d) return;
  if (!d.open) d.showModal();
  draft = [];
  statusText = "";
  lastSvgText = null;
  void refreshDetectSettings();
  await Promise.all([loadMap(), loadAreas()]);
  renderSide();
  startRefresh();
}

/** The last SVG text drawn, so a refresh with nothing new leaves the page alone. */
let lastSvgText: string | null = null;

async function loadMap(): Promise<void> {
  const el = stage();
  if (!el) return;
  // Only the first load shows a placeholder. A refresh used to blank the stage every 3 s, which collapsed
  // the dialog's layout and dropped clicks that landed while the map was gone.
  if (lastSvgText === null) el.textContent = "Loading the venue map…";
  try {
    const res = await fetch(`${SPACE}/topdown.svg?scale=30`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (text === lastSvgText && el.querySelector("svg")) return;
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const svg = doc.documentElement;
    if (svg.nodeName !== "svg") throw new Error("not an SVG");
    frame = {
      minX: Number(svg.getAttribute("data-min-x")),
      minY: Number(svg.getAttribute("data-min-y")),
      scale: Number(svg.getAttribute("data-scale")),
    };
    lastSvgText = text;
    el.innerHTML = "";
    el.appendChild(document.importNode(svg, true));
    const root = el.querySelector("svg") as SVGSVGElement | null;
    root?.addEventListener("click", onMapClick);
    root?.setAttribute("style", "width:100%;height:auto;cursor:crosshair");
    drawDraft();
  } catch (err) {
    // Keep the map on screen when a refresh fails; only a first load shows the error in its place.
    if (lastSvgText === null) el.textContent = `Could not load the venue map from PiSpace: ${(err as Error).message}`;
  }
}

async function loadAreas(): Promise<void> {
  try {
    const res = await fetch(`${SPACE}/detection-areas`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { areas?: Area[] };
    areas = body.areas ?? [];
  } catch (err) {
    statusText = `Could not read the areas: ${(err as Error).message}`;
  }
}

/** Plan coordinates of a click on the SVG (the SVG's pixel size equals its viewBox). */
function clickToVenue(svg: SVGSVGElement, ev: MouseEvent): Pt | null {
  if (!frame || frame.scale <= 0) return null;
  const rect = svg.getBoundingClientRect();
  const vb = svg.viewBox.baseVal;
  const px = (ev.clientX - rect.left) * (vb.width / rect.width);
  const py = (ev.clientY - rect.top) * (vb.height / rect.height);
  return {
    x: Math.round((frame.minX + py / frame.scale) * 100) / 100,
    y: Math.round((frame.minY + px / frame.scale) * 100) / 100,
  };
}

function venueToPx(p: Pt): { x: number; y: number } {
  const f = frame ?? { minX: 0, minY: 0, scale: 1 };
  return { x: (p.y - f.minY) * f.scale, y: (p.x - f.minX) * f.scale };
}

function onMapClick(ev: MouseEvent): void {
  const svg = ev.currentTarget as SVGSVGElement;
  const p = clickToVenue(svg, ev);
  if (!p) return;
  draft = [...draft, p];
  drawDraft();
  renderSide();
}

function drawDraft(): void {
  const svg = stage()?.querySelector("svg");
  if (!svg) return;
  svg.querySelector("#vm-draft")?.remove();
  if (draft.length === 0) return;
  const g = document.createElementNS(SVG_NS, "g");
  g.setAttribute("id", "vm-draft");
  const pts = draft.map((p) => venueToPx(p)).map((p) => `${p.x},${p.y}`).join(" ");
  const poly = document.createElementNS(SVG_NS, "polyline");
  poly.setAttribute("points", draft.length > 2 ? `${pts} ${venueToPx(draft[0]!).x},${venueToPx(draft[0]!).y}` : pts);
  poly.setAttribute("fill", "rgba(124,58,237,0.2)");
  poly.setAttribute("stroke", "#7c3aed");
  poly.setAttribute("stroke-width", "2");
  g.appendChild(poly);
  for (const p of draft) {
    const q = venueToPx(p);
    const c = document.createElementNS(SVG_NS, "circle");
    c.setAttribute("cx", String(q.x));
    c.setAttribute("cy", String(q.y));
    c.setAttribute("r", "4");
    c.setAttribute("fill", "#7c3aed");
    g.appendChild(c);
  }
  svg.appendChild(g);
}

function slug(name: string): string {
  const s = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return s || `area_${areas.length + 1}`;
}

function renderSide(): void {
  const list = document.getElementById("vm-area-list");
  if (list) {
    list.innerHTML = areas.length === 0
      ? `<li class="text-on-surface-variant">No areas yet.</li>`
      : areas.map((a, i) => `<li class="flex items-center justify-between gap-2 py-1 border-b border-outline-variant/20">
          <span><strong>${escapeHtml(a.name)}</strong> <span class="text-on-surface-variant">${escapeHtml(a.id)}${a.purpose ? ` · ${escapeHtml(a.purpose)}` : ""} · ${a.polygon.length} pts</span></span>
          <button type="button" data-vm-action="delete" data-index="${i}" class="px-2 rounded hover:bg-rose-500/10 text-rose-700">Delete</button>
        </li>`).join("");
  }
  const info = document.getElementById("vm-draft-info");
  if (info) info.textContent = draft.length ? `Drawing: ${draft.length} point(s). Finish needs at least 3.` : "Click the map to add corners.";
  const status = document.getElementById("vm-status");
  if (status) status.textContent = statusText;
}

function onDialogClick(ev: Event): void {
  const btn = (ev.target as HTMLElement).closest<HTMLElement>("[data-vm-action]");
  if (!btn) return;
  const action = btn.dataset.vmAction;
  if (action === "undo") {
    draft = draft.slice(0, -1);
    drawDraft();
  } else if (action === "cancel") {
    draft = [];
    drawDraft();
  } else if (action === "finish") {
    finishDraft();
  } else if (action === "delete") {
    areas = areas.filter((_, i) => i !== Number(btn.dataset.index));
  } else if (action === "save") {
    void saveAreas();
    return;
  }
  renderSide();
}

function finishDraft(): void {
  const name = (document.getElementById("vm-name") as HTMLInputElement | null)?.value.trim() ?? "";
  const purpose = (document.getElementById("vm-purpose") as HTMLInputElement | null)?.value.trim() ?? "";
  if (draft.length < 3) {
    statusText = "An area needs at least 3 corners.";
    return;
  }
  if (!name) {
    statusText = "Give the area a name first.";
    return;
  }
  let id = slug(name);
  while (areas.some((a) => a.id === id)) id = `${id}_2`;
  areas = [...areas, { id, name, polygon: draft, ...(purpose ? { purpose } : {}) }];
  draft = [];
  statusText = `Added "${name}". Save to keep it.`;
  drawDraft();
}

async function saveAreas(): Promise<void> {
  try {
    const res = await fetch(`${SPACE}/detection-areas`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ areas }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; count?: number };
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    statusText = `Saved ${body.count ?? areas.length} area(s).`;
    await loadMap();
  } catch (err) {
    statusText = `Save failed: ${(err as Error).message}`;
  }
  renderSide();
}
