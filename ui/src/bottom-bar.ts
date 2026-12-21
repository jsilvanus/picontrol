// Bottom bar choice: which modules show as buttons in the bottom navigation. Other modules stay under More.
// The choice is stored in this browser (localStorage). Outputs is always shown, so the bar always has a home button.

/** The bar's order: Outputs, Inputs, Video, Stream, Sound, Voice, Content, Status, Events, then the rest. */
export const BOTTOM_BAR_TABS = [
  "outputs",
  "inputs",
  "cameras",
  "youtube",
  "sound",
  "voice",
  "renderer",
  "status",
  "rules",
  "radio"
] as const;

export type BottomBarTab = (typeof BOTTOM_BAR_TABS)[number];

export const BOTTOM_BAR_LOCKED: readonly BottomBarTab[] = ["outputs"];

/** Tabs whose bottom button also depends on the ecosystem (in use or not). The others are always there when chosen. */
export const BOTTOM_BAR_ECOSYSTEM_TABS: readonly BottomBarTab[] = [
  "sound",
  "inputs",
  "cameras",
  "youtube",
  "voice",
  "radio",
  "renderer"
];

export const BOTTOM_BAR_LABELS: Readonly<Record<BottomBarTab, string>> = {
  outputs: "Outputs",
  sound: "Sound",
  inputs: "Inputs",
  cameras: "Video",
  youtube: "Stream",
  voice: "Voice",
  radio: "Radio",
  renderer: "Content",
  status: "Status",
  rules: "Events"
};

export const BOTTOM_BAR_STORAGE_KEY = "picontrol.bottomBar";

/** The bar as the app shipped it: every button above. */
export function defaultBottomBar(): BottomBarTab[] {
  return [...BOTTOM_BAR_TABS];
}

function isBottomTab(value: unknown): value is BottomBarTab {
  return typeof value === "string" && (BOTTOM_BAR_TABS as readonly string[]).includes(value);
}

/** Reads the stored choice. Anything unreadable gives the default bar. Result is in the bar's fixed order. */
export function parseBottomBar(raw: string | null | undefined): BottomBarTab[] {
  if (!raw) return defaultBottomBar();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return defaultBottomBar();
  }
  if (!Array.isArray(value)) return defaultBottomBar();
  const chosen = new Set<string>(value.filter((item): item is string => typeof item === "string"));
  return BOTTOM_BAR_TABS.filter((tab) => chosen.has(tab) || BOTTOM_BAR_LOCKED.includes(tab));
}

/** The choice after one module's toggle changed. Locked tabs stay on. */
export function setBottomTab(current: readonly BottomBarTab[], tab: string, on: boolean): BottomBarTab[] {
  if (!isBottomTab(tab)) return [...current];
  const chosen = new Set<BottomBarTab>(current);
  if (on || BOTTOM_BAR_LOCKED.includes(tab)) chosen.add(tab);
  else chosen.delete(tab);
  return BOTTOM_BAR_TABS.filter((item) => chosen.has(item) || BOTTOM_BAR_LOCKED.includes(item));
}

/** Whether a tab's bottom button should show, before the ecosystem check. */
export function inBottomBar(prefs: readonly BottomBarTab[], tab: BottomBarTab): boolean {
  return prefs.includes(tab);
}
