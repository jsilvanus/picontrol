/**
 * Sound / Mixer Tab (d:\picontrol\ui\src\sound-tab.ts)
 *
 * Full multi-mix audio mixer interface for Riihimäen Keskuskirkko:
 * - Multi-mix: Sali (Kirkkosali PA), Striimi (Broadcast / YouTube), Web Radio output master.
 * - Sali & Striimi have independent per-channel faders and mute/unmute toggles.
 * - Real-time VU meter peaks (-60 to 0 dBFS) and active talker indicators via SSE.
 * - Configurable channel visibility with modal, presets ("Messu", "Bändi", "Kaikki"),
 *   and localStorage persistence.
 * - Master output section for Sali, Striimi, and Web Radio (RADIO VOL, Harman Obj 360).
 * - Write gate panel (soft layer of the DSP write gate and the AGC gate) and a confirm
 *   dialog for every proposal pisound answers with (nothing changes before confirmation).
 */

import {
  errorMessage,
  detectorSetBody,
  feedbackModeOptions,
  feedbackSetBody,
  guardCoverage,
  isFeedbackDetectorState,
  formatZones,
  gateModeFor,
  isFeedbackGuardState,
  isGateDisabled,
  isGateOn,
  isGateState,
  isHardOff,
  isWriteProposal,
  needsArmingConfirm,
  nextConfirmStep,
  requiredCount,
  type FeedbackDetectorState,
  type FeedbackGuardMode,
  type FeedbackGuardState,
  type GateLayer,
  type GateState,
  type WriteProposal
} from "./sound-gate";
import { configureDspPage, mountDspPage, setDspPageOpen } from "./dsp-page";

export interface ChannelMeta {
  id: string;
  name: string;
  role: string;
  group: "handheld" | "madonna" | "wired";
  channelIndex: number;
  profile: string;
}

export const ALL_CHANNELS: ChannelMeta[] = [
  // Wireless Handhelds (1-4)
  { id: "kapula1", name: "Kapula 1", role: "Liturgi / Pappi", group: "handheld", channelIndex: 0, profile: "speech" },
  { id: "kapula2", name: "Kapula 2", role: "Kanttori / Avustaja", group: "handheld", channelIndex: 1, profile: "speech" },
  { id: "kapula3", name: "Kapula 3", role: "Lukija / Tekstinlukija", group: "handheld", channelIndex: 2, profile: "speech" },
  { id: "kapula4", name: "Kapula 4", role: "Vierailija / Varakapula", group: "handheld", channelIndex: 3, profile: "speech" },

  // Wireless Madonnas (1-10)
  { id: "madonna1", name: "Madonna 1", role: "Pappi / Liturgi", group: "madonna", channelIndex: 4, profile: "speech" },
  { id: "madonna2", name: "Madonna 2", role: "Avustava pappi", group: "madonna", channelIndex: 5, profile: "speech" },
  { id: "madonna3", name: "Madonna 3", role: "Kanttori", group: "madonna", channelIndex: 6, profile: "speech" },
  { id: "madonna4", name: "Madonna 4", role: "Nuorisotyöntekijä", group: "madonna", channelIndex: 7, profile: "speech" },
  { id: "madonna5", name: "Madonna 5", role: "Varamadonna 5", group: "madonna", channelIndex: 8, profile: "speech" },
  { id: "madonna6", name: "Madonna 6", role: "Varamadonna 6", group: "madonna", channelIndex: 9, profile: "speech" },
  { id: "madonna7", name: "Madonna 7", role: "Varamadonna 7", group: "madonna", channelIndex: 10, profile: "speech" },
  { id: "madonna8", name: "Madonna 8", role: "Varamadonna 8", group: "madonna", channelIndex: 11, profile: "speech" },
  { id: "madonna9", name: "Madonna 9", role: "Varamadonna 9", group: "madonna", channelIndex: 12, profile: "speech" },
  { id: "madonna10", name: "Madonna 10", role: "Varamadonna 10", group: "madonna", channelIndex: 13, profile: "speech" },

  // Sanctuary Fixed Speech Mics (1-6)
  { id: "wired1", name: "Saarnatuoli", role: "Kiinteä saarnamikki", group: "wired", channelIndex: 14, profile: "speech" },
  { id: "wired2", name: "Alttari Vasen", role: "Alttarimikki V", group: "wired", channelIndex: 15, profile: "speech" },
  { id: "wired3", name: "Alttari Oikea", role: "Alttarimikki O", group: "wired", channelIndex: 16, profile: "speech" },
  { id: "wired4", name: "Lukupulpetti", role: "Tekstinlukupulpetti", group: "wired", channelIndex: 17, profile: "speech" },
  { id: "wired5", name: "Kuoro Vasen", role: "Kuoromikki V", group: "wired", channelIndex: 18, profile: "choir" },
  { id: "wired6", name: "Kuoro Oikea", role: "Kuoromikki O", group: "wired", channelIndex: 19, profile: "choir" },

  // Pulpit Drops & Instruments (7-12)
  { id: "wired7", name: "AV09 Vasen", role: "Lattiarasia 1 (piano)", group: "wired", channelIndex: 20, profile: "piano" },
  { id: "wired8", name: "AV09 Oikea", role: "Lattiarasia 2 (kitara)", group: "wired", channelIndex: 21, profile: "guitar" },
  { id: "wired9", name: "AV10 Vasen", role: "Lattiarasia 3 (rummut)", group: "wired", channelIndex: 22, profile: "drums" },
  { id: "wired10", name: "AV10 Oikea", role: "Lattiarasia 4 (bändi)", group: "wired", channelIndex: 23, profile: "custom" },
  { id: "wired11", name: "Urut", role: "Pääurut / parvi", group: "wired", channelIndex: 24, profile: "organ" },
  { id: "wired12", name: "Parvi Ambient", role: "Tilaääni (vain striimi/radio)", group: "wired", channelIndex: 25, profile: "ambient" }
];

export const PRESET_MESSU = ["kapula1", "kapula2", "madonna1", "wired1", "wired2", "wired3", "wired4", "wired11", "wired12"];
export const PRESET_BANDI = ["kapula1", "kapula2", "kapula3", "kapula4", "madonna1", "madonna2", "wired7", "wired8", "wired9", "wired10", "wired11", "wired12"];

const STORAGE_VISIBLE_KEY = "picontrol_visible_mics";
const STORAGE_MIX_KEY = "picontrol_sound_active_mix";

export type ActiveMixId = "sali" | "striimi";

let containerEl: HTMLElement | null = null;
let activeMix: ActiveMixId = (localStorage.getItem(STORAGE_MIX_KEY) as ActiveMixId) || "sali";
let visibleChannelIds: Set<string> = loadVisibleChannels();
let soundApiBase: string = resolveSoundBase();
let toastCallback: ((msg: string) => void) | null = null;
// Audio tab page: the mixer, or the DSP browser (object tree, values, watch toggles, drift)
let soundPage: "mixer" | "dsp" = "mixer";
let soundTabActive = false;

// Write gate state (soft layer + hard layer as reported by pisound); null = not loaded / unavailable
const gateStates: Record<GateLayer, GateState | null> = { dsp: null, agc: null };
// PA feedback guard state (pigateway proxies pisound); null = not loaded
let feedbackGuard: FeedbackGuardState | null = null;
// pivoice feedback detector; null = unreachable
let feedbackDetector: FeedbackDetectorState | null = null;
// Proposal waiting for confirmation in the confirm dialog
let pendingProposal: WriteProposal | null = null;
let pendingDone = 0;
let pendingDoneMessage = "";

// Local channel snapshot cache
interface LocalChannelState {
  id: string;
  name: string;
  role: string;
  profile: string;
  volumePercent: number;
  isOn: boolean;
  peakDbfs: number;
  signalPresent: boolean;
  isSolo?: boolean;
}

const localChannels = new Map<string, LocalChannelState>();
const masterLevels: Record<string, { volumePercent: number; isMuted: boolean }> = {
  sali: { volumePercent: 80, isMuted: false },
  striimi: { volumePercent: 75, isMuted: false },
  webradio: { volumePercent: 85, isMuted: false }
};

