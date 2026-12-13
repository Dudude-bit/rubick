const navigationCodes = new Map([
  [9, "Tab"],
  [13, "Enter"],
  [27, "Escape"],
  [35, "End"],
  [36, "Home"],
  [37, "ArrowLeft"],
  [38, "ArrowUp"],
  [39, "ArrowRight"],
  [40, "ArrowDown"],
]);

// Safari can clear isComposing just before the key that accepts the candidate.
export function isComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

export function navigationKey(event: KeyboardEvent): string {
  if (isComposing(event)) return "";
  if (event.key && event.key !== "Unidentified") return event.key;
  return navigationCodes.get(event.keyCode) ?? event.code;
}
