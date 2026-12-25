import {
  LuChartColumn,
  LuImage,
  LuMail,
  LuPlug,
  LuShoppingCart,
} from "react-icons/lu";

export const CASES = [
  { id: "crash", name: "checkout", Icon: LuShoppingCart, colour: "red" },
  { id: "memory", name: "image-resizer", Icon: LuImage, colour: "red" },
  { id: "image", name: "newsletter", Icon: LuMail, colour: "orange" },
  { id: "pending", name: "reports", Icon: LuChartColumn, colour: "yellow" },
  { id: "port", name: "api", Icon: LuPlug, colour: "red" },
] as const;

export type CaseId = (typeof CASES)[number]["id"];