let isConnected = false;
let isStale = true;

function loadVisibleChannels(): Set<string> {
  try {
    const raw = localStorage.getItem(STORAGE_VISIBLE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length > 0) return new Set(arr);
    }
  } catch {
    // fallback
  }
  return new Set(PRESET_MESSU);
}

function saveVisibleChannels(ids: Set<string>): void {
  visibleChannelIds = ids;
  localStorage.setItem(STORAGE_VISIBLE_KEY, JSON.stringify([...ids]));
}

export function resolveSoundBase(search: string = window.location.search): string {
  const fromQuery = new URLSearchParams(search).get("sound");
  const fromEnv = (import.meta as unknown as { env: Record<string, string> }).env?.VITE_PISOUND_API_URL;
  if (fromQuery) return fromQuery.replace(/\/+$/, "");
  if (fromEnv) return fromEnv.replace(/\/+$/, "");
  // Default to gateway same-origin
  return "";
}

function escapeHtml(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface ApiResult<T> {
  ok: boolean;
  /** HTTP status; 0 when the request never got an answer. */
  status: number;
  /** Parsed JSON body (any status), null when empty or not JSON. */
  body: T | null;
  /** Raw response text (or network error text). */
  text: string;
}

async function apiCall<T>(method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
  const url = `${soundApiBase}${path}`;
  try {
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let parsed: T | null = null;
    try {
      parsed = text ? (JSON.parse(text) as T) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      console.warn(`[SoundTab] API call ${method} ${path} failed with ${res.status}`);
    }
    return { ok: res.ok, status: res.status, body: parsed, text };
  } catch (err) {
    console.warn(`[SoundTab] API call ${method} ${path} error:`, err);
    return { ok: false, status: 0, body: null, text: err instanceof Error ? err.message : String(err) };
  }
}

export function initSoundTab(root: HTMLElement, showToast?: (msg: string) => void): void {
  containerEl = root;
  if (showToast) toastCallback = showToast;
  configureDspPage({
    request: apiCall,
    propose: (method, path, body, doneMessage) => sendWrite(method, path, body, doneMessage),
    // Unload-safe: keepalive lets the lease release go out while the page is going away (server expiry backstops it)
    keepalive: (method, path) => {
      void fetch(`${soundApiBase}${path}`, { method, keepalive: true }).catch(() => undefined);
    },
    toast: (msg) => toastCallback?.(msg)
  });

  // Initialize local channels from ALL_CHANNELS
  for (const ch of ALL_CHANNELS) {
    localChannels.set(ch.id, {
      id: ch.id,
      name: ch.name,
      role: ch.role,
      profile: ch.profile,
      volumePercent: ch.id === "wired12" && activeMix === "sali" ? 0 : 75,
      isOn: ch.id === "wired12" && activeMix === "sali" ? false : ch.id === "kapula1" || ch.id === "wired1" || ch.id === "wired3",
      peakDbfs: -60,
      signalPresent: false,
      isSolo: false
    });
  }

  render();
  void fetchInitialMixState();
}

export function setSoundTabActive(active: boolean): void {
  soundTabActive = active;
  syncDspOpen();
  if (active) {
    void fetchInitialMixState();
  }
}

/** The DSP page is open only while the audio tab is shown and the DSP page is selected. */
function syncDspOpen(): void {
  setDspPageOpen(soundTabActive && soundPage === "dsp");
}

function switchSoundPage(page: "mixer" | "dsp"): void {
  soundPage = page;
  render();
  syncDspOpen();
}

async function fetchInitialMixState(): Promise<void> {
  const data = (
    await apiCall<{
      mixes?: Array<{ id: string; name: string }>;
      masterStates?: Array<{ id: string; volumePercent: number; isMuted: boolean }>;
    }>("GET", "/api/v1/mixes")
  ).body;

  if (data?.masterStates) {
    for (const m of data.masterStates) {
      if (masterLevels[m.id]) {
        masterLevels[m.id] = { volumePercent: m.volumePercent, isMuted: m.isMuted };
      }
    }
  }

  // Also fetch channel states for active mix
  const mixDetail = (
    await apiCall<{
      id: string;
      channels?: Record<string, { enabled: boolean; volumePercent: number }>;
    }>("GET", `/api/v1/mixes/${activeMix}`)
  ).body;

  if (mixDetail?.channels) {
    for (const [id, send] of Object.entries(mixDetail.channels)) {
      const local = localChannels.get(id);
      if (local) {
        local.isOn = send.enabled;
        local.volumePercent = send.volumePercent;
      }
    }
  }

  isConnected = true;
  isStale = false;
  renderChannelGrid();
  renderMasterOutputs();
  await fetchGateState();
}

// ============================================================================
// Write gate panel (soft layers) and AGC gate
// ============================================================================

function gatePath(layer: GateLayer): string {
  return layer === "dsp" ? "/api/v1/dsp/gate" : "/api/v1/agc/gate";
}

async function fetchGateState(): Promise<void> {
  const [dsp, agc] = await Promise.all([
    apiCall<GateState>("GET", gatePath("dsp")),
    apiCall<GateState>("GET", gatePath("agc"))
  ]);
  gateStates.dsp = dsp.ok && isGateState(dsp.body) ? dsp.body : null;
  gateStates.agc = agc.ok && isGateState(agc.body) ? agc.body : null;
  const fb = await apiCall<FeedbackGuardState>("GET", "/api/v1/feedback-guard");
  feedbackGuard = fb.ok && isFeedbackGuardState(fb.body) ? fb.body : null;
  const det = await apiCall<FeedbackDetectorState>("GET", "/api/v1/voice/feedback-guard");
  feedbackDetector = det.ok && isFeedbackDetectorState(det.body) ? det.body : null;
  renderGatePanel();
}

async function setGate(layer: GateLayer, mode: string): Promise<void> {
  const label = layer === "dsp" ? "Yleinen kirjoitus" : "AGC";
  const res = await apiCall<GateState>("PUT", gatePath(layer), { mode });
  if (res.ok) {
    toastCallback?.(`${label}: ${mode === "off" ? "Pois" : mode === "confirm" ? "Vahvistus" : "Ohitus"}`);
  } else {
    toastCallback?.(`${label} ei muuttunut: ${errorMessage(res.status, res.body, res.text)}`);
  }
  await fetchGateState();
}

function renderGatePanel(): void {
  const el = document.getElementById("sound-gate-panel");
  if (!el) return;

  el.innerHTML = `
    <div class="p-3.5 rounded-xl bg-surface-container-low border border-outline-variant/40 shadow-sm space-y-3">
      <div class="flex items-center gap-2">
        <div class="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
          <span class="material-symbols-outlined text-[20px]">lock</span>
        </div>
        <div>
          <span class="font-headline-sm text-[15px] font-bold text-on-surface leading-none block">Äänen kirjoitusportit</span>
          <span class="font-label-sm text-[10px] text-on-surface-variant">Mikä tahansa muutos DSP:hen vaatii portin ja vahvistuksen</span>
        </div>
      </div>
      ${renderGateRow("dsp", "Yleinen kirjoitus", "Pois", "Vahvistus")}
      <div class="space-y-1">
        ${renderGateRow("agc", "AGC", "Pois", "Ohitus")}
        <p class="text-[10px] text-on-surface-variant pl-1">Ohitus: AGC säätää fadereita ilman vahvistusta</p>
      </div>
      ${renderFeedbackGuard()}
    </div>
  `;

  el.querySelectorAll<HTMLButtonElement>("button[data-gate-layer]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const layer = btn.dataset.gateLayer as GateLayer;
      const on = btn.dataset.gateOn === "1";
      void setGate(layer, gateModeFor(layer, on));
    });
  });
  el.querySelectorAll<HTMLButtonElement>("button[data-feedback-mode]").forEach((btn) => {
    btn.addEventListener("click", () => void setFeedbackGuard(btn.dataset.feedbackMode as FeedbackGuardMode));
  });
  el.querySelector<HTMLButtonElement>("button[data-feedback-clear]")?.addEventListener("click", () => void clearFeedbackBanner());
}

