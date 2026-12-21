// "Copy for AI" handoff for the rules editor and the timer editor. The text is fetched from the gateway at click time,
// so it always matches the running code (no hand-written copy that can go stale). Paths are constants so they can move in one place.

export const RULES_HANDOFF_PATH = "/api/v1/rules/handoff";
export const TIMER_HANDOFF_PATH = "/api/v1/timers/handoff";

export type HandoffKind = "rules" | "timer";

const PATHS: Record<HandoffKind, string> = {
  rules: RULES_HANDOFF_PATH,
  timer: TIMER_HANDOFF_PATH
};

/** Fetches the handoff text. Throws an Error with a readable message on failure. */
export async function fetchHandoff(kind: HandoffKind): Promise<string> {
  const res = await fetch(PATHS[kind], { cache: "no-store" });
  if (!res.ok) {
    throw new Error(
      res.status === 404
        ? "The gateway does not offer the AI handoff yet."
        : `The AI handoff could not be loaded (HTTP ${res.status}).`
    );
  }
  const text = await res.text();
  if (!text.trim()) throw new Error("The AI handoff is empty.");
  return text;
}

/**
 * Copies text to the clipboard. navigator.clipboard needs a secure context, and the LAN UI is often plain http,
 * so this falls back to a hidden textarea and execCommand.
 */
export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to the textarea copy */
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

/** Fetches the handoff and copies it. Returns a short status line for the editor's message area. */
export async function copyHandoff(kind: HandoffKind): Promise<{ tone: "ok" | "error"; text: string }> {
  try {
    const text = await fetchHandoff(kind);
    const ok = await copyText(text);
    return ok
      ? { tone: "ok", text: "Copied the AI handoff. Paste it into your AI tool." }
      : { tone: "error", text: "The browser blocked the copy. Try again from a tab that has focus." };
  } catch (err: unknown) {
    return { tone: "error", text: err instanceof Error ? err.message : String(err) };
  }
}
