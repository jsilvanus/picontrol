import "./styles.css";
import { initAtemView, setAtemActive } from "./atem";
import { initGraphicsTab } from "./graphics-tab";
import { bindBackdropDismiss } from "./dialog-dismiss";
import { initQuickOptions } from "./quick-options";
import { initCompositeTab, setCompositeContext } from "./composite-tab";
import { initVoiceTab, setVoiceTabActive } from "./voice-tab";
import { initRendererTab, openRendererPath, rendererPath, setRendererTabActive } from "./renderer-tab";
import { tabFromPath, tabPath } from "./page-address";
import { initYoutubeTab, setYoutubeTabActive, submitAdHocBroadcast, executeStopBroadcast } from "./youtube-tab";
import { initTallyTab, setTallyTabActive, sendDirectorCue } from "./tally-tab";
import { initRadioTab, setRadioTabActive } from "./radio-tab";
import { initSoundTab, setSoundTabActive, handlePisoundTelemetry } from "./sound-tab";
import { dspRightsFor } from "./dsp-logic";
import { handleDspValue, setDspRights } from "./dsp-page";
import { initTimerTab, setTimerTabActive } from "./timer-tab";
import { initRulesTab, setRulesTabActive } from "./rules-tab";
import { initDetect } from "./detect";
import { initVenueMap, openVenueMap } from "./venue-map";
import {
  BOTTOM_BAR_ECOSYSTEM_TABS,
  BOTTOM_BAR_LABELS,
  BOTTOM_BAR_LOCKED,
  BOTTOM_BAR_STORAGE_KEY,
  BOTTOM_BAR_TABS,
  inBottomBar,
  parseBottomBar,
  setBottomTab,
  type BottomBarTab
} from "./bottom-bar";
import { isOutsideLan, resolveApiUrl, resolveGatewayBaseUrl, setOutsideLan, setRuntimeGatewayBase } from "./config";
import { currentRunId, openRunPage } from "./run-page";
import { renderStatusTab, setStatusTabActive, refreshStatusTelemetry } from "./status-tab";
import { startFrozenNotice } from "./frozen-notice";
import { refusedCommandText } from "./command-error";
import { applyModuleVisibility, fetchServerModules, chooseUiBackend, ensureUiSession, installCredentialedFetch, registerPinPromptHandler, type UiSessionInfo } from "./ui-access";

// Global Fetch Interceptor for Gateway URL Routing & Authentication
let activeUiBase: string | null = null;
let relayMode = false;
const originalFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  let target: RequestInfo | URL = input;
  if (typeof input === "string") {
    if (input.startsWith("/api/") || input.startsWith("/multiview") || input.startsWith("/pipgm")) {
      target = resolveApiUrl(input);
    }
  } else if (input instanceof URL) {
    if (input.pathname.startsWith("/api/") || input.pathname.startsWith("/multiview") || input.pathname.startsWith("/pipgm")) {
      target = resolveApiUrl(input.pathname + input.search + input.hash);
    }
  }

  const token = localStorage.getItem("pimatrix_auth_token");
  if (token) {
    init = init || {};
    const headers = new Headers(init.headers || {});
    if (!headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    init.headers = headers;
  }
  const targetUrl = typeof target === "string" ? target : target instanceof URL ? target.href : target.url;
  if (activeUiBase && targetUrl.startsWith(activeUiBase)) {
    init = { credentials: "include", ...(init || {}) };
  }
  const response = await originalFetch(target, init);
  if (response.status === 401) {
    const urlStr = typeof target === "string" ? target : target instanceof URL ? target.href : target.url;
    if (!urlStr.includes("/api/v1/auth/verify")) {
      // An empty base is a real base (same origin), so only "not picked yet" skips the prompt.
      if (activeUiBase !== null && !urlStr.includes("/ui/api/")) {
        void ensureUiSession(activeUiBase);
      }
    }
  }
  return response;
};

import type {
  CameraSnapshot,
  EffectsPipeline,
  EcosystemComponent,
  EcosystemStatus,
  FrontendInitialState,
  FrontendTabId,
  MatrixRouteState,
  OutputSnapshot,
  PiPgmPipelineSnapshot,
  RtspOutState,
  SourceId,
  SourceItem
} from "./types.js";

let composeKeyColor = "#00ff00";

const DIRECT_HDMI_SOURCES = new Set(["hama", "rtmp1", "rtmp2", "PiPGM1", "PiPGM2", "compose1"]);
const DIRECT_HDMI_SOURCE_LIST: SourceId[] = ["hama", "rtmp1", "rtmp2", "PiPGM1", "PiPGM2", "compose1"];
const AUX_CAMERA_SOURCE_LIST: SourceId[] = ["cam1", "cam2", "cam3"];
const AUX_SOURCE_LIST: SourceId[] = ["cam1", "cam2", "cam3", "PiPGM3"];
// NOTE: Future `hama2` source will be added alongside `hama` so we can route uncropped `hama`
// to one destination and cropped `hama2` to another output independently.

const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};

const SOURCE_LABELS: Record<string, string> = {
  hama: "hama",
  // hama2: "hama 2 (crop)", // Planned duplicate Hama capture pipeline
  rtmp1: "rtmp1",
  rtmp2: "rtmp2",
  PiPGM1: "pipgm 1",
  PiPGM2: "pipgm 2",
  PiPGM3: "pipgm 3",
  compose1: "compose 1",
  cam1: viteEnv.VITE_CAM1_NAME?.trim() || "cam1",
  cam2: viteEnv.VITE_CAM2_NAME?.trim() || "cam2",
  cam3: viteEnv.VITE_CAM3_NAME?.trim() || "cam3",
  multiview: "multiview"
};

function getCameraDisplayName(camId: "cam1" | "cam2" | "cam3"): string {
  const fromCam = camerasMap.get(camId)?.label?.trim();
  if (fromCam) return fromCam;
  const fromSrc = sourcesMap.get(camId)?.label?.trim();
  if (fromSrc) return fromSrc;
  const envVal =
    camId === "cam1"
      ? viteEnv.VITE_CAM1_NAME
      : camId === "cam2"
        ? viteEnv.VITE_CAM2_NAME
        : viteEnv.VITE_CAM3_NAME;
  if (envVal?.trim()) return envVal.trim();
  return camId === "cam1" ? "Camera 1" : camId === "cam2" ? "Camera 2" : "Camera 3";
}

function syncCameraLabelsFromEnvAndBackend(): void {
  for (const camId of ["cam1", "cam2", "cam3"] as const) {
    const label = getCameraDisplayName(camId);
    // If custom env name was provided (not default "Camera N"), use it in SOURCE_LABELS too
    const defaultLabel = camId === "cam1" ? "Camera 1" : camId === "cam2" ? "Camera 2" : "Camera 3";
    if (label && label !== defaultLabel) {
      SOURCE_LABELS[camId] = label;
    }
    const rtspBtn = document.querySelector<HTMLButtonElement>(`.rtsp-choice-btn[data-rtsp="${camId}"]`);
    if (rtspBtn) {
      rtspBtn.textContent = SOURCE_LABELS[camId] || camId;
    }
  }
}

const MATRIX_INPUT_NAMES: Record<number, string> = {
  1: "LUKUPULPETTI (Lectern)",
  2: "RÄKKI (Operator PC)",
  3: "PI 1 (PiPGM 1)",
  4: "PI 2 (PiPGM 2)"
};

const MATRIX_DEST_NAMES: Record<number, string> = {
  1: "Videotykki 1 (Vasen)",
  2: "Videotykki 2 (Oikea)",
  3: "(none currently)",
  4: "(none currently)",
  5: "Videomikseri"
};

const DEFAULT_PRESET_NAMES: Record<string, Record<number, string>> = {
  cam1: {
    1: "Pulpit",
    2: "Altar",
    3: "Organ",
    4: "Choir",
    5: "Lectern",
    6: "Wide Hall"
  },
  cam2: {
    1: "Pastor Close",
    2: "Communion",
    3: "Baptismal",
    4: "Band Wide",
    5: "Aisle Center",
    6: "Sanctuary"
  }
};

// Application State
let activeTab: FrontendTabId = "outputs";
const sourcesMap = new Map<string, SourceItem>();
const outputsMap = new Map<string, OutputSnapshot>();
const effectsMap = new Map<string, EffectsPipeline>();
const camerasMap = new Map<string, CameraSnapshot>();
const pipgmMap = new Map<string, PiPgmPipelineSnapshot>();
let multiviewLayout: "auto" | "landscape" | "portrait" = "landscape";
let matrixState: MatrixRouteState = {
  locked: false,
  routes: { 1: 1, 2: 2, 3: null, 4: null, 5: 2 }
};
let rtspOut: RtspOutState = {
  sourceId: "rtmp1",
  layout: "landscape",
  url: "rtsp://pimatrix.local:554/live",
  streaming: false,
  quality: "full",
  resolution: "1920x1080",
  bitrateKbps: 6200
};

// UI interactive state
let auxModalTargetOutput: 1 | 2 = 1;
let selectedCameraId: "cam1" | "cam2" = "cam1";
let camFocusMode: "dual" | "cam1" | "cam2" = "dual";
let savePresetMode = false;
let thumbCaptureMode = false;
let autoSweepingThumbs = false;
let presetDisplayMode: "name" | "number" | "thumb" = "name";
let ptzSpeed = 12;
const activePresetByCam: Record<"cam1" | "cam2", number> = { cam1: 1, cam2: 1 };

let toastTimer: ReturnType<typeof setTimeout> | null = null;

function showToast(msg: string): void {
  const toast = document.getElementById("toast");
  const text = document.getElementById("toast-text");
  if (!toast || !text) return;
  text.textContent = msg;
  toast.classList.remove("opacity-0", "translate-y-2");
  toast.classList.add("opacity-100", "translate-y-0");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("opacity-100", "translate-y-0");
    toast.classList.add("opacity-0", "translate-y-2");
  }, 2400);
}

