import { useEffect, useRef, useState } from "react";
import {
  LuCoins,
  LuHistory,
  LuLayoutDashboard,
  LuScaling,
  LuShieldCheck,
  LuWaypoints,
} from "react-icons/lu";
import { Sticker } from "../components/sticker";
import { Tab, TabList } from "../components/tabs";
import { WindowStack } from "../components/window";
import { useText } from "../lib/lang";

const VIEWS = [
  { id: "overview", Icon: LuLayoutDashboard, colour: "blue" },
  { id: "changes", Icon: LuHistory, colour: "orange" },
  { id: "topology", Icon: LuWaypoints, colour: "green" },
  { id: "audit", Icon: LuShieldCheck, colour: "white" },
  { id: "cost", Icon: LuCoins, colour: "yellow" },
  { id: "scale", Icon: LuScaling, colour: "blue" },
] as const;

type ViewId = (typeof VIEWS)[number]["id"];

export function Windows() {
  const { t } = useText();
  const { views } = t;
  const [active, setActive] = useState<string>("overview");
  const [near, setNear] = useState(false);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const watcher = new IntersectionObserver(
      ([entry]) => entry?.isIntersecting && setNear(true),
      { rootMargin: "600px" }
    );
    if (host.current) watcher.observe(host.current);
    return () => watcher.disconnect();
  }, []);

  return (
    <div
      ref={host}
      className="grid items-start gap-x-8 gap-y-5 xl:grid-cols-[17rem_minmax(0,1fr)]"
    >
      <div className="min-w-0">
        <TabList
          label={views.pick}
          ids={VIEWS.map((item) => item.id)}
          active={active}
          onPick={setActive}
          className="-mx-5 flex gap-1 px-5 sm:mx-0 sm:px-0 xl:flex-col"
        >
          {VIEWS.map(({ id, Icon, colour }) => (
            <Tab
              key={id}
              id={id}
              group="view"
              className="py-1.5 pl-2 xl:w-full"
            >
              <Sticker Icon={Icon} colour={colour} size="2.125rem" />
              {views.items[id].name}
            </Tab>
          ))}
        </TabList>
        <p className="mt-5 min-h-[4.7em] max-w-[38rem] text-body text-mute xl:px-3.5">
          {views.items[active as ViewId].line}
        </p>
      </div>
      <WindowStack
        group="view"
        active={active}
        warm={near}
        eager={false}
        sizes="(min-width: 80rem) 57rem, calc(100vw - 4rem)"
        items={VIEWS.map(({ id }) => ({
          id,
          shot: id,
          alt: views.items[id].shot,
        }))}
      />
    </div>
  );
}
