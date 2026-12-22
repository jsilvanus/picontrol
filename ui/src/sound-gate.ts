/**
 * Pure helpers for the pisound write gate (DSP) and the AGC gate, used by the
 * audio tab. No DOM access here so the node test runner can import this file.
 *
 * Contract (pisound via pigateway):
 * - GET/PUT /api/v1/dsp/gate  {hard, soft, effective}, PUT {mode: 'off' | 'confirm'}
 * - GET/PUT /api/v1/agc/gate  {hard, soft, effective}, PUT {mode: 'off' | 'bypass'}
 * - Writes answer 202 with a proposal, or 403 {error: 'dsp_write_disabled'} while the gate is off.
 * - Confirm: POST /api/v1/dsp/changes/:changeId/confirm {step, restatementHash}.
 */

export type GateLayer = "dsp" | "agc";

export interface GateState {
  hard: string;
  soft: string;
  effective: string;
}

export interface WriteProposal {
  changeId: string;
  restatement: string;
  restatementHash: string;
  requiredConfirmations?: number;
  requiresDoubleConfirmation?: boolean;
  zones?: unknown;
  expiresAt?: string;
}

export interface ConfirmStep {
  step: 1 | 2;
  sendHash: boolean;
  label: string;
}

const ON_MODE: Record<GateLayer, string> = { dsp: "confirm", agc: "bypass" };

export function gateModeFor(layer: GateLayer, on: boolean): string {
  return on ? ON_MODE[layer] : "off";
}

export function isGateOn(layer: GateLayer, value: string | null | undefined): boolean {
  return value === ON_MODE[layer];
}

export function isHardOff(state: GateState): boolean {
  return state.hard === "off";
}

export function isGateState(body: unknown): body is GateState {
  if (!body || typeof body !== "object") return false;
  const b = body as Record<string, unknown>;
  return typeof b.hard === "string" && typeof b.soft === "string" && typeof b.effective === "string";
}

export function isWriteProposal(body: unknown): body is WriteProposal {
  if (!body || typeof body !== "object") return false;
  const b = body as Record<string, unknown>;
  return typeof b.changeId === "string" && typeof b.restatementHash === "string";
}

/** Number of confirmations a proposal needs: 1 or 2 (zone pa). */
export function requiredCount(proposal: WriteProposal): 1 | 2 {
  const n = proposal.requiredConfirmations ?? (proposal.requiresDoubleConfirmation ? 2 : 1);
  return n >= 2 ? 2 : 1;
}

/**
 * The next confirm request for a proposal after `done` confirmations.
 * Double confirmation: step 1 has no hash, step 2 carries the restatement hash.
 * Single confirmation: step 1 carries the hash. Returns null when fully confirmed.
 */
export function nextConfirmStep(proposal: WriteProposal, done: number): ConfirmStep | null {
  const required = requiredCount(proposal);
  if (done >= required) return null;
  if (required === 2) {
    if (done === 0) return { step: 1, sendHash: false, label: "Vahvista (1/2)" };
    return { step: 2, sendHash: true, label: "Vahvista PA-muutos (2/2)" };
  }
  return { step: 1, sendHash: true, label: "Vahvista" };
}

export function formatZones(zones: unknown): string {
  if (Array.isArray(zones)) {
    return zones.map((z) => (typeof z === "string" ? z : JSON.stringify(z))).join(", ");
  }
  if (typeof zones === "string") return zones;
  return "";
}

/** True when pisound refused a write because the DSP write gate is off. */
export function isGateDisabled(status: number, body: unknown): boolean {
  if (status !== 403 || !body || typeof body !== "object") return false;
  return (body as Record<string, unknown>).error === "dsp_write_disabled";
}

/** Text to show in a toast for a refused or failed call (pigateway error text when present). */
export function errorMessage(status: number, body: unknown, text: string): string {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    if (typeof b.message === "string" && b.message) return b.message;
    if (typeof b.error === "string" && b.error) return b.error;
  }
  const trimmed = (text || "").trim();
  if (trimmed) return trimmed.slice(0, 200);
  return `HTTP ${status}`;
}

// ============================================================================
// PA feedback guard (pisound via pigateway): off / alert / mute
// ============================================================================

export type FeedbackGuardMode = "off" | "alert" | "mute";

export interface FeedbackGuardState extends GateState {
  mutedByGuard: boolean;
  mutedAt: number | null;
  armingRestatement?: string;
}

const FEEDBACK_RANK: Record<FeedbackGuardMode, number> = { off: 0, alert: 1, mute: 2 };

export function isFeedbackGuardState(body: unknown): body is FeedbackGuardState {
  if (!isGateState(body)) return false;
  const b = body as unknown as Record<string, unknown>;
  return typeof b.mutedByGuard === "boolean";
}

/** Modes the operator may pick: the ones at or below the hard layer. */
export function feedbackModeOptions(hard: string): FeedbackGuardMode[] {
  const cap = (hard === "alert" || hard === "mute" ? hard : "off") as FeedbackGuardMode;
  return (["off", "alert", "mute"] as const).filter((m) => FEEDBACK_RANK[m] <= FEEDBACK_RANK[cap]);
}

/** Moving the soft layer to mute arms the PA mute: two confirmations, with the restatement shown. */
export function needsArmingConfirm(currentSoft: string, next: FeedbackGuardMode): boolean {
  return next === "mute" && currentSoft !== "mute";
}

export function feedbackSetBody(mode: FeedbackGuardMode, restatement?: string): { mode: FeedbackGuardMode; restatement?: string } {
  return restatement === undefined ? { mode } : { mode, restatement };
}

/** pivoice feedback detector (GET/PUT /api/v1/voice/feedback-guard). Off at every start. */
export interface FeedbackDetectorState {
  enabled: boolean;
  holdOffActive?: boolean;
  inRun?: unknown;
  lastReport?: unknown;
}

export function isFeedbackDetectorState(body: unknown): body is FeedbackDetectorState {
  if (!body || typeof body !== "object") return false;
  return typeof (body as Record<string, unknown>).enabled === "boolean";
}

/** The detector is on exactly when the guard is alert or mute. */
export function detectorSetBody(mode: FeedbackGuardMode): { enabled: boolean } {
  return { enabled: mode !== "off" };
}

/**
 * Whether the switch is actually covered: alert or mute with no running detector means nothing listens.
 * `detector` is null when pivoice cannot be reached.
 */
export function guardCoverage(mode: string, detector: FeedbackDetectorState | null): { ok: boolean; message: string } {
  if (mode === "off") return { ok: true, message: "Detector off" };
  if (!detector) return { ok: false, message: "Not listening: the pivoice detector could not be reached." };
  if (!detector.enabled) return { ok: false, message: "Not listening: the pivoice detector is off. Set the switch again to start it." };
  return { ok: true, message: "Detector running" };
}