// Generate an SVG data-URL picture for "Not Connected" camera state
function buildNotConnectedDataUrl(camLabel: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360" width="640" height="360">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#221e1b"/>
        <stop offset="100%" stop-color="#14110f"/>
      </linearGradient>
    </defs>
    <rect width="640" height="360" fill="url(#bg)"/>
    <g stroke="#38322e" stroke-width="1" opacity="0.4">
      <line x1="0" y1="120" x2="640" y2="120"/>
      <line x1="0" y1="240" x2="640" y2="240"/>
      <line x1="213" y1="0" x2="213" y2="360"/>
      <line x1="426" y1="0" x2="426" y2="360"/>
    </g>
    <circle cx="320" cy="145" r="42" fill="#2c2623" stroke="#534b45" stroke-width="2"/>
    <path d="M302 133 h24 a4 4 0 0 1 4 4 v16 a4 4 0 0 1 -4 4 h-24 a4 4 0 0 1 -4 -4 v-16 a4 4 0 0 1 4 -4 z M330 140 l12 -7 v24 l-12 -7 z" fill="none" stroke="#9c928b" stroke-width="2.5" stroke-linejoin="round"/>
    <line x1="294" y1="122" x2="346" y2="168" stroke="#ef4444" stroke-width="3" stroke-linecap="round"/>
    <text x="320" y="218" text-anchor="middle" fill="#e7ded8" font-family="JetBrains Mono, monospace" font-size="16" font-weight="700" letter-spacing="2">${camLabel} • NOT CONNECTED</text>
    <text x="320" y="242" text-anchor="middle" fill="#9c928b" font-family="Inter, sans-serif" font-size="12">MediaMTX preview feed offline — press Receive</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// Generate a snapshot thumbnail SVG data-URL when capturing a preset thumbnail
function generatePresetThumbnailDataUrl(
  camId: "cam1" | "cam2",
  presetId: number,
  presetName: string,
  pos: { pan: number; tilt: number; zoom: number }
): string {
  const hue = camId === "cam1" ? 268 : 25;
  const accent = camId === "cam1" ? "#6d28d9" : "#8f4c00";
  const offsetX = Math.max(-80, Math.min(80, Math.round(pos.pan / 15)));
  const offsetY = Math.max(-40, Math.min(40, Math.round(-pos.tilt / 15)));
  const timestamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" width="320" height="180">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="hsl(${hue}, 38%, 22%)"/>
        <stop offset="100%" stop-color="hsl(${hue}, 30%, 12%)"/>
      </linearGradient>
    </defs>
    <rect width="320" height="180" fill="url(#g)"/>
    <g transform="translate(${offsetX}, ${offsetY})" opacity="0.35">
      <rect x="80" y="35" width="160" height="100" rx="8" fill="none" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="4 4"/>
      <circle cx="160" cy="85" r="24" fill="none" stroke="#ffffff" stroke-width="1.5"/>
      <line x1="160" y1="50" x2="160" y2="120" stroke="#ffffff" stroke-width="1"/>
      <line x1="125" y1="85" x2="195" y2="85" stroke="#ffffff" stroke-width="1"/>
    </g>
    <rect x="8" y="8" width="64" height="20" rx="4" fill="${accent}"/>
    <text x="40" y="22" text-anchor="middle" fill="#ffffff" font-family="JetBrains Mono, monospace" font-size="11" font-weight="700">${camId.toUpperCase()} #${presetId}</text>
    <text x="160" y="94" text-anchor="middle" fill="#ffffff" font-family="Inter, sans-serif" font-size="15" font-weight="700">${presetName}</text>
    <text x="160" y="114" text-anchor="middle" fill="#d3bbff" font-family="JetBrains Mono, monospace" font-size="10">P:${pos.pan} T:${pos.tilt} Z:${pos.zoom}</text>
    <text x="310" y="170" text-anchor="end" fill="#cbd5e1" font-family="JetBrains Mono, monospace" font-size="9">SNAP ${timestamp}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// ============================================================================
// Ecosystem & Conditional UI State
// ============================================================================
let latestEcosystem: EcosystemStatus | null = null;
let bottomBarPrefs: BottomBarTab[] = parseBottomBar(localStorage.getItem(BOTTOM_BAR_STORAGE_KEY));

/** Shows each bottom-bar button that the user chose and that is in use (for the ecosystem-managed modules). */
function applyBottomBarVisibility(): void {
  const inUse = latestEcosystem?.inUseTabs ?? null;
  for (const tab of BOTTOM_BAR_TABS) {
    const navEl = document.getElementById("nav-" + tab);
    if (!navEl) continue;
    const managed = (BOTTOM_BAR_ECOSYSTEM_TABS as readonly string[]).includes(tab);
    const inUseOk = !managed || inUse === null || inUse.includes(tab);
    const show = inBottomBar(bottomBarPrefs, tab) && inUseOk;
    navEl.classList.toggle("hidden", !show);
    navEl.classList.toggle("flex", show);
  }
}

/** Checkboxes in the More sheet: one per bottom-bar module. Built from constants only. */
function renderBottomBarSettings(): void {
  const host = document.getElementById("bottom-bar-settings");
  if (!host) return;
  const rows = BOTTOM_BAR_TABS.map((tab) => {
    const locked = (BOTTOM_BAR_LOCKED as readonly string[]).includes(tab);
    const checked = inBottomBar(bottomBarPrefs, tab) ? "checked" : "";
    return `<label class="flex items-center justify-between gap-2 py-1 text-[12px] text-on-surface">
        <span>${BOTTOM_BAR_LABELS[tab]}${locked ? " (always)" : ""}</span>
        <input type="checkbox" data-bottom-tab="${tab}" ${checked} ${locked ? "disabled" : ""} class="accent-primary">
      </label>`;
  }).join("");
  host.innerHTML = `<p class="font-label-sm text-[10px] uppercase text-on-surface-variant">Bottom bar</p>${rows}
      <p class="text-[10px] text-on-surface-variant">Modules not chosen here stay under More.</p>`;
}

function initBottomBarSettings(): void {
  const host = document.getElementById("bottom-bar-settings");
  renderBottomBarSettings();
  applyBottomBarVisibility();
  host?.addEventListener("change", (event: Event) => {
    const input = event.target as HTMLInputElement | null;
    const tab = input?.dataset.bottomTab;
    if (!input || !tab) return;
    bottomBarPrefs = setBottomTab(bottomBarPrefs, tab, input.checked);
    localStorage.setItem(BOTTOM_BAR_STORAGE_KEY, JSON.stringify(bottomBarPrefs));
    applyBottomBarVisibility();
    renderBottomBarSettings();
  });
}
let serverModules: string[] | null = null;

export function applyEcosystemVisibility(eco: EcosystemStatus): void {
  latestEcosystem = eco;

  // 1. Bottom bar: the user's choice, and the ecosystem's in-use state for the managed modules
  applyBottomBarVisibility();


  // 2. Header ecosystem badge
  const ecoDot = document.getElementById("ecosystem-dot");
  const ecoText = document.getElementById("ecosystem-status-text");
  const count = eco.activePlugins?.length ?? 0;
  if (ecoText) {
    ecoText.textContent = `${count} Active`;
  }
  if (ecoDot) {
    ecoDot.className = "w-2 h-2 rounded-full " + (count > 0 ? "bg-emerald-500 animate-pulse" : "bg-amber-500");
  }

  // 3. More destinations / All Applications modal tiles
  const compMap: Record<string, string> = {
    sound: "pisound",
    radio: "radioRelay",
    youtube: "pitube",
    inputs: "pimatrix",
    cameras: "cameras",
    voice: "pivoice",
    renderer: "piprogram"
  };

  for (const [tabKey, compKey] of Object.entries(compMap)) {
    const comp = eco.components?.[compKey];
    const isCompActive = comp?.inUse ?? eco.inUseTabs.includes(tabKey);
    const badge = document.getElementById("more-badge-" + tabKey);
    if (badge) {
      badge.className = "w-2 h-2 rounded-full absolute top-2.5 right-2.5 " + (isCompActive ? "bg-emerald-500" : "bg-slate-400");
      badge.title = isCompActive ? `${comp?.name || tabKey}: Active / In Use` : `${comp?.name || tabKey}: Standby / Inactive`;
    }
    const tile = document.getElementById("more-tile-" + tabKey);
    if (tile) {
      tile.classList.toggle("opacity-60", !isCompActive);
    }
  }

  // The open page stays open when its service is idle or down: its address must work, and the page itself tells the state.
  if (activeTab === "status") renderStatusTab(latestEcosystem, serverModules);
}

export async function triggerEcosystemProbe(): Promise<void> {
  const btn = document.getElementById("more-probe-btn");
  if (btn) btn.classList.add("opacity-50");
  try {
    const res = await fetch("/api/v1/ecosystem/probe", { method: "POST" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as EcosystemStatus;
    applyEcosystemVisibility(data);
    void refreshStatusTelemetry();
    showToast(`Ecosystem probed: ${data.activePlugins.length} services active`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    showToast(`Probe failed: ${msg}`);
  } finally {
    if (btn) btn.classList.remove("opacity-50");
  }
}

// ============================================================================
// Navigation & Header State
// ============================================================================
function switchTab(tab: FrontendTabId, pushUrl = true): void {
  activeTab = tab;
  // The timers, rules and tally lights share one page (the "rules" tab). The old "timer" and "tally" tabs open it.
  if (tab === "timer" || tab === "tally") tab = "rules";
  const tabs: FrontendTabId[] = ["outputs", "inputs", "cameras", "youtube", "voice", "radio", "renderer", "sound", "status", "rules"];
  for (const t of tabs) {
    const panel = document.getElementById("tab-" + t);
    const nav = document.getElementById("nav-" + t);
    if (panel) {
      panel.classList.toggle("active", t === tab);
    }
    if (nav) {
      if (t === tab) {
        nav.className =
          "flex flex-col items-center justify-center min-w-[54px] sm:min-w-[72px] h-11 px-1 rounded-lg bg-primary text-on-primary shadow-sm transition-all active:scale-95";
      } else {
        nav.className =
          "flex flex-col items-center justify-center min-w-[54px] sm:min-w-[72px] h-11 px-1 rounded-lg text-on-surface-variant hover:bg-surface-container-high transition-all active:scale-95";
      }
    }
  }

  const moreBtn = document.getElementById("nav-more");
  const moreLabel = document.getElementById("nav-more-label");
  // A tab that is not on the bottom bar is reached through More, and More shows that tab's name.
  const isOverflowTab = (BOTTOM_BAR_TABS as readonly string[]).includes(tab) && !inBottomBar(bottomBarPrefs, tab as BottomBarTab);
  if (moreBtn) {
    if (isOverflowTab) {
      moreBtn.className = "flex flex-col items-center justify-center min-w-[54px] sm:min-w-[72px] h-11 px-1 rounded-lg bg-primary text-on-primary shadow-sm transition-all active:scale-95";
      if (moreLabel) {
        moreLabel.textContent = BOTTOM_BAR_LABELS[tab as BottomBarTab];
      }
    } else {
      moreBtn.className = "flex flex-col items-center justify-center min-w-[54px] sm:min-w-[72px] h-11 px-1 rounded-lg text-on-surface-variant hover:bg-surface-container-high active:scale-95";
      if (moreLabel) moreLabel.textContent = "More";
    }
  }

  const icon = document.getElementById("header-icon");
  const title = document.getElementById("header-title");
  const subtitle = document.getElementById("header-subtitle");
  const lockBtn = document.getElementById("lockToggleBtn");

  if (lockBtn) {
    lockBtn.classList.toggle("hidden", tab !== "inputs");
    lockBtn.classList.toggle("flex", tab === "inputs");
  }

  if (tab === "outputs") {
    if (icon) icon.textContent = "crop_free";
    if (title) title.textContent = "PiMatrix";
    if (subtitle) subtitle.textContent = "Pi Outputs";
  } else if (tab === "inputs") {
    if (icon) icon.textContent = "settings_input_component";
    if (title) title.textContent = "Matrix Routing";
    if (subtitle) subtitle.textContent = "Atlona 4x4 Switcher";
  } else if (tab === "cameras") {
    if (icon) icon.textContent = "videocam";
    if (title) title.textContent = "Video";
    if (subtitle) subtitle.textContent = "Cameras, Presets & ATEM";
  } else if (tab === "youtube") {
    if (icon) icon.textContent = "smart_display";
    if (title) title.textContent = "YouTube Live";
    if (subtitle) subtitle.textContent = "pitube Broadcast & Confidence Monitor";
  } else if (tab === "voice") {
    if (icon) icon.textContent = "record_voice_over";
    if (title) title.textContent = "Voice";
    if (subtitle) subtitle.textContent = "pivoice capture, transcription and captions";
  } else if (tab === "radio") {
    if (icon) icon.textContent = "radio";
    if (title) title.textContent = "Web Radio";
    if (subtitle) subtitle.textContent = "Web Radio Relay Transmission";
  } else if (tab === "renderer") {
    if (icon) icon.textContent = "layers";
    if (title) title.textContent = "Content";
    if (subtitle) subtitle.textContent = "piprogram feeds, playlists and library";
  } else if (tab === "sound") {
    if (icon) icon.textContent = "tune";
    if (title) title.textContent = "Äänimikseri";
    if (subtitle) subtitle.textContent = "Sali & Striimi Mikseri (London BLU-100)";
  } else if (tab === "rules") {
    if (icon) icon.textContent = "rule";
    if (title) title.textContent = "Events";
    if (subtitle) subtitle.textContent = "PiTimer schedules, event rules, tally lights and audit log";
  } else if (tab === "status") {
    if (icon) icon.textContent = "monitoring";
    if (title) title.textContent = "System Status";
    if (subtitle) subtitle.textContent = "FPS Budget, CPU/Memory, Connections & Modules";
  }

  updateAtemPolling();
  setYoutubeTabActive(tab === "youtube");
  setTallyTabActive(tab === "rules");
  setVoiceTabActive(tab === "voice");
  setRendererTabActive(tab === "renderer");
  setRadioTabActive(tab === "radio");
  setSoundTabActive(tab === "sound");
  setTimerTabActive(tab === "rules");
  setRulesTabActive(tab === "rules");
  setStatusTabActive(tab === "status");
  if (tab === "status") renderStatusTab(latestEcosystem, serverModules);

  if (pushUrl && window.history && window.history.replaceState) {
    window.history.replaceState(null, "", tab === "renderer" ? rendererPath() : tabPath(tab));
  }
}

// ============================================================================
// Tab 1: Outputs & Input-Specific FTB / Mute
// ============================================================================
function getEffectiveOutputSource(outputNum: 1 | 2): string {
  const outputId = outputNum === 1 ? "hdmi0" : "hdmi1";
  const out = outputsMap.get(outputId);
  const src = out?.observedSource || out?.desiredSource;
  if (src) return src;
  return outputNum === 1 ? "PiPGM1" : "rtmp1";
}

/** Cameras, RTMP and PiPGM inputs that are not delivering a picture: routing them waits ~30 s and fails, so they are greyed out. */
/** Output/source pairs ("1:rtmp1") whose route request is still in flight; their row flashes until the toast. */
const routingPending = new Set<string>();

function isSourceOffline(src: string): boolean {
  return /^(cam\d+|rtmp\d+|PiPGM\d+)$/.test(src) && sourcesMap.get(src)?.state === "unavailable";
}

function isSourceFtb(sourceId: string): boolean {
  if (!sourceId || sourceId === "multiview") return false;
  const fx = effectsMap.get(sourceId);
  if (fx && typeof fx.fadeToBlack === "boolean") return fx.fadeToBlack;
  const p = pipgmMap.get(sourceId);
  if (p) return p.fadeToBlack === true;
  return false;
}

function isSourceMuted(sourceId: string): boolean {
  if (!sourceId || sourceId === "multiview") return false;
  const fx = effectsMap.get(sourceId);
  if (fx && typeof fx.muted === "boolean") return fx.muted;
  const p = pipgmMap.get(sourceId);
  if (p) return !p.audioEnabled;
  return false;
}

function isSourceCropped(sourceId: string): boolean {
  if (!sourceId || sourceId === "multiview") return false;
  const fx = effectsMap.get(sourceId);
  return Boolean(fx?.crop?.enabled);
}

function getSourceCropAspect(sourceId: string): string {
  const fx = effectsMap.get(sourceId);
  return fx?.crop?.aspectRatio || "16:9";
}

function renderOutputsTab(): void {
  renderHdmiColumn(1);
  renderHdmiColumn(2);
  renderAuxModalCameras();
  renderRoutedToBadges();
  renderRtspSection();
  if (activeCropSourceId) {
    renderCropModal();
  }
}

// Helper to build a single input row with:
// - Left main button: tap to route, long-press (or right-click) to open Cropper
// - Right inline buttons: Mute button + FTB button (both live indicators & pre-activation toggles)
function buildInputRowWithInlineControls(
  outputNum: 1 | 2,
  src: SourceId,
  isSelected: boolean,
  customLabel?: string,
  onSelectExpr?: string
): string {
  const label = customLabel || SOURCE_LABELS[src] || src;
  const srcFtb = isSourceFtb(src);
  const srcMuted = isSourceMuted(src);
  const srcCropped = isSourceCropped(src);
  const cropRatio = getSourceCropAspect(src);
  const selectCall = onSelectExpr || `selectHdmiSource(${outputNum}, '${src}')`;
  // compose1 is a slide-only key page: no video or audio, so no mute/FTB; hold opens the Composite tab.
  const isCompose = src === "compose1";

  const offline = !isSelected && isSourceOffline(src);
  const routing = routingPending.has(`${outputNum}:${src}`);
  const rowBg = routing
    ? "bg-primary/30 text-on-surface border-primary animate-pulse"
    : offline
    ? "bg-surface-container-low text-on-surface-variant border-outline-variant/15 opacity-50"
    : isSelected
    ? "bg-primary text-on-primary shadow-sm border-primary"
    : "bg-surface-container-high hover:bg-surface-container-highest text-on-surface border-outline-variant/25 shadow-xs";

  const muteBtnClass = srcMuted
    ? "bg-tertiary text-on-tertiary shadow-xs"
    : isSelected
      ? "bg-black/20 hover:bg-black/30 text-on-primary/80"
      : "bg-surface-container hover:bg-surface-container-lowest text-on-surface-variant";

  const ftbBtnClass = srcFtb
    ? "bg-error text-on-error shadow-xs animate-pulse"
    : isSelected
      ? "bg-black/20 hover:bg-error hover:text-on-error text-on-primary/85"
      : "bg-surface-container hover:bg-error/20 text-on-surface-variant hover:text-error";

  const cropBadgeHtml = srcCropped
    ? `<span class="px-1 py-0.2 rounded text-[8px] font-bold ${isSelected ? "bg-white/25 text-on-primary" : "bg-primary/15 text-primary"}">${cropRatio}</span>`
    : "";

  return `
    <div class="hdmi${outputNum}-row flex items-center gap-1 w-full h-8 p-0.5 rounded-lg border transition-all ${rowBg}" data-source="${src}">
      <button
        type="button"
        data-crop-source="${src}"
        onclick="${selectCall}"
        oncontextmenu="event.preventDefault(); openSourceCropModal('${src}')"
        ${offline ? "disabled" : ""}
        title="${offline ? `${label.toUpperCase()} is offline (no picture)` : `Tap to route ${label.toUpperCase()} • Hold to open Cropper`}"
        class="hdmi${outputNum}-btn flex-1 h-full px-1.5 rounded-md font-label-md text-[11px] uppercase ${isSelected ? "font-bold" : "font-semibold"} text-left flex items-center justify-between min-w-0 active:scale-[0.98] transition-all"
      >
        <span class="truncate flex items-center gap-1">
          ${isSelected ? '<span class="material-symbols-outlined text-[12px]">radio_button_checked</span>' : ""}
          <span>${label}</span>
          ${offline ? '<span class="text-[8px] font-bold normal-case opacity-80">offline</span>' : ""}
        </span>
        <span class="flex items-center gap-1 flex-shrink-0">${cropBadgeHtml}</span>
      </button>
      <div class="flex items-center gap-0.5 pr-0.5 flex-shrink-0">
        ${isCompose
          ? `<button
          type="button"
          disabled
          title="COMPOSE 1 is always muted (slide only, no audio)"
          class="w-6 h-6 rounded flex items-center justify-center bg-tertiary text-on-tertiary opacity-70 cursor-not-allowed"
        >
          <span class="material-symbols-outlined text-[13px]">volume_off</span>
        </button>`
          : `<button
          type="button"
          onclick="event.stopPropagation(); toggleInputEffect('${src}', 'mute')"
          title="${srcMuted ? "Unmute" : "Mute"} ${label.toUpperCase()} (can pre-mute before activating)"
          class="w-6 h-6 rounded flex items-center justify-center transition-all active:scale-90 ${muteBtnClass}"
        >
          <span class="material-symbols-outlined text-[13px]">${srcMuted ? "volume_off" : "volume_up"}</span>
        </button>`}
        <button
          type="button"
          onclick="event.stopPropagation(); toggleInputEffect('${src}', 'ftb')"
          title="${isCompose ? (srcFtb ? "Disable FTB on" : "Fade to the key colour:") : srcFtb ? "Disable FTB on" : "Pre-FTB / Fade to Black"} ${label.toUpperCase()}"
          ${isCompose && srcFtb ? `style="background:${composeKeyColor};color:#000"` : ""}
          class="px-1.5 h-6 rounded font-label-sm text-[9px] font-bold uppercase flex items-center justify-center transition-all active:scale-90 ${isCompose && srcFtb ? "animate-pulse" : ftbBtnClass}"
        >
          FTB
        </button>
      </div>
    </div>
  `;
}

function renderHdmiColumn(outputNum: 1 | 2): void {
  const activeSource = getEffectiveOutputSource(outputNum);
  const activeLabel = document.getElementById(`hdmi${outputNum}-active-label`);
  const ftbPill = document.getElementById(`hdmi${outputNum}-ftb-pill`);
  const cropPill = document.getElementById(`hdmi${outputNum}-crop-pill`);
  const inputsListEl = document.getElementById(`hdmi${outputNum}-inputs-list`);
  const auxContainerEl = document.getElementById(`hdmi${outputNum}-aux-container`);

  const friendlyName = SOURCE_LABELS[activeSource] || activeSource || "--";
  if (activeLabel) activeLabel.textContent = friendlyName;

  const activeFtb = isSourceFtb(activeSource);
  const activeCropped = isSourceCropped(activeSource);

  if (ftbPill) {
    ftbPill.classList.toggle("hidden", !activeFtb);
  }
  if (cropPill) {
    cropPill.classList.toggle("hidden", !activeCropped);
    if (activeCropped) {
      cropPill.textContent = `CROP ${getSourceCropAspect(activeSource)}`;
    }
  }

  // Render direct inputs list with inline Mute & FTB buttons on the right
  if (inputsListEl) {
    inputsListEl.innerHTML = DIRECT_HDMI_SOURCE_LIST.map((src) =>
      buildInputRowWithInlineControls(outputNum, src, src === activeSource)
    ).join("");
    bindLongPressForCropInside(inputsListEl);
  }

  // Render Auxiliary container
  const isAuxSelected = Boolean(activeSource && !DIRECT_HDMI_SOURCES.has(activeSource));
  if (auxContainerEl) {
    if (isAuxSelected && activeSource !== "multiview") {
      // Active Aux camera (cam1, cam2, cam3): show inline Mute & FTB + button to switch Aux
      const auxSrc = activeSource as SourceId;
      auxContainerEl.innerHTML = `
        <div class="flex flex-col gap-1">
          ${buildInputRowWithInlineControls(
            outputNum,
            auxSrc,
            true,
            `Aux: ${friendlyName}`,
            `openAuxModal(${outputNum})`
          )}
        </div>
      `;
      bindLongPressForCropInside(auxContainerEl);
    } else if (isAuxSelected && activeSource === "multiview") {
      const suffix = multiviewLayout === "portrait" ? " (2x4)" : " (4x2)";
      auxContainerEl.innerHTML = `
        <button type="button" id="hdmi${outputNum}-aux-btn" class="w-full p-1.5 rounded-lg border border-primary bg-primary text-on-primary text-left active:scale-[0.98] transition-all flex flex-col gap-0.5 shadow-sm" onclick="openAuxModal(${outputNum})">
          <div class="flex items-center justify-between w-full">
            <span class="font-label-md text-[11px] font-bold text-on-primary uppercase flex items-center gap-1">
              <span class="material-symbols-outlined text-[13px]">grid_view</span>Aux: ${friendlyName}${suffix}
            </span>
            <span class="material-symbols-outlined text-[14px] text-on-primary">verified</span>
          </div>
          <span class="font-label-sm text-[9px] text-on-primary/80 leading-none">cam 1-3 • pipgm 3 • multiview</span>
        </button>
      `;
    } else {
      auxContainerEl.innerHTML = `
        <button type="button" id="hdmi${outputNum}-aux-btn" class="w-full p-1.5 rounded-lg border border-dashed border-primary/40 bg-surface-container hover:bg-surface-container-high text-left active:scale-[0.98] transition-all flex flex-col gap-0.5" onclick="openAuxModal(${outputNum})">
          <div class="flex items-center justify-between w-full">
            <span class="font-label-md text-[11px] font-bold text-primary uppercase flex items-center gap-1">
              <span class="material-symbols-outlined text-[13px]">tune</span>Auxiliary
            </span>
            <span class="material-symbols-outlined text-[14px] text-primary">touch_app</span>
          </div>
          <span class="font-label-sm text-[9px] text-on-surface-variant leading-none">cam 1-3 • pipgm 3 • multiview</span>
        </button>
      `;
    }
  }
}

function renderAuxModalCameras(): void {
  const listEl = document.getElementById("aux-modal-cam-list");
  if (!listEl) return;
  const activeSource = getEffectiveOutputSource(auxModalTargetOutput);

  const camRows = AUX_CAMERA_SOURCE_LIST.map((camId) =>
    buildInputRowWithInlineControls(
      auxModalTargetOutput,
      camId,
      activeSource === camId,
      SOURCE_LABELS[camId] || camId,
      `confirmAuxPick('${camId}')`
    )
  ).join("");

  const pipgm3Row = buildInputRowWithInlineControls(
    auxModalTargetOutput,
    "PiPGM3",
    activeSource === "PiPGM3",
    "pipgm 3",
    "confirmAuxPick('PiPGM3')"
  );

  listEl.innerHTML = `
    <div class="flex flex-col gap-1">
      <span class="font-label-sm text-[10px] uppercase tracking-wider font-bold text-on-surface-variant">PTZ Cameras</span>
      ${camRows}
    </div>
    <div class="flex flex-col gap-1 pt-1.5 border-t border-outline-variant/30">
      <div class="flex items-center justify-between">
        <span class="font-label-sm text-[10px] uppercase tracking-wider font-bold text-on-surface-variant">Auxiliary Programme</span>
        <span class="font-label-sm text-[9px] uppercase text-primary font-semibold">Usually Off</span>
      </div>
      ${pipgm3Row}
    </div>
  `;
  bindLongPressForCropInside(listEl);
}

function renderRoutedToBadges(): void {
  // Atlona Input 3 = Pi 1 (hdmi 0), Input 4 = Pi 2 (hdmi 1)
  for (const [outputNum, atlonaInput] of [
    [1, 3],
    [2, 4]
  ] as const) {
    const container = document.getElementById(`hdmi${outputNum}-routed-badges`);
    if (!container) continue;
    const dests: string[] = [];
    for (const [outStr, inNum] of Object.entries(matrixState.routes || {})) {
      const outNum = Number(outStr);
      if (outNum === 3 || outNum === 4) continue; // Unused
      if (inNum === atlonaInput && MATRIX_DEST_NAMES[outNum]) {
        dests.push(MATRIX_DEST_NAMES[outNum]);
      }
    }
    if (dests.length === 0) {
      container.innerHTML =
        '<span class="px-1.5 py-0.5 rounded bg-surface-container-high border border-outline-variant/30 text-on-surface-variant font-label-sm text-[9px] font-semibold leading-none">Unrouted</span>';
    } else {
      container.innerHTML = dests
        .map(
          (d) =>
            `<span class="px-1.5 py-0.5 rounded bg-surface-container-high border border-outline-variant/30 text-on-surface font-label-sm text-[9px] font-semibold leading-none">${d}</span>`
        )
        .join("");
    }
  }
}

async function selectHdmiSource(outputNum: 1 | 2, sourceId: string | null): Promise<void> {
  const outputId = outputNum === 1 ? "hdmi0" : "hdmi1";
  const pendingKey = sourceId ? `${outputNum}:${sourceId}` : "";
  if (pendingKey) {
    if (routingPending.has(pendingKey)) return;
    routingPending.add(pendingKey);
    renderOutputsTab();
  }
  try {
    const res = await fetch(`/api/v1/outputs/${outputId}/source`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sourceId })
    });
    if (res.ok) {
      const updated = (await res.json()) as OutputSnapshot;
      outputsMap.set(outputId, updated);
      renderOutputsTab();
      const label = sourceId ? SOURCE_LABELS[sourceId] || sourceId : "Cleared";
      showToast(`Pi ${outputNum} (hdmi ${outputNum - 1}) → ${label.toUpperCase()}`);
    } else {
      showToast(`Routing Pi ${outputNum} failed (${res.status})`);
    }
  } catch {
    showToast(`Failed to route Pi ${outputNum}`);
  } finally {
    if (pendingKey) {
      routingPending.delete(pendingKey);
      renderOutputsTab();
    }
  }
}

function openAuxModal(outputNum: 1 | 2): void {
  auxModalTargetOutput = outputNum;
  const label = document.getElementById("aux-target-label");
  if (label) label.textContent = `Assigning to Pi ${outputNum} (hdmi ${outputNum - 1})`;
  renderAuxModalCameras();
  const dialog = document.getElementById("aux-modal-overlay") as HTMLDialogElement | null;
  if (dialog && typeof dialog.showModal === "function") {
    if (!dialog.open) dialog.showModal();
  }
}

function closeAuxModal(): void {
  const dialog = document.getElementById("aux-modal-overlay") as HTMLDialogElement | null;
  if (dialog && dialog.open) {
    dialog.close();
  }
}

async function confirmAuxPick(
  sourceId: string | null,
  mvLayout?: "landscape" | "portrait"
): Promise<void> {
  if (sourceId === "multiview" && mvLayout) {
    try {
      const mvRes = await fetch("/api/v1/outputs/multiview/layout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ layout: mvLayout })
      });
      if (mvRes.ok) {
        multiviewLayout = mvLayout;
      }
    } catch {
      // ignore
    }
  }
  await selectHdmiSource(auxModalTargetOutput, sourceId);
  closeAuxModal();
}

async function toggleOutputInputControl(outputNum: 1 | 2, kind: "ftb" | "mute"): Promise<void> {
  const activeSource = getEffectiveOutputSource(outputNum);
  if (!activeSource || activeSource === "multiview") {
    showToast("Select a specific input source for FTB/Mute");
    return;
  }
  await toggleInputEffect(activeSource as SourceId, kind);
}

async function toggleInputEffect(sourceId: SourceId, kind: "ftb" | "mute"): Promise<void> {
  const endpoint =
    kind === "ftb"
      ? `/api/v1/sources/${encodeURIComponent(sourceId)}/effects/ftb`
      : `/api/v1/sources/${encodeURIComponent(sourceId)}/effects/mute`;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toggle: true })
    });
    if (res.ok) {
      const updated = (await res.json()) as EffectsPipeline;
      effectsMap.set(sourceId, updated);
      renderOutputsTab();
      const friendly = (SOURCE_LABELS[sourceId] || sourceId).toUpperCase();
      if (kind === "ftb") {
        showToast(`${friendly}: ${updated.fadeToBlack ? "FADED TO BLACK" : "LIVE (FTB OFF)"}`);
      } else {
        showToast(`${friendly}: ${updated.muted ? "AUDIO MUTED" : "AUDIO UNMUTED"}`);
      }
    }
  } catch {
    showToast(`Failed to update ${kind.toUpperCase()} for ${sourceId}`);
  }
}

