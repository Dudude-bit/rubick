/// <reference lib="webworker" />
self.onmessage = ({ data }: MessageEvent<string[]>) => {
  try {
    self.postMessage(JSON.parse(data.join("")));
  } catch {
    self.postMessage(null);
  }
};

export {};
