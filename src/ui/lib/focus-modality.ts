import { navigationKey } from "./keyboard";

/**
 * WebKitGTK matches no :focus-visible after a click, later Tab presses
 * included, so index.css also rings :focus while this attribute is set.
 */

export const KEYS_ATTRIBUTE = "data-keys";

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph"]);

export function startFocusModality(
  root: HTMLElement = document.documentElement
) {
  const onKey = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (MODIFIERS.has(event.key)) return;
    root.setAttribute(KEYS_ATTRIBUTE, "");
  };
  const onPointer = () => root.removeAttribute(KEYS_ATTRIBUTE);
  window.addEventListener("keydown", onKey, { capture: true });
  window.addEventListener("pointerdown", onPointer, { capture: true });
  return () => {
    window.removeEventListener("keydown", onKey, { capture: true });
    window.removeEventListener("pointerdown", onPointer, { capture: true });
    root.removeAttribute(KEYS_ATTRIBUTE);
  };
}

const TABBABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[contenteditable='true']",
  "[tabindex]",
].join(",");

function tabbables(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (el) =>
      el.tabIndex >= 0 &&
      !el.closest("[hidden], [inert], [aria-hidden='true']") &&
      (el.checkVisibility?.({ visibilityProperty: true }) ?? true)
  );
}

function revealedByFocus(node: HTMLElement, stop: HTMLElement): boolean {
  const classes = node.classList;
  return (
    (node === stop &&
      (classes.contains("focus-visible:opacity-100") ||
        classes.contains("focus:opacity-100"))) ||
    classes.contains("focus-within:opacity-100") ||
    (classes.contains("group-focus-within:opacity-100") &&
      !!node.parentElement?.closest(".group"))
  );
}

const clips = (overflow: string) =>
  overflow === "hidden" || overflow === "clip";
const scrolls = (overflow: string) =>
  overflow === "auto" || overflow === "scroll";

/** Outside a scroller, test its viewport on the scrollable axis. Focus can bring the stop back into that viewport. */
function clippedAway(el: HTMLElement): boolean {
  const box = el.getBoundingClientRect();
  let { left, right, top, bottom } = box;
  for (let up: HTMLElement | null = el; up; up = up.parentElement) {
    const style = getComputedStyle(up);
    if (style.opacity === "0" && !revealedByFocus(up, el)) return true;
    if (up === el || (box.width === 0 && box.height === 0)) continue;
    const x = style.overflowX || style.overflow;
    const y = style.overflowY || style.overflow;
    if (!clips(x) && !clips(y) && !scrolls(x) && !scrolls(y)) continue;
    const edge = up.getBoundingClientRect();
    if (clips(x) && (right <= edge.left || left >= edge.right)) return true;
    if (clips(y) && (bottom <= edge.top || top >= edge.bottom)) return true;
    if (scrolls(x)) ({ left, right } = edge);
    if (scrolls(y)) ({ top, bottom } = edge);
  }
  return false;
}

/**
 * Tab past the last stop, or Shift+Tab past the first, wraps inside the
 * window. A webview has no address bar to hand the focus to, so WebKitGTK
 * gave it to nothing: one press with no ring anywhere between the sidebar's
 * cluster name and the status bar.
 *
 * Shift+Tab also steps back from a stop the pointer pressed inside. WebKitGTK
 * searches backward from the pressed label rather than from the focused row,
 * finds the row itself before its own label, and so never moved.
 */
export function startFocusWrap(root: Document = document) {
  let pressed: Node | null = null;
  const onPointer = (event: PointerEvent) => {
    pressed = event.target instanceof Node ? event.target : null;
  };
  const onKey = (event: KeyboardEvent) => {
    if (navigationKey(event) !== "Tab") return;
    const from = pressed;
    pressed = null;
    if (event.defaultPrevented) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const native = tabbables(root);
    const active = root.activeElement;
    const nowhere = !active || active === root.body;
    // On macOS a click on a button can leave focus on the body.
    const anchor =
      nowhere && from instanceof Element ? from.closest(TABBABLE) : active;
    const at = native.indexOf(anchor as HTMLElement);
    if (!nowhere && at < 0) return;
    const step = event.shiftKey ? -1 : 1;
    const start = at < 0 && event.shiftKey ? 0 : at;
    for (let offset = 1; offset <= native.length; offset++) {
      const index = (start + step * offset + native.length) % native.length;
      const target = native[index];
      if (clippedAway(target)) continue;
      if (
        !nowhere &&
        index === at + step &&
        !(event.shiftKey && from && active.contains(from))
      )
        return;
      event.preventDefault();
      target.focus();
      return;
    }
  };
  window.addEventListener("pointerdown", onPointer, { capture: true });
  window.addEventListener("keydown", onKey);
  return () => {
    window.removeEventListener("pointerdown", onPointer, { capture: true });
    window.removeEventListener("keydown", onKey);
  };
}
