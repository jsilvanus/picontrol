// Pure helpers for the usage page: the query string and how a log row reads.
import { localDay } from "./library.ts";
import type { FeedId, UsageEntry, UsageQuery } from "./types.ts";

/** Entries shorter than this are left out unless asked for: stepping past an item is not using it. */
export const SHORT_SECONDS = 5;

export function usageQueryString(q: UsageQuery): string {
  const p = new URLSearchParams();
  if (q.itemId) p.set("itemId", q.itemId);
  if (q.text?.trim()) p.set("q", q.text.trim());
  if (q.type) p.set("type", q.type);
  if (q.feed) p.set("feed", q.feed);
  if (q.from) p.set("from", q.from);
  if (q.to) p.set("to", q.to);
  if (q.minSeconds) p.set("minSeconds", String(q.minSeconds));
  if (q.limit) p.set("limit", String(q.limit));
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** The day `days` ago and today, both included. */
export function lastDays(days: number, now = new Date()): { from: string; to: string } {
  const from = new Date(now);
  from.setDate(from.getDate() - (days - 1));
  return { from: localDay(from), to: localDay(now) };
}

/** "45 s", "3 min 20 s", "1 h 5 min". */
export function usedFor(seconds: number | null): string {
  if (seconds === null) return "";
  const s = Math.round(seconds);
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return s % 60 && min < 10 ? `${min} min ${s % 60} s` : `${min} min`;
  return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.floor(min / 60)} h`;
}

export function feedName(feed: string | null): string {
  if (feed === null) return "";
  if (feed === "speaker") return "Sent straight to the speakers";
  return feed.replace(/^PiPGM(\d)$/, "PiPGM $1");
}

/** What happened: "Shown on PiPGM 1", "Played on PiPGM 2", "Marked by hand". */
export function usageText(e: Pick<UsageEntry, "mode" | "feed">): string {
  if (e.mode === "marked") return "Marked by hand";
  if (e.feed === "speaker") return "Played straight to the speakers";
  return `${e.mode === "played" ? "Played" : "Shown"} on ${feedName(e.feed as FeedId)}`;
}

/** How long, in words: the length, "on now", or that the end is not known. */
export function usageLength(e: Pick<UsageEntry, "mode" | "seconds" | "endedAt" | "interrupted">): string {
  if (e.mode === "marked") return "";
  if (e.interrupted) return "end not known";
  if (e.endedAt === null) return "on now";
  return usedFor(e.seconds);
}

/** Rows of one day together, in the order they came. */
export function byDay<T extends { day: string }>(entries: readonly T[]): Array<{ day: string; entries: T[] }> {
  const days: Array<{ day: string; entries: T[] }> = [];
  for (const e of entries) {
    const last = days[days.length - 1];
    if (last?.day === e.day) last.entries.push(e);
    else days.push({ day: e.day, entries: [e] });
  }
  return days;
}
