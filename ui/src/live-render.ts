// Shared rule for the polled tabs: a poll re-reads data and may re-render, but the page is only
// rewritten when its markup actually changed, and never while the operator is typing in it or an
// edit is open. Without this, every poll rebuilt the panel: scroll reset, focus and open items were lost.
// Held-back changes are not lost: the next poll after the edit ends writes them.

const shown = new WeakMap<HTMLElement, string>();

/** True while focus is in a text field, list or select inside the container. */
export function isEditing(root: HTMLElement | null): boolean {
  const el = document.activeElement;
  if (!root || !el || !root.contains(el)) return false;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

/**
 * Writes `html` into `root` only if it differs from what is shown. Returns true when it wrote, so the
 * caller can attach its handlers to the new nodes. Returns false (and leaves the page alone) when the
 * markup is unchanged, or when the operator is editing (`busy`, or focus in a field inside `root`).
 */
export function writeMarkup(root: HTMLElement, html: string, opts: { busy?: boolean } = {}): boolean {
  if (shown.get(root) === html) return false;
  if (opts.busy || isEditing(root)) return false;
  shown.set(root, html);
  root.innerHTML = html;
  return true;
}