/** PA feedback guard: off / alert / mute, plus the muted-by-guard banner. */
function renderFeedbackGuard(): string {
  const st = feedbackGuard;
  if (!st) return `<div class="text-[10px] text-on-surface-variant pl-1">Feedback guard: unavailable</div>`;
  const options = feedbackModeOptions(st.hard);
  const buttons = (["off", "alert", "mute"] as const).map((mode) => {
    const allowed = options.includes(mode);
    const active = st.soft === mode;
    const cls = active ? "bg-primary text-on-primary" : "bg-surface-container text-on-surface-variant";
    const label = mode === "off" ? "Off" : mode === "alert" ? "Alert only" : "Mute PA";
    return `<button type="button" data-feedback-mode="${mode}" ${allowed ? "" : "disabled"} class="px-2.5 py-1 rounded-lg font-label-sm text-[11px] font-bold uppercase disabled:opacity-40 disabled:cursor-not-allowed ${cls}">${label}</button>`;
  }).join("");
  const cov = guardCoverage(st.soft, feedbackDetector);
  const coverageLine = `<p class="text-[11px] font-bold ${cov.ok ? "text-on-surface-variant" : "text-error"} pl-1">Detector (pivoice): ${cov.message}</p>`;
  const banner = st.mutedByGuard
    ? `<div class="p-2 rounded-lg bg-error-container text-on-error-container text-[11px] flex items-center justify-between gap-2">
         <span>Feedback guard muted the PA${st.mutedAt ? ` at ${new Date(st.mutedAt).toLocaleTimeString()}` : ""}. Unmute by hand.</span>
         <button type="button" data-feedback-clear="1" class="px-2 py-0.5 rounded bg-surface-container text-on-surface text-[10px] font-bold uppercase">Dismiss</button>
       </div>`
    : "";
  return `<div class="space-y-1">
      <div class="flex items-center justify-between gap-2">
        <span class="font-label-sm text-[12px] font-bold text-on-surface">Feedback guard</span>
        <div class="flex gap-1">${buttons}</div>
      </div>
      <p class="text-[10px] text-on-surface-variant pl-1">Alert only records feedback. Mute PA mutes Main L and R on a confirmed feedback. It never unmutes.</p>
      ${coverageLine}
      ${banner}
    </div>`;
}

async function setFeedbackGuard(mode: FeedbackGuardMode): Promise<void> {
  const current = feedbackGuard;
  if (!current) return;
  let restatement: string | undefined;
  if (needsArmingConfirm(current.soft, mode) && current.armingRestatement) {
    const text = current.armingRestatement;
    if (!window.confirm(`Arm the feedback guard? (1/2)\n\n${text}`)) return;
    if (!window.confirm(`Confirm PA change (2/2)\n\n${text}`)) return;
    restatement = text;
  }
  // Turning on: start the detector first, so mute is never armed with nothing listening.
  // Turning off: stop the PA side first, then the detector.
  const turningOn = mode !== "off";
  if (turningOn) {
    const det = await apiCall<FeedbackDetectorState>("PUT", "/api/v1/voice/feedback-guard", detectorSetBody(mode));
    if (!det.ok) {
      toastCallback?.(`Detector not started: ${errorMessage(det.status, det.body, det.text)}. Feedback guard unchanged.`);
      await fetchGateState();
      return;
    }
  }
  const res = await apiCall<FeedbackGuardState>("PUT", "/api/v1/feedback-guard", feedbackSetBody(mode, restatement));
  if (!turningOn) {
    await apiCall<FeedbackDetectorState>("PUT", "/api/v1/voice/feedback-guard", detectorSetBody(mode));
  }
  toastCallback?.(res.ok ? `Feedback guard: ${mode}` : `Feedback guard not changed: ${errorMessage(res.status, res.body, res.text)}`);
  await fetchGateState();
}

async function clearFeedbackBanner(): Promise<void> {
  await apiCall<FeedbackGuardState>("POST", "/api/v1/feedback-guard/clear-banner", {});
  await fetchGateState();
}

function renderGateRow(layer: GateLayer, title: string, offLabel: string, onLabel: string): string {
  const state = gateStates[layer];
  if (!state) {
    return `
      <div class="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-surface-container border border-outline-variant/20">
        <span class="font-bold text-[12px] text-on-surface">${title}</span>
        <span class="text-[11px] text-on-surface-variant">Portin tila ei saatavilla</span>
      </div>
    `;
  }

  const hardOff = isHardOff(state);
  const effectiveOn = isGateOn(layer, state.effective);
  const softOn = isGateOn(layer, state.soft);

  const badge = effectiveOn
    ? "bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30"
    : "bg-surface-container-highest text-on-surface-variant border border-outline-variant/30";
  const badgeText = effectiveOn ? "Käytössä" : "Pois";

  const btn = (on: boolean, text: string): string => {
    const active = softOn === on;
    const cls = active
      ? (on ? "bg-amber-600 text-white shadow-sm" : "bg-surface-container-highest text-on-surface")
      : "bg-surface-container-high text-on-surface-variant hover:bg-surface-container-highest";
    return `<button type="button" data-gate-layer="${layer}" data-gate-on="${on ? "1" : "0"}" ${hardOff ? "disabled" : ""} class="px-2.5 py-1 rounded-lg font-label-sm text-[11px] font-bold uppercase transition-all disabled:opacity-40 disabled:cursor-not-allowed ${cls}">${text}</button>`;
  };

  return `
    <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-surface-container border border-outline-variant/20">
      <div class="flex items-center gap-2 min-w-0">
        <span class="font-bold text-[12px] text-on-surface">${title}</span>
        <span class="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase ${badge}">${badgeText}</span>
        <span class="font-mono text-[10px] text-on-surface-variant">env: ${escapeHtml(state.hard)}</span>
      </div>
      <div class="flex items-center gap-1">
        ${hardOff ? `<span class="px-2 py-1 text-[10px] font-bold uppercase text-on-surface-variant">Lukittu (env)</span>` : ""}
        <div class="flex items-center gap-1 bg-surface-container-high p-0.5 rounded-lg border border-outline-variant/30">
          ${btn(false, offLabel)}
          ${btn(true, onLabel)}
        </div>
      </div>
    </div>
  `;
}

export function handlePisoundTelemetry(data: any): void {
  if (!data) return;
  isConnected = Boolean(data.connected);
  isStale = Boolean(data.stale);

  // Update connection pill
  const pill = document.getElementById("sound-conn-pill");
  if (pill) {
    if (isConnected && !isStale) {
      pill.className = "px-2 py-0.5 rounded-full text-[10px] font-label-sm font-bold uppercase bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 flex items-center gap-1";
      pill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span><span>Live DSP</span>`;
    } else {
      pill.className = "px-2 py-0.5 rounded-full text-[10px] font-label-sm font-bold uppercase bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30 flex items-center gap-1";
      pill.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span><span>${isStale ? "Stale" : "Offline"}</span>`;
    }
  }

  // Update mixes master volume if provided
  if (Array.isArray(data.mixes)) {
    for (const m of data.mixes) {
      if (masterLevels[m.id]) {
        masterLevels[m.id]!.volumePercent = m.masterVolume;
        masterLevels[m.id]!.isMuted = m.masterMuted;
        updateMasterDom(m.id);
      }
    }
  }

  // Fast VU meter updates for channels
  if (Array.isArray(data.channels)) {
    const activeMask = typeof data.activeTalkersMask === "number" ? data.activeTalkersMask : 0;

    for (const ch of data.channels) {
      const idx = ch.channelIndex;
      const peakMilli = typeof ch.peakMilliDbfs === "number" ? ch.peakMilliDbfs : -60000;
      const db = peakMilli / 1000;
      const isTalking = Boolean(ch.signalPresent) || (activeMask & (1 << idx)) !== 0;

      // Update local cache
      const meta = ALL_CHANNELS[idx];
      if (meta) {
        const local = localChannels.get(meta.id);
        if (local) {
          local.peakDbfs = db;
          local.signalPresent = isTalking;
          if (ch.mixSends && ch.mixSends[activeMix]) {
            local.isOn = ch.mixSends[activeMix].enabled;
            local.volumePercent = ch.mixSends[activeMix].volumePercent;
          }
        }
      }

      // Fast DOM update for VU meter bar & text
      const vuBar = document.getElementById(`sound-vu-bar-${idx}`);
      const vuText = document.getElementById(`sound-vu-text-${idx}`);
      const talkerDot = document.getElementById(`sound-talker-${idx}`);

      if (vuBar) {
        // -60 dBFS to 0 dBFS mapped to 0% to 100%
        const pct = Math.max(0, Math.min(100, Math.round(((db + 60) / 60) * 100)));
        vuBar.style.width = `${pct}%`;

        if (db >= -6) {
          vuBar.className = "h-full bg-red-500 transition-all duration-75";
        } else if (db >= -18) {
          vuBar.className = "h-full bg-amber-400 transition-all duration-75";
        } else {
          vuBar.className = "h-full bg-emerald-500 transition-all duration-75";
        }
      }

      if (vuText) {
        vuText.textContent = db <= -58 ? "–∞" : `${db.toFixed(1)} dB`;
      }

      if (talkerDot) {
        if (isTalking) {
          talkerDot.className = "w-2 h-2 rounded-full bg-emerald-500 animate-ping";
        } else {
          talkerDot.className = "w-2 h-2 rounded-full bg-outline-variant/40";
        }
      }
    }
  }
}

