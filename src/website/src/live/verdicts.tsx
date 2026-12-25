import { useState } from "react";
import { LuBomb, LuGauge, LuPlug, LuSignpost } from "react-icons/lu";
import { Quote } from "../components/quote";
import { Sticker } from "../components/sticker";
import { useText } from "../lib/lang";
import { useHydrated } from "../lib/use-hydrated";

const CLIENTS = [
  { name: "Freelens", version: "2.2.0" },
  { name: "Headlamp", version: "0.47.0" },
  { name: "Radar", version: "1.24.2" },
  { name: "Rubick", version: "5.3.0" },
] as const;

const DEPTH = {
  crash: [1, 2, 2, 3],
  port: [1, 1, 3, 3],
  backend: [1, 1, 3, 3],
  scale: [0, 0, 3, 3],
} as const;

export const PROBLEMS = {
  crash: { Icon: LuBomb, colour: "red" },
  port: { Icon: LuPlug, colour: "orange" },
  backend: { Icon: LuSignpost, colour: "blue" },
  scale: { Icon: LuGauge, colour: "yellow" },
} as const;

export type ProblemId = keyof typeof PROBLEMS;
type CaseId = ProblemId;

function Meter({ depth }: { depth: number }) {
  return (
    <span aria-hidden className="flex gap-0.75">
      {[1, 2, 3].map((step) => (
        <span
          key={step}
          className={`h-3 w-3 rounded-[3px] ${step <= depth ? (depth === 3 ? "bg-[#18b26b]" : "bg-faint") : "bg-ink/10"}`}
        />
      ))}
    </span>
  );
}

export function Verdicts() {
  const { t } = useText();
  const { matrix, compare } = t;
  const interactive = useHydrated();
  const [picked, setPicked] = useState<{ id: CaseId; client: number }>({
    id: "crash",
    client: 3,
  });
  const answer = compare.cases.find((item) => item.id === picked.id)!.answers[
    picked.client
  ]!;
  const client = CLIENTS[picked.client]!;

  const cellOf = (id: CaseId, index: number, says: string, named = false) => {
    const depth = DEPTH[id][index]!;
    const words = depth === 3 ? "text-ink" : "text-mute";
    return (
      <button
        type="button"
        disabled={!interactive}
        aria-pressed={picked.id === id && picked.client === index}
        onClick={() => setPicked({ id, client: index })}
        className="min-h-13 w-full rounded-control px-3 py-2 text-left text-note transition-[background-color,box-shadow] duration-150 hover:bg-raise aria-pressed:bg-raise aria-pressed:shadow-[inset_0_0_0_2px_#3b7cff]"
      >
        {named ? (
          <>
            <span className="flex items-center justify-between gap-2 text-code text-mute">
              {CLIENTS[index]!.name}
              <Meter depth={depth} />
            </span>
            <span className={`mt-0.5 block ${words}`}>{says}</span>
          </>
        ) : (
          <span className="flex items-center gap-3">
            <Meter depth={depth} />
            <span className={words}>{says}</span>
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="panel overflow-hidden">
      <div className="space-y-5 p-4 sm:p-6 lg:hidden">
        {matrix.rows.map((row) => (
          <div key={row.id}>
            <p className="flex items-center gap-3 px-1 text-note">
              <Sticker {...PROBLEMS[row.id as CaseId]} size="1.75rem" />
              {row.name}
            </p>
            <div className="mt-1.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {row.cells.map((cell, index) => (
                <div key={CLIENTS[index]!.name}>
                  {cellOf(row.id as CaseId, index, cell, true)}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="max-lg:hidden">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr>
              <th className="w-[31%] px-5 py-4 text-note font-normal text-faint sm:px-8">
                <span className="sr-only">{matrix.problem}</span>
              </th>
              {CLIENTS.map(({ name, version }) => (
                <th key={name} className="px-3 py-4 font-medium">
                  {name}{" "}
                  <span className="font-mono text-code font-normal text-faint">
                    {version}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.rows.map((row) => {
              const id = row.id as CaseId;
              return (
                <tr key={id} className="border-t border-line">
                  <th
                    scope="row"
                    className="px-5 py-3 text-note font-normal sm:px-8"
                  >
                    <span className="flex items-center gap-3.5">
                      <Sticker {...PROBLEMS[id]} size="2.25rem" />
                      {row.name}
                    </span>
                  </th>
                  {row.cells.map((cell, index) => (
                    <td key={CLIENTS[index]!.name} className="p-1.5">
                      {cellOf(id, index, cell)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div
        aria-live="polite"
        className="min-h-40 border-t border-line bg-raise/45 px-5 py-6 sm:min-h-34 sm:px-8"
      >
        <p className="text-note text-faint">
          {client.name} {client.version}
        </p>
        <p className="mt-2 max-w-[76ch]">
          {answer.quote ? (
            <Quote says={answer.quote} line={answer.line} />
          ) : null}
        </p>
        {answer.note ? (
          <p className="mt-1.5 max-w-[76ch] text-note text-mute">
            {answer.note}
          </p>
        ) : null}
      </div>
    </div>
  );
}
