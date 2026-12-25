import {
  createContext,
  use,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

const Picking = createContext<{
  active: string;
  onPick: (id: string) => void;
}>({ active: "", onPick: () => {} });

export function TabList({
  ref,
  label,
  ids,
  active,
  onPick,
  className = "",
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  label: string;
  ids: readonly string[];
  active: string;
  onPick: (id: string) => void;
  className?: string;
  children: ReactNode;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const last = ids.length - 1;
    const at = ids.indexOf(active);
    const to = {
      ArrowRight: at === last ? 0 : at + 1,
      ArrowDown: at === last ? 0 : at + 1,
      ArrowLeft: at === 0 ? last : at - 1,
      ArrowUp: at === 0 ? last : at - 1,
      Home: 0,
      End: last,
    }[event.key];
    const next = to === undefined ? undefined : ids[to];
    if (!next) return;
    event.preventDefault();
    onPick(next);
    const tabs =
      event.currentTarget.querySelectorAll<HTMLElement>("[role=tab]");
    tabs[ids.indexOf(next)]?.focus();
  }

  return (
    <div
      ref={ref}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`scroll-tabs ${className}`}
    >
      <Picking value={{ active, onPick }}>{children}</Picking>
    </div>
  );
}

export function Tab({
  id,
  group,
  className = "",
  children,
}: {
  id: string;
  group: string;
  className?: string;
  children: ReactNode;
}) {
  const { active, onPick } = use(Picking);
  const selected = active === id;
  return (
    <button
      type="button"
      role="tab"
      id={`${group}-${id}`}
      aria-controls={`${group}-${id}-panel`}
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      onClick={() => onPick(id)}
      className={`group flex min-h-11 flex-none items-center gap-2.5 rounded-control px-3.5 text-note text-mute transition-colors duration-150 hover:text-ink aria-selected:bg-raise aria-selected:text-ink ${className}`}
    >
      {children}
    </button>
  );
}
