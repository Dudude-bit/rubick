type Verdict = {
  covers: boolean;
  reason: "exact" | "under" | "deep" | "neither";
  wild: string;
};

export function judge(names: readonly string[], host: string): Verdict {
  const wild = names.find((name) => name.startsWith("*.")) ?? "";
  if (names.includes(host)) return { covers: true, reason: "exact", wild };
  const suffix = wild.slice(1);
  if (!wild || !host.endsWith(suffix))
    return { covers: false, reason: "neither", wild };
  const label = host.slice(0, -suffix.length);
  return label.includes(".")
    ? { covers: false, reason: "deep", wild }
    : { covers: true, reason: "under", wild };
}
