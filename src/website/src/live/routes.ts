export const ROUTES = [
  { path: "/", service: "api-ok", port: ":80 → http", stops: null },
  { path: "/legacy", service: "api", port: ":80 → htp", stops: "service" },
  { path: "/checkout", service: "checkout", port: ":80 → 8080", stops: "pods" },
  { path: "/api", service: "api-v2", port: ":80", stops: "ingress" },
] as const;

export type Route = (typeof ROUTES)[number];
