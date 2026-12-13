/**
 * Pure helpers for the DSP page in the audio tab (no DOM access, so the node test runner can import this file).
 *
 * Contract (pisound via pigateway, same /api/v1/dsp prefix as the other DSP routes):
 * - GET  /api/v1/dsp/catalog?q=...        object -> group -> point tree (read only)
 * - GET  /api/v1/dsp/values               cached values, stale flag, source
 * - GET  /api/v1/dsp/watch                watch config view with budget
 * - PATCH /api/v1/dsp/watch/:pointId      {visible?, subscribe?, editable?}; editable needs the admin role (set by pigateway)
 * - POST /api/v1/dsp/sweep {object}       one-shot read, answers 202 {id} (409 sweep_in_progress {running})
 * - GET  /api/v1/dsp/sweep/:id            job state, progress, confirmed, unconfirmed
 * - GET  /api/v1/dsp/drift                last sweep against the design values
 * - POST /api/v1/dsp/points/:pointId {value}  proposal (202) that goes through the existing confirm dialog
 */

export function escapeHtml(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Live value text with its unit. Mute reads as muted or open, other switches as on or off, enum labels as they are.
 * null (never read) shows a dash.
 */
export function formatDspValue(value: number | boolean | string | null | undefined, unit: string | null | undefined, kind: string): string {
  if (value === null || value === undefined) return "–";
  if (typeof value === "boolean") {
    if (kind === "mute") return value ? "mykistetty" : "auki";
    return value ? "päällä" : "pois";
  }
  if (typeof value === "string") return value;
  const digits = kind === "frequency" ? 0 : kind === "gain" || kind === "meter" ? 1 : 2;
  const text = value.toFixed(digits);
  return unit ? `${text} ${unit}` : text;
}

/** Bar width for a meter in dB: -60 dBFS is 0 percent, 0 dBFS is 100 percent (same scale as the mixer VU bars). */
export function meterPercent(db: number | null | undefined): number {
  if (typeof db !== "number" || !Number.isFinite(db)) return 0;
  return Math.max(0, Math.min(100, Math.round(((db + 60) / 60) * 100)));
}

export interface CatalogPoint {
  id: string;
  key: string;
  slug?: string;
  aliases?: string[];
  label: string;
  objectAddress: number;
  objectName: string;
  paramId: number;
  group: string;
  channelName?: string | null;
  name?: string;
  kind: string;
  unit?: string | null;
  min?: number | null;
  max?: number | null;
  zone?: string;
  editable: boolean;
  subscribable: boolean;
  visible: boolean;
  subscribe: boolean;
  rateMs?: number;
}

export interface CatalogGroup {
  name: string;
  channelName: string | null;
  points: CatalogPoint[];
}

export interface CatalogObject {
  address: number;
  name: string;
  label: string;
  groups: CatalogGroup[];
}

export interface CatalogTree {
  source: "generated" | "builtin";
  catalogSha256: string | null;
  count: number;
  objects: CatalogObject[];
  warnings: string[];
}

export interface DspValue {
  pointId: string;
  key: string;
  value: number | boolean | string | null;
  at?: string;
  lastSeenAt?: string;
  stale: boolean;
  source?: "subscribe" | "sweep";
}

export interface WatchBudget {
  max: number;
  used: number;
}

export interface WatchPointResult {
  effective: { key: string; visible: boolean; subscribe: boolean; rateMs: number; editable: boolean };
  budget?: WatchBudget;
}

export interface SweepJob {
  id: string;
  state: "running" | "done" | "failed";
  progress?: { done?: number; total?: number };
  confirmed?: number;
  unconfirmed?: string[];
  error?: string;
}

export interface DriftItem {
  key: string;
  label: string;
  decoded?: { design?: unknown; live?: unknown; unit?: string | null };
  notable?: boolean;
}

export interface DriftReport {
  state: "ok" | "no_sweep";
  hint?: string;
  sweepAt?: string | null;
  catalogStale?: boolean;
  unconfirmed: Array<{ key: string; label: string }>;
  differing: DriftItem[];
  counts: { unconfirmed?: number; confirmed?: number; differing?: number; notable?: number };
}

/** What the signed-in session may do on the DSP page. The server enforces the same rules; this only hides controls. */
export interface DspRights {
  /** Visible and subscribe toggles, value edits (proposals) and "Read now". LAN only, not viewers. */
  operate: boolean;
  /** Editable toggles. Admin role only, LAN only. */
  admin: boolean;
}

export const NO_RIGHTS: DspRights = { operate: false, admin: false };

/**
 * Rights from the UI session (/ui/api/session). Outside the LAN nothing is operable (the gateway's watch writes
 * are LAN-only). A viewer role is read only. Admin is the "admin" role or the "*:admin" / "system:admin" right.
 */
export function dspRightsFor(session: { role?: string; rights?: string[] } | null | undefined, outsideLan: boolean): DspRights {
  if (!session) return NO_RIGHTS;
  const role = session.role ?? "local";
  const rights = session.rights ?? [];
  const operate = !outsideLan && role !== "viewer";
  const admin = operate && (role === "admin" || rights.includes("*:admin") || rights.includes("system:admin"));
  return { operate, admin };
}

/** Value kinds the propose route accepts from the UI: gain and frequency as numbers, mute as a switch. */
export function editControlFor(kind: string): "number" | "bool" | null {
  if (kind === "gain" || kind === "frequency") return "number";
  if (kind === "mute") return "bool";
  return null;
}

export function catalogPath(query: string): string {
  const q = query.trim();
  return q ? `/api/v1/dsp/catalog?q=${encodeURIComponent(q)}` : "/api/v1/dsp/catalog";
}

export function pointValuePath(key: string): string {
  return `/api/v1/dsp/points/${encodeURIComponent(key)}`;
}

export function sweepPath(id?: string): string {
  return id ? `/api/v1/dsp/sweep/${encodeURIComponent(id)}` : "/api/v1/dsp/sweep";
}

export type WatchField = "visible" | "subscribe" | "editable";

export function watchTargetPath(pointId: string): string {
  return `/api/v1/dsp/watch/${encodeURIComponent(pointId)}`;
}

/**
 * Body for one toggle, or null when this session may not send it (the page then does not send anything).
 * editable is admin only; visible and subscribe need operate.
 */
export function watchPatchBody(field: WatchField, value: boolean, rights: DspRights): Record<string, boolean> | null {
  if (!rights.operate) return null;
  if (field === "editable" && !rights.admin) return null;
  return { [field]: value };
}

/** Whether a row toggle is clickable for these rights and this point. */
export function toggleEnabled(field: WatchField, point: CatalogPoint, rights: DspRights): boolean {
  if (field === "editable") return rights.admin;
  if (!rights.operate) return false;
  if (field === "subscribe") return point.subscribable;
  return true;
}

/** Stores a live or cached value by raw key. Returns false for anything that is not a value message. */
export function applyLiveValue(values: Map<string, DspValue>, message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const m = message as Partial<DspValue>;
  if (typeof m.key !== "string" || m.key === "") return false;
  values.set(m.key, m as DspValue);
  return true;
}

/** Short status text for a sweep job, shown next to the object's "Read now" button. */
export function sweepText(job: SweepJob): string {
  if (job.state === "running") {
    const done = job.progress?.done ?? 0;
    const total = job.progress?.total ?? 0;
    return total > 0 ? `Luetaan ${done}/${total}` : "Luetaan";
  }
  if (job.state === "failed") return `Luku epäonnistui${job.error ? `: ${job.error}` : ""}`;
  const missing = job.unconfirmed?.length ?? 0;
  return `Luettu: ${job.confirmed ?? 0} vastasi, ${missing} ei vastannut`;
}

export function sweepRunning(job: SweepJob): boolean {
  return job.state === "running";
}

/** Sweep returns 409 sweep_in_progress with the id of the running job; the page then follows that job. */
export function runningSweepId(status: number, body: unknown): string | null {
  if (status !== 409 || !body || typeof body !== "object") return null;
  const running = (body as { running?: unknown }).running;
  return typeof running === "string" && running ? running : null;
}

export function countPoints(objects: CatalogObject[]): number {
  let n = 0;
  for (const o of objects) for (const g of o.groups) n += g.points.length;
  return n;
}

/** Index of points by raw key, so toggles and proposals find the point they came from. */
export function indexPoints(objects: CatalogObject[]): Map<string, CatalogPoint> {
  const out = new Map<string, CatalogPoint>();
  for (const o of objects) for (const g of o.groups) for (const p of g.points) out.set(p.key, p);
  return out;
}

function toggleHtml(key: string, field: WatchField, label: string, checked: boolean, enabled: boolean): string {
  return `<label class="flex items-center gap-1 text-[10px] font-bold uppercase text-on-surface-variant ${enabled ? "" : "opacity-50"}">` +
    `<input type="checkbox" data-action="toggle" data-field="${field}" data-key="${escapeHtml(key)}" ${checked ? "checked" : ""} ${enabled ? "" : "disabled"} ` +
    `class="h-4 w-4 rounded border-outline-variant text-primary focus:ring-primary disabled:cursor-not-allowed">` +
    `<span>${label}</span></label>`;
}

function editHtml(point: CatalogPoint, value: DspValue | undefined, rights: DspRights): string {
  if (!rights.operate || !point.editable) return "";
  const key = escapeHtml(point.key);
  const control = editControlFor(point.kind);
  if (control === "number") {
    const current = typeof value?.value === "number" ? String(value.value) : "";
    const range = `${point.min != null ? `min="${point.min}" ` : ""}${point.max != null ? `max="${point.max}" ` : ""}`;
    return `<span class="flex items-center gap-1">` +
      `<input type="number" step="any" data-action="edit" data-key="${key}" value="${current}" ${range}` +
      `class="w-24 rounded-lg bg-surface-container-high border border-outline-variant/40 px-2 py-1 font-mono text-[12px]" aria-label="${escapeHtml(point.label)}">` +
      `<span class="text-[10px] text-on-surface-variant">${escapeHtml(point.unit ?? "")}</span></span>`;
  }
  if (control === "bool") {
    const on = value?.value === true;
    return `<button type="button" data-action="edit-bool" data-key="${key}" class="px-2.5 py-1 rounded-lg font-label-sm text-[11px] font-bold uppercase ${on ? "bg-red-600 text-white" : "bg-surface-container-high text-on-surface"}">` +
      `${on ? "Mykistetty" : "Auki"}</button>`;
  }
  return "";
}

/** One point row: label, raw key, live value with unit, stale badge, meter bar, edit control and toggles. */
export function renderPointRowHtml(point: CatalogPoint, value: DspValue | undefined, rights: DspRights): string {
  const key = escapeHtml(point.key);
  const stale = value?.stale === true;
  const numeric = typeof value?.value === "number" ? value.value : null;
  const meter = point.kind === "meter"
    ? `<div class="h-1.5 w-20 bg-surface-container rounded-full overflow-hidden"><div data-meter-for="${key}" class="h-full bg-emerald-500" style="width: ${meterPercent(numeric)}%"></div></div>`
    : "";
  const toggles = [
    toggleHtml(point.key, "visible", "Näkyy", point.visible, toggleEnabled("visible", point, rights)),
    toggleHtml(point.key, "subscribe", "Tilaa", point.subscribe, toggleEnabled("subscribe", point, rights)),
    rights.admin ? toggleHtml(point.key, "editable", "Muokattava", point.editable, toggleEnabled("editable", point, rights)) : ""
  ].join("");

  return `<div data-point-row="${key}" class="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-surface-container-low border border-outline-variant/20">` +
    `<div class="min-w-0 flex-1">` +
      `<span class="block text-[12px] font-bold text-on-surface truncate">${escapeHtml(point.label)}</span>` +
      `<span class="block font-mono text-[10px] text-on-surface-variant truncate">${key} · ${escapeHtml(point.id)} · ${escapeHtml(point.kind)}${point.zone ? ` · ${escapeHtml(point.zone)}` : ""}</span>` +
    `</div>` +
    `<div class="flex items-center gap-2 shrink-0">` +
      meter +
      `<span data-value-for="${key}" class="font-mono text-[12px] font-bold text-on-surface">${escapeHtml(formatDspValue(value?.value ?? null, point.unit, point.kind))}</span>` +
      `<span data-stale-for="${key}" class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-amber-500/15 text-amber-700 dark:text-amber-400 ${stale ? "" : "hidden"}">Vanhentunut</span>` +
      editHtml(point, value, rights) +
    `</div>` +
    `<div class="flex items-center gap-2">${toggles}</div>` +
  `</div>`;
}

function looseText(v: unknown, unit: string | null | undefined): string {
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "string" || v === null) {
    return formatDspValue(v === undefined ? null : (v as number | boolean | string | null), unit, "");
  }
  return "–";
}