// ============================================================================
// Crop & Effects Modal Outside Multiview (Long-press Output/Input + Drag View)
// ============================================================================
let activeCropSourceId: SourceId | null = null;

function buildSimulatedCropSceneSvg(sourceId: string): string {
  const label = (SOURCE_LABELS[sourceId] || sourceId).toUpperCase();
  const hue =
    sourceId === "hama"
      ? 210
      : sourceId.startsWith("rtmp")
        ? 160
        : sourceId.startsWith("cam")
          ? 268
          : 28;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" width="100%" height="100%" preserveAspectRatio="none">
    <defs>
      <linearGradient id="cbg-${sourceId}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="hsl(${hue}, 42%, 22%)"/>
        <stop offset="50%" stop-color="hsl(${hue}, 35%, 15%)"/>
        <stop offset="100%" stop-color="hsl(${hue}, 30%, 10%)"/>
      </linearGradient>
    </defs>
    <rect width="1920" height="1080" fill="url(#cbg-${sourceId})"/>
    <g stroke="rgba(255,255,255,0.14)" stroke-width="3">
      <line x1="640" y1="0" x2="640" y2="1080"/>
      <line x1="1280" y1="0" x2="1280" y2="1080"/>
      <line x1="0" y1="360" x2="1920" y2="360"/>
      <line x1="0" y1="720" x2="1920" y2="720"/>
      <rect x="240" y="135" width="1440" height="810" fill="none" stroke-dasharray="16 12"/>
      <circle cx="960" cy="540" r="220" fill="none" stroke="rgba(255,255,255,0.22)" stroke-width="4"/>
      <line x1="960" y1="260" x2="960" y2="820"/>
      <line x1="680" y1="540" x2="1240" y2="540"/>
    </g>
    <!-- Reference subject markers so user can clearly see what is inside the cropped region -->
    <rect x="700" y="210" width="520" height="660" rx="24" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.35)" stroke-width="4"/>
    <circle cx="960" cy="390" r="85" fill="rgba(255,255,255,0.2)"/>
    <path d="M810 680 C810 545 1110 545 1110 680 Z" fill="rgba(255,255,255,0.2)"/>
    <text x="960" y="810" text-anchor="middle" fill="#ffffff" font-family="JetBrains Mono, monospace" font-size="64" font-weight="800" letter-spacing="6">${label} FEED</text>
    <text x="120" y="110" fill="rgba(255,255,255,0.5)" font-family="JetBrains Mono, monospace" font-size="40">NW (0,0)</text>
    <text x="1800" y="110" text-anchor="end" fill="rgba(255,255,255,0.5)" font-family="JetBrains Mono, monospace" font-size="40">NE (1920,0)</text>
    <text x="120" y="1010" fill="rgba(255,255,255,0.5)" font-family="JetBrains Mono, monospace" font-size="40">SW (0,1080)</text>
    <text x="1800" y="1010" text-anchor="end" fill="rgba(255,255,255,0.5)" font-family="JetBrains Mono, monospace" font-size="40">SE (1920,1080)</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function ensureSourceEffects(sourceId: SourceId): EffectsPipeline {
  let fx = effectsMap.get(sourceId);
  if (!fx) {
    fx = {
      sourceId,
      crop: {
        enabled: false,
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
        sourceWidth: 1920,
        sourceHeight: 1080,
        aspectRatio: "16:9",
        lockedAspectRatio: false
      },
      rotation: 0,
      fadeToBlack: false,
      muted: false,
      ffmpegFilter: "null"
    };
    effectsMap.set(sourceId, fx);
  }
  return fx;
}

function openOutputCropModal(outputNum: 1 | 2): void {
  const src = getEffectiveOutputSource(outputNum);
  if (!src || src === "multiview") {
    showToast("Select a video input source to crop");
    return;
  }
  openSourceCropModal(src as SourceId);
}

function openSourceCropModal(sourceId: SourceId): void {
  activeCropSourceId = sourceId;
  setCompositeContext(sourceId);
  window.setCropDialogTab(sourceId === "compose1" ? "composite" : "crop");
  ensureSourceEffects(sourceId);
  renderCropModal();
  const dialog = document.getElementById("crop-modal-overlay") as HTMLDialogElement | null;
  if (dialog && typeof dialog.showModal === "function") {
    if (!dialog.open) dialog.showModal();
  }
  // Re-render after modal layout settles so clientWidth/clientHeight of the upper preview are accurate
  requestAnimationFrame(() => renderCropModal());
}

function closeCropModal(): void {
  const dialog = document.getElementById("crop-modal-overlay") as HTMLDialogElement | null;
  if (dialog && dialog.open) {
    dialog.close();
  }
  window.setCropDialogTab("crop");
  setCompositeContext(null);
  activeCropSourceId = null;
}

function renderCropModal(): void {
  if (!activeCropSourceId) return;
  const fx = ensureSourceEffects(activeCropSourceId);
  const crop = fx.crop;
  const sw = crop.sourceWidth || 1920;
  const sh = crop.sourceHeight || 1080;
  const cw = Math.max(32, crop.width || sw);
  const ch = Math.max(32, crop.height || sh);
  const cx = Math.max(0, Math.min(sw - cw, crop.x || 0));
  const cy = Math.max(0, Math.min(sh - ch, crop.y || 0));

  const friendly = (SOURCE_LABELS[activeCropSourceId] || activeCropSourceId).toUpperCase();
  const titleEl = document.getElementById("crop-dialog-title");
  const zoomedBadge = document.getElementById("crop-zoomed-badge");
  const coordsEl = document.getElementById("crop-coords-readout");
  const rectEl = document.getElementById("crop-interactive-rect");
  const rectTag = document.getElementById("crop-rect-tag");
  const lockIcon = document.getElementById("crop-lock-aspect-icon");
  const lockLabel = document.getElementById("crop-lock-aspect-label");

  if (titleEl) {
    titleEl.textContent = `Crop & Effects: ${friendly}`;
  }
  if (zoomedBadge) {
    zoomedBadge.textContent = `${crop.aspectRatio}${crop.enabled ? " [ACTIVE]" : " [FULL]"} • ${cw}x${ch}`;
  }
  if (coordsEl) {
    coordsEl.textContent = `x:${cx} y:${cy} w:${cw} h:${ch}`;
  }
  if (rectEl) {
    rectEl.style.left = `${(cx / sw) * 100}%`;
    rectEl.style.top = `${(cy / sh) * 100}%`;
    rectEl.style.width = `${(cw / sw) * 100}%`;
    rectEl.style.height = `${(ch / sh) * 100}%`;
  }
  if (rectTag) {
    rectTag.textContent = `${crop.aspectRatio}${crop.enabled ? " • ON" : ""}`;
  }
  if (lockIcon && lockLabel) {
    lockIcon.textContent = crop.lockedAspectRatio ? "lock" : "lock_open";
    lockLabel.textContent = `Lock Aspect: ${crop.lockedAspectRatio ? "ON" : "OFF"}`;
  }

  // Render background feed into both #crop-full-feed (lower interactive box) and #crop-zoomed-feed (upper unobstructed cropped preview)
  const srcItem = sourcesMap.get(activeCropSourceId);
  const liveUrl = srcItem?.preview?.available && srcItem.preview.url ? srcItem.preview.url : null;
  const fallbackImgUrl = buildSimulatedCropSceneSvg(activeCropSourceId);

  const fullFeedEl = document.getElementById("crop-full-feed");
  if (fullFeedEl && fullFeedEl.getAttribute("data-rendered-source") !== `${activeCropSourceId}:${liveUrl || "sim"}`) {
    fullFeedEl.setAttribute("data-rendered-source", `${activeCropSourceId}:${liveUrl || "sim"}`);
    if (liveUrl) {
      fullFeedEl.innerHTML = `<iframe src="${liveUrl}" class="w-full h-full border-0 pointer-events-none" allow="autoplay"></iframe>`;
    } else {
      fullFeedEl.innerHTML = `<img src="${fallbackImgUrl}" alt="${friendly}" class="w-full h-full object-cover pointer-events-none" />`;
    }
  }

  const zoomedViewport = document.getElementById("crop-zoomed-viewport");
  const zoomedFeed = document.getElementById("crop-zoomed-feed");
  if (zoomedViewport && zoomedFeed) {
    if (zoomedFeed.getAttribute("data-rendered-source") !== `${activeCropSourceId}:${liveUrl || "sim"}`) {
      zoomedFeed.setAttribute("data-rendered-source", `${activeCropSourceId}:${liveUrl || "sim"}`);
      if (liveUrl) {
        zoomedFeed.innerHTML = `<iframe src="${liveUrl}" class="w-full h-full border-0 pointer-events-none" allow="autoplay"></iframe>`;
      } else {
        zoomedFeed.innerHTML = `<img src="${fallbackImgUrl}" alt="${friendly} Cropped" class="w-full h-full object-cover pointer-events-none" />`;
      }
    }

    // Fit zoomedViewport inside its 144px-tall parent while matching the exact (cw : ch) aspect ratio
    const parent = zoomedViewport.parentElement;
    const maxW = (parent?.clientWidth || 380) - 8;
    const maxH = (parent?.clientHeight || 140) - 8;
    let targetH = maxH;
    let targetW = Math.round((cw / ch) * targetH);
    if (targetW > maxW) {
      targetW = maxW;
      targetH = Math.max(24, Math.round((ch / cw) * targetW));
    }

    zoomedViewport.style.width = `${targetW}px`;
    zoomedViewport.style.height = `${targetH}px`;

    // Scale and translate the 1920x1080 source coordinate space so only (cx, cy, cw, ch) fills zoomedViewport
    const scaleX = targetW / cw;
    const scaleY = targetH / ch;
    zoomedFeed.style.width = `${sw}px`;
    zoomedFeed.style.height = `${sh}px`;
    zoomedFeed.style.transform = `scale(${scaleX}, ${scaleY}) translate(${-cx}px, ${-cy}px)`;
  }
}

// ----------------------------------------------------------------------------
// Camera control dialog: hold a camera card to open it. Shows that camera's
// live view wide (fit width), PTZ movement, zoom and presets.
// ----------------------------------------------------------------------------
const CAM_HOLD_MS = 450;
/** Per-camera "Receive" toggle: whether this browser shows the relayed preview. Client-side only. */
const CAM_RECEIVE_KEY = "picontrol.cam.receive";
const camReceiveOn: Record<"cam1" | "cam2", boolean> = readCamReceive();

function readCamReceive(): Record<"cam1" | "cam2", boolean> {
  try {
    const raw = JSON.parse(localStorage.getItem(CAM_RECEIVE_KEY) ?? "{}") as Record<string, unknown>;
    return { cam1: raw.cam1 === true, cam2: raw.cam2 === true };
  } catch {
    return { cam1: false, cam2: false };
  }
}

function saveCamReceive(): void {
  try {
    localStorage.setItem(CAM_RECEIVE_KEY, JSON.stringify(camReceiveOn));
  } catch {
    /* storage unavailable: the choice lasts for this page view only */
  }
}
let camDialogCamId: "cam1" | "cam2" | null = null;

function openCamControlDialog(camId: "cam1" | "cam2"): void {
  const dialog = document.getElementById("cam-control-dialog") as HTMLDialogElement | null;
  if (!dialog || typeof dialog.showModal !== "function") return;
  camDialogCamId = camId;
  renderCamControlDialog();
  if (!dialog.open) dialog.showModal();
}

function closeCamControlDialog(): void {
  const dialog = document.getElementById("cam-control-dialog") as HTMLDialogElement | null;
  if (dialog?.open) dialog.close();
}

/** Stops the dialog's live feed and forgets the camera when the dialog closes (also on Escape or back). */
function cleanupCamControlDialog(): void {
  const feedBox = document.getElementById("cam-control-feed");
  if (feedBox) {
    stopRelayPreview(feedBox);
    feedBox.innerHTML = "";
    feedBox.removeAttribute("data-render-key");
  }
  camDialogCamId = null;
}

function renderCamControlDialog(): void {
  const camId = camDialogCamId;
  if (!camId) return;
  const title = document.getElementById("cam-control-title");
  if (title) title.textContent = `${getCameraDisplayName(camId).toUpperCase()} controls`;
  paintCamControls(camId, cameraDialogControlIds());

  const feedBox = document.getElementById("cam-control-feed");
  if (feedBox) renderFeedIntoBox(feedBox, camId);

  const grid = document.getElementById("cam-control-presets");
  if (grid) {
    grid.replaceChildren(
      ...parseVisiblePresets().map((presetId) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.camPreset = String(presetId);
        btn.className =
          "rounded-lg bg-surface-container-highest hover:bg-primary hover:text-on-primary text-on-surface px-1 py-2 text-[11px] font-semibold truncate active:scale-95 transition-all";
        const num = document.createElement("span");
        num.className = "block font-label-sm text-[9px] opacity-70";
        num.textContent = `${camId.replace("cam", "")}/${presetId}`;
        btn.append(num, document.createTextNode(getPresetName(camId, presetId)));
        return btn;
      })
    );
  }
}

async function recallCamPreset(camId: "cam1" | "cam2", presetId: number): Promise<void> {
  try {
    const res = await fetch(`/api/v1/cameras/${camId}/presets/${presetId}/recall`, { method: "POST" });
    if (res.ok) {
      showToast(`Recalled ${camId.toUpperCase()} Preset ${presetId}`);
      await refreshCamera(camId);
    } else {
      showToast(await refusedCommandText(res, "Failed to recall preset"));
    }
  } catch {
    showToast("Failed to recall preset");
  }
}

function bindCamControlDialog(): void {
  const dialog = document.getElementById("cam-control-dialog") as HTMLDialogElement | null;
  if (!dialog) return;
  bindDialogBackdropDismiss("cam-control-dialog");
  dialog.addEventListener("close", cleanupCamControlDialog);
  document.getElementById("cam-control-close")?.addEventListener("click", closeCamControlDialog);

  dialog.querySelectorAll<HTMLElement>("[data-cam-move]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (camDialogCamId) void sendPTZMove(btn.dataset.camMove!, camDialogCamId);
    });
  });
  dialog.querySelectorAll<HTMLElement>("[data-cam-zoom]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (camDialogCamId) void sendPTZZoom(btn.dataset.camZoom as "in" | "out", camDialogCamId);
    });
  });
  document.getElementById("cam-dlg-rtmp-btn")?.addEventListener("click", () => {
    if (camDialogCamId) void toggleCameraRtmp(camDialogCamId);
  });
  document.getElementById("cam-dlg-motion-btn")?.addEventListener("click", () => {
    if (camDialogCamId) void toggleCameraMotion(camDialogCamId);
  });
  document.getElementById("cam-dlg-receive-btn")?.addEventListener("click", () => {
    if (camDialogCamId) toggleCameraReceive(camDialogCamId);
  });
  document.getElementById("cam-control-presets")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-cam-preset]");
    if (btn && camDialogCamId) void recallCamPreset(camDialogCamId, Number(btn.dataset.camPreset));
  });
}

/** Long-press (450 ms) on a camera card opens the control dialog; the click that follows the release is swallowed. */
function bindCameraCardHoldToOpen(): void {
  (["cam1", "cam2"] as const).forEach((camId) => {
    const card = document.getElementById(camId === "cam1" ? "cam-card-1" : "cam-card-2");
    if (!card) return;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    let holdFired = false;
    const cancel = () => {
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
    };
    card.addEventListener("pointerdown", (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      cancel();
      holdFired = false;
      holdTimer = setTimeout(() => {
        holdTimer = null;
        holdFired = true;
        openCamControlDialog(camId);
      }, CAM_HOLD_MS);
    });
    card.addEventListener("pointerup", cancel);
    card.addEventListener("pointerleave", cancel);
    card.addEventListener("pointercancel", cancel);
    card.addEventListener(
      "click",
      (e) => {
        if (holdFired) {
          e.preventDefault();
          e.stopImmediatePropagation();
          holdFired = false;
        }
      },
      true
    );
  });
}

function bindLongPressForCropInside(container: HTMLElement): void {
  const buttons = container.querySelectorAll<HTMLElement>("[data-crop-source]");
  buttons.forEach((btn) => {
    const src = btn.getAttribute("data-crop-source") as SourceId | null;
    if (!src) return;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    let longPressFired = false;

    btn.addEventListener("pointerdown", () => {
      longPressFired = false;
      holdTimer = setTimeout(() => {
        longPressFired = true;
        holdTimer = null;
        openSourceCropModal(src);
      }, 450);
    });

    const cancel = () => {
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
    };
    btn.addEventListener("pointerup", cancel);
    btn.addEventListener("pointerleave", cancel);
    btn.addEventListener("pointercancel", cancel);
    btn.addEventListener(
      "click",
      (e) => {
        if (longPressFired) {
          e.preventDefault();
          e.stopImmediatePropagation();
          longPressFired = false;
        }
      },
      true
    );
  });
}

