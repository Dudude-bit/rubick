import { useEffect, useRef, useState } from "react";
import { LuBox, LuGauge, LuMinus, LuPlus, LuUserRound } from "react-icons/lu";
import { SiArgo, SiFlux } from "react-icons/si";
import { MoreLink } from "../components/more-link";
import { Sticker, type Look } from "../components/sticker";
import { Tab, TabList } from "../components/tabs";
import { useText } from "../lib/lang";
import { useHydrated } from "../lib/use-hydrated";
import { useScene, useStage } from "../stage/layer";
import { chart, SPAN, type Mark } from "./tug";

const HELD = 2;
const MOST = 6;
const SLOTS = Array.from({ length: MOST }, (_, slot) => slot);
const PAUSE = 1900;
const FRAME = 1000 / 30;
const GUARDS: {
  id: "hpa" | "argo" | "flux";
  name: string;
  after: number;
  look: Look;
}[] = [
  {
    id: "hpa",
    name: "search",
    after: 15,
    look: { Icon: LuGauge, colour: "yellow" },
  },
  {
    id: "argo",
    name: "argocd",
    after: 280,
    look: { Icon: SiArgo, fill: "#ef7b4d" },
  },
  {
    id: "flux",
    name: "flux",
    after: 600,
    look: { Icon: SiFlux, fill: "#5468ff" },
  },
];

type Entry = { clock: number; who: string; from: number; to: number };

const START = 8 * 3600 + 21 * 60 + 4;
const clockOf = (seconds: number) =>
  [seconds / 3600, (seconds / 60) % 60, seconds % 60]
    .map((part) => String(Math.floor(part)).padStart(2, "0"))
    .join(":");

