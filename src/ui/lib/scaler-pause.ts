import type { T } from "@/i18n/useT";

export function pauseText(
  paused: boolean | null,
  pausedDirection: "in" | "out" | null | undefined,
  t: T
) {
  if (paused === true || pausedDirection)
    return ` · ${t("columns", "paused")}${pausedDirection ? ` (${pausedDirection})` : ""}`;
  if (paused === null) return ` · ${t("share", "notWrittenYet")}`;
  return "";
}