function bindOutputHeadersLongPressForCrop(): void {
  for (const outputNum of [1, 2] as const) {
    const headerZone = document.getElementById(`hdmi${outputNum}-header-zone`);
    if (!headerZone) continue;
    let holdTimer: ReturnType<typeof setTimeout> | null = null;
    headerZone.addEventListener("pointerdown", () => {
      holdTimer = setTimeout(() => {
        holdTimer = null;
        openOutputCropModal(outputNum);
      }, 450);
    });
    const cancel = () => {
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
    };
    headerZone.addEventListener("pointerup", cancel);
    headerZone.addEventListener("pointerleave", cancel);
    headerZone.addEventListener("pointercancel", cancel);
    headerZone.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openOutputCropModal(outputNum);
    });
  }
}

function bindCropInteractiveDrag(): void {
  const box = document.getElementById("crop-interactive-box");
  if (!box) return;

  let dragging = false;
  let startClientX = 0;
  let startClientY = 0;
  let startCropX = 0;
  let startCropY = 0;

  box.addEventListener("pointerdown", (e) => {
    if (!activeCropSourceId) return;
    const fx = ensureSourceEffects(activeCropSourceId);
    dragging = true;
    startClientX = e.clientX;
    startClientY = e.clientY;
    startCropX = fx.crop.x;
    startCropY = fx.crop.y;
    if (typeof box.setPointerCapture === "function") {
      try {
        box.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic pointer events without active pointerId
      }
    }
  });

  box.addEventListener("pointermove", (e) => {
    if (!dragging || !activeCropSourceId) return;
    const fx = ensureSourceEffects(activeCropSourceId);
    const rect = box.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const sw = fx.crop.sourceWidth || 1920;
    const sh = fx.crop.sourceHeight || 1080;
    const dx = Math.round(((e.clientX - startClientX) / rect.width) * sw);
    const dy = Math.round(((e.clientY - startClientY) / rect.height) * sh);

    const nextX = Math.max(0, Math.min(sw - fx.crop.width, Math.round((startCropX + dx) / 2) * 2));
    const nextY = Math.max(0, Math.min(sh - fx.crop.height, Math.round((startCropY + dy) / 2) * 2));

    fx.crop.x = nextX;
    fx.crop.y = nextY;
    fx.crop.enabled = true;
    renderCropModal();
  });

  const commitDrag = async () => {
    if (!dragging || !activeCropSourceId) return;
    dragging = false;
    const sourceId = activeCropSourceId;
    const fx = ensureSourceEffects(sourceId);
    try {
      const res = await fetch(`/api/v1/sources/${encodeURIComponent(sourceId)}/effects/crop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: true,
          x: fx.crop.x,
          y: fx.crop.y
        })
      });
      if (res.ok) {
        const updated = (await res.json()) as EffectsPipeline;
        effectsMap.set(sourceId, updated);
        renderOutputsTab();
      }
    } catch {
      // ignore
    }
  };

  box.addEventListener("pointerup", () => void commitDrag());
  box.addEventListener("pointercancel", () => void commitDrag());
}

async function applySourceCropPreset(preset: string): Promise<void> {
  if (!activeCropSourceId) return;
  const sourceId = activeCropSourceId;
  try {
    const res = await fetch(`/api/v1/sources/${encodeURIComponent(sourceId)}/effects/crop/preset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preset })
    });
    if (res.ok) {
      const updated = (await res.json()) as EffectsPipeline;
      effectsMap.set(sourceId, updated);
      renderOutputsTab();
      showToast(`${(SOURCE_LABELS[sourceId] || sourceId).toUpperCase()} Crop → ${ updated.crop.enabled ? updated.crop.aspectRatio : "RESET"}`);
    }
  } catch {
    showToast("Failed to apply crop preset");
  }
}

async function moveSourceCrop(direction: "left" | "right" | "up" | "down" | "center"): Promise<void> {
  if (!activeCropSourceId) return;
  const sourceId = activeCropSourceId;
  try {
    const res = await fetch(`/api/v1/sources/${encodeURIComponent(sourceId)}/effects/crop/move`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ direction, delta: 32 })
    });
    if (res.ok) {
      const updated = (await res.json()) as EffectsPipeline;
      effectsMap.set(sourceId, updated);
      renderOutputsTab();
    }
  } catch {
    // ignore
  }
}

async function resizeSourceCrop(action: "in" | "out"): Promise<void> {
  if (!activeCropSourceId) return;
  const sourceId = activeCropSourceId;
  try {
    const res = await fetch(`/api/v1/sources/${encodeURIComponent(sourceId)}/effects/crop/resize`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, factor: 0.1 })
    });
    if (res.ok) {
      const updated = (await res.json()) as EffectsPipeline;
      effectsMap.set(sourceId, updated);
      renderOutputsTab();
    }
  } catch {
    // ignore
  }
}