function updateMasterDom(mixId: string): void {
  const state = masterLevels[mixId];
  if (!state) return;

  const fader = document.getElementById(`sound-master-fader-${mixId}`) as HTMLInputElement | null;
  const label = document.getElementById(`sound-master-val-${mixId}`);
  const muteBtn = document.getElementById(`sound-master-mute-${mixId}`);

  if (fader && document.activeElement !== fader) {
    fader.value = String(state.volumePercent);
  }
  if (label) {
    label.textContent = `${state.volumePercent}%`;
  }
  if (muteBtn) {
    if (state.isMuted) {
      muteBtn.className = "px-3 py-1.5 rounded-lg bg-red-600 text-white font-label-sm text-[11px] font-bold uppercase shadow-sm flex items-center gap-1";
      muteBtn.innerHTML = `<span class="material-symbols-outlined text-[15px]">volume_off</span><span>MUTED</span>`;
    } else {
      muteBtn.className = "px-3 py-1.5 rounded-lg bg-surface-container-high hover:bg-surface-container-highest text-on-surface font-label-sm text-[11px] font-bold uppercase flex items-center gap-1";
      muteBtn.innerHTML = `<span class="material-symbols-outlined text-[15px]">volume_up</span><span>UNMUTED</span>`;
    }
  }
}

