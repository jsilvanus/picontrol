// The Detect button on the camera cards, and the detector settings at the top of the venue map dialog.
// A short press switches detection for that camera. A hold opens the venue map and switches nothing.
import { detectView, isDetectFeeds, type DetectFeed, type DetectState, type Placement } from "./detect-logic";

const API = "/api/v1/perception";
const CAMERAS = ["cam1", "cam2"] as const;
type CameraId = (typeof CAMERAS)[number];
const POLL_MS = 3000;
const HOLD_MS = 600;

const BUTTON =
  "whitespace-nowrap px-2 py-0.5 rounded font-label-sm text-[9px] font-bold uppercase shadow-xs select-none";
const COLOURS: Record<DetectState, string> = {
  off: "bg-surface-container-lowest text-on-surface",
  starting: "bg-primary/50 text-on-primary",
  on: "bg-primary text-on-primary",
  waiting: "bg-amber-300 text-amber-950",
  busy: "bg-orange-600 text-white",
  error: "bg-error text-on-error",
  unavailable: "bg-surface-container-lowest text-on-surface opacity-40",
};

let feeds: DetectFeed[] | null = null;
const pending = new Set<CameraId>();
let notify: (message: string) => void = () => {};
let openMap: () => void = () => {};
let settingsStatus = "";

export function initDetect(options: { toast: (message: string) => void; openMap: () => void }): void {
  notify = options.toast;
  openMap = options.openMap;
  CAMERAS.forEach((camera, i) => initButton(camera, i + 1));
  document.getElementById("vm-detector")?.addEventListener("click", (event) => {
    const choice = (event.target as HTMLElement).closest<HTMLElement>("[data-placement]");
    if (choice) void saveSettings({ placement: choice.dataset.placement as Placement });
  });
  document.getElementById("vm-pause-moving")?.addEventListener("change", (event) => {
    void saveSettings({ pauseWhileMoving: (event.target as HTMLInputElement).checked });
  });
  window.setInterval(() => void poll(), POLL_MS);
  void poll();
}

function initButton(camera: CameraId, n: number): void {
  const button = document.getElementById(`cam-detect-btn-${n}`);
  if (!button) return;
  let timer: number | undefined;
  let held = false;
  const cancel = (): void => {
    window.clearTimeout(timer);
    timer = undefined;
  };
  button.style.setProperty("-webkit-touch-callout", "none");
  button.addEventListener("pointerdown", (event) => {
    // The card has its own hold; it must not see this press.
    event.stopPropagation();
    if (event.pointerType === "mouse" && event.button !== 0) return;
    held = false;
    cancel();
    timer = window.setTimeout(() => {
      held = true;
      openMap();
    }, HOLD_MS);
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) button.addEventListener(type, cancel);
  button.addEventListener("contextmenu", (event) => event.preventDefault());
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    // The release after a hold also clicks: it must not switch detection.
    if (held) {
      held = false;
      return;
    }
    void toggle(camera);
  });
}

function feedOf(camera: CameraId): DetectFeed | null {
  return feeds?.find((f) => f.config.cameraId === camera) ?? null;
}

async function toggle(camera: CameraId): Promise<void> {
  if (pending.has(camera)) return;
  const action = detectView(feedOf(camera)).on ? "stop" : "start";
  pending.add(camera);
  render();
  let answered = false;
  try {
    const res = await fetch(`${API}/feeds/${camera}/${action}`, { method: "POST" });
    answered = res.ok;
    if (!res.ok) notify(await failureText(res, `Detection could not be ${action === "start" ? "started" : "stopped"}`));
  } catch {
    notify("Detection: no answer from the gateway.");
  }
  await poll();
  // An OK answer is not enough: say so if the camera's detection did not actually change.
  const after = detectView(feedOf(camera));
  if (answered && after.state !== "unavailable" && after.on !== (action === "start")) {
    notify(`Detection, camera ${camera.slice(3)}: the ${action} command had no effect.`);
  }
  pending.delete(camera);
  render();
}

