// Pure rules for the Video page graphics panel (kept free of DOM so they can be tested).

export type LibraryRange = "all" | "today" | "week" | "month";

export interface LibraryFilterOptions {
  day: string;          // "YYYY-MM-DD" in local time, "" = any day
  range: LibraryRange;
  now?: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function localDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** True when a graphic last changed at `iso` passes the day picker and the range chips. */
export function matchesLibraryDate(iso: string | undefined, opts: LibraryFilterOptions): boolean {
  if (!opts.day && opts.range === "all") return true;
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  if (opts.day && localDay(d) !== opts.day) return false;
  const days = opts.range === "today" ? 1 : opts.range === "week" ? 7 : opts.range === "month" ? 30 : 0;
  if (days && d.getTime() < (opts.now ?? Date.now()) - days * DAY_MS) return false;
  return true;
}

export interface MixerSnapshot {
  connected: boolean;
  programInput: number | null;
  transition: { inTransition: boolean };
}

/** A cut shows as a program change; an AUTO shows as a transition that just finished. */
export function cutHappened(prev: MixerSnapshot | null, next: MixerSnapshot): boolean {
  if (!prev || !next.connected) return false;
  const programChanged = prev.programInput !== next.programInput;
  const autoFinished = prev.transition.inTransition && !next.transition.inTransition;
  return programChanged || autoFinished;
}