function render(): void {
  if (!containerEl) return;
  // The confirm dialog is recreated below, so a proposal open before this render is dropped
  pendingProposal = null;

  containerEl.innerHTML = `
    <div class="space-y-space-md select-none">
      <!-- PAGE SWITCH: mixer or DSP browser -->
      <div class="flex items-center gap-1 bg-surface-container-high p-1 rounded-xl border border-outline-variant/30 w-fit">
        <button type="button" id="sound-page-mixer-btn" class="px-3 py-1.5 rounded-lg font-label-sm text-[11px] font-bold uppercase transition-all ${soundPage === "mixer" ? "bg-primary text-on-primary shadow-sm" : "text-on-surface-variant hover:bg-surface-container-highest"}">Mikseri</button>
        <button type="button" id="sound-page-dsp-btn" class="px-3 py-1.5 rounded-lg font-label-sm text-[11px] font-bold uppercase transition-all ${soundPage === "dsp" ? "bg-primary text-on-primary shadow-sm" : "text-on-surface-variant hover:bg-surface-container-highest"}">DSP</button>
      </div>

      <div id="sound-mixer-page" class="${soundPage === "mixer" ? "" : "hidden"} space-y-space-md">
      <!-- 0. WRITE GATE PANEL (soft layers) -->
      <div id="sound-gate-panel"></div>

      <!-- 1. TOP MIXER HEADER STRIP -->
      <div class="p-3.5 rounded-xl bg-surface-container-low border border-outline-variant/40 shadow-sm flex flex-wrap items-center justify-between gap-2.5">
        <div class="flex items-center gap-2">
          <div class="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center flex-shrink-0">
            <span class="material-symbols-outlined text-[20px]">tune</span>
          </div>
          <div>
            <div class="flex items-center gap-1.5">
              <span class="font-headline-sm text-[15px] font-bold text-on-surface leading-none">Äänimikseri</span>
              <span id="sound-conn-pill" class="px-2 py-0.5 rounded-full text-[10px] font-label-sm font-bold uppercase ${isConnected && !isStale ? "bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 flex items-center gap-1" : "bg-surface-container-highest text-on-surface-variant flex items-center gap-1"}">
                <span class="w-1.5 h-1.5 rounded-full bg-current"></span>
                <span>${isConnected && !isStale ? "Live DSP" : "Standby"}</span>
              </span>
            </div>
            <span class="font-label-sm text-[10px] text-on-surface-variant">BSS London BLU-100 &bull; Multi-Mix</span>
          </div>
        </div>

        <!-- MIX TOGGLE PILLS -->
        <div class="flex items-center gap-1 bg-surface-container-high p-1 rounded-xl border border-outline-variant/30">
          <button type="button" id="sound-mix-sali-btn" class="px-3 py-1.5 rounded-lg font-label-sm text-[11px] font-bold uppercase transition-all flex items-center gap-1.5 ${activeMix === "sali" ? "bg-primary text-on-primary shadow-sm" : "text-on-surface-variant hover:bg-surface-container-highest"}">
            <span class="material-symbols-outlined text-[16px]">church</span>
            <span>Sali (PA)</span>
          </button>
          <button type="button" id="sound-mix-striimi-btn" class="px-3 py-1.5 rounded-lg font-label-sm text-[11px] font-bold uppercase transition-all flex items-center gap-1.5 ${activeMix === "striimi" ? "bg-primary text-on-primary shadow-sm" : "text-on-surface-variant hover:bg-surface-container-highest"}">
            <span class="material-symbols-outlined text-[16px]">smart_display</span>
            <span>Striimi</span>
          </button>
        </div>

        <!-- CHANNEL VISIBILITY CONFIG BUTTON & RESET BUTTON -->
        <div class="flex items-center gap-1.5">
          <button type="button" id="sound-reset-btn" class="px-2.5 py-1.5 rounded-lg bg-surface-container-high hover:bg-amber-500/15 hover:text-amber-700 dark:hover:text-amber-400 text-on-surface border border-outline-variant/40 font-label-sm text-[11px] font-bold uppercase flex items-center gap-1.5 transition-all active:scale-95" title="Palauta kirkon oletusasetukset">
            <span class="material-symbols-outlined text-[16px] text-amber-500">restart_alt</span>
            <span>Palauta oletukset</span>
          </button>
          <button type="button" id="sound-config-channels-btn" class="px-2.5 py-1.5 rounded-lg bg-surface-container-high hover:bg-surface-container-highest text-on-surface border border-outline-variant/40 font-label-sm text-[11px] font-bold uppercase flex items-center gap-1.5 transition-all active:scale-95">
            <span class="material-symbols-outlined text-[16px] text-primary">view_column</span>
            <span>Kanavat (${visibleChannelIds.size}/${ALL_CHANNELS.length})</span>
          </button>
          <button type="button" id="sound-refresh-btn" class="w-8 h-8 rounded-lg bg-surface-container-high hover:bg-surface-container-highest text-on-surface flex items-center justify-center transition-all" title="Päivitä mikseri">
            <span class="material-symbols-outlined text-[16px]">refresh</span>
          </button>
        </div>
      </div>

      <!-- ACTIVE MIX NOTICE BANNER -->
      <div class="px-3 py-2 rounded-lg ${activeMix === "sali" ? "bg-amber-500/10 border border-amber-500/20 text-amber-800 dark:text-amber-200" : "bg-primary/10 border border-primary/20 text-primary"} flex items-center justify-between text-[11px]">
        <div class="flex items-center gap-2">
          <span class="material-symbols-outlined text-[16px]">${activeMix === "sali" ? "campaign" : "podcasts"}</span>
          <span>Säädetään miksausta: <strong>${activeMix === "sali" ? "Kirkkosali (PA-kaiuttimet)" : "Striimi (YouTube Broadcast)"}</strong></span>
        </div>
        <span class="text-[10px] opacity-80">${activeMix === "sali" ? "Parvi Ambient lukittu 0% kiertovaaran vuoksi" : "Parvi Ambient aktiivinen taustaäänenä"}</span>
      </div>

      <!-- 2. MASTER OUTPUTS BAR -->
      <div id="sound-master-section"></div>

      <!-- 3. CHANNEL STRIPS CONTAINER -->
      <div id="sound-channel-grid"></div>
      </div>

      <!-- 7. DSP PAGE (object tree, live values, watch toggles, read now, drift) -->
      <div id="sound-dsp-page" class="${soundPage === "dsp" ? "" : "hidden"}"></div>
    </div>

    <!-- 4. CHANNEL VISIBILITY CONFIGURATION MODAL -->
    <dialog id="sound-channels-modal" class="broadcast-dialog" closedby="closerequest" aria-labelledby="sound-config-modal-title">
      <div class="bg-surface-container-low rounded-2xl w-full max-w-lg p-4 shadow-xl border border-outline-variant/40 space-y-3.5">
        <div class="flex items-center justify-between pb-2 border-b border-outline-variant/30">
          <div class="flex items-center gap-2">
            <div class="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
              <span class="material-symbols-outlined text-[18px]">checklist</span>
            </div>
            <div>
              <h4 class="font-headline-sm text-[15px] font-bold text-on-surface leading-none" id="sound-config-modal-title">Valitse näkyvät kanavat</h4>
              <span class="font-label-sm text-[10px] text-on-surface-variant uppercase">Miksausnäkymän räätälöinti</span>
            </div>
          </div>
          <button type="button" class="w-7 h-7 rounded-full bg-surface-container-high hover:bg-surface-container-highest text-on-surface flex items-center justify-center" id="sound-modal-close-x">
            <span class="material-symbols-outlined text-[16px]">close</span>
          </button>
        </div>

        <!-- QUICK PRESET BUTTONS -->
        <div class="flex flex-wrap items-center gap-1.5 p-2 rounded-xl bg-surface-container border border-outline-variant/20">
          <span class="text-[10px] font-bold uppercase text-on-surface-variant mr-1">Pikavalinnat:</span>
          <button type="button" id="sound-preset-messu-btn" class="px-2.5 py-1 rounded-lg bg-surface-container-high hover:bg-primary-container hover:text-on-primary text-on-surface text-[11px] font-bold transition-all">
            Messu (9)
          </button>
          <button type="button" id="sound-preset-bandi-btn" class="px-2.5 py-1 rounded-lg bg-surface-container-high hover:bg-primary-container hover:text-on-primary text-on-surface text-[11px] font-bold transition-all">
            Bändi / Musiikki (12)
          </button>
          <button type="button" id="sound-preset-all-btn" class="px-2.5 py-1 rounded-lg bg-surface-container-high hover:bg-primary-container hover:text-on-primary text-on-surface text-[11px] font-bold transition-all">
            Kaikki (26)
          </button>
          <button type="button" id="sound-preset-clear-btn" class="px-2.5 py-1 rounded-lg bg-surface-container-highest hover:bg-error-container hover:text-on-error text-on-surface-variant text-[11px] font-bold transition-all ml-auto">
            Tyhjennä
          </button>
        </div>

        <!-- CHECKBOXES GROUPED -->
        <div class="max-h-[60vh] overflow-y-auto pr-1 space-y-3" id="sound-modal-checkboxes"></div>

        <div class="flex justify-between items-center pt-2 border-t border-outline-variant/20">
          <span class="text-[11px] text-on-surface-variant" id="sound-modal-count-label"></span>
          <div class="flex gap-2">
            <button type="button" id="sound-modal-cancel-btn" class="px-3.5 py-1.5 rounded-lg bg-surface-container-high text-on-surface text-[11px] font-bold uppercase">Peruuta</button>
            <button type="button" id="sound-modal-save-btn" class="px-4 py-1.5 rounded-lg bg-primary text-on-primary text-[11px] font-bold uppercase shadow-sm">Tallenna ja ota käyttöön</button>
          </div>
        </div>
      </div>
    </dialog>

    <!-- 5. RESET CONFIRMATION MODAL -->
    <dialog id="sound-reset-modal" class="broadcast-dialog" closedby="closerequest" aria-labelledby="sound-reset-modal-title">
      <div class="bg-surface-container-low rounded-2xl w-full max-w-md p-5 shadow-xl border border-outline-variant/40 space-y-4">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <span class="material-symbols-outlined text-[24px]">restart_alt</span>
          </div>
          <div>
            <h4 class="font-headline-sm text-[16px] font-bold text-on-surface" id="sound-reset-modal-title">Palautetaanko oletukset?</h4>
            <span class="font-label-sm text-[11px] text-on-surface-variant">BSS BLU-100 & pisound -oletustilat</span>
          </div>
        </div>

        <div class="p-3 rounded-xl bg-surface-container border border-outline-variant/20 text-[12px] text-on-surface-variant space-y-2 leading-relaxed">
          <p>Tämä toiminto palauttaa kaikki 26 mikrofoni- ja instrumenttikanavaa sekä master-lähdöt kirkon kalibroituihin oletusarvoihin:</p>
          <ul class="list-disc list-inside space-y-0.5 text-[11px] text-on-surface">
            <li>Kutsuu <strong>BLU-100 Preset 2</strong>:n (langattomien mikien turvallinen -10 dB referenssitaso).</li>
            <li>Palauttaa Sali-, Striimi- ja Nettiradio-masterit oletuksiin.</li>
            <li>Asettaa puhemikit (Saarna, Alttari, Kapulat) oletustiloihin.</li>
          </ul>
        </div>

        <div class="flex justify-end gap-2 pt-1">
          <button type="button" id="sound-reset-cancel-btn" class="px-4 py-2 rounded-xl bg-surface-container-high hover:bg-surface-container-highest text-on-surface text-[11px] font-bold uppercase transition-all">
            Peruuta
          </button>
          <button type="button" id="sound-reset-confirm-btn" class="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold uppercase shadow-sm transition-all flex items-center gap-1.5">
            <span class="material-symbols-outlined text-[16px]">restart_alt</span>
            <span>Kyllä, palauta oletukset</span>
          </button>
        </div>
      </div>
    </dialog>

    <!-- 6. WRITE CONFIRM DIALOG (shown for every 202 proposal) -->
    <dialog id="sound-confirm-modal" class="broadcast-dialog" closedby="closerequest" aria-labelledby="sound-confirm-title">
      <div class="bg-surface-container-low rounded-2xl w-full max-w-md p-5 shadow-xl border border-outline-variant/40 space-y-4">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <span class="material-symbols-outlined text-[24px]">rule</span>
          </div>
          <div class="min-w-0">
            <h4 class="font-headline-sm text-[16px] font-bold text-on-surface" id="sound-confirm-title">Vahvista muutos</h4>
            <span class="font-label-sm text-[11px] text-on-surface-variant block truncate" id="sound-confirm-zones"></span>
          </div>
        </div>

        <pre class="p-3 rounded-xl bg-surface-container border border-outline-variant/20 text-[12px] text-on-surface whitespace-pre-wrap break-words leading-relaxed font-sans" id="sound-confirm-restatement"></pre>

        <p class="text-[11px] text-on-surface-variant" id="sound-confirm-progress"></p>

        <div class="flex justify-end gap-2 pt-1">
          <button type="button" id="sound-confirm-cancel-btn" class="px-4 py-2 rounded-xl bg-surface-container-high hover:bg-surface-container-highest text-on-surface text-[11px] font-bold uppercase transition-all">
            Peruuta
          </button>
          <button type="button" id="sound-confirm-ok-btn" class="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold uppercase shadow-sm transition-all">
            <span id="sound-confirm-ok-label">Vahvista</span>
          </button>
        </div>
      </div>
    </dialog>
  `;

  bindTopEvents();
  renderMasterOutputs();
  renderChannelGrid();
  renderGatePanel();
  const dspEl = document.getElementById("sound-dsp-page");
  if (dspEl && soundPage === "dsp") mountDspPage(dspEl);
  syncDspOpen();
}

