import { useEffect, useState, type CSSProperties } from "react";
import type { IconType } from "react-icons";
import {
  LuCreditCard,
  LuDatabase,
  LuGlobe,
  LuKeyRound,
  LuSearch,
  LuStore,
  LuUsers,
} from "react-icons/lu";
import { Sticker, type Colour } from "../components/sticker";
import { CASES, type CaseId } from "./cases";
import { Packets, type Trip } from "./packets";

const WIDTH = 680;
const HEIGHT = 470;

type Healthy = {
  id: string;
  name: string;
  Icon: IconType;
  colour: Colour;
};

const HEALTHY: Healthy[] = [
  { id: "visitors", name: "visitors", Icon: LuUsers, colour: "white" },
  { id: "ingress", name: "ingress", Icon: LuGlobe, colour: "blue" },
  { id: "storefront", name: "storefront", Icon: LuStore, colour: "green" },
  { id: "search", name: "search", Icon: LuSearch, colour: "blue" },
  { id: "payments", name: "payments", Icon: LuCreditCard, colour: "green" },
  { id: "db", name: "orders-db", Icon: LuDatabase, colour: "blue" },
  { id: "key", name: "PAYMENT_KEY", Icon: LuKeyRound, colour: "ghost" },
];

const PLACES: Record<string, [number, number]> = {
  visitors: [50, 60],
  ingress: [50, 215],
  storefront: [195, 66],
  search: [345, 48],
  crash: [345, 238],
  payments: [495, 86],
  key: [628, 42],
  db: [628, 168],
  port: [190, 385],
  memory: [345, 402],
  image: [500, 320],
  pending: [628, 412],
};

const BUBBLES: Record<CaseId, { shift: number; below: boolean }> = {
  crash: { shift: 0.78, below: false },
  memory: { shift: 0.4, below: true },
  image: { shift: 0.4, below: false },
  pending: { shift: 0.85, below: true },
  port: { shift: 0.45, below: false },
};

const WIRES: [string, string][] = [
  ["visitors", "ingress"],
  ["ingress", "storefront"],
  ["ingress", "port"],
  ["storefront", "search"],
  ["storefront", "crash"],
  ["crash", "payments"],
  ["payments", "key"],
  ["payments", "db"],
  ["port", "memory"],
  ["crash", "image"],
  ["image", "pending"],
];

const BROKEN = new Set<string>([...CASES.map((item) => item.id), "key"]);

const curve = (from: string, to: string) => {
  const [x, y] = PLACES[from]!;
  const [toX, toY] = PLACES[to]!;
  const middle = (x + toX) / 2;
  return Math.abs(toX - x) < 40
    ? `M${x} ${y}L${toX} ${toY}`
    : `M${x} ${y}C${middle} ${y} ${middle} ${toY} ${toX} ${toY}`;
};

const TRIPS: Trip[] = WIRES.filter(([, to]) => !BROKEN.has(to)).map(
  ([from, to], order) => ({ d: curve(from, to), ahead: (order * 0.37) % 1 })
);

function useTyped(text: string) {
  const [shown, setShown] = useState(text);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShown(text);
      return;
    }
    let length = 0;
    setShown("");
    const timer = setInterval(() => {
      length += 1;
      setShown(text.slice(0, length));
      if (length >= text.length) clearInterval(timer);
    }, 24);
    return () => clearInterval(timer);
  }, [text]);
  return shown;
}

const at = (id: string, order: number) => {
  const [x, y] = PLACES[id]!;
  return {
    left: `${(x / WIDTH) * 100}%`,
    top: `${(y / HEIGHT) * 100}%`,
    "--i": order,
  } as CSSProperties;
};

function Bubble({ id, text }: { id: CaseId; text: string }) {
  const typed = useTyped(text);
  const [x, y] = PLACES[id]!;
  const { shift, below } = BUBBLES[id];
  return (
    <p
      data-below={below}
      className="bubble"
      style={
        {
          "--x": `${(x / WIDTH) * 100}cqi`,
          "--y": `${(y / HEIGHT) * 100}%`,
          "--shift": shift,
          "--letters": text.length,
        } as CSSProperties
      }
    >
      <span className="invisible">{text}</span>
      <span className="absolute inset-0 px-3.75 py-2.5">{typed}</span>
    </p>
  );
}

export function Shop({
  picked,
  onPick,
  line,
}: {
  picked: CaseId;
  onPick: (id: CaseId) => void;
  line: string;
}) {
  return (
    <div aria-hidden className="@container">
      <div className="shop">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="absolute inset-0 size-full overflow-visible"
        >
          {WIRES.map(([from, to]) => (
            <path
              key={`${from}-${to}`}
              d={curve(from, to)}
              data-broken={BROKEN.has(to)}
              className="shop-wire"
            />
          ))}
        </svg>
        <Packets
          trips={TRIPS}
          width={WIDTH}
          seconds={1.9}
          className="absolute inset-0 [--packet:#3b7cff]"
        />
        {HEALTHY.map(({ id, name, Icon, colour }, order) => (
          <div key={id} className="shop-item lively" style={at(id, order)}>
            <div className="shop-body">
              <Sticker Icon={Icon} colour={colour} size={null} />
            </div>
            <span className="shop-name @max-xl:hidden">{name}</span>
          </div>
        ))}
        {CASES.map(({ id, name, Icon, colour }, order) => (
          <button
            key={id}
            type="button"
            tabIndex={-1}
            data-broken
            aria-pressed={picked === id}
            onClick={() => onPick(id)}
            className="shop-item lively"
            style={at(id, order + HEALTHY.length)}
          >
            <span className="shop-body relative">
              <Sticker Icon={Icon} colour={colour} size={null} />
              <span className="shop-alarm">!</span>
            </span>
            <span className="shop-name">{name}</span>
          </button>
        ))}
        <Bubble key={picked} id={picked} text={line} />
      </div>
    </div>
  );
}
