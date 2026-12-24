// Persistent notice for frozen cameras, shown on every page.
// Reads picam's camera health through the gateway (GET /api/v1/cameras/:id/health) and, while a camera is
// frozen, says what picam is doing about it: waiting, cut automatically, or asking for a person. The notice
// has one action, a manual 30 s power-cycle behind one confirmation. It clears when no camera is frozen.

import { resolveApiUrl } from "./config";

interface CameraListItem {
  id: string;
  label?: string;
  name?: string;
}

interface AutoCycleStatus {
  enabled: boolean;
  cuts: number;
  maxCuts: number | null;
  lastCutAt: string | null;
  pending: { reason: string; at: string } | null;
}

interface CameraHealthView {
  cameraId: string;
  state: "ok" | "degraded" | "frozen" | "unknown";
  since?: string;
  autoCycle?: AutoCycleStatus;
}

const POLL_MS = 10_000;
const CUT_OFF_MS = 30_000;
const RECENT_CUT_MS = 5 * 60_000;

let root: HTMLElement | null = null;
let timer: number | null = null;
let busy = false;

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clock(iso: string | undefined): string {
  if (!iso) return "unknown time";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown time";
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

/** Plain-language reason, from picam's view of the frozen camera. */
export function explainFrozen(label: string, health: CameraHealthView): string {
  const since = clock(health.since);
  const auto = health.autoCycle;
  const head = `Camera ${esc(label)} is frozen since ${since}.`;
  if (!auto) {
    return `${head} Picam's automatic power-cut status is not available yet.`;
  }
  if (!auto.enabled) {
    return `${head} Automatic power cuts are off on picam, so nothing happens until someone acts.`;
  }
  const cutLine = auto.lastCutAt && Date.now() - new Date(auto.lastCutAt).getTime() < RECENT_CUT_MS
    ? ` Picam cut its power automatically at ${clock(auto.lastCutAt)}.`
    : "";
  switch (auto.pending?.reason) {
    case "live":
      return `${head} A broadcast is live, so picam will not cut its power. Decide whether to cut it.${cutLine}`;
    case "limit":
      return `${head} Picam has already cut this camera ${auto.cuts} time(s) without a stable recovery and has stopped. A person must decide.${cutLine}`;
    case "on-air":
      return `${head} The picture may be on air, so picam will not cut its power. Decide whether to cut it.${cutLine}`;
    case "wide-outage":
      return `${head} Several cameras froze at once, which may be a switch or network problem. Picam makes no automatic cut.${cutLine}`;
    default:
      return `${head} Picam will handle it automatically.${cutLine}`;
  }
}

function render(items: Array<{ label: string; health: CameraHealthView }>): void {
  if (!root) return;
  if (items.length === 0) {
    root.classList.add("hidden");
    root.innerHTML = "";
    return;
  }
  root.classList.remove("hidden");
  root.innerHTML = items
    .map(
      ({ label, health }) => `
      <div class="flex flex-wrap items-center gap-3 rounded-xl bg-error-container text-on-error-container px-4 py-3 shadow-lg border border-error/40" role="alert" data-camera="${esc(health.cameraId)}">
        <span class="material-symbols-outlined text-[20px]" aria-hidden="true">videocam_off</span>
        <p class="flex-1 min-w-[220px] text-[13px] leading-snug">${explainFrozen(label, health)}</p>
        <button type="button" data-cut="${esc(health.cameraId)}" class="px-3 py-1.5 rounded-lg bg-error text-on-error font-bold text-[12px] disabled:opacity-50">Cut power for 30 seconds</button>
      </div>`
    )
    .join("");
  root.querySelectorAll<HTMLButtonElement>("button[data-cut]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset["cut"] ?? "";
      const label = items.find((i) => i.health.cameraId === id)?.label ?? id;
      void cutPower(id, label);
    });
  });
}

async function cutPower(id: string, label: string): Promise<void> {
  if (busy) return;
  const ok = window.confirm(
    `Cut the power to camera ${label} for 30 seconds? Its picture will be gone for about two minutes while it restarts. Only do this if the picture is needed off air or the camera is stuck.`
  );
  if (!ok) return;
  busy = true;
  try {
    const res = await fetch(resolveApiUrl(`/api/v1/cameras/${encodeURIComponent(id)}/power-cycle`), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ offMs: CUT_OFF_MS }),
    });
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    const msg = res.ok ? `Power cut for camera ${label}.` : body?.error?.message ?? `Power cut failed (HTTP ${res.status}).`;
    window.alert(msg);
  } catch {
    window.alert(`Power cut for camera ${label} could not be sent. Check the connection to the gateway.`);
  } finally {
    busy = false;
    void poll();
  }
}

async function poll(): Promise<void> {
  try {
    const listRes = await fetch(resolveApiUrl("/api/v1/cameras"));
    if (!listRes.ok) return;
    const list = (await listRes.json()) as { items?: CameraListItem[] };
    const cams = list.items ?? [];
    const views = await Promise.all(
      cams.map(async (cam) => {
        try {
          const res = await fetch(resolveApiUrl(`/api/v1/cameras/${encodeURIComponent(cam.id)}/health`));
          if (!res.ok) return null;
          const health = (await res.json()) as CameraHealthView;
          return { label: cam.label ?? cam.name ?? cam.id, health };
        } catch {
          return null;
        }
      })
    );
    render(
      views.filter((v): v is { label: string; health: CameraHealthView } => v !== null && v.health.state === "frozen")
    );
  } catch {
    // Gateway unreachable: keep the last notice rather than hide a frozen camera.
  }
}

/** Starts the frozen-camera notice. Safe to call once at start-up on every page. */
export function startFrozenNotice(): void {
  if (root || typeof document === "undefined") return;
  root = document.createElement("div");
  root.id = "frozen-notice";
  root.className = "fixed top-20 left-1/2 -translate-x-1/2 w-[min(94vw,760px)] z-[60] hidden space-y-2";
  document.body.appendChild(root);
  void poll();
  timer = window.setInterval(() => void poll(), POLL_MS);
}

export function stopFrozenNotice(): void {
  if (timer !== null) window.clearInterval(timer);
  timer = null;
  root?.remove();
  root = null;
}