function bindTopEvents(): void {
  document.getElementById("sound-mix-sali-btn")?.addEventListener("click", () => switchActiveMix("sali"));
  document.getElementById("sound-mix-striimi-btn")?.addEventListener("click", () => switchActiveMix("striimi"));
  document.getElementById("sound-page-mixer-btn")?.addEventListener("click", () => switchSoundPage("mixer"));
  document.getElementById("sound-page-dsp-btn")?.addEventListener("click", () => switchSoundPage("dsp"));
  document.getElementById("sound-config-channels-btn")?.addEventListener("click", openChannelConfigModal);
  document.getElementById("sound-reset-btn")?.addEventListener("click", openResetModal);
  document.getElementById("sound-refresh-btn")?.addEventListener("click", () => {
    void fetchInitialMixState();
    toastCallback?.("Mikserin tila päivitetty");
  });

  // Visibility modal events
  document.getElementById("sound-modal-close-x")?.addEventListener("click", closeChannelConfigModal);
  document.getElementById("sound-modal-cancel-btn")?.addEventListener("click", closeChannelConfigModal);
  document.getElementById("sound-modal-save-btn")?.addEventListener("click", saveChannelConfigModal);

  // Reset modal events
  document.getElementById("sound-reset-cancel-btn")?.addEventListener("click", closeResetModal);
  document.getElementById("sound-reset-confirm-btn")?.addEventListener("click", () => {
    void confirmResetToDefaults();
  });

  // Write confirm dialog events
  document.getElementById("sound-confirm-cancel-btn")?.addEventListener("click", () => closeConfirmDialog());
  document.getElementById("sound-confirm-ok-btn")?.addEventListener("click", () => {
    void onConfirmClick();
  });

  document.getElementById("sound-preset-messu-btn")?.addEventListener("click", () => setModalSelections(new Set(PRESET_MESSU)));
  document.getElementById("sound-preset-bandi-btn")?.addEventListener("click", () => setModalSelections(new Set(PRESET_BANDI)));
  document.getElementById("sound-preset-all-btn")?.addEventListener("click", () => setModalSelections(new Set(ALL_CHANNELS.map((c) => c.id))));
  document.getElementById("sound-preset-clear-btn")?.addEventListener("click", () => setModalSelections(new Set()));
}

function openResetModal(): void {
  const modal = document.getElementById("sound-reset-modal") as HTMLDialogElement | null;
  modal?.showModal();
}

function closeResetModal(): void {
  const modal = document.getElementById("sound-reset-modal") as HTMLDialogElement | null;
  modal?.close();
}

async function confirmResetToDefaults(): Promise<void> {
  closeResetModal();
  await sendWrite("POST", "/api/v1/reset", undefined, "Oletustilat palautettu (BLU-100 Preset 2 -10 dB)");
}

// ============================================================================
// Write proposals and confirmation
// ============================================================================

/**
 * Sends a write to pisound. Nothing is applied locally: a 202 proposal opens the
 * confirm dialog and the change only happens after the confirmations.
 */
async function sendWrite(method: string, path: string, body: unknown, doneMessage: string): Promise<void> {
  const res = await apiCall<unknown>(method, path, body);

  if (res.status === 202 && isWriteProposal(res.body)) {
    openConfirmDialog(res.body, doneMessage);
    // Snap sliders and buttons back to the DSP state while the change is still pending
    await fetchInitialMixState();
    return;
  }

  if (res.ok) {
    toastCallback?.(doneMessage);
  } else if (isGateDisabled(res.status, res.body)) {
    toastCallback?.("Kirjoitus pois päältä (portti)");
  } else {
    toastCallback?.(`Virhe: ${errorMessage(res.status, res.body, res.text)}`);
  }
  await fetchInitialMixState();
}

function openConfirmDialog(proposal: WriteProposal, doneMessage: string): void {
  const modal = document.getElementById("sound-confirm-modal") as HTMLDialogElement | null;
  if (!modal) return;
  pendingProposal = proposal;
  pendingDone = 0;
  pendingDoneMessage = doneMessage;
  renderConfirmDialog();
  if (!modal.open) modal.showModal();
}

function closeConfirmDialog(): void {
  pendingProposal = null;
  pendingDone = 0;
  const modal = document.getElementById("sound-confirm-modal") as HTMLDialogElement | null;
  modal?.close();
}

function renderConfirmDialog(): void {
  const proposal = pendingProposal;
  if (!proposal) return;

  const zonesEl = document.getElementById("sound-confirm-zones");
  const restatementEl = document.getElementById("sound-confirm-restatement");
  const progressEl = document.getElementById("sound-confirm-progress");
  const labelEl = document.getElementById("sound-confirm-ok-label");
  const okBtn = document.getElementById("sound-confirm-ok-btn") as HTMLButtonElement | null;

  const required = requiredCount(proposal);
  const next = nextConfirmStep(proposal, pendingDone);
  const zones = formatZones(proposal.zones);

  if (zonesEl) zonesEl.textContent = zones ? `Vyöhyke: ${zones}` : "";
  if (restatementEl) restatementEl.textContent = proposal.restatement;
  if (progressEl) {
    progressEl.textContent =
      pendingDone > 0
        ? `Vahvistettu ${pendingDone}/${required}. Muutos tehdään vasta viimeisen vahvistuksen jälkeen.`
        : "Muutos ei tapahdu ennen vahvistusta.";
  }
  if (labelEl) labelEl.textContent = next ? next.label : "Vahvistettu";
  if (okBtn) okBtn.disabled = next === null;
}

async function onConfirmClick(): Promise<void> {
  const proposal = pendingProposal;
  if (!proposal) return;
  const next = nextConfirmStep(proposal, pendingDone);
  if (!next) return;

  const body = next.sendHash
    ? { step: next.step, restatementHash: proposal.restatementHash }
    : { step: next.step };
  const okBtn = document.getElementById("sound-confirm-ok-btn") as HTMLButtonElement | null;
  if (okBtn) okBtn.disabled = true;

  const res = await apiCall<unknown>(
    "POST",
    `/api/v1/dsp/changes/${encodeURIComponent(proposal.changeId)}/confirm`,
    body
  );

  if (!res.ok) {
    const message = isGateDisabled(res.status, res.body)
      ? "Kirjoitus pois päältä (portti)"
      : `Vahvistus epäonnistui: ${errorMessage(res.status, res.body, res.text)}`;
    closeConfirmDialog();
    toastCallback?.(message);
    await fetchInitialMixState();
    return;
  }

  pendingDone += 1;
  if (pendingDone >= requiredCount(proposal)) {
    const doneMessage = pendingDoneMessage;
    closeConfirmDialog();
    toastCallback?.(doneMessage);
    await fetchInitialMixState();
    return;
  }

  // Double confirmation: first step done, show the restatement again for step 2
  renderConfirmDialog();
}

function switchActiveMix(mixId: ActiveMixId): void {
  activeMix = mixId;
  localStorage.setItem(STORAGE_MIX_KEY, mixId);
  render();
  void fetchInitialMixState();
  toastCallback?.(`Valittu miksaus: ${mixId === "sali" ? "Sali (PA)" : "Striimi"}`);
}