async function toggleSourceCropLockAspect(): Promise<void> {
  if (!activeCropSourceId) return;
  const sourceId = activeCropSourceId;
  const fx = ensureSourceEffects(sourceId);
  const nextLocked = !fx.crop.lockedAspectRatio;
  try {
    const res = await fetch(`/api/v1/sources/${encodeURIComponent(sourceId)}/effects/crop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lockedAspectRatio: nextLocked })
    });
    if (res.ok) {
      const updated = (await res.json()) as EffectsPipeline;
      effectsMap.set(sourceId, updated);
      renderOutputsTab();
    }
  } catch {
    // ignore
  }
}

// ============================================================================
// Network Stream Out (RTSP): Dedicated Dialog Button under Heading + Start/Stop
// ============================================================================
function openRtspModal(): void {
  renderRtspSection();
  const dialog = document.getElementById("rtsp-modal-overlay") as HTMLDialogElement | null;
  if (dialog && typeof dialog.showModal === "function") {
    if (!dialog.open) dialog.showModal();
  }
}

function closeRtspModal(): void {
  const dialog = document.getElementById("rtsp-modal-overlay") as HTMLDialogElement | null;
  if (dialog && dialog.open) {
    dialog.close();
  }
}

function renderRtspSection(): void {
  const configBtnLabel = document.getElementById("rtsp-config-btn-label");
  const dialogStatusPill = document.getElementById("rtsp-dialog-status-pill");
  const streamBtn = document.getElementById("rtsp-stream-btn");
  const streamIcon = document.getElementById("rtsp-stream-icon");
  const streamLabel = document.getElementById("rtsp-stream-label");
  const liveDot = document.getElementById("rtsp-live-dot");
  const qualityBadge = document.getElementById("rtsp-quality-badge");

  const srcName =
    rtspOut.sourceId === "multiview"
      ? `MV (${rtspOut.layout === "portrait" ? "2x4" : "4x2"})`
      : SOURCE_LABELS[rtspOut.sourceId] || rtspOut.sourceId;

  const qualityLabel = rtspOut.quality === "preview" ? "Preview" : "Full";
  if (configBtnLabel) {
    configBtnLabel.textContent = "Settings";
  }

  if (dialogStatusPill) {
    if (rtspOut.streaming) {
      dialogStatusPill.textContent = `STREAMING • ${srcName.toUpperCase()}`;
      dialogStatusPill.className =
        "px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-600 font-bold uppercase text-[9px]";
    } else {
      dialogStatusPill.textContent = `STOPPED • ${srcName.toUpperCase()}`;
      dialogStatusPill.className =
        "px-1.5 py-0.5 rounded bg-surface-container-highest text-on-surface-variant font-bold uppercase text-[9px]";
    }
  }

  if (qualityBadge) {
    const mbps = (rtspOut.bitrateKbps / 1000).toFixed(1);
    qualityBadge.textContent = `${qualityLabel.toUpperCase()} ${rtspOut.resolution} • ${mbps} Mbps`;
  }

  if (liveDot) {
    liveDot.className = rtspOut.streaming
      ? "inline-block w-2 h-2 rounded-full bg-emerald-500 animate-pulse flex-shrink-0"
      : "inline-block w-2 h-2 rounded-full bg-outline flex-shrink-0";
  }

  if (streamBtn && streamIcon && streamLabel) {
    if (rtspOut.streaming) {
      streamBtn.className =
        "h-9 px-3 rounded-lg bg-error text-on-error font-label-sm text-[11px] font-bold uppercase transition-all flex items-center justify-center gap-1.5 shadow-sm active:scale-95";
      streamIcon.textContent = "stop";
      streamLabel.textContent = "Stop Stream";
    } else {
      streamBtn.className =
        "h-9 px-3 rounded-lg bg-primary text-on-primary font-label-sm text-[11px] font-bold uppercase transition-all flex items-center justify-center gap-1.5 shadow-sm active:scale-95";
      streamIcon.textContent = "play_arrow";
      streamLabel.textContent = "Start Stream";
    }
  }

  // Update buttons inside RTSP modal
  const btns = document.querySelectorAll<HTMLButtonElement>(".rtsp-choice-btn");
  btns.forEach((btn) => {
    const key = btn.getAttribute("data-rtsp") || "";
    let isActive = false;
    if (key.startsWith("multiview:")) {
      const lay = key.split(":")[1];
      isActive = rtspOut.sourceId === "multiview" && rtspOut.layout === lay;
    } else {
      isActive = rtspOut.sourceId === key;
    }

    if (key.startsWith("multiview:")) {
      btn.className = isActive
        ? "rtsp-choice-btn flex-1 h-8 rounded-lg bg-primary text-on-primary font-label-sm text-[9px] uppercase font-bold transition-all flex flex-col items-center justify-center leading-none p-0.5 shadow-sm"
        : "rtsp-choice-btn flex-1 h-8 rounded-lg bg-surface-container-highest hover:bg-primary/20 text-on-surface font-label-sm text-[9px] uppercase font-semibold transition-all flex flex-col items-center justify-center leading-none p-0.5";
    } else {
      btn.className = isActive
        ? "rtsp-choice-btn h-8 rounded-lg bg-primary text-on-primary font-label-md text-[11px] uppercase font-bold transition-all shadow-sm"
        : "rtsp-choice-btn h-8 rounded-lg bg-surface-container-highest hover:bg-primary/20 text-on-surface font-label-md text-[11px] uppercase font-semibold transition-all shadow-xs";
    }
  });

  // Update profile buttons & selects inside RTSP modal
  const pvwBtn = document.getElementById("rtsp-profile-preview");
  const fullBtn = document.getElementById("rtsp-profile-full");
  if (pvwBtn && fullBtn) {
    if (rtspOut.quality === "preview") {
      pvwBtn.className =
        "p-2 rounded-lg border border-primary bg-primary text-on-primary text-left flex flex-col gap-0.5 transition-all shadow-sm";
      fullBtn.className =
        "p-2 rounded-lg border border-outline-variant/40 bg-surface-container-high text-on-surface text-left flex flex-col gap-0.5 transition-all";
    } else {
      pvwBtn.className =
        "p-2 rounded-lg border border-outline-variant/40 bg-surface-container-high text-on-surface text-left flex flex-col gap-0.5 transition-all";
      fullBtn.className =
        "p-2 rounded-lg border border-primary bg-primary text-on-primary text-left flex flex-col gap-0.5 transition-all shadow-sm";
    }
  }

  const resSelect = document.getElementById("rtsp-resolution-select") as HTMLSelectElement | null;
  const bitSelect = document.getElementById("rtsp-bitrate-select") as HTMLSelectElement | null;
  if (resSelect && rtspOut.resolution) resSelect.value = rtspOut.resolution;
  if (bitSelect && rtspOut.bitrateKbps) bitSelect.value = String(rtspOut.bitrateKbps);
}

async function assignRtsp(sourceId: string, mvLayout?: "landscape" | "portrait"): Promise<void> {
  try {
    const res = await fetch("/api/v1/outputs/rtsp/source", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceId,
        ...(mvLayout ? { layout: mvLayout } : {})
      })
    });
    if (res.ok) {
      rtspOut = (await res.json()) as RtspOutState;
      renderRtspSection();
      showToast(`RTSP Stream Source → ${(SOURCE_LABELS[sourceId] || sourceId).toUpperCase()}`);
    }
  } catch {
    showToast("Failed to assign RTSP source");
  }
}

async function setRtspQualityProfile(quality: "preview" | "full"): Promise<void> {
  const resolution = quality === "preview" ? "640x360" : "1920x1080";
  const bitrateKbps = quality === "preview" ? 800 : 6200;
  try {
    const res = await fetch("/api/v1/outputs/rtsp/source", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceId: rtspOut.sourceId,
        layout: rtspOut.layout,
        quality,
        resolution,
        bitrateKbps
      })
    });
    if (res.ok) {
      rtspOut = (await res.json()) as RtspOutState;
      renderRtspSection();
      showToast(
        `RTSP Quality → ${quality === "preview" ? "PREVIEW (360p / 800 kbps)" : "FULL (1080p / 6200 kbps)"}`
      );
    }
  } catch {
    showToast("Failed to update RTSP quality");
  }
}

async function updateRtspCustomQuality(): Promise<void> {
  const resSelect = document.getElementById("rtsp-resolution-select") as HTMLSelectElement | null;
  const bitSelect = document.getElementById("rtsp-bitrate-select") as HTMLSelectElement | null;
  const resolution = resSelect?.value || rtspOut.resolution;
  const bitrateKbps = Number(bitSelect?.value || rtspOut.bitrateKbps);
  const quality: "preview" | "full" =
    resolution === "640x360" || bitrateKbps <= 1000 ? "preview" : "full";

  try {
    const res = await fetch("/api/v1/outputs/rtsp/source", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sourceId: rtspOut.sourceId,
        layout: rtspOut.layout,
        quality,
        resolution,
        bitrateKbps
      })
    });
    if (res.ok) {
      rtspOut = (await res.json()) as RtspOutState;
      renderRtspSection();
      showToast(`RTSP → ${resolution} @ ${bitrateKbps} kbps`);
    }
  } catch {
    showToast("Failed to update RTSP settings");
  }
}

async function toggleRtspStream(): Promise<void> {
  try {
    const res = await fetch("/api/v1/outputs/rtsp/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toggle: true })
    });
    if (res.ok) {
      rtspOut = (await res.json()) as RtspOutState;
      renderRtspSection();
      showToast(rtspOut.streaming ? "RTSP Network Stream STARTED" : "RTSP Network Stream STOPPED");
    }
  } catch {
    showToast("Failed to toggle RTSP stream");
  }
}

// ============================================================================
// Tab 2: Inputs / Atlona 4x4 Matrix Routing
// ============================================================================
function renderMatrixTab(): void {
  const lockIcon = document.getElementById("lockIcon");
  const lockLabel = document.getElementById("lockLabel");
  const lockBtn = document.getElementById("lockToggleBtn");

  if (lockIcon && lockLabel && lockBtn) {
    if (matrixState.locked) {
      lockIcon.textContent = "lock";
      lockIcon.className = "material-symbols-outlined text-[14px] text-error";
      lockLabel.textContent = "LOCKED";
      lockLabel.className = "text-error";
      lockBtn.className = `${activeTab === "inputs" ? "flex" : "hidden"} items-center gap-1 px-2.5 py-1 rounded-full bg-error-container border border-error/30 text-[10px] font-label-sm font-bold uppercase transition-all active:scale-95`;
    } else {
      lockIcon.textContent = "lock_open";
      lockIcon.className = "material-symbols-outlined text-[14px] text-tertiary";
      lockLabel.textContent = "UNLOCKED";
      lockLabel.className = "text-tertiary";
      lockBtn.className = `${activeTab === "inputs" ? "flex" : "hidden"} items-center gap-1 px-2.5 py-1 rounded-full bg-surface-container-high border border-outline-variant/40 text-[10px] font-label-sm font-bold uppercase transition-all active:scale-95`;
    }
  }

  for (const outNum of [1, 2, 5]) {
    const activeIn = matrixState.routes?.[outNum] || 1;
    const statusEl = document.getElementById(`matrix-out-${outNum}-status`);
    if (statusEl) {
      statusEl.textContent = `IN ${activeIn} • ${MATRIX_INPUT_NAMES[activeIn] || `INPUT ${activeIn}`}`;
    }

    const group = document.querySelector(`[data-output="${outNum}"]`);
    if (!group) continue;
    const buttons = group.querySelectorAll<HTMLButtonElement>(".matrix-btn");
    buttons.forEach((btn) => {
      const inNum = Number(btn.getAttribute("data-input"));
      const sub = btn.querySelector(".matrix-sub");
      if (inNum === activeIn) {
        btn.className =
          "matrix-btn h-12 flex flex-col items-center justify-center rounded bg-primary text-on-primary shadow-sm transition-all active:scale-95";
        if (sub)
          sub.className =
            "matrix-sub font-label-sm text-[9px] text-on-primary-container uppercase tracking-tighter";
      } else {
        btn.className =
          "matrix-btn h-12 flex flex-col items-center justify-center rounded bg-surface-container-highest text-on-surface hover:bg-surface-dim transition-all active:scale-95";
        if (sub)
          sub.className =
            "matrix-sub font-label-sm text-[9px] text-on-surface-variant uppercase tracking-tighter";
      }
    });
  }
}

async function toggleMatrixLock(): Promise<void> {
  const nextLocked = !matrixState.locked;
  try {
    const res = await fetch("/api/v1/matrix/lock", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locked: nextLocked })
    });
    if (res.ok) {
      matrixState = (await res.json()) as MatrixRouteState;
      renderMatrixTab();
      showToast(matrixState.locked ? "Matrix Safety LOCKED" : "Matrix UNLOCKED");
    }
  } catch {
    matrixState.locked = nextLocked;
    renderMatrixTab();
  }
}

async function routeMatrixCrosspoint(input: number, output: number): Promise<void> {
  if (matrixState.locked) {
    showToast("Matrix is LOCKED — unlock in top bar to route");
    return;
  }
  try {
    const res = await fetch("/api/v1/matrix/route", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input, output })
    });
    if (res.ok) {
      matrixState.routes[output] = input;
      renderMatrixTab();
      renderRoutedToBadges();
      showToast(`${MATRIX_DEST_NAMES[output]} → ${MATRIX_INPUT_NAMES[input]}`);
    } else {
      const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      showToast(err?.error?.message || "Matrix route failed");
    }
  } catch {
    showToast("Matrix route request failed");
  }
}

// ============================================================================
// Tab 3: Camera Control (Overview & Single-View Parameter Matrix + Presets)
// ============================================================================
/** Tap a camera view to enter single view, tap it again to go back to double view. */
function tapCameraCard(camId: "cam1" | "cam2"): void {
  if (camFocusMode === "dual") {
    camFocusMode = camId;
    selectedCameraId = camId;
  } else {
    camFocusMode = "dual";
  }
  renderCamerasTab();
}

function updateAtemPolling(): void {
  setAtemActive(activeTab === "cameras" && camFocusMode === "dual");
}

/** The HLS player per feed box, so a re-render can stop the old stream first. */
const relayHlsByBox = new WeakMap<HTMLElement, { destroy(): void }>();
const HLS_JS_URL = "https://cdn.jsdelivr.net/npm/hls.js@1.5.13/dist/hls.min.js";

/** The MediaMTX path name of a preview URL: the last segment of `<base>/<source id>`. */
function previewPathName(url: string): string | null {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).pop();
    return last ? decodeURIComponent(last) : null;
  } catch {
    return null;
  }
}

function stopRelayPreview(box: HTMLElement): void {
  relayHlsByBox.get(box)?.destroy();
  relayHlsByBox.delete(box);
}

/** hls.js from the CDN, loaded once and only when the browser cannot play HLS natively. */
function loadHlsJs(): Promise<unknown> {
  const w = window as unknown as { Hls?: unknown };
  if (w.Hls) return Promise.resolve(w.Hls);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = HLS_JS_URL;
    script.onload = () => resolve(w.Hls);
    script.onerror = () => reject(new Error("hls.js did not load"));
    document.head.appendChild(script);
  });
}

/** Shows a short line over the preview box instead of a silent black picture; removed when video plays again. */
function setRelayPreviewMessage(box: HTMLElement, text: string | null): void {
  let msg = box.querySelector<HTMLElement>(".relay-preview-msg");
  if (text === null) {
    msg?.remove();
    return;
  }
  if (!msg) {
    msg = document.createElement("div");
    msg.className = "relay-preview-msg absolute inset-0 flex items-center justify-center text-center text-[12px] text-white/80 bg-black/50 px-3";
    msg.setAttribute("role", "status");
    box.appendChild(msg);
  }
  msg.textContent = text;
}

/**
 * Plays the relay's HLS preview. The relay is slow from outside, and MediaMTX keeps only the last few seconds of
 * segments, so a player that starts behind asks for segments that are already gone (404). This player starts at the
 * newest segment, reloads the playlist when a segment is missing, and retries a fatal error, showing a message meanwhile.
 */
async function playRelayPreview(box: HTMLElement, video: HTMLVideoElement, src: string): Promise<void> {
  try {
    if (video.canPlayType("application/vnd.apple.mpegurl")) {
      video.src = src;
      video.addEventListener("playing", () => setRelayPreviewMessage(box, null));
      video.addEventListener("waiting", () => setRelayPreviewMessage(box, "Picture is catching up…"));
    } else {
      type HlsEvent = { fatal?: boolean; details?: string; type?: string; response?: { code?: number } };
      type HlsCtor = { isSupported(): boolean; new (cfg: object): HlsInstance };
      type HlsInstance = {
        loadSource(url: string): void;
        attachMedia(el: HTMLVideoElement): void;
        destroy(): void;
        startLoad(startPosition?: number): void;
        on(event: string, handler: (event: string, data: HlsEvent) => void): void;
      };
      const Hls = (await loadHlsJs()) as HlsCtor;
      if (!Hls.isSupported() || !box.contains(video)) return;
      // The relay is another origin: the login cookie goes only with credentialed requests, for playlist and segments.
      video.crossOrigin = "use-credentials";
      // Keep low-latency mode: MediaMTX serves its low-latency playlist (parts), and a player without it fetches no
      // video pieces. Start at the live edge, and jump forward when the preview falls too far behind.
      const hls: HlsInstance = new Hls({
        lowLatencyMode: true,
        startPosition: -1,
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 8,
        maxBufferLength: 6,
        xhrSetup: (xhr: XMLHttpRequest) => { xhr.withCredentials = true; }
      });
      hls.on("hlsError", (_event, data) => {
        if (!box.contains(video)) return;
        // A segment that MediaMTX already dropped: say so, and let the player move on to the next live piece. (A forced
        // reload per 404 made more requests on the slow link and did not play better in the test.)
        // Only a non-fatal 404 is skipped here. When hls.js gives up on the segment (fatal), it must restart below:
        // returning early for every 404 left the player stuck on "catching up" for good.
        if (!data.fatal && data.details === "fragLoadError" && data.response?.code === 404) {
          setRelayPreviewMessage(box, "Picture is catching up…");
          return;
        }
        if (data.fatal) {
          // Anything else fatal: drop this player and start again after a short pause, with a message meanwhile.
          setRelayPreviewMessage(box, "Picture paused. Reconnecting…");
          hls.destroy();
          relayHlsByBox.delete(box);
          setTimeout(() => {
            if (box.contains(video)) void playRelayPreview(box, video, src);
          }, 3000);
        }
      });
      hls.on("hlsFragBuffered", () => setRelayPreviewMessage(box, null));
      hls.loadSource(src);
      hls.attachMedia(video);
      relayHlsByBox.set(box, hls);
    }
    void video.play().catch(() => undefined);
  } catch {
    setRelayPreviewMessage(box, "No picture from the camera right now.");
  }
}

function renderCameraFeedViewport(camId: "cam1" | "cam2", idx: 1 | 2): void {
  const feedBox = document.getElementById(`cam-feed-box-${idx}`);
  if (!feedBox) return;
  renderFeedIntoBox(feedBox, camId);
}

/** Renders the camera's live preview (or "Not Connected") into the given box. Used by the cards and the control dialog. */
function renderFeedIntoBox(feedBox: HTMLElement, camId: "cam1" | "cam2"): void {
  const cam = camerasMap.get(camId);
  const src = sourcesMap.get(camId);
  // Shown only when this browser chose to receive and the camera's RTMP push is live.
  const isReceiving = camReceiveOn[camId] && cam?.streaming === true;
  const previewUrl = src?.preview?.available && src?.preview?.url ? src.preview.url : null;

  // Show live MediaMTX preview iframe when receiving and MediaMTX preview URL is available;
  // otherwise render the "Not Connected" picture!
  // Through the internet relay the MediaMTX iframe (LAN address, WebRTC over UDP) cannot be reached, so the relay
  // serves the same path as HLS through the Tunnus login and a video element plays it.
  // Outside the LAN the page may be on its own origin (not the relay base): the same HLS path works there too,
  // because the login cookie belongs to that origin. The LAN iframe is unreachable from outside.
  const relayName = (relayMode || isOutsideLan()) && isReceiving && previewUrl ? previewPathName(previewUrl) : null;
  const desiredKey = relayName ? `relay:${relayName}` : isReceiving && previewUrl ? `iframe:${previewUrl}` : `offline:${camId}`;
  if (feedBox.getAttribute("data-render-key") === desiredKey) {
    return;
  }
  feedBox.setAttribute("data-render-key", desiredKey);
  stopRelayPreview(feedBox);

  if (relayName) {
    feedBox.innerHTML = `<video class="w-full h-full object-cover bg-black" muted playsinline autoplay aria-label="Live preview of ${getCameraDisplayName(camId)}"></video>`;
    const video = feedBox.querySelector("video");
    if (video) void playRelayPreview(feedBox, video, resolveApiUrl(`/api/v1/preview/${encodeURIComponent(relayName)}/index.m3u8`));
  } else if (isReceiving && previewUrl) {
    feedBox.innerHTML = `<iframe src="${previewUrl}" class="w-full h-full border-0 pointer-events-none" allow="autoplay; fullscreen"></iframe>`;
  } else {
    const camTitle = getCameraDisplayName(camId).toUpperCase();
    const imgUrl = buildNotConnectedDataUrl(camTitle);
    feedBox.innerHTML = `<img src="${imgUrl}" alt="${camTitle} Not Connected" class="w-full h-full object-cover"/>`;
  }
}

function renderCamerasTab(): void {
  const card1 = document.getElementById("cam-card-1");
  const card2 = document.getElementById("cam-card-2");
  const glow1 = document.getElementById("cam-glow-1");
  const glow2 = document.getElementById("cam-glow-2");
  const badge1 = document.getElementById("cam-badge-1");
  const badge2 = document.getElementById("cam-badge-2");
  const camName1El = document.getElementById("cam-name-1");
  const camName2El = document.getElementById("cam-name-2");
  const cam1PresetsLabel = document.getElementById("cam1-presets-label");
  const cam2PresetsLabel = document.getElementById("cam2-presets-label");
  const targetInd = document.getElementById("target-indicator");
  const paramTitle = document.getElementById("param-matrix-title");
  const atemPanel = document.getElementById("atem-panel");
  const ptzConsole = document.getElementById("ptz-console");
  const monitorsContainer = document.getElementById("monitorsContainer");
  const expandedConfigPanel = document.getElementById("expandedConfigPanel");
  const cam1PresetsSection = document.getElementById("cam1-presets-section");
  const cam2PresetsSection = document.getElementById("cam2-presets-section");

  const cam1Name = getCameraDisplayName("cam1");
  const cam2Name = getCameraDisplayName("cam2");
  if (camName1El) camName1El.textContent = cam1Name;
  if (camName2El) camName2El.textContent = cam2Name;
  if (cam1PresetsLabel) cam1PresetsLabel.textContent = `(${cam1Name})`;
  if (cam2PresetsLabel) cam2PresetsLabel.textContent = `(${cam2Name})`;

  const isCam1 = selectedCameraId === "cam1";
  if (glow1) glow1.className = `h-1.5 w-full transition-colors ${isCam1 ? "bg-primary" : "bg-surface-variant"}`;
  if (glow2) glow2.className = `h-1.5 w-full transition-colors ${!isCam1 ? "bg-secondary" : "bg-surface-variant"}`;
  if (badge1)
    badge1.className = isCam1
      ? "px-1.5 py-0.5 rounded bg-primary text-on-primary font-label-sm text-label-sm font-bold shadow-sm"
      : "px-1.5 py-0.5 rounded bg-surface-container-lowest/90 text-on-surface font-label-sm text-label-sm font-bold shadow-sm";
  if (badge2)
    badge2.className = !isCam1
      ? "px-1.5 py-0.5 rounded bg-secondary text-on-secondary font-label-sm text-label-sm font-bold shadow-sm"
      : "px-1.5 py-0.5 rounded bg-surface-container-lowest/90 text-on-surface font-label-sm text-label-sm font-bold shadow-sm";

  if (targetInd) {
    targetInd.textContent = isCam1
      ? `TARGET: CAM 01 (${cam1Name.toUpperCase()})`
      : `TARGET: CAM 02 (${cam2Name.toUpperCase()})`;
  }
  if (paramTitle) {
    paramTitle.textContent = isCam1
      ? `CAM 01 (${cam1Name.toUpperCase()}) PARAMETER MATRIX`
      : `CAM 02 (${cam2Name.toUpperCase()}) PARAMETER MATRIX`;
  }

  // Dual View vs. Single View visibility:
  // - Dual View: Show both cameras, show both presets, HIDE Parameter Matrix
  // - Single View: Show only focused camera, show ONLY that camera's presets, SHOW Parameter Matrix
  if (monitorsContainer && card1 && card2) {
    if (camFocusMode === "dual") {
      monitorsContainer.className = "grid grid-cols-2 gap-space-sm w-full transition-all duration-300";
      card1.classList.remove("hidden");
      card2.classList.remove("hidden");
      if (expandedConfigPanel) {
        expandedConfigPanel.classList.add("hidden");
        expandedConfigPanel.classList.remove("flex");
      }
      if (cam1PresetsSection) cam1PresetsSection.classList.remove("hidden");
      if (cam2PresetsSection) cam2PresetsSection.classList.remove("hidden");
    } else if (camFocusMode === "cam1") {
      // Single view keeps the camera preview where it was; the parameter matrix takes the other slot.
      monitorsContainer.className = "grid grid-cols-2 gap-space-sm w-full items-start transition-all duration-300";
      card1.classList.remove("hidden");
      card2.classList.add("hidden");
      if (expandedConfigPanel) {
        expandedConfigPanel.classList.remove("hidden");
        expandedConfigPanel.classList.add("flex");
      }
      if (cam1PresetsSection) cam1PresetsSection.classList.remove("hidden");
      if (cam2PresetsSection) cam2PresetsSection.classList.add("hidden");
    } else {
      monitorsContainer.className = "grid grid-cols-2 gap-space-sm w-full items-start transition-all duration-300";
      card1.classList.add("hidden");
      card2.classList.remove("hidden");
      if (expandedConfigPanel) {
        expandedConfigPanel.classList.remove("hidden");
        expandedConfigPanel.classList.add("flex");
      }
      if (cam1PresetsSection) cam1PresetsSection.classList.add("hidden");
      if (cam2PresetsSection) cam2PresetsSection.classList.remove("hidden");
    }
  }

  // Slot of the parameter matrix: the column of the camera that is not in focus.
  if (expandedConfigPanel) {
    expandedConfigPanel.style.gridColumn = camFocusMode === "cam1" ? "2" : "1";
    expandedConfigPanel.style.gridRow = "1";
  }
  if (card1) card1.style.gridColumn = "1";
  if (card2) card2.style.gridColumn = "2";
  if (card1) card1.style.gridRow = "1";
  if (card2) card2.style.gridRow = "1";

  // ATEM view belongs to double view, PTZ movement and focus to single view.
  const isDual = camFocusMode === "dual";
  if (atemPanel) {
    atemPanel.classList.toggle("hidden", !isDual);
    atemPanel.classList.toggle("flex", isDual);
  }
  if (ptzConsole) {
    ptzConsole.classList.toggle("hidden", isDual);
    ptzConsole.classList.toggle("flex", !isDual);
  }
  // The graphics card (graphics, library, clear all) belongs to the dual view only.
  document.getElementById("gfx-panel")?.classList.toggle("hidden", !isDual);
  updateAtemPolling();
  renderFocusButtons();

  // Update each camera's telemetry, feed viewport, and Start/Stop Receiving button
  (["cam1", "cam2"] as const).forEach((camId, idx) => {
    const n = (idx + 1) as 1 | 2;
    const cam = camerasMap.get(camId);
    renderCameraFeedViewport(camId, n);
    if (!cam) return;

    const posEl = document.getElementById(`cam-pos-${n}`);
    if (posEl && cam.position) {
      posEl.textContent = `P:${cam.position.pan} T:${cam.position.tilt} Z:${cam.position.zoom}`;
    }

    const dot = document.getElementById(`cam-dot-${n}`);
    const meta = document.getElementById(`cam-meta-${n}`);

    // The camera's own state when it has been read; the cached snapshot only until then.
    const view = rtmpViewByCam.get(camId as "cam1" | "cam2");
    const streaming: boolean | null = view ? view.streaming : Boolean(cam.streaming);
    if (dot) {
      dot.className = streaming
        ? "w-2 h-2 rounded-full bg-emerald-500 inline-block"
        : "w-2 h-2 rounded-full bg-outline inline-block";
    }
    if (meta) {
      meta.textContent = streaming === null
        ? "RTMP state not known"
        : !streaming
          ? "RTMP off"
          : camReceiveOn[camId as "cam1" | "cam2"]
            ? "Receiving Preview"
            : "RTMP on · not receiving";
    }
  });

  // Cards and the camera dialog share one painter: colour shows the state, the aria label says it in words.
  (["cam1", "cam2"] as const).forEach((camId, idx) => paintCamControls(camId, cardCamControlIds(idx + 1)));
  if (camDialogCamId) {
    paintCamControls(camDialogCamId, cameraDialogControlIds());
    const feedBox = document.getElementById("cam-control-feed");
    if (feedBox) renderFeedIntoBox(feedBox, camDialogCamId);
  }

  renderCameraPresets();
}

function parseVisiblePresets(): number[] {
  const input = document.getElementById("presetRangeInput") as HTMLInputElement | null;
  const raw = input ? input.value : "1, 2, 3, 4, 5, 6";
  const nums: number[] = [];
  raw.split(",").forEach((part) => {
    const trimmed = part.trim();
    if (!trimmed) return;
    if (trimmed.includes("-")) {
      const [aStr, bStr] = trimmed.split("-");
      const a = parseInt(aStr ?? "", 10);
      const b = parseInt(bStr ?? "", 10);
      if (!Number.isNaN(a) && !Number.isNaN(b) && a <= b) {
        for (let i = a; i <= Math.min(b, a + 24); i++) {
          if (i >= 0 && i <= 254 && !nums.includes(i)) nums.push(i);
        }
      }
    } else {
      const n = parseInt(trimmed, 10);
      if (!Number.isNaN(n) && n >= 0 && n <= 254 && !nums.includes(n)) {
        nums.push(n);
      }
    }
  });
  return nums.length > 0 ? nums : [1, 2, 3, 4, 5, 6];
}

function getPresetName(camId: "cam1" | "cam2", presetId: number): string {
  const cam = camerasMap.get(camId);
  const found = cam?.presets?.find((p) => p.id === presetId);
  if (found?.name) return found.name;
  return DEFAULT_PRESET_NAMES[camId]?.[presetId] || `Preset ${presetId}`;
}

function getPresetThumbnail(camId: "cam1" | "cam2", presetId: number): string | undefined {
  const cam = camerasMap.get(camId);
  const found = cam?.presets?.find((p) => p.id === presetId);
  return found?.thumbnail;
}

function renderCameraPresets(): void {
  const slots = parseVisiblePresets();
  (["cam1", "cam2"] as const).forEach((camId) => {
    const grid = document.getElementById(`${camId}-presets-grid`);
    if (!grid) return;
    const isCam1 = camId === "cam1";
    const activeSlot = activePresetByCam[camId];

    grid.innerHTML = slots
      .map((slotId) => {
        const isSelected = slotId === activeSlot;
        const name = getPresetName(camId, slotId);
        const thumbUrl = getPresetThumbnail(camId, slotId);
        const numLabel = `${camId.replace("cam", "")}/${slotId}`;

        if (presetDisplayMode === "thumb") {
          const borderCls = isSelected
            ? isCam1
              ? "border-2 border-primary ring-2 ring-primary/20"
              : "border-2 border-secondary ring-2 ring-secondary/20"
            : "border border-outline-variant/40";
          const imgHtml = thumbUrl
            ? `<img src="${thumbUrl}" alt="${name}" class="w-full h-16 object-cover"/>`
            : `<div class="w-full h-16 bg-inverse-surface flex flex-col items-center justify-center text-inverse-on-surface/60">
                 <span class="material-symbols-outlined text-[16px]">photo_camera</span>
                 <span class="font-label-sm text-[8px] uppercase">No Thumb</span>
               </div>`;
          return `<button type="button" onclick="handlePresetTap('${camId}', ${slotId})" class="rounded-lg overflow-hidden bg-surface-container-high ${borderCls} flex flex-col active:scale-95 transition-all text-left shadow-xs">
            <div class="relative w-full h-16">
              ${imgHtml}
              <span class="absolute top-1 left-1 px-1 py-0.2 rounded bg-black/70 text-white font-label-sm text-[8px] font-bold">${numLabel}</span>
            </div>
            <div class="px-1.5 py-1 flex items-center justify-between w-full bg-surface-container-low">
              <span class="font-body-md text-[10px] font-semibold text-on-surface truncate">${name}</span>
            </div>
          </button>`;
        }

        const activeCls = isSelected
          ? isCam1
            ? "bg-primary text-on-primary shadow-sm"
            : "bg-secondary text-on-secondary shadow-sm"
          : "bg-surface-container-high hover:bg-surface-container-highest text-on-surface";

        const subCls = isSelected ? "opacity-80" : "text-on-surface-variant";

        if (presetDisplayMode === "number") {
          return `<button type="button" onclick="handlePresetTap('${camId}', ${slotId})" class="h-12 rounded-lg ${activeCls} p-space-xs flex flex-col items-center justify-center active:scale-95 transition-all">
            <span class="font-label-lg text-[14px] font-bold">${numLabel}</span>
          </button>`;
        }

        return `<button type="button" onclick="handlePresetTap('${camId}', ${slotId})" class="h-12 rounded-lg ${activeCls} p-space-xs flex flex-col justify-between items-start active:scale-95 transition-all">
          <div class="w-full flex items-center justify-between">
            <span class="font-label-sm text-[9px] uppercase ${subCls}">${numLabel}</span>
            ${
              thumbUrl
                ? `<span class="material-symbols-outlined text-[11px] ${subCls}" title="Thumbnail saved">image</span>`
                : ""
            }
          </div>
          <span class="font-body-md text-xs font-semibold truncate w-full text-left">${name}</span>
        </button>`;
      })
      .join("");
  });
}

function toggleSavePresetMode(): void {
  savePresetMode = !savePresetMode;
  if (savePresetMode && thumbCaptureMode) {
    thumbCaptureMode = false;
    updateThumbToggleUi();
  }
  const pill = document.getElementById("savePresetPill");
  const knob = document.getElementById("savePresetKnob");
  const sub = document.getElementById("savePresetSub");
  if (pill && knob) {
    if (savePresetMode) {
      pill.className = "w-8 h-4 rounded-full bg-primary flex items-center p-0.5 transition-colors";
      knob.className = "w-3 h-3 rounded-full bg-on-primary translate-x-4 transition-transform";
      if (sub) sub.textContent = "ARMED: Tap slot to save";
      showToast("Save Preset ARMED — tap any preset slot to store");
    } else {
      pill.className =
        "w-8 h-4 rounded-full bg-surface-container-highest flex items-center p-0.5 transition-colors";
      knob.className = "w-3 h-3 rounded-full bg-outline transition-transform";
      if (sub) sub.textContent = "Tap slot to store";
    }
  }
}

function updateThumbToggleUi(): void {
  const pill = document.getElementById("thumbPill");
  const knob = document.getElementById("thumbKnob");
  const sub = document.getElementById("thumbCaptureSub");
  if (pill && knob) {
    if (thumbCaptureMode) {
      pill.className = "w-8 h-4 rounded-full bg-secondary flex items-center p-0.5 transition-colors";
      knob.className = "w-3 h-3 rounded-full bg-on-secondary translate-x-4 transition-transform";
      if (sub) sub.textContent = "Tap slot to snap thumb";
    } else {
      pill.className =
        "w-8 h-4 rounded-full bg-surface-container-highest flex items-center p-0.5 transition-colors";
      knob.className = "w-3 h-3 rounded-full bg-outline transition-transform";
      if (sub) sub.textContent = "Tap or hold for auto";
    }
  }
}

async function captureAndSaveThumbnailForPreset(
  camId: "cam1" | "cam2",
  presetId: number
): Promise<boolean> {
  const cam = camerasMap.get(camId);
  const pos = cam?.position ?? { pan: 0, tilt: 0, zoom: 0 };
  const name = getPresetName(camId, presetId);
  const dataUrl = generatePresetThumbnailDataUrl(camId, presetId, name, pos);

  try {
    const res = await fetch(`/api/v1/cameras/${camId}/presets/${presetId}/thumbnail`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thumbnail: dataUrl })
    });
    if (res.ok) {
      const data = (await res.json()) as { camera?: CameraSnapshot };
      if (data.camera) {
        camerasMap.set(camId, data.camera);
      }
    } else {
      showToast(await refusedCommandText(res, "Failed to save thumbnail"));
      return false;
    }
  } catch {
    // Fallback local update
    if (cam) {
      const existing = cam.presets.find((p) => p.id === presetId);
      if (existing) {
        existing.thumbnail = dataUrl;
      } else {
        cam.presets.push({ id: presetId, name, thumbnail: dataUrl });
      }
    }
  }

  // Per user instruction: "when we capture a thumbnail for preset 3, we save that image and show it, then preset view is set to thumb."
  setPresetViewMode("thumb");
  return true;
}

// Long hold on THUMB CAPTURE: automatic recall preset N + wait 2 sec + record thumb, move on to next preset
async function runAutoThumbnailSweep(): Promise<void> {
  if (autoSweepingThumbs) return;
  autoSweepingThumbs = true;
  const camId = selectedCameraId;
  const presets = parseVisiblePresets();
  const badge = document.getElementById("auto-sweep-badge");
  if (badge) {
    badge.classList.remove("hidden");
  }

  showToast(`Auto Thumb Capture started for ${camId.toUpperCase()} (${presets.length} presets)`);

  try {
    for (let i = 0; i < presets.length; i++) {
      const presetId = presets[i]!;
      activePresetByCam[camId] = presetId;
      if (badge) {
        badge.textContent = `Auto-Thumb: Preset ${presetId} (${i + 1}/${presets.length}) — recalling & waiting 2s...`;
      }
      renderCameraPresets();

      // 1. Recall preset N
      const recalled = await fetch(`/api/v1/cameras/${camId}/presets/${presetId}/recall`, {
        method: "POST"
      }).catch(() => null);
      // A refused recall ends the sweep: the camera did not move, so the thumbnail would be of the wrong view.
      if (recalled && !recalled.ok) {
        showToast(await refusedCommandText(recalled, "Auto Thumb Capture stopped"));
        return;
      }

      const camRes = await fetch(`/api/v1/cameras/${camId}`).catch(() => null);
      if (camRes && camRes.ok) {
        camerasMap.set(camId, (await camRes.json()) as CameraSnapshot);
        renderCamerasTab();
      }

      // 2. Wait 2 seconds
      await new Promise((resolve) => setTimeout(resolve, 2000));

      // 3. Record thumbnail & switch view to thumb
      if (!(await captureAndSaveThumbnailForPreset(camId, presetId))) return;
      showToast(`Captured thumbnail for ${camId.toUpperCase()} Preset ${presetId}`);
    }
    showToast(`Completed Auto Thumb Capture (${presets.length} presets)`);
  } finally {
    autoSweepingThumbs = false;
    if (badge) {
      badge.classList.add("hidden");
    }
  }
}

function bindThumbCaptureButton(): void {
  const btn = document.getElementById("setThumbBtn");
  if (!btn) return;

  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let longHoldTriggered = false;

  btn.addEventListener("pointerdown", () => {
    longHoldTriggered = false;
    holdTimer = setTimeout(() => {
      longHoldTriggered = true;
      holdTimer = null;
      void runAutoThumbnailSweep();
    }, 600);
  });

  const clearHold = () => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  };

  btn.addEventListener("pointerup", clearHold);
  btn.addEventListener("pointerleave", clearHold);
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (longHoldTriggered) {
      longHoldTriggered = false;
      return;
    }
    thumbCaptureMode = !thumbCaptureMode;
    if (thumbCaptureMode && savePresetMode) {
      toggleSavePresetMode();
    }
    updateThumbToggleUi();
    if (thumbCaptureMode) {
      showToast("Thumb Capture ARMED — tap any preset to snap thumbnail (or hold button for auto-sweep)");
    }
  });
}

function setPresetViewMode(mode: "name" | "number" | "thumb"): void {
  presetDisplayMode = mode;
  const btns = document.querySelectorAll<HTMLButtonElement>(".preset-view-mode-btn");
  btns.forEach((btn) => {
    if (btn.getAttribute("data-mode") === mode) {
      btn.className =
        "preset-view-mode-btn px-2 py-1 rounded font-label-sm text-[10px] uppercase font-bold bg-surface text-primary shadow-sm";
    } else {
      btn.className =
        "preset-view-mode-btn px-2 py-1 rounded font-label-sm text-[10px] uppercase text-on-surface-variant";
    }
  });
  renderCameraPresets();
}

async function handlePresetTap(camId: "cam1" | "cam2", presetId: number): Promise<void> {
  selectedCameraId = camId;
  activePresetByCam[camId] = presetId;

  if (savePresetMode) {
    const defaultName = getPresetName(camId, presetId);
    try {
      const res = await fetch(`/api/v1/cameras/${camId}/presets/${presetId}/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: defaultName })
      });
      if (res.ok) {
        if (thumbCaptureMode) {
          await captureAndSaveThumbnailForPreset(camId, presetId);
          thumbCaptureMode = false;
          updateThumbToggleUi();
        }
        showToast(`Saved ${camId.toUpperCase()} Preset ${presetId} (${defaultName})`);
        toggleSavePresetMode();
        const camRes = await fetch(`/api/v1/cameras/${camId}`);
        if (camRes.ok) camerasMap.set(camId, (await camRes.json()) as CameraSnapshot);
        renderCamerasTab();
      } else {
        showToast(await refusedCommandText(res, "Failed to save preset"));
      }
    } catch {
      showToast("Failed to save preset");
    }
    return;
  }

  if (thumbCaptureMode) {
    const saved = await captureAndSaveThumbnailForPreset(camId, presetId);
    thumbCaptureMode = false;
    updateThumbToggleUi();
    if (saved) showToast(`Captured thumbnail for ${camId.toUpperCase()} Preset ${presetId}`);
    return;
  }

  try {
    const res = await fetch(`/api/v1/cameras/${camId}/presets/${presetId}/recall`, {
      method: "POST"
    });
    if (res.ok) {
      showToast(`Recalled ${camId.toUpperCase()} Preset ${presetId}`);
      const camRes = await fetch(`/api/v1/cameras/${camId}`);
      if (camRes.ok) camerasMap.set(camId, (await camRes.json()) as CameraSnapshot);
      renderCamerasTab();
    } else {
      showToast(await refusedCommandText(res, "Failed to recall preset"));
    }
  } catch {
    showToast("Failed to recall preset");
  }
}

