// The address of each page. A page opened directly by its address, or reloaded, opens the same page again.
import type { FrontendTabId } from "./types";

export type ContentPage = "operate" | "monitor" | "library" | "usage";

const TAB_PATH: Record<FrontendTabId, string> = {
  outputs: "/outputs", inputs: "/inputs", cameras: "/cameras", youtube: "/youtube", tally: "/tally", voice: "/voice", radio: "/radio",
  renderer: "/content", sound: "/sound", timer: "/timer", rules: "/rules", status: "/status"
};

const CONTENT_PATH: Record<ContentPage, string> = { operate: "/content", monitor: "/monitor", library: "/library", usage: "/usage" };

/** Older addresses that bookmarks may still have. */
const ALIASES: Record<string, FrontendTabId> = { "/pipgm": "renderer", "/renderer": "renderer" };

/** The last part of the address: the page may be served under a subpath (/control/library). */
function lastPart(pathname: string): string {
  return `/${pathname.replace(/\/+$/, "").split("/").pop() ?? ""}`.toLowerCase();
}

export function tabPath(tab: FrontendTabId): string {
  return TAB_PATH[tab];
}

export function contentPath(page: ContentPage): string {
  return CONTENT_PATH[page];
}

/** The content page an address names; null when it names something else. */
export function contentPageFromPath(pathname: string): ContentPage | null {
  const part = lastPart(pathname);
  return (Object.keys(CONTENT_PATH) as ContentPage[]).find((p) => CONTENT_PATH[p] === part) ?? null;
}

/** The tab an address names; null for "/" and anything unknown. */
export function tabFromPath(pathname: string): FrontendTabId | null {
  if (contentPageFromPath(pathname)) return "renderer";
  const part = lastPart(pathname);
  return ALIASES[part] ?? (Object.keys(TAB_PATH) as FrontendTabId[]).find((t) => TAB_PATH[t] === part) ?? null;
}
