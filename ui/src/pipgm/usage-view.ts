// The usage page of the Content tab: what the feeds showed and played, for one item or all of them, with filters.
import type { PipgmClient } from "./api";
import { formatStamp, typeLabel } from "./library";
import { FEED_IDS, type UsagePage } from "./types";
import { byDay, feedName, lastDays, SHORT_SECONDS, usageLength, usageText, usedFor } from "./usage";

export interface UsageViewContext {
  client: Pick<PipgmClient, "getUsage">;
  render: (force?: boolean) => void;
  showError: (error: unknown) => void;
  types: () => string[];
}

const PAGE = 100;
const INPUT = "h-10 px-3 rounded-lg bg-surface-container-highest font-body-sm";
const CHIP = "h-9 px-2.5 rounded-md bg-surface-container-highest font-label-sm text-[12px]";
const HINT = "font-label-sm text-[11px] text-on-surface-variant";

function esc(value: unknown): string {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const dayName = (day: string): string => {
  const d = new Date(`${day}T12:00:00`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
};
const clock = (iso: string): string => new Date(iso).toLocaleTimeString("fi-FI", { hour: "2-digit", minute: "2-digit" });

export function createUsageView(ctx: UsageViewContext) {
  let item: { id: string; title: string } | null = null;
  let filter = { text: "", type: "", feed: "", ...lastDays(30), short: false };
  let show: "log" | "items" = "log";
  let limit = PAGE;
  let page: UsagePage | null = null;
  let asked = 0;
  let typing: number | undefined;

  async function load(): Promise<void> {
    const mine = ++asked;
    try {
      const next = await ctx.client.getUsage({
        ...(item ? { itemId: item.id } : { text: filter.text, type: filter.type }),
        feed: filter.feed, from: filter.from, to: filter.to, ...(filter.short ? {} : { minSeconds: SHORT_SECONDS }), limit
      });
      if (mine !== asked) return;
      page = next;
    } catch (error) {
      if (mine === asked) ctx.showError(error);
    }
    // The page is not redrawn while a filter has the focus, so the results are put in place by themselves.
    const results = document.querySelector("[data-usage-results]");
    if (results) results.innerHTML = renderResults();
    ctx.render();
  }

  function reload(): void {
    limit = PAGE;
    void load();
  }

  function renderFilters(): string {
    const preset = (days: number, label: string) => `<button type="button" data-action="usage-days" data-days="${days}" class="${CHIP}">${label}</button>`;
    return `<div class="flex gap-2 flex-wrap items-center">
      ${item ? `<span class="h-10 pl-3 pr-1 rounded-lg bg-primary/10 inline-flex items-center gap-1 font-label-md max-w-full"><span class="truncate">${esc(item.title)}</span><button type="button" data-action="usage-all" aria-label="Show all items" class="h-8 w-8"><span class="material-symbols-outlined text-[18px]">close</span></button></span>`
        : `<input data-usage="text" value="${esc(filter.text)}" placeholder="Search title or hymn number" aria-label="Search" class="${INPUT} flex-1 min-w-[12rem]">
      <select data-usage="type" aria-label="Type" class="${INPUT}"><option value="">All types</option>${ctx.types().map((t) => `<option value="${esc(t)}" ${filter.type === t ? "selected" : ""}>${esc(typeLabel(t))}</option>`).join("")}</select>`}
      <select data-usage="feed" aria-label="Feed" class="${INPUT}"><option value="">All feeds</option>${[...FEED_IDS, "speaker"].map((f) => `<option value="${f}" ${filter.feed === f ? "selected" : ""}>${esc(feedName(f))}</option>`).join("")}</select>
    </div>
    <div class="flex gap-2 flex-wrap items-center">
      <input data-usage="from" type="date" value="${esc(filter.from)}" aria-label="From" class="${INPUT}">
      <span class="font-label-sm text-on-surface-variant">to</span>
      <input data-usage="to" type="date" value="${esc(filter.to)}" aria-label="To" class="${INPUT}">
      ${preset(1, "Today")}${preset(7, "Last 7 days")}${preset(30, "Last 30 days")}${preset(365, "Last year")}
      <button type="button" data-action="usage-days" data-days="0" class="${CHIP}">All time</button>
      <label class="flex items-center gap-1 font-label-sm"><input type="checkbox" data-usage="short" ${filter.short ? "checked" : ""}> Show under ${SHORT_SECONDS} s too</label>
    </div>`;
  }

  function renderLog(p: UsagePage): string {
    return byDay(p.entries).map((d) => `<section class="flex flex-col gap-1">
      <h3 class="font-label-md font-bold">${esc(dayName(d.day))}</h3>
      <ul class="rounded-xl bg-surface-container-low border border-outline-variant/40 divide-y divide-outline-variant/30">${d.entries.map((e) => `<li class="flex items-center gap-3 px-3 py-2">
        <span class="w-12 shrink-0 font-label-sm tabular-nums text-on-surface-variant">${e.mode === "marked" ? "" : esc(clock(e.startedAt))}</span>
        <div class="flex-1 min-w-0"><button type="button" data-action="usage-item" data-id="${esc(e.itemId)}" data-title="${esc(e.title)}" class="font-body-md text-left break-words hover:underline">${esc(e.title)}</button>
          <div class="${HINT}">${esc(typeLabel(e.type))} · ${esc(usageText(e))}</div></div>
        <span class="shrink-0 font-label-sm tabular-nums ${e.endedAt === null && !e.interrupted && e.mode !== "marked" ? "text-primary font-bold" : "text-on-surface-variant"}">${esc(usageLength(e))}</span></li>`).join("")}</ul></section>`).join("");
  }

  function renderItems(p: UsagePage): string {
    return `<div class="overflow-x-auto rounded-xl bg-surface-container-low border border-outline-variant/40"><table class="w-full font-body-sm">
      <thead><tr class="text-left font-label-sm text-on-surface-variant"><th class="px-3 py-2">Item</th><th class="px-3 py-2 text-right">Days</th><th class="px-3 py-2 text-right">Times</th><th class="px-3 py-2 text-right">Total</th><th class="px-3 py-2">Last</th></tr></thead>
      <tbody>${p.items.map((i) => `<tr class="border-t border-outline-variant/30"><td class="px-3 py-2"><button type="button" data-action="usage-item" data-id="${esc(i.itemId)}" data-title="${esc(i.title)}" class="text-left break-words hover:underline">${esc(i.title)}</button> <span class="${HINT}">${esc(typeLabel(i.type))}</span></td>
        <td class="px-3 py-2 text-right tabular-nums">${i.days}</td><td class="px-3 py-2 text-right tabular-nums">${i.count}</td><td class="px-3 py-2 text-right tabular-nums whitespace-nowrap">${esc(usedFor(i.seconds))}</td>
        <td class="px-3 py-2 tabular-nums whitespace-nowrap">${esc(i.lastAt.includes("T") ? formatStamp(i.lastAt) : new Date(`${i.lastAt}T12:00:00`).toLocaleDateString("fi-FI"))}</td></tr>`).join("")}</tbody></table></div>`;
  }

  function renderResults(): string {
    const p = page;
    const tab = (name: "log" | "items", label: string) => `<button type="button" data-action="usage-show" data-show="${name}" aria-pressed="${show === name}" class="h-9 px-3 rounded-full font-label-sm text-[12px] ${show === name ? "bg-primary text-on-primary" : "bg-surface-container-highest"}">${label}</button>`;
    const only = item && p?.items.length === 1 ? p.items[0]! : null;
    const summary = !p ? "Loading usage…" : only ? `${only.count} time${only.count === 1 ? "" : "s"} on ${only.days} day${only.days === 1 ? "" : "s"}${only.seconds ? `, ${usedFor(only.seconds)} in total` : ""}`
      : `${p.total} use${p.total === 1 ? "" : "s"} of ${p.items.length} item${p.items.length === 1 ? "" : "s"}`;
    return `<div class="flex gap-2 items-center flex-wrap">${item ? "" : `${tab("log", "By time")}${tab("items", "By item")}`}<span class="font-label-sm text-on-surface-variant" role="status">${esc(summary)}</span></div>
      ${!p ? "" : !p.entries.length ? `<div class="text-on-surface-variant font-body-sm">Nothing was used in this time.</div>` : show === "items" && !item ? renderItems(p) : renderLog(p)}
      ${p && (show === "log" || item) && p.entries.length < p.total ? `<button type="button" data-action="usage-more" class="h-10 px-3 rounded-lg bg-surface-container-highest font-label-md self-center">Show more (${p.total - p.entries.length} left)</button>` : ""}`;
  }

  function render(): string {
    return `<div class="flex flex-col gap-3">
      <div><h2 class="font-headline-sm text-[16px] font-bold">${item ? "Usage of one item" : "Usage log"}</h2>
        <div class="${HINT}">Written down by itself when an item is on a PiPGM feed, rehearsals included. It does not tell whether the feed was on a projector at the time.</div></div>
      ${renderFilters()}
      <div data-usage-results class="flex flex-col gap-3">${renderResults()}</div>
    </div>`;
  }

  return {
    render,
    load,
    signature: () => [item, filter.type, filter.feed, filter.from, filter.to, filter.short, show, limit, page, ctx.types().length],
    /** Shows one item over all time, or every item again. */
    select(next: { id: string; title: string } | null): void {
      item = next;
      if (next) filter = { ...filter, from: "", to: "", feed: "" };
      page = null;
      reload();
    },
    click(action: string, target: HTMLElement): boolean {
      switch (action) {
        case "usage-item": this.select({ id: target.dataset.id ?? "", title: target.dataset.title ?? "" }); ctx.render(); return true;
        case "usage-all": filter = { ...filter, ...lastDays(30) }; this.select(null); ctx.render(); return true;
        case "usage-days": { const days = Number(target.dataset.days); filter = { ...filter, ...(days ? lastDays(days) : { from: "", to: "" }) }; reload(); ctx.render(); return true; }
        case "usage-show": show = target.dataset.show === "items" ? "items" : "log"; ctx.render(); return true;
        case "usage-more": limit += PAGE; void load(); return true;
        default: return false;
      }
    },
    field(t: HTMLElement, event: "input" | "change"): boolean {
      const name = t.dataset.usage;
      if (!name) return false;
      if (name === "text") {
        if (event !== "input") return true;
        filter.text = (t as HTMLInputElement).value;
        if (typing !== undefined) window.clearTimeout(typing);
        typing = window.setTimeout(reload, 300);
        return true;
      }
      if (event !== "change") return true;
      if (name === "short") filter.short = (t as HTMLInputElement).checked;
      else filter[name as "type" | "feed" | "from" | "to"] = (t as HTMLInputElement).value;
      reload();
      return true;
    }
  };
}
