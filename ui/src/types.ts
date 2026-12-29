export type FrontendTabId = "outputs" | "inputs" | "cameras" | "youtube" | "tally" | "voice" | "radio" | "renderer" | "sound" | "status" | "timer" | "rules";

export interface EcosystemComponent {
  id: string;
  tab: string;
  name: string;
  description: string;
  active: boolean;
  inUse: boolean;
  available: boolean;
  configured: boolean;
  connecting: boolean;
  lastSeenAt: string | null;
  url?: string | null | undefined;
  details?: Record<string, unknown> | undefined;
}

export interface EcosystemStatus {
  service: "pigateway";
  updatedAt: string;
  inUseTabs: string[];
  activePlugins: string[];
  components: Record<string, EcosystemComponent>;
}

export interface FpsContributor {
  id: string;
  label: string;
  kind: "capture" | "feed" | "composite" | "effects" | "output";
  encodeFps: number;
  decodeFps: number;
  detail?: string;
}

export interface FpsBudget {
  budgetFps: number;
  encodeFps: number;
  decodeFps: number;
  totalFps: number;
  encodePercent: number;
  decodePercent: number;
  contributors: FpsContributor[];
}

export interface SystemHostMetrics {
  cpuUsagePercent: number;
  cpuCores: number;
  loadAvg: number[];
  memory: {
    totalBytes: number;
    freeBytes: number;
    usedBytes: number;
    usedPercent: number;
    processRssBytes: number;
  };
  uptimeSeconds: number;
}

export interface FleetWorkerInfo {
  id: string;
  status: "online" | "offline" | "unknown";
  slots?: Record<string, unknown>;
  activeJobs?: number;
  capabilities?: string[];
  lastSeenAt?: string;
}

export interface SystemTelemetryResponse {
  service: string;
  mode?: string;
  timestamp: string;
  gateway?: SystemHostMetrics;
  pimatrix?: {
    fps?: FpsBudget;
    system?: SystemHostMetrics;
    fffleet?: { status: string; workers: FleetWorkerInfo[] };
    mediaMtx?: { status: string; readyPaths?: string[] };
  } | null;
  fps?: FpsBudget | null;
  system?: SystemHostMetrics | null;
  fffleet?: { status: string; workers: FleetWorkerInfo[] } | null;
  mediaMtx?: { status: string; readyPaths?: string[] } | null;
  connections?: {
    atem?: { configured: boolean; connected: boolean };
    encoder?: { configured: boolean; connected: boolean };
    cameras?: Array<{ id: string; connection: string }>;
  };
  ecosystem?: EcosystemStatus;
}

export type SourceId =
  | "hama"
  // NOTE: Future `hama2` virtual/duplicate source will be added here so we can send
  // the uncropped `hama` signal to one output and `hama2` (as cropped) to another.
  | "rtmp1"
  | "rtmp2"
  | "cam1"
  | "cam2"
  | "cam3"
  | "PiPGM1"
  | "PiPGM2"
  | "PiPGM3"
  | "compose1";

export interface SourceItem {
  id: SourceId;
  label: string;
  kind: string;
  state: string;
  preview: {
    available: boolean;
    url: string | null;
  };
}

export interface OutputSnapshot {
  id: "hdmi0" | "hdmi1" | "multiview";
  label: string;
  desiredSource: string | null;
  observedSource: string | null;
  state: string;
}

export interface EffectsPipeline {
  sourceId: SourceId;
  crop: {
    enabled: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
    sourceWidth: number;
    sourceHeight: number;
    aspectRatio: string;
    lockedAspectRatio: boolean;
  };
  rotation: number;
  fadeToBlack: boolean;
  muted: boolean;
  ffmpegFilter: string;
}

export interface CameraPreset {
  id: number;
  name?: string;
  thumbnail?: string;
}

export interface CameraPosition {
  pan: number;
  tilt: number;
  zoom: number;
}

export interface CameraSnapshot {
  id: string;
  label: string;
  model: string;
  connection: "connected" | "disconnected" | "simulated";
  streaming: boolean;
  streamUrl: string | null;
  smartFrame: "enabled" | "disabled" | "triggered" | "unsupported";
  /** True while the privacy blur (manual focus driven near) is on. */
  privacyBlur?: boolean;
  focusMode?: "auto" | "manual";
  position: CameraPosition;
  presets: CameraPreset[];
}

export interface PiPgmPipelineSnapshot {
  id: string;
  label: string;
  orientation: "landscape" | "portrait";
  fadeToBlack: boolean;
  audioEnabled: boolean;
  volume: number;
  state: string;
}

export interface MatrixRouteState {
  locked: boolean;
  routes: Record<number, number | null>;
}

export interface RtspOutState {
  sourceId: string;
  layout: "landscape" | "portrait";
  url: string;
  streaming: boolean;
  quality: "preview" | "full";
  resolution: string;
  bitrateKbps: number;
}

export interface FrontendInitialState {
  activeTab: FrontendTabId;
  mode: "simulation" | "production";
  sources: SourceItem[];
  outputs: OutputSnapshot[];
  effects: EffectsPipeline[];
  cameras: CameraSnapshot[];
  pipgmPipelines: PiPgmPipelineSnapshot[];
  multiview: {
    id: string;
    layout: "auto" | "landscape" | "portrait";
  };
  matrix: MatrixRouteState;
  rtspOut: RtspOutState;
  authRequired?: boolean;
  mediaMtxPassword?: string | null;
  isWhitelisted?: boolean | undefined;
  clientIp?: string | undefined;
}

