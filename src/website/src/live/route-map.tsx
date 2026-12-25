import { useState } from "react";
import type { IconType } from "react-icons";
import { LuBox, LuCheck, LuGlobe, LuNetwork, LuX } from "react-icons/lu";
import { Sticker, type Colour } from "../components/sticker";
import { Tab, TabList } from "../components/tabs";
import { useText } from "../lib/lang";
import { Packets } from "./packets";

const ROUTES = [
  { path: "/", service: "api-ok", port: ":80 → http", stops: null },
  { path: "/legacy", service: "api", port: ":80 → htp", stops: "service" },
  { path: "/checkout", service: "checkout", port: ":80 → 8080", stops: "pods" },
  { path: "/api", service: "api-v2", port: ":80", stops: "ingress" },
] as const;

type Route = (typeof ROUTES)[number];

const ROWS = [46, 138, 230, 322];
const MIDDLE = 184;
const BOX = 64;
const INGRESS = { x: 236, width: 200 };
const SERVICE = { x: 560, width: 232 };
const PODS = { x: 950, width: 230 };
const LEAVES = INGRESS.x + INGRESS.width;
const FORK = LEAVES + 62;
const BLOCKED = 276;

const bendTo = (y: number) => {
  const side = Math.sign(y - MIDDLE);
  return `M${LEAVES} ${MIDDLE}H${FORK - 12}q12 0 12 ${side * 12}V${y - side * 12}q0 ${side * 12} 12 ${side * 12}H${SERVICE.x}`;
};

const ENTRY = `M150 ${MIDDLE}H${INGRESS.x}`;
const onward = (y: number) => `M${SERVICE.x + SERVICE.width} ${y}H${PODS.x}`;

const journey = (route: Route, y: number) => {
  const into = `${ENTRY} ${bendTo(y).replace(/^M\d+ \d+/, `L${LEAVES} ${MIDDLE}`)}`;
  if (route.stops === "ingress")
    return `${ENTRY} L${LEAVES} ${MIDDLE}H${FORK - 12}q12 0 12 12V${BLOCKED - 13}`;
  if (route.stops === "service")
    return `${into} L${SERVICE.x + SERVICE.width + 78} ${y}`;
  return `${into} L${PODS.x} ${y}`;
};

const TRIPS = ROUTES.map((route, index) =>
  [0, 0.2, 0.4, 0.6, 0.8].map((ahead) => ({
    d: journey(route, ROWS[index]!),
    ahead,
  }))
);

const FILL = {
  ok: "#18b26b",
  bad: "#f8484e",
  plain: "#3b7cff",
  ghost: "var(--color-faint)",
};

function Node({
  Icon,
  x,
  y,
  width,
  title,
  note,
  tone,
  dim,
}: {
  Icon: IconType;
  x: number;
  y: number;
  width: number;
  title: string;
  note: string;
  tone: keyof typeof FILL;
  dim: boolean;
}) {
  const ghost = tone === "ghost";
  return (
    <g className="route-node" data-dim={dim}>
      <rect
        x={x + 1}
        y={y - BOX / 2}
        width={width - 2}
        height={BOX}
        rx="18"
        fill={ghost ? "none" : "var(--color-raise)"}
        stroke={tone === "bad" || ghost ? FILL[tone] : "none"}
        strokeWidth="2"
        strokeDasharray={ghost ? "6 6" : undefined}
      />
      <rect
        x={x + 12}
        y={y - 20}
        width="40"
        height="40"
        rx="12"
        fill={ghost ? "none" : FILL[tone]}
      />
      <Icon
        x={x + 21.5}
        y={y - 10.5}
        width="21"
        height="21"
        color={ghost ? "var(--color-faint)" : "#fff"}
      />
      <text x={x + 64} y={y - 3} className="route-name">
        {title}
      </text>
      <text x={x + 64} y={y + 16} className="route-note">
        {note}
      </text>
    </g>
  );
}

