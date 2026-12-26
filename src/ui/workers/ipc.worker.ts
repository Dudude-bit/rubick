/// <reference lib="webworker" />
self.onmessage = (event: MessageEvent<string[]>) => {
  if (event.origin && event.origin !== self.location.origin) return;
  const { data } = event;
  if (!Array.isArray(data) || data.some((part) => typeof part !== "string")) {
    self.postMessage(null);
    return;
  }
  try {
    self.postMessage(JSON.parse(data.join("")));
  } catch {
    self.postMessage(null);
  }
};

export {};