export function TugOfWar({ more = true }: { more?: boolean }) {
  const { t, to } = useText();
  const { guard } = t;
  const interactive = useHydrated();
  const stage = useStage();
  const scene = useScene("claw");
  const [who, setWho] = useState<string>("hpa");
  const [count, setCount] = useState(HELD);
  const [log, setLog] = useState<Entry[]>([
    { clock: START + 15, who: "search", from: 4, to: HELD },
    { clock: START, who: guard.you, from: HELD, to: 4 },
  ]);
  const marks = useRef<Mark[]>([{ at: 0, value: HELD, who: "guard" }]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef({ you: guard.you, guard: "" });
  const redraw = useRef(() => {});
  const keeper = GUARDS.find((item) => item.id === who)!;
  labels.current = { you: guard.you, guard: keeper.name };

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => stage?.claw.watch(keeper.id), [stage, keeper]);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");
    const night = window.matchMedia("(prefers-color-scheme: dark)");
    let frame = 0;
    let visible = false;
    let size = { width: 0, height: 0 };
    const draw = () => {
      const now = performance.now() / 1000;
      const last = marks.current.at(-1)!.at;
      chart(
        context,
        size,
        marks.current,
        still.matches ? last + 1.5 : now,
        labels.current,
        night.matches ? "dark" : "light"
      );
    };
    let drawn = 0;
    const tick = (now: number) => {
      const settled = drawn / 1000 - marks.current.at(-1)!.at > SPAN;
      if (settled || still.matches || !visible) return;
      frame = requestAnimationFrame(tick);
      if (now - drawn < FRAME) return;
      drawn = now;
      draw();
    };
    const wake = () => {
      cancelAnimationFrame(frame);
      draw();
      frame = requestAnimationFrame(tick);
    };
    const observer = new ResizeObserver(() => {
      size = { width: element.clientWidth, height: element.clientHeight };
      const scale = Math.min(2, window.devicePixelRatio);
      element.width = size.width * scale;
      element.height = size.height * scale;
      context.setTransform(scale, 0, 0, scale, 0, 0);
      draw();
    });
    const watcher = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      if (!visible) return;
      if (marks.current.length === 1) {
        const now = performance.now() / 1000;
        marks.current.push(
          { at: now - 7.5, value: 4, who: "you" },
          { at: now - 4.5, value: HELD, who: "guard" }
        );
      }
      wake();
    });
    redraw.current = wake;
    night.addEventListener("change", draw);
    observer.observe(element);
    watcher.observe(element);
    return () => {
      cancelAnimationFrame(frame);
      night.removeEventListener("change", draw);
      observer.disconnect();
      watcher.disconnect();
    };
  }, []);

  function note(entry: Omit<Entry, "clock">, after: number, by: Mark["who"]) {
    marks.current = [
      ...marks.current.slice(-30),
      { at: performance.now() / 1000, value: entry.to, who: by },
    ];
    redraw.current();
    setLog((entries) => [
      { ...entry, clock: (entries[0]?.clock ?? START) + after },
      ...entries.slice(0, 3),
    ]);
  }

  function change(by: number) {
    const next = Math.min(MOST, Math.max(0, count + by));
    if (next === count) return;
    clearTimeout(timer.current);
    setCount(next);
    stage?.claw.want(next, true);
    stage?.stir();
    note({ who: guard.you, from: count, to: next }, 7, "you");
    if (next === HELD) return;
    timer.current = setTimeout(() => {
      setCount(HELD);
      stage?.claw.want(HELD, false);
      stage?.stir();
      note({ who: keeper.name, from: next, to: HELD }, keeper.after, "guard");
    }, PAUSE);
  }

  const button = (by: number, label: string, Icon: typeof LuMinus) => (
    <button
      type="button"
      aria-label={label}
      disabled={!interactive || count + by < 0 || count + by > MOST}
      onClick={() => change(by)}
      className="grid size-12 place-items-center rounded-control bg-raise text-ink shadow-[inset_0_0_0_1px_var(--color-line)] transition-[background-color,scale] duration-150 hover:bg-ink hover:text-on-ink active:scale-[0.94] disabled:pointer-events-none disabled:opacity-40"
    >
      <Icon aria-hidden className="size-5" />
    </button>
  );

  return (
    <div className="panel grid overflow-hidden lg:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
      <div className="flex flex-col p-5 sm:p-8 lg:border-r lg:border-line">
        <TabList
          label={guard.pick}
          ids={GUARDS.map((item) => item.id)}
          active={who}
          onPick={setWho}
          className="-mx-1 flex flex-wrap gap-1"
        >
          {GUARDS.map(({ id, look }) => (
            <Tab key={id} id={id} group="guard" className="pl-2">
              <Sticker {...look} size="1.75rem" />
              {guard.names[id]}
            </Tab>
          ))}
        </TabList>
        <div className="mt-8 flex items-center justify-between gap-4">
          <div>
            <p className="font-mono text-code text-mute">spec.replicas</p>
            <p
              key={count}
              className="replica-count mt-1 text-[5.5rem] leading-none font-medium tracking-[-0.04em] tabular-nums"
            >
              {count}
            </p>
          </div>
          <div className="flex gap-2">
            {button(-1, guard.less, LuMinus)}
            {button(1, guard.more, LuPlus)}
          </div>
        </div>
        <p
          role="tabpanel"
          id={`guard-${who}-panel`}
          aria-labelledby={`guard-${who}`}
          className="mt-7 text-body text-warn lg:min-h-[6.2em]"
        >
          {guard.says[who as keyof typeof guard.says]}
        </p>
        {more ? (
          <div className="mt-auto pt-4">
            <MoreLink href={to("/delivery")}>{guard.link}</MoreLink>
          </div>
        ) : null}
      </div>
      <div
        aria-hidden
        ref={scene}
        className="claw flex flex-wrap place-content-center gap-3 px-5 sm:px-8"
      >
        {SLOTS.map((slot) => {
          const runs = slot < count;
          return stage ? null : (
            <span
              key={`${slot}-${runs}`}
              className={runs ? "pod-in" : undefined}
            >
              <Sticker
                Icon={LuBox}
                colour={runs ? "green" : "ghost"}
                size="clamp(2.375rem, 1.6rem + 2.4vw, 4rem)"
              />
            </span>
          );
        })}
      </div>
      <ol
        aria-live="polite"
        className="min-h-39 border-line px-5 pt-4 pb-6 font-mono text-code max-lg:order-1 max-lg:border-t sm:px-8 lg:border-r"
      >
        {log.map((entry) => (
          <li
            key={`${entry.clock}-${entry.who}-${entry.to}`}
            className="log-entry flex items-center gap-3 py-1"
          >
            <span className="text-faint">{clockOf(entry.clock)}</span>
            <Sticker
              {...(GUARDS.find((item) => item.name === entry.who)?.look ?? {
                Icon: LuUserRound,
              })}
              size="1.375rem"
            />
            <span>{entry.who}</span>
            <span className="text-mute">
              {entry.from} → {entry.to}
            </span>
          </li>
        ))}
      </ol>
      <div className="flex min-w-0 flex-col">
        <canvas ref={canvas} aria-hidden className="h-40 w-full" />
        <p className="px-5 pb-5 text-note text-faint sm:px-8">{guard.idle}</p>
      </div>
    </div>
  );
}
