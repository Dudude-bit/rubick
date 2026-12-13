/**
 * A table embedded in a page can reveal a row in its own port and still
 * leave it below the page's fold. Reveal from inside out, never moving
 * the document. Only the table has the sticky header.
 */
export function revealInScroller(element: HTMLElement, cover = 0): void {
  for (let port = scrollerOf(element); port; port = scrollerOf(port)) {
    const portBox = port.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const top = portBox.top + cover;
    if (box.top < top) port.scrollTop -= top - box.top;
    else if (box.bottom > portBox.bottom)
      port.scrollTop += box.bottom - portBox.bottom;
    cover = 0;
  }
}

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (
    let node = element.parentElement;
    node && node !== document.body && node !== document.documentElement;
    node = node.parentElement
  ) {
    const { overflowY } = getComputedStyle(node);
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      node.scrollHeight > node.clientHeight
    )
      return node;
  }
  return null;
}