/** Drift panel: state, counts and the first few unconfirmed and differing points. */
export function renderDriftHtml(report: DriftReport | null): string {
  if (!report) return `<p class="text-[11px] text-on-surface-variant">Driftiä ei ole vielä haettu.</p>`;
  if (report.state === "no_sweep") {
    return `<p class="text-[11px] text-on-surface-variant">${escapeHtml(report.hint ?? "Lukua ei ole vielä tehty.")}</p>`;
  }
  const counts = report.counts ?? {};
  const list = (items: string[]): string =>
    items.length ? `<ul class="list-disc list-inside text-[11px] text-on-surface space-y-0.5">${items.map((t) => `<li>${t}</li>`).join("")}</ul>` : "";
  const unconfirmed = report.unconfirmed.slice(0, 10).map((p) => escapeHtml(p.label));
  const differing = report.differing.slice(0, 10).map((p) => {
    const flag = p.notable ? ` <span class="font-bold text-amber-700 dark:text-amber-400">(huomio)</span>` : "";
    return `${escapeHtml(p.label)}: ${escapeHtml(looseText(p.decoded?.design, p.decoded?.unit))} → ${escapeHtml(looseText(p.decoded?.live, p.decoded?.unit))}${flag}`;
  });
  return `<div class="space-y-2 text-[11px] text-on-surface">` +
    (report.catalogStale ? `<p class="px-2 py-1 rounded bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300">Suunnittelutiedosto on muuttunut luettelon tuonnin jälkeen.</p>` : "") +
    `<p class="text-on-surface-variant">Viimeisin luku: ${escapeHtml(report.sweepAt ?? "–")} · vastaamattomia ${counts.unconfirmed ?? report.unconfirmed.length} · poikkeavia ${counts.differing ?? report.differing.length} (huomio ${counts.notable ?? 0})</p>` +
    (unconfirmed.length ? `<div><span class="font-bold">Ei vastausta</span>${list(unconfirmed)}</div>` : "") +
    (differing.length ? `<div><span class="font-bold">Poikkeavat arvot</span>${list(differing)}</div>` : "") +
  `</div>`;
}