async function sendPTZMove(direction: string, targetCamId: "cam1" | "cam2" = selectedCameraId): Promise<void> {
  const camId = targetCamId;
  const tiltSpeed = Math.min(23, ptzSpeed);
  try {
    const res = await fetch(`/api/v1/cameras/${camId}/move`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ direction, panSpeed: ptzSpeed, tiltSpeed })
    });
    if (res.ok) {
      const camRes = await fetch(`/api/v1/cameras/${camId}`);
      if (camRes.ok) camerasMap.set(camId, (await camRes.json()) as CameraSnapshot);
      renderCamerasTab();
    } else {
      showToast(await refusedCommandText(res, "PTZ Move failed"));
    }
  } catch {
    showToast("PTZ Move failed");
  }
}

async function sendPTZZoom(action: "in" | "out" | "stop", targetCamId: "cam1" | "cam2" = selectedCameraId): Promise<void> {
  const camId = targetCamId;
  try {
    const res = await fetch(`/api/v1/cameras/${camId}/zoom`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, speed: 4 })
    });
    if (res.ok) {
      const camRes = await fetch(`/api/v1/cameras/${camId}`);
      if (camRes.ok) camerasMap.set(camId, (await camRes.json()) as CameraSnapshot);
      renderCamerasTab();
    } else {
      showToast(await refusedCommandText(res, "Zoom command failed"));
    }
  } catch {
    showToast("Zoom command failed");
  }
}

const FOCUS_ON = "h-10 rounded-lg bg-primary text-on-primary font-label-md text-[10px] font-semibold flex items-center justify-center text-center leading-tight active:scale-95 transition-all";
const FOCUS_OFF = "h-10 rounded-lg bg-surface-container-highest hover:bg-primary hover:text-on-primary text-on-surface font-label-md text-[10px] font-semibold flex items-center justify-center text-center leading-tight active:scale-95 transition-all";

function renderFocusButtons(): void {
  const cam = camerasMap.get(selectedCameraId);
  const blur = cam?.privacyBlur === true;
  const manual = cam?.focusMode === "manual";
  const af = document.getElementById("focus-af-btn");
  const mf = document.getElementById("focus-mf-btn");
  const pb = document.getElementById("privacy-blur-btn");
  if (af) af.className = !blur && !manual ? FOCUS_ON : FOCUS_OFF;
  if (mf) mf.className = !blur && manual ? FOCUS_ON : FOCUS_OFF;
  if (pb) pb.className = `col-span-2 gap-1 ${blur ? FOCUS_ON : FOCUS_OFF}`;
}

async function refreshCamera(camId: "cam1" | "cam2"): Promise<void> {
  const camRes = await fetch(`/api/v1/cameras/${camId}`);
  if (camRes.ok) camerasMap.set(camId, (await camRes.json()) as CameraSnapshot);
  renderCamerasTab();
}

async function setFocusMode(mode: "auto" | "manual"): Promise<void> {
  const camId = selectedCameraId;
  try {
    const res = await fetch(`/api/v1/cameras/${camId}/focus`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode })
    });
    if (res.ok) {
      await refreshCamera(camId);
      showToast(`${camId.toUpperCase()} focus: ${mode.toUpperCase()}`);
    } else {
      showToast(await refusedCommandText(res, "Focus command failed"));
    }
  } catch {
    showToast("Focus command failed");
  }
}

async function togglePrivacyBlur(): Promise<void> {
  const camId = selectedCameraId;
  const enabled = camerasMap.get(camId)?.privacyBlur !== true;
  try {
    const res = await fetch(`/api/v1/cameras/${camId}/privacy-blur`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled })
    });
    if (res.ok) {
      await refreshCamera(camId);
      showToast(`${camId.toUpperCase()} privacy blur ${enabled ? "ON" : "OFF"}`);
    } else {
      showToast(await refusedCommandText(res, "Privacy blur failed"));
    }
  } catch {
    showToast("Privacy blur failed");
  }
}

/**
 * Motion is the camera's FreeD tracking output, switched on and off on its own. The RTMP push is separate.
 * The state is read from pigateway (GET .../freed); null until the first read.
 */
const motionByCam = new Map<"cam1" | "cam2", boolean>();
const motionPending = new Set<"cam1" | "cam2">();

async function fetchMotion(camId: "cam1" | "cam2"): Promise<boolean> {
  const res = await fetch(`/api/v1/cameras/${camId}/freed`);
  if (!res.ok) throw new Error(await refusedCommandText(res, "Could not read the motion state"));
  const body = (await res.json()) as { freed?: { enabled?: boolean } };
  const on = body.freed?.enabled === true;
  motionByCam.set(camId, on);
  return on;
}

/** Motion: switches the camera's FreeD on or off with its own command. Does not touch the RTMP push. */
async function toggleCameraMotion(camId: "cam1" | "cam2"): Promise<void> {
  if (motionPending.has(camId)) return;
  const camName = getCameraDisplayName(camId);
  motionPending.add(camId);
  renderCamerasTab();
  try {
    let wasOn: boolean;
    try {
      wasOn = await fetchMotion(camId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : `${camName}: could not read the motion state`);
      return;
    }
    const res = await fetch(`/api/v1/cameras/${camId}/freed/${wasOn ? "off" : "on"}`, { method: "POST" });
    if (!res.ok) {
      showToast(await refusedCommandText(res, `${camName}: motion ${wasOn ? "off" : "on"} failed`));
      return;
    }
    const body = (await res.json().catch(() => null)) as { freed?: { enabled?: boolean } } | null;
    const now = body?.freed?.enabled === true;
    motionByCam.set(camId, now);
    showToast(`${camName}: motion ${now ? "on" : "off"}`);
  } catch {
    showToast(`${camName}: motion switch failed; no answer from the Pi. Check the button before trying again.`);
  } finally {
    motionPending.delete(camId);
    renderCamerasTab();
  }
}

/**
 * The camera's own RTMP state as picam reads it now (stream/state). streaming is null when the camera did not
 * answer with a recognised state. The button uses this, not the cached snapshot, to choose its command.
 */
type RtmpView = { streaming: boolean | null; userStopped: boolean };
const rtmpViewByCam = new Map<"cam1" | "cam2", RtmpView>();
const rtmpPending = new Set<"cam1" | "cam2">();

async function fetchRtmpView(camId: "cam1" | "cam2"): Promise<RtmpView> {
  const res = await fetch(`/api/v1/cameras/${camId}/stream/state`);
  if (!res.ok) throw new Error(await refusedCommandText(res, "Could not read the camera stream state"));
  const body = (await res.json()) as { streaming?: boolean | null; userStopped?: boolean };
  const view: RtmpView = { streaming: typeof body.streaming === "boolean" ? body.streaming : null, userStopped: Boolean(body.userStopped) };
  rtmpViewByCam.set(camId, view);
  return view;
}

/** Reads both cameras' RTMP state every few seconds, so the button shows what the camera does. */
let rtmpPollingStarted = false;
function startRtmpStatePolling(): void {
  if (rtmpPollingStarted) return;
  rtmpPollingStarted = true;
  const beatRtmp = (): void => {
    for (const camId of ["cam1", "cam2"] as const) {
      if (!rtmpPending.has(camId)) fetchRtmpView(camId).then(() => renderCamerasTab()).catch(() => undefined);
      if (!motionPending.has(camId)) fetchMotion(camId).then(() => renderCamerasTab()).catch(() => undefined);
    }
  };
  beatRtmp();
  window.setInterval(beatRtmp, 5000);
}

/**
 * RTMP: starts or stops picam's push of the camera into MediaMTX. The command comes from a fresh read of the camera,
 * the button shows "Working…" until the camera answers, and a failure says what went wrong. This also feeds detection.
 */
async function toggleCameraRtmp(camId: "cam1" | "cam2"): Promise<void> {
  if (rtmpPending.has(camId)) return;
  const camName = getCameraDisplayName(camId);
  rtmpPending.add(camId);
  renderCamerasTab();
  try {
    let before: RtmpView;
    try {
      before = await fetchRtmpView(camId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : `${camName}: could not read the stream state`);
      return;
    }
    if (before.streaming === null) {
      showToast(`${camName}: the camera did not report its stream state; nothing changed`);
      return;
    }
    const wasStreaming = before.streaming;
    const endpoint = wasStreaming
      ? `/api/v1/cameras/${camId}/stream/stop`
      : `/api/v1/cameras/${camId}/stream/start`;
    const res = await fetch(endpoint, { method: "POST" });
    if (!res.ok) {
      showToast(await refusedCommandText(res, `${camName}: RTMP ${wasStreaming ? "stop" : "start"} failed`));
      return;
    }
    // Read the camera again: the answer is what the camera now does, not what the command promised.
    const after = await fetchRtmpView(camId).catch(() => null);
    const camRes = await fetch(`/api/v1/cameras/${camId}`);
    if (camRes.ok) camerasMap.set(camId, (await camRes.json()) as CameraSnapshot);
    if (!after || after.streaming === null) {
      showToast(`${camName}: RTMP ${wasStreaming ? "stop" : "start"} sent; the camera's state is not known yet`);
    } else if (after.streaming === !wasStreaming) {
      showToast(`${camName}: RTMP ${after.streaming ? "started" : "stopped"}`);
    } else {
      showToast(`${camName}: RTMP ${wasStreaming ? "stop" : "start"} did not take; the camera is still ${after.streaming ? "streaming" : "stopped"}`);
    }
  } catch {
    showToast(`${camName}: RTMP toggle failed; no answer from the Pi. Check the button before trying again.`);
  } finally {
    rtmpPending.delete(camId);
    renderCamerasTab();
  }
}

type CamControlIds = { rtmp: string; motion: string; receive: string; base: string; motionBadge?: string; motionLight?: string };

function cardCamControlIds(n: number): CamControlIds {
  return {
    rtmp: `cam-rtmp-btn-${n}`,
    motion: `cam-motion-btn-${n}`,
    receive: `cam-receive-btn-${n}`,
    base: "whitespace-nowrap px-2 py-0.5 rounded font-label-sm text-[9px] font-bold uppercase shadow-xs",
    motionBadge: `cam-motion-badge-${n}`,
    motionLight: `cam-motion-light-${n}`,
  };
}

function cameraDialogControlIds(): CamControlIds {
  return {
    rtmp: "cam-dlg-rtmp-btn",
    motion: "cam-dlg-motion-btn",
    receive: "cam-dlg-receive-btn",
    base: "flex-1 h-9 rounded-lg font-label-md text-[11px] font-bold uppercase shadow-xs",
  };
}

