import icon from "../../tauri/icons/icon.svg";
import { isMac } from "@/lib/platform";
import { useWindowActivity } from "@/lib/window-activity";

export function WindowTitleBar() {
  const focused = useWindowActivity((state) => state.focused);
  if (!isMac()) return null;

  return (
    <div
      aria-hidden="true"
      data-tauri-drag-region="deep"
      className="pointer-events-auto relative z-100 flex h-(--titlebar-height) select-none items-center justify-center border-b border-hair bg-canvas bg-linear-to-b from-raise/80 to-canvas px-24"
    >
      <div
        data-focused={focused}
        className="window-title flex items-center gap-1.5 text-title font-semibold tracking-tight text-fg data-[focused=false]:opacity-55 motion-safe:transition-opacity"
      >
        <img src={icon} alt="" draggable={false} className="size-5" />
        Rubick
      </div>
    </div>
  );
}