function renderMasterOutputs(): void {
  const masterContainer = document.getElementById("sound-master-section");
  if (!masterContainer) return;

  masterContainer.innerHTML = `
    <div class="grid grid-cols-1 md:grid-cols-3 gap-2.5">
      <!-- 1. SALI MASTER -->
      <div class="p-3 rounded-xl bg-surface-container-low border ${activeMix === "sali" ? "border-primary/50 shadow-sm" : "border-outline-variant/30"} space-y-2">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-1.5">
            <span class="material-symbols-outlined text-[18px] text-primary">church</span>
            <span class="font-bold text-[13px] text-on-surface">Sali Master (PA)</span>
          </div>
          <span class="font-mono text-[12px] font-bold text-primary" id="sound-master-val-sali">${masterLevels.sali?.volumePercent ?? 80}%</span>
        </div>
        <div class="flex items-center gap-2">
          <input type="range" id="sound-master-fader-sali" min="0" max="100" value="${masterLevels.sali?.volumePercent ?? 80}" class="w-full accent-primary h-2 bg-surface-container rounded-lg cursor-pointer">
          <button type="button" id="sound-master-mute-sali" class="px-2.5 py-1 rounded-lg ${masterLevels.sali?.isMuted ? "bg-red-600 text-white" : "bg-surface-container-high text-on-surface"} font-label-sm text-[10px] font-bold uppercase shrink-0">
            ${masterLevels.sali?.isMuted ? "MUTED" : "ON"}
          </button>
        </div>
      </div>

      <!-- 2. STRIIMI MASTER -->
      <div class="p-3 rounded-xl bg-surface-container-low border ${activeMix === "striimi" ? "border-primary/50 shadow-sm" : "border-outline-variant/30"} space-y-2">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-1.5">
            <span class="material-symbols-outlined text-[18px] text-primary">smart_display</span>
            <span class="font-bold text-[13px] text-on-surface">Striimi Master</span>
          </div>
          <span class="font-mono text-[12px] font-bold text-primary" id="sound-master-val-striimi">${masterLevels.striimi?.volumePercent ?? 75}%</span>
        </div>
        <div class="flex items-center gap-2">
          <input type="range" id="sound-master-fader-striimi" min="0" max="100" value="${masterLevels.striimi?.volumePercent ?? 75}" class="w-full accent-primary h-2 bg-surface-container rounded-lg cursor-pointer">
          <button type="button" id="sound-master-mute-striimi" class="px-2.5 py-1 rounded-lg ${masterLevels.striimi?.isMuted ? "bg-red-600 text-white" : "bg-surface-container-high text-on-surface"} font-label-sm text-[10px] font-bold uppercase shrink-0">
            ${masterLevels.striimi?.isMuted ? "MUTED" : "ON"}
          </button>
        </div>
      </div>

      <!-- 3. WEB RADIO MASTER (RADIO VOL, Obj 360) -->
      <div class="p-3 rounded-xl bg-surface-container-low border border-outline-variant/30 space-y-2">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-1.5">
            <span class="material-symbols-outlined text-[18px] text-primary">radio</span>
            <span class="font-bold text-[13px] text-on-surface">Nettiradio Master</span>
          </div>
          <span class="font-mono text-[12px] font-bold text-primary" id="sound-master-val-webradio">${masterLevels.webradio?.volumePercent ?? 85}%</span>
        </div>
        <div class="flex items-center gap-2">
          <input type="range" id="sound-master-fader-webradio" min="0" max="100" value="${masterLevels.webradio?.volumePercent ?? 85}" class="w-full accent-primary h-2 bg-surface-container rounded-lg cursor-pointer">
          <button type="button" id="sound-master-mute-webradio" class="px-2.5 py-1 rounded-lg ${masterLevels.webradio?.isMuted ? "bg-red-600 text-white" : "bg-surface-container-high text-on-surface"} font-label-sm text-[10px] font-bold uppercase shrink-0">
            ${masterLevels.webradio?.isMuted ? "MUTED" : "ON"}
          </button>
        </div>
      </div>
    </div>
  `;

  bindMasterEvents("sali");
  bindMasterEvents("striimi");
  bindMasterEvents("webradio");
}

function bindMasterEvents(mixId: string): void {
  const fader = document.getElementById(`sound-master-fader-${mixId}`) as HTMLInputElement | null;
  const label = document.getElementById(`sound-master-val-${mixId}`);
  const muteBtn = document.getElementById(`sound-master-mute-${mixId}`);

  fader?.addEventListener("input", () => {
    const vol = Number(fader.value);
    if (label) label.textContent = `${vol}%`;
    if (masterLevels[mixId]) masterLevels[mixId]!.volumePercent = vol;
  });

  // Proposal only on release/commit (change), never per input event
  fader?.addEventListener("change", () => {
    const vol = Number(fader.value);
    void sendWrite("POST", `/api/v1/mixes/${mixId}/master/volume`, { volumePercent: vol }, `${mixId.toUpperCase()} Master: ${vol}%`);
  });

  muteBtn?.addEventListener("click", () => {
    const current = masterLevels[mixId]?.isMuted ?? false;
    const next = !current;
    void sendWrite("POST", `/api/v1/mixes/${mixId}/master/mute`, { muted: next }, `${mixId.toUpperCase()} Master ${next ? "mykistetty" : "avattu"}`);
  });
}

function renderChannelGrid(): void {
  const grid = document.getElementById("sound-channel-grid");
  if (!grid) return;

  const visibleChannels = ALL_CHANNELS.filter((c) => visibleChannelIds.has(c.id));

  if (visibleChannels.length === 0) {
    grid.innerHTML = `
      <div class="p-8 rounded-2xl bg-surface-container-low border border-outline-variant/30 text-center space-y-3">
        <span class="material-symbols-outlined text-[36px] text-on-surface-variant/50">view_column</span>
        <h4 class="font-headline-sm text-[15px] font-bold text-on-surface">Ei valittuja kanavia</h4>
        <p class="text-[12px] text-on-surface-variant max-w-sm mx-auto">Valitse mikserinäkymässä näytettävät mikrofonit ja instrumenttikanavat painamalla ylhäältä <strong>"Kanavat"</strong>.</p>
        <button type="button" class="px-4 py-2 rounded-xl bg-primary text-on-primary text-[11px] font-bold uppercase shadow-sm" onclick="document.getElementById('sound-config-channels-btn').click()">
          Valitse kanavat
        </button>
      </div>
    `;
    return;
  }

  grid.innerHTML = `
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
      ${visibleChannels.map((ch) => renderChannelStrip(ch)).join("")}
    </div>
  `;

  // Bind channel controls
  for (const ch of visibleChannels) {
    bindChannelStripEvents(ch);
  }
}

