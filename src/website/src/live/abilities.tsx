import { useDeferredValue, useState, type CSSProperties } from "react";
import {
  LuCloud,
  LuFileCode2,
  LuKeyRound,
  LuRoute,
  LuScrollText,
  LuSearch,
  LuSquareTerminal,
  LuTrash2,
} from "react-icons/lu";
import {
  SiArgo,
  SiCilium,
  SiFlux,
  SiHelm,
  SiIstio,
  SiLetsencrypt,
  SiNginx,
  SiPostgresql,
  SiPrometheus,
  SiTraefikproxy,
} from "react-icons/si";
import { Pops } from "../components/pops";
import { Sticker, type Look } from "../components/sticker";
import { useText } from "../lib/lang";
import { useHydrated } from "../lib/use-hydrated";

const LOOKS: Record<string, Look> = {
  logs: { Icon: LuScrollText, colour: "blue" },
  shell: { Icon: LuSquareTerminal, colour: "green" },
  search: { Icon: LuSearch, colour: "orange" },
  gateway: { Icon: LuRoute, colour: "yellow" },
  kinds: { Icon: LuFileCode2, colour: "blue" },
  drain: { Icon: LuTrash2, colour: "red" },
  access: { Icon: LuKeyRound, colour: "yellow" },
  helm: { Icon: SiHelm, fill: "#2c49c9" },
  traefik: { Icon: SiTraefikproxy, fill: "#1f9ab8" },
  nginx: { Icon: SiNginx, fill: "#009639" },
  istio: { Icon: SiIstio, fill: "#466bb0" },
  argo: { Icon: SiArgo, fill: "#ef7b4d" },
  flux: { Icon: SiFlux, fill: "#5468ff" },
  certificates: { Icon: SiLetsencrypt, fill: "#2c6fb5" },
  cilium: { Icon: SiCilium, colour: "yellow" },
  databases: { Icon: SiPostgresql, fill: "#4169e1" },
  clouds: { Icon: LuCloud, colour: "white" },
  metrics: { Icon: SiPrometheus, fill: "#e6522c" },
};

export function Abilities() {
  const { t, to } = useText();
  const { more } = t;
  const interactive = useHydrated();
  const [typed, setTyped] = useState("");
  const words = useDeferredValue(typed)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const found = more.items.filter((item) => {
    const text = `${item.name} ${item.says} ${item.also}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });

  return (
    <div className="panel overflow-hidden">
      <div className="min-h-16 border-b border-line">
        {interactive ? (
          <label className="flex items-center gap-3.5 px-5 sm:px-7">
            <LuSearch aria-hidden className="size-5 text-faint" />
            <span className="sr-only">{more.search}</span>
            <input
              type="search"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              placeholder={more.hint}
              className="h-16 min-w-0 flex-1 bg-transparent text-lead text-ink outline-none placeholder:text-faint"
            />
            <span
              aria-live="polite"
              className="text-note text-faint tabular-nums"
            >
              {found.length}
            </span>
          </label>
        ) : null}
      </div>
      <Pops>
        <ul className="grid gap-px p-2 sm:grid-cols-2 sm:p-4 lg:grid-cols-3">
          {found.map((item, order) => (
            <li
              key={item.id}
              style={{ "--i": order } as CSSProperties}
              className="lively relative flex gap-4 rounded-control px-3 py-4 sm:px-4"
            >
              <Sticker {...LOOKS[item.id]!} size="2.75rem" />
              <div>
                <h3 className="font-medium">
                  {item.href ? (
                    <a
                      href={to(item.href)}
                      className="link after:absolute after:inset-0"
                    >
                      {item.name}
                    </a>
                  ) : (
                    item.name
                  )}
                </h3>
                <p className="mt-0.5 text-note text-mute">{item.says}</p>
              </div>
            </li>
          ))}
          {found.length === 0 ? (
            <li className="col-span-full px-4 py-6 text-mute">
              {more.nothing}
            </li>
          ) : null}
        </ul>
      </Pops>
    </div>
  );
}
