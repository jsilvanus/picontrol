// Shared rule for the polled tabs: a poll re-reads data and may re-render, but the page is only
// rewritten when its markup actually changed, and not while the operator is editing in it.
// Without this, every poll rebuilt the panel: scroll reset, focus and typed text were lost.
// "Editing" means a field in the tab has focus AND was typed in or changed within EDIT_HOLD_MS.
// A field that merely keeps focus does not hold updates, so the page never stops updating.
// A held-back update is written by the first poll after the edit ends.

const EDIT_HOLD_MS = 8000;
const shown = new WeakMap<HTMLElement, string>();
const lastEdit = new WeakMap<HTMLElement, number>();

function track(root: HTMLElement): void {
  if (lastEdit.has(root)) return;
  lastEdit.set(root, 0);
  const mark = (): void => { lastEdit.set(root, Date.now()); };
  root.addEventListener("input", mark);
  root.addEventListener("change", mark);
}

/** True while a field inside `root` has focus and was edited within the last few seconds. */
export function isEditing(root: HTMLElement | null): boolean {
  if (!root) return false;
  const el = document.activeElement;
  if (!el || !root.contains(el)) return false;
  if (!(el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) return false;
  return Date.now() - (lastEdit.get(root) ?? 0) < EDIT_HOLD_MS;
}

/**
 * Writes `html` into `root` only if it differs from what is shown. Returns true when it wrote, so the
 * caller can attach its handlers to the new nodes. Returns false (page left alone) when the markup is
 * unchanged, or when `busy` is set or the operator is editing inside `root`.
 */
export function writeMarkup(root: HTMLElement, html: string, opts: { busy?: boolean } = {}): boolean {
  track(root);
  if (shown.get(root) === html) return false;
  if (opts.busy || isEditing(root)) return false;
  shown.set(root, html);
  // A field with focus keeps its id, text, caret and focus across the rewrite.
  const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  const keep = active && root.contains(active) && active.id && "value" in active
    ? { id: active.id, value: active.value, start: active.selectionStart, end: active.selectionEnd }
    : null;
  root.innerHTML = html;
  if (keep) {
    const field = document.getElementById(keep.id) as HTMLInputElement | HTMLTextAreaElement | null;
    if (field) {
      field.value = keep.value;
      field.focus();
      try { field.setSelectionRange(keep.start, keep.end); } catch { /* not a text field */ }
    }
  }
  return true;
}