/**
 * Paints the RTMP, Motion and Show buttons of one camera. The label is the name only; the colour shows the state
 * and the aria label says it in words. The motion badge on the card is the symbol and its green light.
 */
function paintCamControls(camId: "cam1" | "cam2", ids: CamControlIds): void {
  const cam = camerasMap.get(camId);
  const view = rtmpViewByCam.get(camId);
  const streaming: boolean | null = view ? view.streaming : cam ? Boolean(cam.streaming) : null;
  const motion = motionByCam.get(camId) ?? null;
  const rtmpBusy = rtmpPending.has(camId);
  const motionBusy = motionPending.has(camId);
  const receive = camReceiveOn[camId];

  const paint = (id: string, cls: string, aria: string, busy: boolean): void => {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = `${ids.base} ${cls}`;
    el.setAttribute("aria-label", aria);
    el.setAttribute("aria-busy", String(busy));
    el.toggleAttribute("disabled", busy);
  };
  const unknown = "bg-surface-container-highest text-on-surface-variant";
  const off = "bg-surface-container-lowest text-on-surface";

  paint(
    ids.rtmp,
    streaming === true ? "bg-error text-on-error" : streaming === false ? off : unknown,
    rtmpBusy ? "RTMP, working" : streaming === null ? "RTMP, state not known" : streaming ? "RTMP on" : "RTMP off",
    rtmpBusy
  );
  paint(
    ids.motion,
    motion === true ? "bg-primary text-on-primary" : motion === false ? off : unknown,
    motionBusy ? "Motion, working" : motion === null ? "Motion, state not known" : motion ? "Motion on" : "Motion off",
    motionBusy
  );
  paint(
    ids.receive,
    receive ? "bg-primary text-on-primary" : off,
    receive ? "Show on" : "Show off",
    false
  );

  if (ids.motionBadge) {
    const badge = document.getElementById(ids.motionBadge);
    if (badge) {
      badge.setAttribute("aria-label", motion === true ? "Motion on" : motion === false ? "Motion off" : "Motion, state not known");
    }
  }
  if (ids.motionLight) {
    const light = document.getElementById(ids.motionLight);
    if (light) {
      light.className = motion === true ? "w-2 h-2 rounded-full bg-emerald-500 inline-block" : "w-2 h-2 rounded-full bg-outline inline-block";
    }
  }
}

/** Receive: whether this browser shows the camera's relayed preview. Only this page changes, the camera stream does not. */
function toggleCameraReceive(camId: "cam1" | "cam2"): void {
  camReceiveOn[camId] = !camReceiveOn[camId];
  saveCamReceive();
  renderCamerasTab();
  showToast(`${getCameraDisplayName(camId)}: ${camReceiveOn[camId] ? "receiving preview" : "not receiving"}`);
}

function adjustPtzSpeed(delta: number): void {
  ptzSpeed = Math.max(1, Math.min(24, ptzSpeed + delta));
  const hex = "0x" + ptzSpeed.toString(16).toUpperCase().padStart(2, "0");
  const label = document.getElementById("ptz-speed-label");
  const bar = document.getElementById("ptz-speed-bar");
  if (label) label.textContent = `SPD ${ptzSpeed} (${hex})`;
  if (bar) bar.style.width = `${Math.round((ptzSpeed / 24) * 100)}%`;
}

// ============================================================================
// Dialog light-dismiss backdrop fallback
// ============================================================================
function bindDialogBackdropDismiss(dialogId: string): void {
  const el = document.getElementById(dialogId) as HTMLDialogElement | null;
  if (!el) return;
  if (dialogId === "auth-modal-overlay") {
    let pressStarted = false;
    el.addEventListener("pointerdown", (e) => {
      pressStarted = e.target === el;
    });
    el.addEventListener("click", (e) => {
      const dismiss = e.target === el && pressStarted;
      pressStarted = false;
      if (dismiss && !isMandatoryAuth) {
        closeAuthModal();
      }
    });
    el.addEventListener("cancel", (e) => {
      if (isMandatoryAuth) {
        e.preventDefault();
      }
    });
    el.addEventListener("close", () => {
      if (isMandatoryAuth && !el.open) el.showModal();
    });
  } else {
    bindBackdropDismiss(el);
  }
}

// ============================================================================
// Hydration, REST Fallback & SSE Real-Time Synchronization
// ============================================================================
function applyInitialState(init: FrontendInitialState): void {
  activeTab = init.activeTab || "outputs";
  for (const s of init.sources || []) sourcesMap.set(s.id, s);
  for (const o of init.outputs || []) outputsMap.set(o.id, o);
  for (const e of init.effects || []) effectsMap.set(e.sourceId, e);
  for (const c of init.cameras || []) camerasMap.set(c.id, c);
  for (const p of init.pipgmPipelines || []) pipgmMap.set(p.id, p);
  if (init.multiview?.layout) multiviewLayout = init.multiview.layout;
  if (init.matrix) matrixState = init.matrix;
  if (init.rtspOut) rtspOut = { ...rtspOut, ...init.rtspOut };
}

async function fetchInitialFromApiIfNeeded(): Promise<void> {
  if (window.__PIMATRIX_INITIAL__) {
    applyInitialState(window.__PIMATRIX_INITIAL__);
    return;
  }

  const [srcRes, outRes, fxRes, camRes, matRes, rtspRes] = await Promise.all([
    fetch("/api/v1/sources?includeHidden=true").catch(() => null),
    fetch("/api/v1/outputs").catch(() => null),
    fetch("/api/v1/effects?includeHidden=true").catch(() => null),
    fetch("/api/v1/cameras").catch(() => null),
    fetch("/api/v1/matrix").catch(() => null),
    fetch("/api/v1/outputs/rtsp").catch(() => null)
  ]);

  if (srcRes?.ok) {
    const data = (await srcRes.json()) as { items: SourceItem[] };
    data.items.forEach((s) => sourcesMap.set(s.id, s));
  }
  if (outRes?.ok) {
    const data = (await outRes.json()) as { items: OutputSnapshot[] };
    data.items.forEach((o) => outputsMap.set(o.id, o));
  }
  if (fxRes?.ok) {
    const data = (await fxRes.json()) as { items: EffectsPipeline[] };
    data.items.forEach((e) => effectsMap.set(e.sourceId, e));
  }
  if (camRes?.ok) {
    const data = (await camRes.json()) as { items: CameraSnapshot[] };
    data.items.forEach((c) => camerasMap.set(c.id, c));
  }
  if (matRes?.ok) {
    matrixState = (await matRes.json()) as MatrixRouteState;
  }
  if (rtspRes?.ok) {
    rtspOut = { ...rtspOut, ...((await rtspRes.json()) as RtspOutState) };
  }
}

/** Re-reads outputs and effects after the backend changed them (a quick option was applied). */
/** Set when the gateway refuses the source poll (login, rights or route): polling stops instead of repeating the error. */
let sourcePollStopped = false;

async function pollSourceStates(): Promise<void> {
  if (document.hidden || sourcePollStopped) return;
  try {
    const res = await fetch("/api/v1/sources?includeHidden=true");
    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 404) sourcePollStopped = true;
      return;
    }
    const data = (await res.json()) as { items: SourceItem[] };
    let changed = false;
    for (const s of data.items) {
      if (sourcesMap.get(s.id)?.state !== s.state) changed = true;
      sourcesMap.set(s.id, s);
    }
    if (changed && activeTab === "outputs") renderOutputsTab();
  } catch { /* keep the last known states */ }
}

async function refreshOutputsState(): Promise<void> {
  const [outRes, fxRes] = await Promise.all([
    fetch("/api/v1/outputs").catch(() => null),
    fetch("/api/v1/effects?includeHidden=true").catch(() => null)
  ]);
  if (outRes?.ok) ((await outRes.json()) as { items: OutputSnapshot[] }).items.forEach((o) => outputsMap.set(o.id, o));
  if (fxRes?.ok) ((await fxRes.json()) as { items: EffectsPipeline[] }).items.forEach((e) => effectsMap.set(e.sourceId, e));
  renderOutputsTab();
}

/**
 * Outside the LAN (the relay is the backend) the live stream is not offered: the relay listener serves a fixed
 * allowlist and answers through request/response only. The header light then follows a session check instead.
 */
function startRelayHeartbeat(): void {
  const sseDot = document.getElementById("sse-dot");
  const sseText = document.getElementById("sse-status-text");
  const beat = async (): Promise<void> => {
    let ok = false;
    try {
      const res = await fetch(`${activeUiBase}/ui/api/session`, { credentials: "include" });
      ok = res.ok;
      if (res.status === 401) void ensureUiSession(activeUiBase ?? "");
    } catch {
      ok = false;
    }
    if (sseDot) sseDot.className = ok ? "w-2 h-2 rounded-full bg-emerald-500 animate-pulse" : "w-2 h-2 rounded-full bg-error";
    if (sseText) sseText.textContent = ok ? "ONLINE (RELAY)" : "RECONNECTING";
  };
  void beat();
  startRtmpStatePolling();
  window.setInterval(() => void beat(), 15000);
  // Source states (live / unavailable) drive the greyed-out offline inputs; re-render only when one changes.
  window.setInterval(() => void pollSourceStates(), 5000);
}

function connectSse(): void {
  // Outside the LAN the relay streams the same events (credentialed, fixed type list). If the stream cannot be
  // kept open there (a proxy that buffers or drops it), fall back to the 15 s session check.
  const sse = new EventSource(resolveApiUrl("/api/v1/events?client=picontrol"), { withCredentials: relayMode });
  const sseDot = document.getElementById("sse-dot");
  const sseText = document.getElementById("sse-status-text");

  sse.addEventListener("open", () => {
    if (sseDot) sseDot.className = "w-2 h-2 rounded-full bg-emerald-500 animate-pulse";
    if (sseText) sseText.textContent = "ONLINE";
  });

  sse.addEventListener("ecosystem", (e) => {
    try {
      const payload = JSON.parse((e as MessageEvent).data) as EcosystemStatus;
      if (payload && Array.isArray(payload.inUseTabs)) {
        applyEcosystemVisibility(payload);
      }
    } catch {
      // ignore
    }
  });

  sse.addEventListener("output", (e) => {
    try {
      const payload = JSON.parse((e as MessageEvent).data) as { output?: OutputSnapshot };
      if (payload.output) {
        outputsMap.set(payload.output.id, payload.output);
        renderOutputsTab();
      }
    } catch {
      // ignore
    }
  });

  sse.addEventListener("effects", (e) => {
    try {
      const payload = JSON.parse((e as MessageEvent).data) as {
        sourceId?: SourceId;
        effects?: EffectsPipeline;
      };
      if (payload.sourceId && payload.effects) {
        effectsMap.set(payload.sourceId, payload.effects);
        renderOutputsTab();
      }
    } catch {
      // ignore
    }
  });

  sse.addEventListener("pipgm", (e) => {
    try {
      const payload = JSON.parse((e as MessageEvent).data) as { pipeline?: PiPgmPipelineSnapshot };
      if (payload.pipeline) {
        pipgmMap.set(payload.pipeline.id, payload.pipeline);
        const existingFx = effectsMap.get(payload.pipeline.id);
        if (existingFx) {
          existingFx.fadeToBlack = payload.pipeline.fadeToBlack;
          existingFx.muted = !payload.pipeline.audioEnabled;
        }
        renderOutputsTab();
      }
    } catch {
      // ignore
    }
  });

  sse.addEventListener("matrix", (e) => {
    try {
      const payload = JSON.parse((e as MessageEvent).data) as MatrixRouteState;
      if (payload) {
        matrixState = {
          locked: Boolean(payload.locked),
          routes: payload.routes || matrixState.routes
        };
        renderMatrixTab();
        renderRoutedToBadges();
      }
    } catch {
      // ignore
    }
  });

  sse.addEventListener("rtsp", (e) => {
    try {
      const payload = JSON.parse((e as MessageEvent).data) as RtspOutState;
      if (payload) {
        rtspOut = { ...rtspOut, ...payload };
        renderRtspSection();
      }
    } catch {
      // ignore
    }
  });

  sse.addEventListener("pisound", (e) => {
    try {
      const payload = JSON.parse((e as MessageEvent).data);
      handlePisoundTelemetry(payload);
    } catch {
      // ignore
    }
  });

  // Live DSP values for the audio tab's DSP page (only applied while that page is open)
  sse.addEventListener("dsp_value", (e) => {
    try {
      handleDspValue(JSON.parse((e as MessageEvent).data));
    } catch {
      // ignore
    }
  });

  sse.addEventListener("camera", (e) => {
    try {
      const payload = JSON.parse((e as MessageEvent).data) as {
        id: string;
        position?: { pan: number; tilt: number; zoom: number };
        streaming?: boolean;
        smartFrame?: CameraSnapshot["smartFrame"];
        privacyBlur?: boolean;
        focusMode?: "auto" | "manual";
      };
      const cam = camerasMap.get(payload.id);
      if (cam) {
        if (payload.position) cam.position = payload.position;
        if (typeof payload.streaming === "boolean") cam.streaming = payload.streaming;
        if (payload.smartFrame) cam.smartFrame = payload.smartFrame;
        if (typeof payload.privacyBlur === "boolean") cam.privacyBlur = payload.privacyBlur;
        if (payload.focusMode) cam.focusMode = payload.focusMode;
        renderCamerasTab();
      }
    } catch {
      // ignore
    }
  });

  let relayErrors = 0;
  sse.addEventListener("error", () => {
    if (relayMode && ++relayErrors >= 3) {
      sse.close();
      startRelayHeartbeat();
      return;
    }
    if (sseDot) sseDot.className = "w-2 h-2 rounded-full bg-error";
    if (sseText) sseText.textContent = "RECONNECTING";
    // The stream may have dropped because the login ended (gateway restart, expiry): ask for it again.
    // Only a 401 counts: a network blip must not lock a page whose login is still good.
    const base = activeUiBase;
    if (base !== null) {
      void originalFetch(`${base}/ui/api/session`, { credentials: "include" })
        .then((res) => { if (res.status === 401) void ensureUiSession(base); })
        .catch(() => {});
    }
  });
}

// Expose global handlers for inline onclick attributes
window.switchTab = (tab) => switchTab(tab, true);
window.openMoreModal = () => (document.getElementById("more-modal-overlay") as HTMLDialogElement)?.showModal();
window.closeMoreModal = () => (document.getElementById("more-modal-overlay") as HTMLDialogElement)?.close();
window.selectMoreTab = (tab: FrontendTabId) => { switchTab(tab); window.closeMoreModal(); };
window.triggerEcosystemProbe = () => void triggerEcosystemProbe();
window.applyEcosystemVisibility = (eco: EcosystemStatus) => applyEcosystemVisibility(eco);
window.closeYoutubeCreateModal = () => (document.getElementById("youtube-create-modal") as HTMLDialogElement)?.close();
window.closeYoutubeStopModal = () => (document.getElementById("youtube-stop-modal") as HTMLDialogElement)?.close();
window.handleAdHocCreateSubmit = () => {
  const title = (document.getElementById("yt-create-title") as HTMLInputElement)?.value.trim();
  const privacy = (document.getElementById("yt-create-privacy") as HTMLSelectElement)?.value as "public" | "unlisted" | "private";
  const desc = (document.getElementById("yt-create-desc") as HTMLTextAreaElement)?.value.trim();
  if (!title) {
    alert("Sy�t� l�hetykselle otsikko.");
    return;
  }
  window.closeYoutubeCreateModal();
  void submitAdHocBroadcast(title, privacy, desc);
};
window.handleConfirmStopBroadcast = () => {
  window.closeYoutubeStopModal();
  void executeStopBroadcast();
};
window.triggerCamDirectorCue = (cue: any) => {
  const targetTally = selectedCameraId === "cam2" ? "tally02" : "tally01";
  void sendDirectorCue(targetTally, cue);
};

window.selectHdmiSource = selectHdmiSource;
window.openAuxModal = openAuxModal;
window.closeAuxModal = closeAuxModal;
window.confirmAuxPick = confirmAuxPick;
window.toggleOutputInputControl = toggleOutputInputControl;
window.toggleInputEffect = toggleInputEffect;
window.openOutputCropModal = openOutputCropModal;
window.openSourceCropModal = openSourceCropModal;
window.closeCropModal = closeCropModal;
window.applySourceCropPreset = applySourceCropPreset;
window.moveSourceCrop = moveSourceCrop;
window.openAuthModal = openAuthModal;
window.logoutNow = logoutNow;
window.closeAuthModal = closeAuthModal;
window.submitAuthPassword = submitAuthPassword;
window.clearAuthPassword = clearAuthPassword;
window.showMediaMtxModal = showMediaMtxModal;
window.closeMediaMtxModal = closeMediaMtxModal;
window.copyMediaMtxPassword = copyMediaMtxPassword;
window.resizeSourceCrop = resizeSourceCrop;
window.toggleSourceCropLockAspect = toggleSourceCropLockAspect;
window.openRtspModal = openRtspModal;
window.closeRtspModal = closeRtspModal;
window.assignRtsp = assignRtsp;
window.setRtspQualityProfile = setRtspQualityProfile;
window.updateRtspCustomQuality = updateRtspCustomQuality;
window.toggleRtspStream = toggleRtspStream;
window.toggleMatrixLock = toggleMatrixLock;
window.routeMatrixCrosspoint = routeMatrixCrosspoint;
window.tapCameraCard = tapCameraCard;
window.toggleCameraRtmp = toggleCameraRtmp;
window.toggleCameraReceive = toggleCameraReceive;
window.toggleCameraMotion = toggleCameraMotion;
window.toggleSavePresetMode = toggleSavePresetMode;
window.setPresetViewMode = setPresetViewMode;
window.renderCameraPresets = renderCameraPresets;
window.handlePresetTap = handlePresetTap;
window.sendPTZMove = sendPTZMove;
window.sendPTZZoom = sendPTZZoom;
window.setFocusMode = setFocusMode;
window.togglePrivacyBlur = togglePrivacyBlur;
window.adjustPtzSpeed = adjustPtzSpeed;


// =========================================================================
// Authentication & MediaMTX Credentials UI Handlers
// =========================================================================

let uiPinSession = false;
let currentSessionInfo: UiSessionInfo | null = null;

function updateAuthHeaderBadge(): void {
  const token = localStorage.getItem("pimatrix_auth_token");
  const authLabel = document.getElementById("top-auth-label");
  const authIcon = document.getElementById("top-auth-icon");
  if (!authLabel || !authIcon) return;

  const isWhitelisted = window.__PIMATRIX_INITIAL__?.isWhitelisted;

  if (uiPinSession) {
    // Signed in: the name (Tunnus) or PIN. A click opens the log-out dialog.
    authLabel.textContent = currentSessionInfo?.auth === "tunnus" && currentSessionInfo?.name ? currentSessionInfo.name : "PIN";
    authIcon.textContent = "account_circle";
    authIcon.classList.remove("text-error", "text-emerald-400");
    authIcon.classList.add("text-primary");
  } else if (isWhitelisted) {
    authLabel.textContent = "LAN PASS";
    authIcon.textContent = "verified_user";
    authIcon.classList.remove("text-error", "text-primary");
    authIcon.classList.add("text-emerald-400");
  } else if (token) {
    authLabel.textContent = "SAVED";
    authIcon.textContent = "lock_open";
    authIcon.classList.remove("text-error", "text-emerald-400");
    authIcon.classList.add("text-primary");
  } else if (window.__PIMATRIX_INITIAL__?.authRequired) {
    authLabel.textContent = "LOCKED";
    authIcon.textContent = "lock";
    authIcon.classList.remove("text-primary", "text-emerald-400");
    authIcon.classList.add("text-error");
  } else {
    authLabel.textContent = "OPEN";
    authIcon.textContent = "lock_open";
    authIcon.classList.remove("text-error", "text-emerald-400");
    authIcon.classList.add("text-primary");
  }
}