function renderChannelStrip(ch: ChannelMeta): string {
  const state = localChannels.get(ch.id);
  const isOn = state?.isOn ?? false;
  const vol = state?.volumePercent ?? 75;
  const isAmbientParviInSali = ch.id === "wired12" && activeMix === "sali";

  return `
    <div class="p-3 rounded-xl bg-surface-container-low border ${isOn ? "border-outline-variant/50 shadow-sm" : "border-outline-variant/20 opacity-80"} flex flex-col justify-between space-y-2 relative" id="sound-strip-${ch.id}">
      <!-- HEADER -->
      <div class="flex items-start justify-between gap-1">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="w-2 h-2 rounded-full bg-outline-variant/40 shrink-0" id="sound-talker-${ch.channelIndex}"></span>
          <div class="min-w-0">
            <span class="font-bold text-[13px] text-on-surface truncate block leading-tight">${escapeHtml(ch.name)}</span>
            <span class="text-[10px] text-on-surface-variant truncate block">${escapeHtml(ch.role)}</span>
          </div>
        </div>

        <span class="px-1.5 py-0.5 rounded text-[9px] font-mono uppercase bg-surface-container-high text-on-surface-variant shrink-0">
          ${escapeHtml(ch.profile)}
        </span>
      </div>

      <!-- AMBIENT FEEDBACK LOCK NOTICE FOR SALI -->
      ${isAmbientParviInSali ? `
        <div class="px-2 py-1 rounded bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-[10px] font-medium leading-tight">
          🚫 Estetty kirkkosaliin (kiertoeste)
        </div>
      ` : ""}

      <!-- VU METER BAR -->
      <div class="space-y-1">
        <div class="flex justify-between text-[10px] font-mono text-on-surface-variant">
          <span>VU</span>
          <span id="sound-vu-text-${ch.channelIndex}">–∞</span>
        </div>
        <div class="h-2 w-full bg-surface-container rounded-full overflow-hidden">
          <div id="sound-vu-bar-${ch.channelIndex}" class="h-full bg-emerald-500 transition-all duration-75" style="width: 0%"></div>
        </div>
      </div>

      <!-- FADER SLIDER (0 - 100%) -->
      <div class="space-y-1 pt-1">
        <div class="flex justify-between items-center text-[11px]">
          <span class="font-label-sm text-[10px] text-on-surface-variant uppercase">Taso</span>
          <span class="font-mono font-bold text-on-surface" id="sound-fader-val-${ch.id}">${vol}%</span>
        </div>
        <input type="range" id="sound-fader-${ch.id}" min="0" max="100" value="${vol}" ${isAmbientParviInSali ? "disabled" : ""} class="w-full accent-primary h-2 bg-surface-container rounded-lg cursor-pointer disabled:opacity-40">
      </div>

      <!-- ACTION BUTTONS: ON/MUTE & SOLO -->
      <div class="grid grid-cols-2 gap-1.5 pt-1">
        <button type="button" id="sound-mute-btn-${ch.id}" ${isAmbientParviInSali ? "disabled" : ""} class="h-9 rounded-lg font-label-sm text-[11px] font-bold uppercase transition-all flex items-center justify-center gap-1 shadow-xs disabled:opacity-30 ${isOn ? "bg-emerald-600 text-white" : "bg-surface-container-high text-on-surface-variant"}">
          <span class="material-symbols-outlined text-[16px]">${isOn ? "mic" : "mic_off"}</span>
          <span>${isOn ? "ON" : "MUTE"}</span>
        </button>

        <button type="button" id="sound-solo-btn-${ch.id}" class="h-9 rounded-lg font-label-sm text-[11px] font-bold uppercase transition-all flex items-center justify-center gap-1 bg-surface-container-high text-on-surface hover:bg-surface-container-highest">
          <span class="material-symbols-outlined text-[15px]">headphones</span>
          <span>SOLO</span>
        </button>
      </div>
    </div>
  `;
}

function bindChannelStripEvents(ch: ChannelMeta): void {
  const fader = document.getElementById(`sound-fader-${ch.id}`) as HTMLInputElement | null;
  const faderVal = document.getElementById(`sound-fader-val-${ch.id}`);
  const muteBtn = document.getElementById(`sound-mute-btn-${ch.id}`);
  const soloBtn = document.getElementById(`sound-solo-btn-${ch.id}`);

  fader?.addEventListener("input", () => {
    const val = Number(fader.value);
    if (faderVal) faderVal.textContent = `${val}%`;
    const local = localChannels.get(ch.id);
    if (local) local.volumePercent = val;
  });

  // Proposal only on release/commit (change), never per input event
  fader?.addEventListener("change", () => {
    const val = Number(fader.value);
    void sendWrite("POST", `/api/v1/mixes/${activeMix}/channels/${ch.id}`, { volumePercent: val }, `${ch.name}: ${val}%`);
  });

  muteBtn?.addEventListener("click", () => {
    const local = localChannels.get(ch.id);
    if (!local) return;
    const next = !local.isOn;
    void sendWrite(
      "POST",
      `/api/v1/mixes/${activeMix}/channels/${ch.id}/toggle`,
      undefined,
      `${ch.name} (${activeMix === "sali" ? "Sali" : "Striimi"}) ${next ? "avattu" : "mykistetty"}`
    );
  });

  soloBtn?.addEventListener("click", () => {
    void sendWrite("POST", `/api/v1/mics/${ch.id}/solo`, undefined, `Solo aktivoitu: ${ch.name}`);
  });
}

// ============================================================================
// Channel Visibility Configuration Modal Logic
// ============================================================================
let pendingSelected = new Set<string>();

function openChannelConfigModal(): void {
  const modal = document.getElementById("sound-channels-modal") as HTMLDialogElement | null;
  if (!modal) return;

  pendingSelected = new Set(visibleChannelIds);
  renderModalCheckboxes();
  updateModalCountLabel();
  modal.showModal();
}

function closeChannelConfigModal(): void {
  const modal = document.getElementById("sound-channels-modal") as HTMLDialogElement | null;
  modal?.close();
}

function saveChannelConfigModal(): void {
  saveVisibleChannels(pendingSelected);
  closeChannelConfigModal();
  renderChannelGrid();
  const configBtn = document.getElementById("sound-config-channels-btn");
  if (configBtn) {
    configBtn.innerHTML = `
      <span class="material-symbols-outlined text-[16px] text-primary">view_column</span>
      <span>Kanavat (${visibleChannelIds.size}/${ALL_CHANNELS.length})</span>
    `;
  }
  toastCallback?.(`Valittu ${visibleChannelIds.size} kanavaa näkymään`);
}

function setModalSelections(ids: Set<string>): void {
  pendingSelected = ids;
  renderModalCheckboxes();
  updateModalCountLabel();
}

function updateModalCountLabel(): void {
  const lbl = document.getElementById("sound-modal-count-label");
  if (lbl) {
    lbl.textContent = `Valittuna ${pendingSelected.size} / ${ALL_CHANNELS.length} kanavaa`;
  }
}

function renderModalCheckboxes(): void {
  const container = document.getElementById("sound-modal-checkboxes");
  if (!container) return;

  const groups: Array<{ key: string; title: string; icon: string; channels: ChannelMeta[] }> = [
    {
      key: "handheld",
      title: "Langattomat kapulat (1-4)",
      icon: "mic",
      channels: ALL_CHANNELS.filter((c) => c.group === "handheld")
    },
    {
      key: "madonna",
      title: "Langattomat madonnat (1-10)",
      icon: "headset_mic",
      channels: ALL_CHANNELS.filter((c) => c.group === "madonna")
    },
    {
      key: "sanctuary",
      title: "Kiinteät salimikit (Saarna, Alttari, Lukupulpetti, Kuoro)",
      icon: "church",
      channels: ALL_CHANNELS.filter((c) => c.group === "wired" && c.channelIndex <= 19)
    },
    {
      key: "drops",
      title: "Lattiarasiat & Urut / Parvi (AV09, AV10, Urut, Ambient)",
      icon: "piano",
      channels: ALL_CHANNELS.filter((c) => c.group === "wired" && c.channelIndex >= 20)
    }
  ];

  container.innerHTML = groups
    .map(
      (g) => `
      <div class="space-y-1.5 p-2 rounded-xl bg-surface-container/50 border border-outline-variant/20">
        <div class="flex items-center gap-1.5 text-[11px] font-bold text-on-surface uppercase tracking-wide px-1">
          <span class="material-symbols-outlined text-[15px] text-primary">${g.icon}</span>
          <span>${g.title}</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          ${g.channels
            .map((ch) => {
              const checked = pendingSelected.has(ch.id);
              return `
              <label class="flex items-center gap-2 p-2 rounded-lg bg-surface-container-low hover:bg-surface-container-high transition-all cursor-pointer border ${checked ? "border-primary/40 bg-primary/5" : "border-outline-variant/20"}">
                <input type="checkbox" data-channel-id="${ch.id}" ${checked ? "checked" : ""} class="rounded border-outline-variant text-primary focus:ring-primary h-4 w-4">
                <div class="min-w-0 flex-1">
                  <div class="flex justify-between items-center">
                    <span class="font-bold text-[12px] text-on-surface block leading-tight truncate">${escapeHtml(ch.name)}</span>
                    <span class="text-[9px] font-mono uppercase opacity-70">${escapeHtml(ch.profile)}</span>
                  </div>
                  <span class="text-[10px] text-on-surface-variant block truncate">${escapeHtml(ch.role)}</span>
                </div>
              </label>
            `;
            })
            .join("")}
        </div>
      </div>
    `
    )
    .join("");

  // Attach change listeners
  container.querySelectorAll<HTMLInputElement>("input[type='checkbox']").forEach((cb) => {
    cb.addEventListener("change", () => {
      const id = cb.dataset.channelId;
      if (!id) return;
      if (cb.checked) {
        pendingSelected.add(id);
      } else {
        pendingSelected.delete(id);
      }
      updateModalCountLabel();
    });
  });
}