declare global {
  interface Window {
    __PIMATRIX_INITIAL__?: FrontendInitialState;
    switchTab: (tab: FrontendTabId) => void;
    selectHdmiSource: (outputNum: 1 | 2, sourceId: string) => Promise<void>;
    openAuxModal: (outputNum: 1 | 2) => void;
    closeAuxModal: () => void;
    openAuthModal: () => void;
    logoutNow: () => Promise<void>;
    closeAuthModal: () => void;
    submitAuthPassword: () => Promise<void>;
    clearAuthPassword: () => void;
    showMediaMtxModal: () => void;
    closeMediaMtxModal: () => void;
    copyMediaMtxPassword: () => void;
    confirmAuxPick: (sourceId: string | null, mvLayout?: "landscape" | "portrait") => Promise<void>;
    toggleOutputInputControl: (outputNum: 1 | 2, kind: "ftb" | "mute") => Promise<void>;
    toggleInputEffect: (sourceId: SourceId, kind: "ftb" | "mute") => Promise<void>;
    openOutputCropModal: (outputNum: 1 | 2) => void;
    openSourceCropModal: (sourceId: SourceId) => void;
    closeCropModal: () => void;
    applySourceCropPreset: (preset: string) => Promise<void>;
    moveSourceCrop: (direction: "left" | "right" | "up" | "down" | "center") => Promise<void>;
    resizeSourceCrop: (action: "in" | "out") => Promise<void>;
    toggleSourceCropLockAspect: () => Promise<void>;
    openRtspModal: () => void;
    closeRtspModal: () => void;
    assignRtsp: (sourceId: string, mvLayout?: "landscape" | "portrait") => Promise<void>;
    setRtspQualityProfile: (quality: "preview" | "full") => Promise<void>;
    updateRtspCustomQuality: () => Promise<void>;
    toggleRtspStream: () => Promise<void>;
    toggleMatrixLock: () => Promise<void>;
    routeMatrixCrosspoint: (input: number, output: number) => Promise<void>;
    tapCameraCard: (camId: "cam1" | "cam2") => void;
    toggleCameraRtmp: (camId: "cam1" | "cam2") => Promise<void>;
    toggleCameraReceive: (camId: "cam1" | "cam2") => void;
    toggleCameraMotion: (camId: "cam1" | "cam2") => Promise<void>;
    toggleSavePresetMode: () => void;
    setPresetViewMode: (mode: "name" | "number" | "thumb") => void;
    renderCameraPresets: () => void;
    handlePresetTap: (camId: "cam1" | "cam2", presetId: number) => Promise<void>;
    sendPTZMove: (direction: string) => Promise<void>;
    sendPTZZoom: (action: "in" | "out" | "stop") => Promise<void>;
    setFocusMode: (mode: "auto" | "manual") => Promise<void>;
    togglePrivacyBlur: () => Promise<void>;
    atemSelectInput: (input: number) => Promise<void>;
    atemFtb: () => Promise<void>;
    atemCut: () => Promise<void>;
    atemAuto: () => Promise<void>;
    atemSelectDsk: (dsk: number) => void;
    atemToggleTie: () => Promise<void>;
    atemToggleOnAir: () => Promise<void>;
    gfxSetMode: (mode: "cut" | "instant") => void;
    gfxFire: (templateId: string) => void;
    gfxClear: () => Promise<void>;
    gfxOpenLibrary: () => void;
    gfxCloseLibrary: () => void;
    gfxOpenAtem: () => void;
    gfxCloseAtem: () => void;
    gfxSetRange: (range: "all" | "today" | "week" | "month") => void;
    gfxSetDay: (value: string) => void;
    gfxSetSearch: (value: string) => void;
    setCropDialogTab: (tab: "crop" | "composite") => void;
    compSelectInput: (value: string) => Promise<void>;
    compMoveHere: () => Promise<void>;
    compToggleSnap: () => void;
    quickSaveOpen: () => void;
    quickEdit: (id: string) => void;
    quickApply: (id: string) => Promise<void>;
    quickSubmit: () => Promise<void>;
    quickDelete: () => Promise<void>;
    compSelectTarget: (id: "compose1" | "compose2") => Promise<void>;
    compToggleRun: () => Promise<void>;
    compPreset: (preset: "left" | "right" | "10:16" | "9:16" | "reset") => Promise<void>;
    compMove: (direction: "left" | "right" | "up" | "down" | "center") => Promise<void>;
    openCompositeSettings: () => void;
    closeCompositeSettings: () => void;
    compSaveSettings: () => Promise<void>;
    compSendSlide: () => Promise<void>;
    compResize: (action: "in" | "out") => Promise<void>;
    adjustPtzSpeed: (delta: number) => void;
    openMoreModal: () => void;
    closeMoreModal: () => void;
    selectMoreTab: (tab: FrontendTabId) => void;
    closeYoutubeCreateModal: () => void;
    closeYoutubeStopModal: () => void;
    handleAdHocCreateSubmit: () => void;
    handleConfirmStopBroadcast: () => void;
    triggerCamDirectorCue: (cue: any) => void;
    triggerEcosystemProbe: () => void;
    applyEcosystemVisibility: (eco: EcosystemStatus) => void;
  }
}