/** True once start-up has finished with a session; a login after that reloads the page for fresh data. */
let appStarted = false;

function setSignedOut(signedOut: boolean): void {
  document.body.classList.toggle("signed-out", signedOut);
}

let pinModalResolve: (((value: UiSessionInfo | null) => void) | null) = null;
let isMandatoryAuth = false;

export function promptPinModal(base: string, mandatory = true): Promise<UiSessionInfo | null> {
  return new Promise((resolve) => {
    const modal = document.getElementById("auth-modal-overlay") as HTMLDialogElement | null;
    if (!modal) {
      resolve(null);
      return;
    }

    pinModalResolve = resolve;
    isMandatoryAuth = mandatory;
    if (mandatory) setSignedOut(true);
    activeUiBase = base;

    const closeBtn = document.getElementById("auth-close-btn");
    const cancelBtn = document.getElementById("auth-cancel-btn");
    const input = document.getElementById("gate-code") as HTMLInputElement | null;
    const errorMsg = document.getElementById("auth-error-msg");
    const desc = document.getElementById("auth-dialog-desc");
    const title = document.getElementById("auth-dialog-title");

    if (closeBtn) closeBtn.style.display = mandatory ? "none" : "";
    if (cancelBtn) cancelBtn.style.display = mandatory ? "none" : "";
    if (desc) desc.textContent = mandatory ? "Kirjaudu sisään Tunnuksella tai syötä PIN-koodi jatkaaksesi:" : "Kirjaudu Tunnuksella tai syötä ohjaussalasana:";
    if (title) title.textContent = mandatory ? "Kirjautuminen / Sign In" : "Control Authentication";

    if (errorMsg) {
      errorMsg.textContent = "";
      errorMsg.classList.add("hidden");
    }

    // A second refused request must not wipe a PIN that is being typed.
    if (input && !modal.open) {
      input.value = "";
    }

    // A browser without -webkit-text-security must still hide the digits.
    if (input && !CSS.supports("-webkit-text-security", "disc")) input.type = "password";

    if (!modal.open) {
      modal.showModal();
    }
    input?.focus();
  });
}

registerPinPromptHandler(promptPinModal);

/** The one redirect URI registered for Tunnus: the root of the app. Tab paths such as /voice are not registered. */
function tunnusRedirectUri(): string {
  return new URL("/", window.location.origin).href;
}

export async function loginWithTunnus(): Promise<void> {
  const errorMsg = document.getElementById("auth-error-msg");
  if (errorMsg) {
    errorMsg.textContent = "";
    errorMsg.classList.add("hidden");
  }

  // Generate PKCE code verifier and challenge
  const array = new Uint8Array(32);
  window.crypto.getRandomValues(array);
  const codeVerifier = Array.from(array, (byte) => ("0" + byte.toString(16)).slice(-2)).join("");
  
  const encoder = new TextEncoder();
  const data = encoder.encode(codeVerifier);
  const digest = await window.crypto.subtle.digest("SHA-256", data);
  const base64Digest = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const state = Math.random().toString(36).substring(2, 15);
  sessionStorage.setItem("tunnus_oidc_state", state);
  sessionStorage.setItem("tunnus_oidc_verifier", codeVerifier);
  // The page to return to after login. The redirect URI itself is always the registered root.
  sessionStorage.setItem("tunnus_oidc_return", window.location.pathname + window.location.search);

  const issuer = "https://kehitys.riihimaenseurakunta.fi/identity";
  const authEndpoint = `${issuer}/auth`;
  const redirectUri = tunnusRedirectUri();
  const clientId = "pigateway";

  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "openid profile email groups",
    state,
    code_challenge: base64Digest,
    code_challenge_method: "S256"
  });

  window.location.href = `${authEndpoint}?${params.toString()}`;
}

(window as unknown as { loginWithTunnus: () => void }).loginWithTunnus = loginWithTunnus;

/** The lock button: with a PIN session it locks at once (session ended on the gateway, PIN asked again). */
export async function lockNow(): Promise<boolean> {
  if (!activeUiBase) return false;
  try {
    const res = await fetch(`${activeUiBase}/ui/api/session`, { credentials: "include" });
    if (!res.ok) return false;
    await fetch(`${activeUiBase}/ui/api/logout`, { method: "POST", credentials: "include" });
  } catch {
    return false;
  }
  localStorage.removeItem("pimatrix_auth_token");
  uiPinSession = false;
  updateAuthHeaderBadge();
  void promptPinModal(activeUiBase, true);
  return true;
}

/** The header button: signed in opens the log-out dialog; signed out opens the login dialog. */
export function openAuthModal(): void {
  if (uiPinSession) {
    openLogoutDialog();
    return;
  }
  if (activeUiBase) {
    void promptPinModal(activeUiBase, false);
    return;
  }
  openLegacyAuthModal();
}

function openLogoutDialog(): void {
  const dialog = document.getElementById("logout-modal-overlay") as HTMLDialogElement | null;
  if (!dialog) return;
  const who = document.getElementById("logout-who");
  if (who) who.textContent = currentSessionInfo?.name ? `Signed in as ${currentSessionInfo.name}.` : "Signed in with the PIN.";
  dialog.showModal();
}

/** Ends the gateway session, then asks for a login again. */
export async function logoutNow(): Promise<void> {
  (document.getElementById("logout-modal-overlay") as HTMLDialogElement | null)?.close();
  if (activeUiBase) {
    try {
      await fetch(`${activeUiBase}/ui/api/logout`, { method: "POST", credentials: "include" });
    } catch {
      // The session cookie expires on its own if the request fails.
    }
  }
  localStorage.removeItem("pimatrix_auth_token");
  uiPinSession = false;
  currentSessionInfo = null;
  updateAuthHeaderBadge();
  void promptPinModal(activeUiBase ?? "", true);
}

function openLegacyAuthModal(): void {
  const modal = document.getElementById("auth-modal-overlay") as HTMLDialogElement | null;
  if (!modal) return;

  isMandatoryAuth = false;
  const closeBtn = document.getElementById("auth-close-btn");
  const cancelBtn = document.getElementById("auth-cancel-btn");
  const input = document.getElementById("gate-code") as HTMLInputElement | null;
  const errorMsg = document.getElementById("auth-error-msg");
  const desc = document.getElementById("auth-dialog-desc");
  const title = document.getElementById("auth-dialog-title");

  if (closeBtn) closeBtn.style.display = "";
  if (cancelBtn) cancelBtn.style.display = "";
  if (desc) desc.textContent = "Syötä ohjaussalasana tai PIN-koodi:";
  if (title) title.textContent = "Control Authentication";

  if (input) {
    input.value = localStorage.getItem("pimatrix_auth_token") || "";
  }
  const isWhitelisted = window.__PIMATRIX_INITIAL__?.isWhitelisted;
  const clientIp = window.__PIMATRIX_INITIAL__?.clientIp;
  if (isWhitelisted && errorMsg) {
    errorMsg.textContent = `Operator LAN IP (${clientIp || "Whitelisted"}) is authorized. Password entry is optional.`;
    errorMsg.classList.remove("hidden", "text-error");
    errorMsg.classList.add("text-emerald-400");
  } else if (errorMsg) {
    errorMsg.classList.remove("text-emerald-400");
    errorMsg.classList.add("text-error", "hidden");
    errorMsg.textContent = "";
  }
  if (!modal.open) {
    modal.showModal();
  }
  input?.focus();
}

export function closeAuthModal(): void {
  if (isMandatoryAuth) return; // Do not allow leaving this modal until a correct pin is given
  const modal = document.getElementById("auth-modal-overlay") as HTMLDialogElement | null;
  modal?.close();
  if (pinModalResolve) {
    pinModalResolve(null);
    pinModalResolve = null;
  }
}

export async function submitAuthPassword(): Promise<void> {
  const input = document.getElementById("gate-code") as HTMLInputElement | null;
  const rememberCheck = document.getElementById("auth-remember-check") as HTMLInputElement | null;
  const errorMsg = document.getElementById("auth-error-msg");
  const pin = input?.value?.trim() || "";

  if (!pin) {
    if (errorMsg) {
      errorMsg.textContent = "Syötä PIN-koodi";
      errorMsg.classList.remove("hidden");
    }
    input?.focus();
    return;
  }

  try {
    const base = activeUiBase || "";
    let sessionRole = "lan";
    let loginOk = false;
    let uiSessionOk = false;

    // 1. Authenticate with the UI listener session API
    try {
      const loginRes = await fetch(`${base}/ui/api/login`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin })
      });
      if (loginRes.ok) {
        loginOk = true;
        uiSessionOk = true;
        const body = (await loginRes.json()) as { role?: string };
        sessionRole = body.role || "lan";
      }
    } catch {
      // If UI listener endpoint is not reached, fall back to verify
    }

    // 2. Also check pimatrix legacy verify if UI listener wasn't reachable
    if (!loginOk) {
      try {
        const verifyRes = await originalFetch("/api/v1/auth/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key: pin })
        });
        if (verifyRes.ok) loginOk = true;
      } catch {
        // verify failed
      }
    }

    if (loginOk) {
      // A PIN session lasts 24 h from the last activity; never keep the PIN itself (that would bypass the expiry).
      if (rememberCheck?.checked && !uiSessionOk) {
        localStorage.setItem("pimatrix_auth_token", pin);
      } else {
        localStorage.removeItem("pimatrix_auth_token");
      }
      if (uiSessionOk) {
        uiPinSession = true;
        currentSessionInfo = { role: sessionRole, auth: "pin" };
      }
      updateAuthHeaderBadge();
      const wasLocked = isMandatoryAuth;
      isMandatoryAuth = false;
      // Signed in again in a running page: load it afresh, so nothing stale stays on screen.
      if (wasLocked && appStarted) {
        window.location.reload();
        return;
      }
      setSignedOut(false);
      const modal = document.getElementById("auth-modal-overlay") as HTMLDialogElement | null;
      modal?.close();
      if (pinModalResolve) {
        pinModalResolve({ role: sessionRole, auth: "pin" });
        pinModalResolve = null;
      }
    } else {
      if (errorMsg) {
        errorMsg.textContent = "Väärä PIN-koodi (Wrong PIN)";
        errorMsg.classList.remove("hidden");
      }
      if (input) {
        input.value = "";
        input.focus();
      }
    }
  } catch (err) {
    if (errorMsg) {
      errorMsg.textContent = "Yhteysvirhe: " + String(err);
      errorMsg.classList.remove("hidden");
    }
  }
}

export function clearAuthPassword(): void {
  localStorage.removeItem("pimatrix_auth_token");
  const input = document.getElementById("gate-code") as HTMLInputElement | null;
  if (input) input.value = "";
  updateAuthHeaderBadge();
  const errorMsg = document.getElementById("auth-error-msg");
  if (errorMsg) {
    errorMsg.textContent = "Saved password cleared.";
    errorMsg.classList.remove("hidden");
  }
}

export function showMediaMtxModal(): void {
  const modal = document.getElementById("mediamtx-modal-overlay") as HTMLDialogElement | null;
  if (!modal) return;

  const host = window.location.hostname || "127.0.0.1";
  const rtmpElem = document.getElementById("rtmp-ingest-val");
  const srtElem = document.getElementById("srt-ingest-val");
  const passElem = document.getElementById("mediamtx-pass-val");

  if (rtmpElem) rtmpElem.textContent = `rtmp://${host}:1935/<sourceId>`;
  if (srtElem) srtElem.textContent = `srt://${host}:8890?streamid=publish:<sourceId>`;
  if (passElem) {
    const pw = window.__PIMATRIX_INITIAL__?.mediaMtxPassword;
    passElem.textContent = pw ? pw : "None (Open)";
  }

  modal.showModal();
}

export function closeMediaMtxModal(): void {
  const modal = document.getElementById("mediamtx-modal-overlay") as HTMLDialogElement | null;
  modal?.close();
}

export function copyMediaMtxPassword(): void {
  const pw = window.__PIMATRIX_INITIAL__?.mediaMtxPassword || "";
  if (pw) {
    navigator.clipboard.writeText(pw);
  }
}

(window as unknown as { copyIngestVal: (id: string) => void }).copyIngestVal = (id: string) => {
  const elem = document.getElementById(id);
  if (elem?.textContent) {
    navigator.clipboard.writeText(elem.textContent.trim());
  }
};

async function bootstrap(): Promise<void> {
  const lanBase = resolveGatewayBaseUrl();
  const relayRaw = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_RELAY_URL ?? "";
  const relayBase = relayRaw.replace(/\/+$/, "");
  const uiBase = await chooseUiBackend(lanBase, relayBase);
  activeUiBase = uiBase;
  if (uiBase && uiBase === relayBase) {
    setRuntimeGatewayBase(uiBase);
    relayMode = true;
  }
  installCredentialedFetch(uiBase);

  // Check if returning from Tunnus OIDC authorization redirect (?code=...&state=...)
  const urlParams = new URLSearchParams(window.location.search);
  const authCode = urlParams.get("code");
  const authState = urlParams.get("state");
  if (authCode) {
    const savedState = sessionStorage.getItem("tunnus_oidc_state");
    const codeVerifier = sessionStorage.getItem("tunnus_oidc_verifier");
    if (!savedState || authState === savedState) {
      sessionStorage.removeItem("tunnus_oidc_state");
      sessionStorage.removeItem("tunnus_oidc_verifier");
      try {
        const loginRes = await fetch(`${uiBase}/ui/api/login`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: authCode,
            redirectUri: tunnusRedirectUri(),
            codeVerifier
          })
        });
        if (!loginRes.ok) throw new Error("Tunnus login rejected");
        // Back to the page the user started from, now with the session cookie set.
        const returnPath = sessionStorage.getItem("tunnus_oidc_return");
        sessionStorage.removeItem("tunnus_oidc_return");
        if (returnPath && returnPath !== "/") {
          window.location.replace(returnPath);
          return;
        }
      } catch {
        const errorMsg = document.getElementById("auth-error-msg");
        if (errorMsg) {
          errorMsg.textContent = "Tunnus login failed. Please retry or use the PIN.";
          errorMsg.classList.remove("hidden");
        }
      }
      urlParams.delete("code");
      urlParams.delete("state");
      urlParams.delete("iss");
      const cleanSearch = urlParams.toString();
      const cleanUrl = window.location.pathname + (cleanSearch ? `?${cleanSearch}` : "") + window.location.hash;
      window.history.replaceState({}, document.title, cleanUrl);
    }
  }

  // Bound before the prompt opens, so it cannot be dismissed while start-up waits for the login.
  bindDialogBackdropDismiss("auth-modal-overlay");
  const session = await ensureUiSession(uiBase);
  currentSessionInfo = session;
  // A session counts even on the same-origin LAN page (empty base); the "local" placeholder does not.
  uiPinSession = Boolean(session && session.role !== "local");
  if (session) {
    setSignedOut(false);
    appStarted = true;
    // Sent here to sign in from the multiview page: go back to it. Only that one page, never an arbitrary address.
    if (new URLSearchParams(window.location.search).get("next") === "/multiview.html") {
      window.location.replace("/multiview.html");
      return;
    }
  }
  // A Tunnus admin on the relay has role lan, so the listener decides too: "relay" means outside the LAN.
  const isOutsideLan = Boolean(relayBase && uiBase === relayBase && session?.role !== "lan") || session?.role === "relay" || session?.listener === "relay" || new URLSearchParams(window.location.search).has("relay");
  setOutsideLan(isOutsideLan);
  serverModules = await fetchServerModules(uiBase);
  applyModuleVisibility(serverModules, isOutsideLan);

  // The address names the page to open. When module toggles hide that page, the first visible one opens.
  activeTab = tabFromPath(window.location.pathname) ?? "outputs";
  if (activeTab === "timer" || activeTab === "tally") activeTab = "rules";
  openRendererPath(window.location.pathname);
  const activeTabPanel = document.getElementById(`tab-${activeTab}`);
  if (activeTabPanel && activeTabPanel.style.display === "none") {
    const candidateTabs: FrontendTabId[] = ["outputs", "sound", "inputs", "cameras", "youtube", "voice", "radio", "renderer", "rules", "status"];
    const firstEnabled = candidateTabs.find((t) => {
      const p = document.getElementById(`tab-${t}`);
      return p && p.style.display !== "none";
    });
    if (firstEnabled) activeTab = firstEnabled;
  }
  bindDialogBackdropDismiss("mediamtx-modal-overlay");
  updateAuthHeaderBadge();
  bindDialogBackdropDismiss("aux-modal-overlay");
  bindDialogBackdropDismiss("rtsp-modal-overlay");
  bindDialogBackdropDismiss("crop-modal-overlay");
  bindDialogBackdropDismiss("comp-settings-modal");
  bindOutputHeadersLongPressForCrop();
  bindCameraCardHoldToOpen();
  bindCamControlDialog();
  bindCropInteractiveDrag();
  bindThumbCaptureButton();
  document.getElementById("crop-modal-overlay")?.addEventListener("close", () => window.setCropDialogTab("crop"));
  initAtemView(showToast);
  initGraphicsTab(showToast);
  initCompositeTab(showToast);
  initQuickOptions(showToast, refreshOutputsState);
  initVoiceTab();
  initRendererTab();
  const ytRoot = document.getElementById("youtube-root");
  if (ytRoot) initYoutubeTab(ytRoot);
  const tallyRoot = document.getElementById("tally-root");
  if (tallyRoot) initTallyTab(tallyRoot);
  const radioRoot = document.getElementById("radio-root");
  if (radioRoot) initRadioTab(radioRoot);
  const soundRoot = document.getElementById("sound-root");
  setDspRights(dspRightsFor(session, isOutsideLan));
  if (soundRoot) initSoundTab(soundRoot, showToast);
  const timerRoot = document.getElementById("timer-root");
  if (timerRoot) initTimerTab(timerRoot);
  initBottomBarSettings();
  startFrozenNotice();
  const rulesRoot = document.getElementById("rules-root");
  if (rulesRoot) initRulesTab(rulesRoot);
  initVenueMap();
  initDetect({ toast: showToast, openMap: () => void openVenueMap() });
  void fetch("/api/v1/composites/compose1")
    .then((r) => (r.ok ? (r.json() as Promise<{ keyColor?: string }>) : null))
    .then((c) => {
      if (c?.keyColor) {
        composeKeyColor = c.keyColor;
        renderOutputsTab();
      }
    })
    .catch(() => undefined);

  await fetchInitialFromApiIfNeeded();
  syncCameraLabelsFromEnvAndBackend();

  void fetch("/api/v1/ecosystem")
    .then((r) => (r.ok ? (r.json() as Promise<EcosystemStatus>) : null))
    .then((eco) => {
      if (eco?.inUseTabs) {
        applyEcosystemVisibility(eco);
      }
    })
    .catch(() => undefined);

  switchTab(activeTab, false);
  renderOutputsTab();
  renderMatrixTab();
  renderCamerasTab();
  startRtmpStatePolling();
  connectSse();
  // A link from the Canva "Go live" button: /run/<id> shows or runs the saved action list.
  const runId = currentRunId();
  if (runId) void openRunPage(runId, isOutsideLan, () => switchTab("renderer"));
}

void bootstrap();