async function failureText(res: Response, what: string): Promise<string> {
  if (res.status === 403) return `${what}: your access level is not enough.`;
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } | string } | null;
  const message = typeof body?.error === "string" ? body.error : body?.error?.message;
  return `${what}: ${message ?? `HTTP ${res.status}`}`;
}

async function getJson(path: string): Promise<unknown> {
  try {
    const res = await fetch(`${API}${path}`, { cache: "no-store" });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Reads only while something shows it: the camera cards or the venue map. */
async function poll(): Promise<void> {
  if (document.hidden) return;
  const mapOpen = (document.getElementById("venue-map-modal") as HTMLDialogElement | null)?.open === true;
  const cards = document.getElementById("cam-detect-btn-1")?.offsetParent != null;
  if (!mapOpen && !cards) return;
  const body = await getJson("/feeds");
  feeds = isDetectFeeds(body) ? body : null;
  render();
  if (mapOpen) renderSettings(await getJson("/settings"));
}

/** For the venue map: called when the dialog opens. */
export async function refreshDetectSettings(): Promise<void> {
  settingsStatus = "";
  const [body, settings] = await Promise.all([getJson("/feeds"), getJson("/settings")]);
  feeds = isDetectFeeds(body) ? body : null;
  render();
  renderSettings(settings);
}

function render(): void {
  CAMERAS.forEach((camera, i) => {
    const n = i + 1;
    const view = detectView(feedOf(camera));
    const button = document.getElementById(`cam-detect-btn-${n}`);
    if (button) {
      const label = `Person detection, camera ${n}: ${view.text}`;
      button.className = `${BUTTON} ${COLOURS[pending.has(camera) ? "starting" : view.state]}`;
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-pressed", String(view.on));
      button.title = `${label}. Hold for the venue map and detector settings.`;
    }
    const badge = document.getElementById(`cam-people-${n}`);
    if (badge) {
      badge.classList.toggle("hidden", view.people === null);
      badge.classList.toggle("flex", view.people !== null);
      badge.setAttribute("aria-label", view.text);
      const count = badge.querySelector("[data-people]");
      if (count) count.textContent = view.people === null ? "" : String(view.people);
    }
  });
}

interface DetectSettings {
  placement?: Placement;
  pauseWhileMoving?: boolean;
  detectWorkerAvailable?: boolean;
}

function renderSettings(body: unknown): void {
  const root = document.getElementById("vm-detector");
  if (!root) return;
  const settings = (body ?? null) as DetectSettings | null;
  const known = typeof settings?.placement === "string";
  for (const button of root.querySelectorAll<HTMLButtonElement>("[data-placement]")) {
    const selected = known && button.dataset.placement === settings.placement;
    button.disabled = !known;
    button.setAttribute("aria-pressed", String(selected));
    button.classList.toggle("bg-primary", selected);
    button.classList.toggle("text-on-primary", selected);
    button.classList.toggle("bg-surface-container-high", !selected);
  }
  const pause = document.getElementById("vm-pause-moving") as HTMLInputElement | null;
  if (pause) {
    pause.disabled = !known;
    pause.checked = settings?.pauseWhileMoving !== false;
  }
  const status = document.getElementById("vm-detector-status");
  if (!status) return;
  const lines = !known
    ? ["The detection service is not answering."]
    : [
        settings.detectWorkerAvailable ? "Operator PC is ready." : "Operator PC is not reachable.",
        ...CAMERAS.map((camera, i) => `Camera ${i + 1}: ${detectView(feedOf(camera)).text}.`),
      ];
  status.textContent = [settingsStatus, ...lines].filter(Boolean).join(" ");
}

async function saveSettings(patch: DetectSettings): Promise<void> {
  settingsStatus = "";
  try {
    const res = await fetch(`${API}/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) settingsStatus = await failureText(res, "Not saved");
  } catch {
    settingsStatus = "Not saved: no answer from the gateway.";
  }
  const [body, settings] = await Promise.all([getJson("/feeds"), getJson("/settings")]);
  feeds = isDetectFeeds(body) ? body : null;
  render();
  renderSettings(settings);
}