function Diagram({ picked }: { picked: number }) {
  const { t } = useText();
  const { nodes } = t.paths;
  const route = ROUTES[picked]!;
  const y = ROWS[picked]!;
  const tone = route.stops ? FILL.bad : FILL.ok;
  const pods = {
    "/": nodes.ready,
    "/legacy": nodes.ready,
    "/checkout": nodes.none,
    "/api": "",
  };
  const cross = {
    ingress: { x: FORK, y: BLOCKED },
    service: { x: SERVICE.x + SERVICE.width + 79, y },
    pods: null,
  };
  const at = route.stops ? cross[route.stops] : null;
  return (
    <div aria-hidden className="@container relative max-lg:hidden">
      <svg viewBox="0 0 1180 368" className="block w-full">
        <path d={ENTRY} className="route-edge" />
        {ROUTES.map((item, index) => (
          <g key={item.path}>
            <path d={bendTo(ROWS[index]!)} className="route-edge" />
            {item.stops === "ingress" ? null : (
              <path d={onward(ROWS[index]!)} className="route-edge" />
            )}
          </g>
        ))}
        <path
          key={picked}
          d={journey(route, y)}
          pathLength={1}
          stroke={tone}
          className="route-live"
        />
      </svg>
      <Packets
        key={picked}
        trips={TRIPS[picked]!}
        width={1180}
        seconds={1.65}
        className="absolute inset-0 [--packet:var(--color-ink)]"
      />
      <svg viewBox="0 0 1180 368" className="absolute inset-0 size-full">
        <text x="0" y={MIDDLE - 10} className="route-note">
          GET shop.example.test
        </text>
        <text x="0" y={MIDDLE + 14} className="route-path">
          {route.path}
        </text>
        <Node
          x={INGRESS.x}
          y={MIDDLE}
          width={INGRESS.width}
          Icon={LuGlobe}
          title="shop"
          note="Ingress"
          tone="plain"
          dim={false}
        />
        {ROUTES.map((item, index) => {
          const row = ROWS[index]!;
          const live = index === picked;
          const missing = item.stops === "ingress";
          return (
            <g key={item.path}>
              <Node
                x={SERVICE.x}
                y={row}
                width={SERVICE.width}
                Icon={LuNetwork}
                title={item.service}
                note={missing ? nodes.missing : `Service ${item.port}`}
                tone={
                  missing ? "ghost" : item.stops === "service" ? "bad" : "ok"
                }
                dim={!live}
              />
              {missing ? null : (
                <Node
                  x={PODS.x}
                  y={row}
                  width={PODS.width}
                  Icon={LuBox}
                  title={item.service === "checkout" ? "checkout" : "api"}
                  note={pods[item.path]}
                  tone={item.stops === "pods" ? "bad" : "ok"}
                  dim={!live}
                />
              )}
            </g>
          );
        })}
        {at ? (
          <g key={`stop-${picked}`} className="route-stop">
            <rect
              x={at.x - 13}
              y={at.y - 13}
              width="26"
              height="26"
              rx="7"
              fill={FILL.bad}
            />
            <path
              d={`M${at.x - 5} ${at.y - 5}l10 10m0 -10l-10 10`}
              stroke="#fff"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
          </g>
        ) : null}
      </svg>
    </div>
  );
}

const COLOURS: Record<string, Colour> = {
  start: "blue",
  ok: "green",
  bad: "red",
  never: "ghost",
};

function Trace({ route }: { route: Route }) {
  const { t } = useText();
  const { nodes } = t.paths;
  const nowhere = route.stops === "ingress";
  const steps = [
    {
      kind: "ingress",
      Icon: LuGlobe,
      name: "shop",
      note: `Ingress ${route.path}`,
    },
    {
      kind: "service",
      Icon: LuNetwork,
      name: route.service,
      note: nowhere ? nodes.missing : `Service ${route.port}`,
    },
    {
      kind: "pods",
      Icon: LuBox,
      name: route.service === "checkout" ? "checkout" : "api",
      note: route.stops === "pods" ? nodes.none : nodes.ready,
    },
  ];
  const broken = route.stops
    ? { ingress: 1, service: 1, pods: 2 }[route.stops]
    : steps.length;
  return (
    <ol className="lg:hidden" aria-hidden>
      {steps
        .slice(0, nowhere ? 2 : 3)
        .map(({ kind, Icon, name, note }, index) => {
          const state =
            index < broken ? "ok" : index === broken ? "bad" : "never";
          return (
            <li key={kind} data-state={state} className="route-step">
              <Sticker
                Icon={Icon}
                colour={
                  COLOURS[
                    state === "ok" && kind === "ingress" ? "start" : state
                  ]
                }
                size="2.75rem"
              />
              <span className="min-w-0">
                <span className="block font-mono text-note">{name}</span>
                <span className="block text-code text-mute">{note}</span>
              </span>
              {state === "never" ? null : (
                <span className="ml-auto">
                  {state === "ok" ? (
                    <LuCheck className="size-4.5 text-ok" />
                  ) : (
                    <LuX className="size-4.5 text-bad" />
                  )}
                </span>
              )}
            </li>
          );
        })}
    </ol>
  );
}

export function RouteMap() {
  const { t } = useText();
  const { paths } = t;
  const [path, setPath] = useState<string>("/legacy");
  const picked = ROUTES.findIndex((item) => item.path === path);
  const route = ROUTES[picked]!;
  return (
    <div className="panel p-4 sm:p-8">
      <TabList
        label={paths.pick}
        ids={ROUTES.map((item) => item.path)}
        active={path}
        onPick={setPath}
        className="flex gap-1"
      >
        {ROUTES.map((item) => (
          <Tab key={item.path} id={item.path} group="path">
            <Sticker
              Icon={item.stops ? LuX : LuCheck}
              colour={item.stops ? "red" : "green"}
              size="1.375rem"
            />
            <span className="font-mono">{item.path}</span>
          </Tab>
        ))}
      </TabList>
      <div className="mt-6 lg:mt-9">
        <Diagram picked={picked} />
        <Trace route={route} />
      </div>
      <p
        role="tabpanel"
        id={`path-${path}-panel`}
        aria-labelledby={`path-${path}`}
        className={`mt-6 min-h-[3.2em] text-head lg:mt-9 lg:min-h-0 ${route.stops ? "text-bad" : "text-ok"}`}
      >
        {paths.verdicts[picked]}
      </p>
    </div>
  );
}
