import type { IconType } from "react-icons";
import {
  LuBell,
  LuBox,
  LuCamera,
  LuCreditCard,
  LuDatabase,
  LuGauge,
  LuGift,
  LuGlobe,
  LuHeart,
  LuMap,
  LuMessageCircle,
  LuMusic,
  LuNetwork,
  LuPackage,
  LuReceipt,
  LuStar,
  LuStore,
  LuTag,
  LuTruck,
  LuUsers,
} from "react-icons/lu";
import { SiArgo, SiFlux } from "react-icons/si";
import { CASES, type CaseId } from "../live/cases";
import type { Vec } from "./maths";
import { linear } from "./painter";

export const PAINT = {
  green: linear("#18b26b"),
  blue: linear("#3b7cff"),
  yellow: linear("#ffcb33"),
  orange: linear("#ff8429"),
  red: linear("#f8484e"),
  white: linear("#ffffff"),
  argo: linear("#ef7b4d"),
  flux: linear("#5468ff"),
};

export const STEEL = { day: linear("#93a5c9"), night: linear("#566178") };

const GREENS = ["#18b26b", "#15a462", "#1cbd73", "#149a5c"].map(linear);

type Role = {
  name: string;
  Icon: IconType;
  cell: Vec;
  colour?: "blue" | "white";
};

const HEALTHY: Role[] = [
  { name: "storefront", Icon: LuStore, cell: [0, 1, 1] },
  { name: "reviews", Icon: LuStar, cell: [-1, 1, 1] },
  { name: "ingress", Icon: LuGlobe, cell: [-1, 0, 1], colour: "blue" },
  { name: "accounts", Icon: LuUsers, cell: [0, -1, 1], colour: "white" },
  { name: "alerts", Icon: LuBell, cell: [1, 0, 1] },
  { name: "orders-db", Icon: LuDatabase, cell: [1, 0, 0], colour: "blue" },
  { name: "delivery", Icon: LuTruck, cell: [1, 1, 0] },
  { name: "invoices", Icon: LuReceipt, cell: [1, 1, -1] },
  { name: "stock", Icon: LuPackage, cell: [1, 0, -1] },
  { name: "promo", Icon: LuGift, cell: [1, -1, 0] },
  { name: "media", Icon: LuCamera, cell: [1, -1, -1], colour: "white" },
  { name: "chat", Icon: LuMessageCircle, cell: [0, 1, 0], colour: "white" },
  { name: "prices", Icon: LuTag, cell: [0, 1, -1] },
  { name: "wishlist", Icon: LuHeart, cell: [-1, 1, 0] },
  { name: "stores", Icon: LuMap, cell: [-1, 1, -1], colour: "blue" },
  { name: "payments", Icon: LuCreditCard, cell: [-1, 0, 0] },
  { name: "radio", Icon: LuMusic, cell: [-1, 0, -1] },
  { name: "storefront", Icon: LuStore, cell: [-1, -1, 0] },
  { name: "delivery", Icon: LuTruck, cell: [-1, -1, -1] },
  { name: "chat", Icon: LuMessageCircle, cell: [0, 0, -1] },
  { name: "reviews", Icon: LuStar, cell: [0, -1, -1] },
  { name: "stock", Icon: LuPackage, cell: [0, -1, 0] },
  { name: "prices", Icon: LuTag, cell: [0, 0, 0] },
];

const SPOTS: Record<CaseId, { cell: Vec; out: Vec }> = {
  crash: { cell: [0, 0, 1], out: [0, 0, 0.62] },
  memory: { cell: [1, 1, 1], out: [0.22, 0.2, 0.22] },
  image: { cell: [1, -1, 1], out: [0.2, -0.12, 0.3] },
  pending: { cell: [0, 2.35, 0], out: [0, 0.1, 0.7] },
  port: { cell: [-1, -1, 1], out: [-0.1, -0.08, 0.5] },
};

const GLYPHS: IconType[] = [];
const glyphOf = (Icon: IconType) => {
  const at = GLYPHS.indexOf(Icon);
  return at >= 0 ? at : GLYPHS.push(Icon) - 1;
};

export type Member = {
  name: string;
  glyph: number;
  colour: Vec;
  ink: number;
  cell: Vec;
  out: Vec;
  trouble?: CaseId;
};

const inkOn = (colour: string | undefined) =>
  colour === "white" || colour === "yellow" ? 0.03 : 1;

export const CAST: Member[] = [
  ...CASES.map(({ id, name, Icon, colour }) => ({
    name,
    glyph: glyphOf(Icon),
    colour: PAINT[colour],
    ink: inkOn(colour),
    trouble: id,
    ...SPOTS[id],
  })),
  ...HEALTHY.map(({ name, Icon, cell, colour }, at) => ({
    name,
    glyph: glyphOf(Icon),
    colour: colour ? PAINT[colour] : GREENS[(at * 5) % GREENS.length]!,
    ink: inkOn(colour),
    cell,
    out: [0, 0, 0] as Vec,
  })),
];

const SPREAD = [-1, 0, 1];
export const LOGO: Member[] = SPREAD.flatMap((x) =>
  SPREAD.flatMap((y) =>
    SPREAD.map((z, at) => ({
      name: "",
      glyph: -1,
      colour:
        x === 0 && y === 0 && z === 1
          ? PAINT.red
          : GREENS[(x * 5 + y * 3 + at + 8) % GREENS.length]!,
      ink: 1,
      cell: [x, y, z] as Vec,
      out: [0, 0, 0] as Vec,
    }))
  )
);

export const MARKS = {
  globe: glyphOf(LuGlobe),
  service: glyphOf(LuNetwork),
  pod: glyphOf(LuBox),
  gauge: glyphOf(LuGauge),
  argo: glyphOf(SiArgo),
  flux: glyphOf(SiFlux),
};

export { GLYPHS };
